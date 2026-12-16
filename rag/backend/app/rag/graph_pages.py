"""ページを切り替えるたびに同じ認可範囲で検索し直す。結果や原文は保存しない。"""

import contextlib
import hmac
import json
from dataclasses import asdict
from hashlib import sha256
from itertools import chain

from fastapi import HTTPException

from app.clients.graph_authorized import AuthorizedGraph
from app.rag.graph_search import search_graph
from app.rag.request_context import current_audit_request_context
from app.rag.signed_url import (
    SignedTokenError,
    SignedUrlUnavailableError,
    issue_signed_token,
    signing_key,
    verify_signed_token,
)
from app.schemas.graph_search import GraphPath, GraphSearchRequest, GraphSearchResult, Operation

_VERSION = "g1"
_MAX = 300


def _invalid() -> HTTPException:
    return HTTPException(
        409, "表示できる範囲が変わったか、有効期限が切れました。検索し直してください。"
    )


def _split(result: GraphSearchResult, size: int) -> list[GraphSearchResult]:
    # 経路は途中で切らず、別ページにまたがる端点と根拠は両方に含める。
    pages = []
    nodes: dict[str, None] = {}
    edges: dict[str, None] = {}
    paths: list[GraphPath] = []
    seen_nodes = set()

    def flush() -> None:
        items = [n for n in result.nodes if n.id in nodes]
        links = [e for e in result.edges if e.id in edges]
        evidence = {r for item in (*items, *links) for r in item.evidence_ids}
        pages.append(
            result.model_copy(
                update={
                    "nodes": items,
                    "edges": links,
                    "paths": paths.copy(),
                    "evidence": [e for e in result.evidence if e.id in evidence],
                }
            )
        )
        nodes.clear()
        edges.clear()
        paths.clear()

    def add(ns: list[str], es: list[str]) -> None:
        if (
            len(nodes.keys() | set(ns)) > size
            or len(edges.keys() | set(es)) > size
            or len(paths) >= size
        ):
            flush()
        nodes.update(dict.fromkeys(ns))
        edges.update(dict.fromkeys(es))
        seen_nodes.update(ns)

    # 検索順位を保ち、起点の直後にその経路を置く。全体表示では関係も取りこぼさない。
    for node in result.nodes:
        if node.id not in seen_nodes:
            add([node.id], [])
        for path in result.paths:
            if path.nodes[0] == node.id:
                add(path.nodes, path.edges)
                paths.append(path)
        for edge in result.edges:
            if not result.paths and edge.source == node.id:
                add([edge.source, edge.target], [edge.id])
    if nodes or not pages:
        flush()
    return pages


def page(
    graph: AuthorizedGraph,
    request: GraphSearchRequest,
    operation: Operation,
    keys: list[str],
    *,
    secret: str,
) -> GraphSearchResult:
    context = current_audit_request_context()
    key = None
    if (
        context.user_uuid
        and request.limit >= 2
        and (request.mode == "browse" and operation == "search" or request.limit > request.max_hops)
    ):
        with contextlib.suppress(SignedUrlUnavailableError):
            key = signing_key(
                secret, info=b"rag.graph.page", unavailable_message="Graph の続きを取得できません。"
            )
    if not key:
        if request.cursor:
            raise _invalid()
        return search_graph(graph, request, operation=operation)

    expanded = request.model_copy(update={"limit": _MAX})
    try:
        result = search_graph(graph, expanded, operation=operation, fail_on_timeout=True)
    except TimeoutError as exc:
        # 走査が時間で中断した結果はページ間で再現できない。
        if request.cursor:
            raise HTTPException(503, "検索が時間内に完了しませんでした。") from exc
        return search_graph(graph, request, operation=operation).model_copy(
            update={"truncated": True}
        )
    if (
        not request.cursor
        and max(len(result.nodes), len(result.edges), len(result.paths)) <= request.limit
    ):
        return result
    pages = _split(result, request.limit)
    # 認可済みの投影と選択順をまとめて署名対象にする。トークンに原文や質問を含めない。
    payload = [
        context.tenant_id_hash,
        context.user_uuid,
        operation,
        keys,
        request.model_dump(exclude={"cursor"}),
        graph.partial,
        len(graph.nodes),
        len(graph.edges),
    ]
    signature = hmac.new(key, digestmod=sha256)

    def update(value: object) -> None:
        signature.update(
            json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode()
        )
        signature.update(b"\n")

    update(payload)
    # 全件の原文を一つの JSON に複製せず、認可後の各項目を順に処理する。
    for item in chain(graph.nodes, graph.edges):
        update(asdict(item))
    update(result.model_dump())
    digest = signature.hexdigest()
    number = 0
    if request.cursor:
        try:
            claims = verify_signed_token(key, request.cursor, version=_VERSION)
        except SignedTokenError as exc:
            raise _invalid() from exc
        number = claims.get("page", -1)
        if claims.get("scope") != digest or type(number) is not int or not 0 <= number < len(pages):
            raise _invalid()

    def token(index: int) -> str | None:
        if 0 <= index < len(pages):
            return issue_signed_token(
                key, version=_VERSION, claims={"scope": digest, "page": index}
            )[0]
        return None

    return pages[number].model_copy(
        update={
            "next_cursor": token(number + 1),
            "previous_cursor": token(number - 1),
            "page": number + 1,
        }
    )
