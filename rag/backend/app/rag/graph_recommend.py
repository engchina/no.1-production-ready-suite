"""選んだ原文と送信先を確認後、公開中の候補の番号だけをモデルから受け取る。"""

import asyncio
import hashlib
import hmac
import json
import logging
import secrets
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from threading import Event
from time import monotonic
from typing import Annotated

from fastapi import HTTPException
from pr_backend_core.oci_genai_regions import genai_endpoint
from pr_backend_core.oracle_errors import oracle_error_codes
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.clients import graph_limits
from app.clients.graph_authorized import get_profile_scope, load_authorized_graph
from app.clients.graph_recommend_quota import reserve_recommend_call
from app.clients.oracle import OracleClient, OracleConnectionProtocol, _fetch_one
from app.clients.oracle_call_timeout import applied_call_timeout, db_call_timeout
from app.config import get_settings
from app.rag.derived_evidence import is_derived_chunk
from app.rag.graph_answer import GraphSourcesChanged, _originals
from app.rag.graph_citation_scope import _filters, _heading
from app.rag.graph_search import find_source
from app.rag.input_guardrail import check_question_text
from app.rag.request_context import current_audit_request_context
from app.rag.signed_url import (
    SignedTokenError,
    SignedUrlUnavailableError,
    issue_signed_token,
    signing_key,
    verify_signed_token,
)
from app.schemas.graph_search import GraphSearchResult

_Key = Annotated[str, StringConstraints(min_length=1, max_length=128, pattern=r"^[^,]+$")]
_Source = Annotated[str, StringConstraints(pattern=r"^s_[0-9a-f]{64}$")]
_log = logging.getLogger(__name__)
_PROMPT = (
    Path(__file__)
    .with_name("templates")
    .joinpath("graph_recommend.txt")
    .read_text(encoding="utf-8")
)
_CHANGED = "確認内容が変わったか期限が切れました。原文を選び直してください。"
_DISABLED = "原文による候補の推薦は現在利用できません。"


class Selection(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    profile_id: _Key
    kb_ids: list[_Key] = Field(min_length=1, max_length=200)
    question: str = Field(min_length=1, max_length=4096)
    source_ids: list[_Source] = Field(min_length=1, max_length=20)


class Confirmation(Selection):
    token: str = Field(min_length=1, max_length=2048, pattern=r"^[a-zA-Z0-9._-]+$")
    confirm_cost: bool


class Candidate(BaseModel):
    source_id: str
    kb_id: str
    heading: str
    text: str
    entities: list[str]
    relations: list[tuple[str, str]]


class Preview(BaseModel):
    token: str
    model: str
    region: str
    question: str
    candidates: list[Candidate]


class Recommendation(BaseModel):
    source_ids: list[str]


def _key() -> bytes:
    return signing_key(
        get_settings().app_service_token_secret,
        info=b"rag.graph.recommend",
        unavailable_message=_DISABLED,
    )


def enabled(conn: OracleConnectionProtocol) -> bool:
    settings = get_settings()
    if not (
        settings.rag_chat_enabled
        and settings.graph_recommend_hourly_calls
        and settings.graph_credential_name.strip()
    ):
        return False
    try:
        _key()
        _, policy = graph_limits.policy(conn, settings)
        return bool(policy.generation_model and policy.permits_unknown)
    except (SignedUrlUnavailableError, ValueError):
        return False


def _candidates(
    conn: OracleConnectionProtocol, request: Selection
) -> tuple[list[Candidate], list[list[int]]]:
    keys = request.kb_ids
    if len(set(keys)) != len(keys) or len(set(request.source_ids)) != len(request.source_ids):
        raise HTTPException(422, "同じ対象を複数回指定できません。")
    if not set(keys).issubset(get_profile_scope(conn, request.profile_id)):
        raise KeyError
    filters = _filters(keys)
    graph = load_authorized_graph(conn, knowledge_base_ids=keys, filters=filters)
    if graph.partial:
        raise KeyError
    refs = [find_source(graph, key) for key in request.source_ids]
    chunks = {
        c.chunk_id: c
        for c in _originals(conn, GraphSearchResult(strategy="browse", evidence=refs), filters)
    }
    titles = {(n.knowledge_base_id, n.build_id, n.item_id): n.title for n in graph.nodes}
    candidates: list[Candidate] = []
    # 送信範囲に限った連番で所属だけを示し、文書 ID は送らない。
    documents: dict[tuple[str, str], list[int]] = {}
    for ref in refs:
        chunk = chunks[ref.chunk_id]
        if (
            is_derived_chunk(chunk)
            or not ref.text.strip()
            or chunk.text != ref.text
            or chunk.document_id != ref.document_id
            or chunk.metadata.get("chunk_set_id") != ref.chunk_set_id
        ):
            raise KeyError
        kb, build = ref.kb_id, ref.build_id
        entities = sorted(
            {
                n.title
                for n in graph.nodes
                if n.knowledge_base_id == kb
                and n.build_id == build
                and any(e.chunk_id == ref.chunk_id for e in n.evidence)
            }
        )
        relations = sorted(
            {
                (titles[kb, build, r.source_id], titles[kb, build, r.target_id])
                for r in graph.edges
                if r.knowledge_base_id == kb
                and r.build_id == build
                and any(e.chunk_id == ref.chunk_id for e in r.evidence)
            }
        )
        documents.setdefault((kb, ref.document_id), []).append(len(candidates) + 1)
        candidates.append(
            Candidate(
                source_id=ref.id,
                kb_id=kb,
                heading=_heading(chunk),
                text=chunk.text,
                entities=entities,
                relations=relations,
            )
        )
    return candidates, list(documents.values())


@dataclass(frozen=True)
class _Plan:
    model: str
    region: str
    credential: str
    limit: int
    candidates: list[Candidate]
    groups: list[list[int]]
    prompt: str
    scope: str
    input_numbers: list[int]
    low_effort: bool = False


def _model_order(
    candidates: list[Candidate], groups: list[list[int]]
) -> tuple[list[int], list[list[int]]]:
    """選択順によらない文書別の連番と、確認画面の番号との対応を作る。"""

    def key(number: int) -> tuple[int, str, str, str]:
        item = candidates[number - 1]
        return -len(item.text), item.heading, item.text, item.source_id

    # 候補が少ない文書から並べ、各文書では長い原文を先に置く。候補は削らない。
    ordered = [sorted(group, key=key) for group in groups]
    ordered.sort(key=lambda group: (len(group), [key(i) for i in group]))
    input_numbers: list[int] = []
    model_groups = []
    for group in ordered:
        start = len(input_numbers) + 1
        input_numbers.extend(group)
        model_groups.append(list(range(start, start + len(group))))
    return input_numbers, model_groups


def _plan(conn: OracleConnectionProtocol, request: Selection) -> _Plan:
    settings = get_settings()
    context = current_audit_request_context()
    revision, policy = graph_limits.policy(conn, settings)
    credential = settings.graph_credential_name.strip()
    if not (
        settings.rag_chat_enabled
        and context.user_uuid
        and settings.graph_recommend_hourly_calls
        and credential
        and policy.generation_model
        and policy.permits_unknown
    ):
        raise HTTPException(403, _DISABLED)
    try:
        candidates, groups = _candidates(conn, request)
    except (KeyError, GraphSourcesChanged, ValueError) as exc:
        raise HTTPException(409, _CHANGED) from exc
    input_numbers, groups = _model_order(candidates, groups)
    ordered = [candidates[i - 1] for i in input_numbers]
    documents = [
        [dict(number=i, **ordered[i - 1].model_dump(exclude={"kb_id", "source_id"})) for i in group]
        for group in groups
    ]
    prompt = _PROMPT + json.dumps(
        dict(documents=documents, question=request.question, allowed_numbers=groups),
        separators=(",", ":"),
        ensure_ascii=False,
    )
    if len(prompt.encode()) > 30000:
        raise HTTPException(422, "送信量が上限を超えています。原文を減らしてください。")
    low_effort = settings.graph_recommend_low_effort_model.strip() == policy.generation_model
    bound = json.dumps(
        [
            context.user_uuid,
            context.tenant_id_hash,
            request.profile_id,
            request.kb_ids,
            request.source_ids,
            input_numbers,
            revision,
            policy.model_dump(),
            credential,
            settings.graph_recommend_hourly_calls,
            prompt,
            low_effort,
        ],
        sort_keys=True,
    )
    scope = hmac.digest(_key(), bound.encode(), "sha256").hex()
    return _Plan(
        policy.generation_model,
        policy.generation_region,
        credential,
        settings.graph_recommend_hourly_calls,
        candidates,
        groups,
        prompt,
        scope,
        input_numbers,
        low_effort,
    )


async def preview(request: Selection) -> Preview:
    try:
        plan = await OracleClient()._run_transaction(lambda conn: _plan(conn, request))
        token, _ = issue_signed_token(
            _key(),
            version="gr1",
            ttl_seconds=300,
            claims={"scope": plan.scope, "nonce": secrets.token_hex(16)},
        )
    except SignedUrlUnavailableError as exc:
        raise HTTPException(503, _DISABLED) from exc
    return Preview(
        token=token,
        model=plan.model,
        region=plan.region,
        question=request.question,
        candidates=plan.candidates,
    )


class _InvalidProposal(ValueError):
    """診断には固定の分類だけを渡し、モデルの出力を残さない。"""


def _choices(raw: str, groups: list[list[int]]) -> list[int]:
    try:
        pairs = json.loads(raw, object_pairs_hook=tuple)
    except (ValueError, RecursionError):
        raise _InvalidProposal("invalid_json") from None
    if not isinstance(pairs, tuple) or len(pairs) != 1 or pairs[0][0] != "choices":
        raise _InvalidProposal("invalid_object")
    selections = pairs[0][1]
    if not isinstance(selections, list) or len(selections) != len(groups):
        raise _InvalidProposal("document_count")
    numbers: list[int] = []
    for selected, group in zip(selections, groups, strict=True):
        if not isinstance(selected, list) or not all(type(n) is int for n in selected):
            raise _InvalidProposal("invalid_numbers")
        if not all(n in group for n in selected):
            raise _InvalidProposal("outside_document")
        if len(set(selected)) != len(selected):
            raise _InvalidProposal("duplicate_number")
        numbers.extend(selected)
    return sorted(numbers)


def _generate(conn: OracleConnectionProtocol, plan: _Plan) -> list[int]:
    params = {
        "provider": "ocigenai",
        "credential_name": plan.credential,
        "model": plan.model,
        "chatRequest": {
            "maxTokens": 1400,
            **({"reasoningEffort": "LOW"} if plan.low_effort else {}),
        },
        "url": genai_endpoint(plan.region) + "/20231130/actions/chat",
    }
    row = _fetch_one(
        conn,
        "SELECT dbms_vector_chain.utl_to_generate_text(:prompt,json(:params)) proposal FROM dual",
        {"prompt": plan.prompt, "params": json.dumps(params)},
    )
    proposal = row.get("proposal") if row else None
    if not isinstance(proposal, str) or not proposal.strip():
        raise _InvalidProposal("missing_output")
    return _choices(proposal, plan.groups)


async def recommend(request: Confirmation) -> Recommendation:
    # ブラウザー側の 180 秒以内に検査・予約・生成・再照合を終える。
    try:
        async with asyncio.timeout(165):
            return await _recommend(request, monotonic() + 165)
    except TimeoutError as exc:
        raise HTTPException(
            504, "推薦が時間内に完了しませんでした。料金が発生した可能性があります。"
        ) from exc


async def _recommend(request: Confirmation, deadline: float) -> Recommendation:
    if not request.confirm_cost:
        raise HTTPException(422, "送信内容と料金を確認してください。")

    def verify() -> str:
        try:
            return str(verify_signed_token(_key(), request.token, version="gr1")["scope"])
        except (SignedTokenError, SignedUrlUnavailableError, KeyError) as exc:
            raise HTTPException(409, _CHANGED) from exc

    scope = verify()
    # 質問を安全チェックに渡す前にも、本人・質問・送信範囲が確認時と同じことを確かめる。
    previewed = await OracleClient()._run_transaction(lambda conn: _plan(conn, request))
    if previewed.scope != scope:
        raise HTTPException(409, _CHANGED)
    checked = await check_question_text(request.question, get_settings())
    if checked.backend_degraded:
        raise HTTPException(503, "質問の安全チェックを完了できませんでした。")
    if not checked.allowed or checked.sanitized_text != request.question:
        raise HTTPException(422, "質問の内容を確認してください。")
    cancelled = Event()

    stage = "connection"

    def once() -> Recommendation:
        nonlocal stage
        with (
            closing(OracleClient().open_dedicated_connection()) as conn,
            db_call_timeout(max(0.001, deadline - monotonic())),
            applied_call_timeout(conn),
        ):

            def current() -> _Plan:
                plan = _plan(conn, request)
                if cancelled.is_set() or monotonic() >= deadline or plan.scope != scope:
                    raise HTTPException(409, _CHANGED)
                return plan

            plan = previewed

            def validate() -> bool:
                current()
                return verify() == scope

            stage = "reservation"
            if not reserve_recommend_call(
                conn,
                plan.limit,
                deadline,
                token_hash=hashlib.sha256(request.token.encode()).hexdigest(),
                validate=validate,
            ):
                raise HTTPException(409, "確認済みの要求が使用済みか、利用上限に達しました。")
            if cancelled.is_set() or monotonic() >= deadline or verify() != scope:
                raise HTTPException(409, _CHANGED)
            with db_call_timeout(max(0.001, deadline - monotonic())), applied_call_timeout(conn):
                stage = "generation"
                choices = _generate(conn, plan)
            stage = "revalidation"
            current()
            selected = sorted(plan.input_numbers[i - 1] for i in choices)
            return Recommendation(source_ids=[request.source_ids[i - 1] for i in selected])

    try:
        return await asyncio.to_thread(once)
    except HTTPException:
        raise
    except Exception as exc:
        # 質問、原文、生成内容や DB の例外メッセージはログに含めない。
        reason = str(exc) if isinstance(exc, _InvalidProposal) else stage
        _log.warning(
            "Graph の原文推薦に失敗しました。%s",
            reason,
            extra={
                "event": "graph_recommend_failed",
                "oracle_error_codes": []
                if isinstance(exc, _InvalidProposal)
                else oracle_error_codes(exc),
            },
        )
        raise HTTPException(
            503, "推薦を取得できませんでした。料金が発生した可能性があります。"
        ) from exc
    finally:
        cancelled.set()
