"""明示的に許可された構築でだけ、抽出済みの関係の型を一度提案する。"""

import json
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from typing import TYPE_CHECKING, Any

from pydantic import BaseModel, ConfigDict, Field

from app.clients.graph_build_inputs import load_graph_inputs
from app.clients.graph_job_store import BuildConflict
from app.clients.graph_manual_edge import allowed_types
from app.clients.oracle import (
    OracleConnectionProtocol,
    _execute_count,
    _fetch_one,
    _int_value,
    _json_loads,
)
from app.rag.graph_source_evidence import GraphSourceScope
from app.rag.graph_type_policy import Entity, Relation, TypeReview
from app.schemas.graph_jobs import RELATION_MAPPING_LIMIT

if TYPE_CHECKING:
    from app.clients.graph_publication import Inputs

_PROMPT = (Path(__file__).parents[1] / "rag/templates/graph_relation_map.txt").read_text(
    encoding="utf-8"
)
_MAX_BYTES = 30000
_EXCERPT_SIZE = 1200


class _Match(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    item: int = Field(ge=1, le=RELATION_MAPPING_LIMIT)
    type: int = Field(ge=1)
    quote: str = Field(min_length=1, max_length=_EXCERPT_SIZE)


class _Answer(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    matches: list[_Match] = Field(max_length=RELATION_MAPPING_LIMIT)


@dataclass(frozen=True)
class _Batch:
    prompt: str
    digest: str
    edges: list[int]
    items: list[dict[str, Any]]
    types: dict[int, str]

    def verify(self, value: object) -> dict[int, int]:
        if not isinstance(value, str) or len(value) > 64000:
            raise ValueError
        result: dict[int, int] = {}
        for match in _Answer.model_validate_json(value).matches:
            if match.item in result or match.item > len(self.items):
                raise ValueError
            item = self.items[match.item - 1]
            if (
                match.type not in item["allowed"]
                or match.quote not in item["text"]
                or item["source"] not in match.quote
                or item["target"] not in match.quote
            ):
                raise ValueError
            result[match.item] = match.type
        return result


def _excerpt(text: str, source: str, target: str) -> str | None:
    """同じ原文で両端を含む最初の範囲を探し、従来の前文を可能な限り残す。"""
    if max(len(source), len(target)) > _EXCERPT_SIZE:
        return None
    left, right = text.find(source), text.find(target)
    while left >= 0 and right >= 0:
        # 後ろの名前の末尾から遡れる限界より前の出現は、以降のどの組にも使えない。
        earliest = max(left + len(source), right + len(target)) - _EXCERPT_SIZE
        if left < earliest:
            left = text.find(source, earliest)
        elif right < earliest:
            right = text.find(target, earliest)
        else:
            start = max(0, earliest, min(left, right) - 160)
            return text[start : start + _EXCERPT_SIZE]
    return None


def _legacy_excerpt(text: str, source: str, target: str) -> str | None:
    """旧版で作った審査待ちの提案を、当時の項目番号で照合するためだけに使う。"""
    start = max(0, min(text.find(source), text.find(target)) - 160)
    excerpt = text[start : start + _EXCERPT_SIZE]
    return excerpt if source in excerpt and target in excerpt else None


def _batch(
    scope: GraphSourceScope,
    inputs: "Inputs",
    raw: list[dict[str, object]],
    entities: list[Entity],
    relations: list[Relation],
    refs: dict[tuple[str, int], list[dict[str, object]]],
    review: TypeReview,
    *,
    extract: Callable[[str, str, str], str | None] = _excerpt,
) -> _Batch | None:
    config = inputs.config
    if not config.map_relations or not config.relation_types or review.scope != scope:
        return None
    names = {
        node.key: str(r["entity_title"] or "")
        for node, r in zip(entities, raw, strict=True)
        if node.scope == scope and node.key == _int_value(r["entity_id"])
    }
    texts = {
        (c.document_id, c.metadata.get("chunk_set_id"), c.chunk_id): c.text for c in inputs.chunks
    }
    types = {i: t.id for i, t in enumerate(config.relation_types, 1)}
    definitions = {
        i: t.model_dump(include={"name", "description", "directed", "examples"})
        for i, t in enumerate(config.relation_types, 1)
    }
    edges: list[int] = []
    items: list[dict[str, Any]] = []
    identity = []
    used: set[int] = set()
    for e in sorted(relations, key=lambda r: r.key):
        decision = review.relations[e.key]
        if (
            e.scope != scope
            or decision.type_id
            or decision.reason not in (None, "unknown_type")
            or e.source == e.target
            or not (a := names.get(e.source))
            or not (b := names.get(e.target))
            or a == b
        ):
            continue
        possible = set(
            allowed_types(
                config, review.entities[e.source].type_id, review.entities[e.target].type_id
            )
        )
        choices = [i for i, key in types.items() if key in possible]
        if not choices:
            continue
        for ref in sorted(refs.get(("E", e.key), []), key=lambda r: _int_value(r["row_id"])):
            text = texts.get(
                (str(ref["document_id"]), str(ref["chunk_set_id"]), str(ref["chunk_id"])), ""
            )
            if not text or sha256(text.encode()).hexdigest() != ref["text_sha256"]:
                continue
            excerpt = extract(text, a, b)
            if excerpt is None:
                continue
            item = {
                "item": len(items) + 1,
                "source": a,
                "target": b,
                "allowed": choices,
                "text": excerpt,
            }
            selected = used.union(choices)
            data = {"types": {i: definitions[i] for i in sorted(selected)}, "items": [*items, item]}
            candidate = _PROMPT.format(
                schema=json.dumps(_Answer.model_json_schema()),
                data=json.dumps(data, ensure_ascii=False),
            )
            if len(candidate.encode()) > _MAX_BYTES:
                break
            prompt = candidate
            used = selected
            edges.append(e.key)
            items.append(item)
            identity.append(
                (e.key, e.source, e.target, e.type_name, ref["row_id"], ref["text_sha256"])
            )
            break
        if len(items) == RELATION_MAPPING_LIMIT:
            break
    if not items:
        return None
    signature = json.dumps(
        [scope.knowledge_base_id, scope.build_id, scope.source_id, config.digest, identity, prompt]
    )
    return _Batch(prompt, sha256(signature.encode()).hexdigest(), edges, items, types)


def approved_proposals(
    conn: OracleConnectionProtocol,
    scope: GraphSourceScope,
    inputs: "Inputs",
    raw: list[dict[str, object]],
    entities: list[Entity],
    relations: list[Relation],
    refs: dict[tuple[str, int], list[dict[str, object]]],
    review: TypeReview,
) -> dict[int, str]:
    """実行を承認した構築と同じ入力でのみ審査候補を返す。型の承認は別途必要。"""
    row = _fetch_one(
        conn,
        """SELECT usage_json FROM rag_kb_graph_builds
        WHERE knowledge_base_id=:kb AND build_id=:job AND state='REVIEW'
        AND JSON_VALUE(usage_json,'$.accept_relation_mapping')='true'
        AND JSON_VALUE(usage_json,'$.relation_mapping_calls' RETURNING NUMBER)=1
        AND JSON_VALUE(usage_json,'$.relation_mapping_status')='PROPOSED'""",
        {"kb": scope.knowledge_base_id, "job": scope.build_id},
    )
    if not row:
        return {}
    usage = _json_loads(row["usage_json"])
    batch = _batch(scope, inputs, raw, entities, relations, refs, review)
    pairs = usage.get("relation_mapping_pairs")
    expected = usage.get("relation_mapping_digest")
    if not isinstance(pairs, list) or not isinstance(expected, str):
        return {}
    if not batch or batch.digest != expected:
        batch = _batch(
            scope, inputs, raw, entities, relations, refs, review, extract=_legacy_excerpt
        )
        if not batch or batch.digest != expected:
            return {}
    proposals: dict[int, str] = {}
    for pair in pairs:
        if not isinstance(pair, list) or len(pair) != 2 or any(type(n) is not int for n in pair):
            return {}
        item, kind = pair
        if not 1 <= item <= len(batch.items) or kind not in batch.items[item - 1]["allowed"]:
            return {}
        proposals[batch.edges[item - 1]] = batch.types[kind]
    return proposals if len(proposals) == len(pairs) else {}


def suggest(
    conn: OracleConnectionProtocol,
    scope: GraphSourceScope,
    token: str,
    digest: str,
    generation: Mapping[str, Any],
) -> None:
    """専用接続で呼出枠を先に消費し、応答不明でも再試行しない。"""
    from app.clients.graph_publication import _extracted

    inputs = load_graph_inputs(
        conn, knowledge_base_id=scope.knowledge_base_id, build_id=scope.build_id, lease_token=token
    )
    if (
        inputs.tenant_id_hash != scope.tenant_id_hash
        or not inputs.config.map_relations
        or not inputs.config.relation_types
    ):
        raise BuildConflict
    batch = _batch(scope, inputs, *_extracted(conn, scope, inputs))

    def record(expected: int, status: str, pairs: dict[int, int] | None = None) -> None:
        payload: dict[str, object] = {
            "relation_mapping_calls": int(batch is not None),
            "relation_mapping_status": status,
            "relation_mapping_proposed": len(pairs or {}),
        }
        if pairs and batch:
            payload.update(
                relation_mapping_digest=batch.digest, relation_mapping_pairs=list(pairs.items())
            )
        changed = _execute_count(
            conn,
            """UPDATE rag_kb_graph_builds
            SET usage_json=JSON_MERGEPATCH(usage_json,JSON(:payload) RETURNING JSON ERROR ON ERROR)
            WHERE knowledge_base_id=:kb AND build_id=:job AND state='RUNNING'
            AND graph_name=:graph AND lease_token=:token AND lease_until>SYSTIMESTAMP
            AND JSON_VALUE(usage_json,'$.policy_digest')=:digest
            AND JSON_VALUE(usage_json,'$.accept_relation_mapping')='true'
            AND JSON_VALUE(usage_json,'$.relation_mapping_max_calls' RETURNING NUMBER)=1
            AND NVL(JSON_VALUE(usage_json,'$.relation_mapping_calls' RETURNING NUMBER),0)=:expected
            """,
            {
                "kb": scope.knowledge_base_id,
                "job": scope.build_id,
                "graph": scope.source.removesuffix("_S"),
                "token": token,
                "digest": digest,
                "expected": expected,
                "payload": json.dumps(payload),
            },
        )
        if changed != 1:
            raise BuildConflict
        conn.commit()

    if not batch:
        record(0, "NO_CANDIDATES")
        return
    record(0, "FAILED")
    try:
        row = _fetch_one(
            conn,
            """SELECT dbms_vector_chain.utl_to_generate_text(
            :prompt,json(:params)) AS proposal FROM dual""",
            {"prompt": batch.prompt, "params": json.dumps(dict(generation))},
        )
        matches = batch.verify(row and row["proposal"])
    except Exception:
        # 応答本文は保存しない。型を付けず、通常の構築を続ける。
        return
    record(1, "PROPOSED" if matches else "NO_MATCH", matches)
