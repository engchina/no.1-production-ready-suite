"""公開中の各 KB を現在読める原文で絞る。順位付けや経路探索にはこの結果だけを渡す。"""

import json
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass, field, replace
from decimal import Decimal
from hashlib import sha256
from itertools import groupby

from rag_parser_core.extraction import is_derived_content

from app.clients.graph_config_store import _settings
from app.clients.oracle import (
    OracleConnectionProtocol,
    _classification_where,
    _document_chunk_view_from_row,
    _fetch_all,
    _fetch_one,
    _indexed_source_id_sql,
    _int_value,
    _json_loads,
    _oracle_access_predicate_sql,
    _oracle_knowledge_base_access_predicate_sql,
    _oracle_search_answer_profile_access_predicates,
    _with_search_answer_profile_scope_bind,
    _with_tenant_bind,
)
from app.clients.oracle_read_stats import read_lobs_as_values, read_rows_per_round_trip
from app.rag.graph_aliases import verified
from app.rag.graph_search import _id
from app.rag.search_answer_profile_config import parse_search_answer_profile_config
from app.schemas.graph_governance import GraphEdit, VerifiedIdentifier
from app.schemas.graph_search import AssessmentDetail, DescriptionRange, SourceLabel

# 1 回に読む根拠の行数の上限。検索と管理の画面で同じ値を使い、図に出た項目を編集できるようにする。
MAX_EVIDENCE_ROWS = 5000


@dataclass(frozen=True)
class Evidence:
    document_id: str
    chunk_set_id: str
    chunk_id: str
    text: str
    element_ids: tuple[str, ...]
    row_id: int
    chunk_pk: int
    document_name: str = ""


@dataclass(frozen=True)
class _Item:
    knowledge_base_id: str
    knowledge_base_name: str
    build_id: str
    item_id: int
    type_id: str | None
    type_name: str | None
    evidence: tuple[Evidence, ...]
    description_range: DescriptionRange | None = field(default=None, kw_only=True, repr=False)


@dataclass(frozen=True)
class AuthorizedNode(_Item):
    title: str
    color_role: str
    aliases: tuple[str, ...] = ()
    merge_into: str | None = None
    identifier: VerifiedIdentifier | None = None
    tenant_id_hash: str | None = None
    normalize_mention: bool = False
    revision: int = field(default=0, kw_only=True)
    document_aliases: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True)
class AuthorizedEdge(_Item):
    source_id: int
    target_id: int
    requires_proof: bool = field(default=False, kw_only=True)
    manual: bool = False
    directed: bool = True
    mapping: bool = False
    assessment: AssessmentDetail | None = field(default=None, kw_only=True, repr=False)


@dataclass(frozen=True)
class AuthorizedGraph:
    nodes: tuple[AuthorizedNode, ...]
    edges: tuple[AuthorizedEdge, ...]
    partial: bool
    # 出典の表示は画面専用。各項目の署名に使う Evidence は変更しない。
    labels: dict[tuple[str, str, str, str, str], SourceLabel | None] = field(
        default_factory=dict, kw_only=True, repr=False
    )


def _label(row: Mapping[str, object]) -> SourceLabel | None:
    if row.get("direct_member") != 1:
        return None
    raw = row.get("document_name")
    name = raw.strip() if isinstance(raw, str) else ""
    if "/" in name or "\\" in name or not name.isprintable():
        name = ""
    position = row.get("chunk_index")
    index = None
    if (
        isinstance(position, (int, Decimal))
        and not isinstance(position, bool)
        and 0 <= position < 2**53
        and int(position) == position
    ):
        index = int(position)
    if not name and index is None:
        return None
    return SourceLabel(file_name=name or None, chunk_index=index)


def _description(item: _Item, edit: GraphEdit) -> DescriptionRange | None:
    # 自由記述の訂正には出典の指定がない。完全一致する原文の範囲だけを返す。
    if not edit.description or not edit.description.strip():
        return None
    for ref in item.evidence:
        start = ref.text.find(edit.description)
        if start >= 0:
            return DescriptionRange(
                source_id=_id(item, "s", ref.document_id, ref.chunk_set_id, ref.chunk_id),
                start=start,
                end=start + len(edit.description),
            )
    return None


def get_profile_scope(
    connection: OracleConnectionProtocol, profile_id: str, *, for_answer: bool = False
) -> dict[str, str]:
    access = " AND ".join(_oracle_search_answer_profile_access_predicates(alias="p"))
    profile = _fetch_one(
        connection,
        f"""SELECT p.profile_config,p.tenant_id_hash
        FROM rag_search_answer_profiles p WHERE p.search_answer_profile_id=:profile_id
        AND p.status='ACTIVE' AND {access}""",
        _with_search_answer_profile_scope_bind(_with_tenant_bind({"profile_id": profile_id})),
    )
    if profile is None:
        raise KeyError
    config = parse_search_answer_profile_config(_json_loads(profile["profile_config"]))
    if for_answer and config.query.graph_search_enabled is not True:
        return {}
    ids = config.normalized_knowledge_base_ids()
    if not ids:
        return {}
    rows = _fetch_all(
        connection,
        f"""SELECT k.knowledge_base_id,k.name FROM rag_knowledge_bases k
        JOIN JSON_TABLE(:ids,'$[*]' COLUMNS (kb VARCHAR2(256) PATH '$')) x
            ON k.knowledge_base_id=x.kb
        WHERE k.status='ACTIVE' AND DECODE(k.tenant_id_hash,:tenant,1,0)=1
        AND {_oracle_knowledge_base_access_predicate_sql(alias="k")}""",
        _with_tenant_bind({"ids": json.dumps(ids), "tenant": profile["tenant_id_hash"]}),
    )
    names = {str(r["knowledge_base_id"]): str(r["name"]) for r in rows}
    return {key: names[key] for key in ids if key in names}


def _head(connection: OracleConnectionProtocol, kb: str) -> dict[str, object] | None:
    return _fetch_one(
        connection,
        f"""SELECT k.name,k.tenant_id_hash,h.build_id,h.generation,
        (SELECT COUNT(*) FROM rag_kb_graph_edits changes
         WHERE changes.knowledge_base_id=h.knowledge_base_id AND changes.build_id=h.build_id
           AND changes.state='PUBLISHED') AS edit_count,
        c.revision,c.config_json,c.config_digest,latest.revision AS latest_revision,
        latest.config_json AS latest_json,latest.config_digest AS latest_digest
        FROM rag_knowledge_bases k
        JOIN rag_kb_graph_heads h ON h.knowledge_base_id=k.knowledge_base_id
        JOIN rag_kb_graph_builds b ON b.knowledge_base_id=h.knowledge_base_id
            AND b.build_id=h.build_id AND b.state='PUBLISHED'
        JOIN rag_kb_graph_configs c ON c.knowledge_base_id=b.knowledge_base_id
            AND c.revision=b.config_revision
        CROSS APPLY (SELECT revision,config_json,config_digest FROM rag_kb_graph_configs
            WHERE knowledge_base_id=k.knowledge_base_id
            ORDER BY revision DESC FETCH FIRST 1 ROW ONLY) latest
        WHERE k.knowledge_base_id=:kb AND k.status='ACTIVE'
        AND {_oracle_knowledge_base_access_predicate_sql(alias="k")}""",
        _with_tenant_bind({"kb": kb}),
    )


# 原文と要素位置の CLOB を行ごとに取得する往復を避ける。
@read_lobs_as_values()
@read_rows_per_round_trip(1000)
def _rows(
    connection: OracleConnectionProtocol,
    kb: str,
    build: str,
    filters: Mapping[str, str],
    *,
    edge: bool,
    remaining: int,
    node_ids: Sequence[int] = (),
    review: bool = False,
    only_ids: set[int] | None = None,
    after: tuple[int, int] | None = None,
) -> list[dict[str, object]]:
    if only_ids is not None and not only_ids:
        return []
    # 権限を持つ所属文書から正本を求める。複製が複数あっても原文の行を増やさない。
    clauses, binds = _classification_where(filters)
    # 選択外の正本を readable から外す。出典の分母は変えず、混在する項目全体を除く。
    for key, op in (("include_document_ids", "EXISTS"), ("exclude_document_ids", "NOT EXISTS")):
        if key in filters:
            clauses.append(
                f"{op} (SELECT 1 FROM JSON_TABLE(:{key}, '$[*]' "
                "COLUMNS (doc_id VARCHAR2(256) PATH '$')) files WHERE files.doc_id=d.document_id)"
            )
            binds[key] = filters[key]
    # 続きの条件は全出典の可視性を確認した後にだけ適用する。
    resume = ""
    if after:
        resume = "AND (item_id>:last_id OR (item_id=:last_id AND seq>:last_seq))"
        binds["last_id"], binds["last_seq"] = after
    kind = "edge" if edge else "node"
    endpoints = joins = ""
    if edge:
        if not node_ids:
            return []
        # 原文を読める関係でも、片方の端点を読めなければ他の KB の読取枠を消費させない。
        # ID の個数に依存しない単一のバインドで渡す。
        binds["visible_nodes_json"] = json.dumps(node_ids, separators=(",", ":"))
        endpoints = """visible_nodes AS (
            SELECT id FROM JSON_TABLE(:visible_nodes_json,'$[*]' COLUMNS (id NUMBER PATH '$'))
        ),"""
        joins = """JOIN visible_nodes src ON src.id=g.source_id
                   JOIN visible_nodes tgt ON tgt.id=g.target_id"""
    restrict = ""
    if only_ids is not None:
        binds["review_ids"] = json.dumps(sorted(only_ids))
        restrict = (
            f"AND g.{kind}_id IN (SELECT id FROM "
            "JSON_TABLE(:review_ids,'$[*]' COLUMNS (id NUMBER PATH '$')))"
        )
    # 下書きの根拠は管理用の読み取りだけに渡す。旧版の通常検索にも現れない形で保管する。
    document = f"g.{kind}_json"
    if edge and review:
        document = (
            "CASE WHEN JSON_EXISTS(g.edge_json,'$.pending_access') THEN "
            "JSON_QUERY(g.edge_json,'$.pending_access' RETURNING JSON) "
            "WHEN JSON_EXISTS(g.edge_json,'$.review') THEN "
            "JSON_QUERY(g.edge_json,'$.review' RETURNING JSON) ELSE g.edge_json END"
        )
    if edge:
        # 厳格な型で除外された関係の根拠は、承認済みの型がある間だけ検索へ渡す。
        approved = (
            ""
            if review
            else (
                "AND JSON_VALUE(correction.edit_json,'$.type_id') IS NOT NULL "
                "AND JSON_VALUE(correction.edit_json,'$.hidden')='false' "
            )
        )
        document = (
            "CASE WHEN JSON_VALUE(g.edge_json,'$.origin')='mapping' "
            "AND JSON_EXISTS(g.edge_json,'$.suggestion') "
            + approved
            + "THEN JSON_QUERY(g.edge_json,'$.suggestion' RETURNING JSON) ELSE "
            + document
            + " END"
        )
    extra = (
        "g.source_id,g.target_id,JSON_VALUE(g.edge_json,'$.origin') AS edge_origin,"
        "CASE WHEN JSON_EXISTS(g.edge_json,'$.pending_access') THEN 1 ELSE 0 END AS pending_access"
        if edge
        else "JSON_VALUE(g.node_json,'$.title' RETURNING VARCHAR2(4000)) AS title"
    )
    return _fetch_all(
        connection,
        f"""
        WITH {endpoints} members AS (
            SELECT source_id,
                CASE WHEN COUNT(*)=1 AND MIN(document_id)=source_id THEN 1 ELSE 0 END
                    AS direct_member
            FROM (
                SELECT member_doc.document_id,
                    {_indexed_source_id_sql("member_doc")} AS source_id
                FROM rag_knowledge_bases k
                JOIN rag_document_knowledge_bases m ON m.knowledge_base_id=k.knowledge_base_id
                    AND DECODE(m.tenant_id_hash,k.tenant_id_hash,1,0)=1
                JOIN rag_documents member_doc ON member_doc.document_id=m.document_id
                    AND DECODE(member_doc.tenant_id_hash,k.tenant_id_hash,1,0)=1
                    AND member_doc.superseded_by_document_id IS NULL
                    AND {_oracle_access_predicate_sql(alias="member_doc")}
                WHERE k.knowledge_base_id=:kb
            )
            GROUP BY source_id
        ), readable AS (
            SELECT c.document_id,c.chunk_set_id,c.chunk_id,c.chunk_text,
                c.chunk_index,c.metadata_json,d.file_name AS document_name,member_info.direct_member
            FROM members member_info
            JOIN rag_knowledge_bases k ON k.knowledge_base_id=:kb
            JOIN rag_documents d ON d.document_id=member_info.source_id
                AND DECODE(d.tenant_id_hash,k.tenant_id_hash,1,0)=1
            JOIN rag_chunk_sets s ON s.document_id=d.document_id
                AND DECODE(s.tenant_id_hash,k.tenant_id_hash,1,0)=1
                AND s.status='INDEXED' AND s.is_active=1
            JOIN rag_chunks c ON c.document_id=s.document_id AND c.chunk_set_id=s.chunk_set_id
                AND DECODE(c.tenant_id_hash,k.tenant_id_hash,1,0)=1
            WHERE k.knowledge_base_id=:kb AND k.status='ACTIVE'
                AND {_oracle_knowledge_base_access_predicate_sql(alias="k")}
                AND d.status='INDEXED' AND d.superseded_by_document_id IS NULL
                AND {_oracle_access_predicate_sql(alias="d")} AND {" AND ".join(clauses)}
                AND EXISTS (SELECT 1 FROM rag_document_recipes r
                    WHERE r.document_id=d.document_id AND r.recipe_id=s.recipe_id)
        ), checked AS (
        SELECT g.{kind}_id AS item_id,{extra},e.seq,
            COUNT(*) OVER (PARTITION BY g.{kind}_id) AS ref_count,
            COUNT(r.chunk_id) OVER (PARTITION BY g.{kind}_id) AS visible_count,
            JSON_VALUE(g.{kind}_json,'$.type_id') AS type_id,
            JSON_VALUE(g.{kind}_json,'$.type_name') AS type_name,
            e.row_id,e.chunk_pk,e.element_ids,e.text_sha256,correction.edit_json,
            correction.revision AS edit_revision,r.*
        FROM rag_kb_graph_{kind}s g
        {joins}
        OUTER APPLY (SELECT edit_json,revision FROM rag_kb_graph_edits v
            WHERE v.knowledge_base_id=g.knowledge_base_id AND v.build_id=g.build_id
            AND v.item_kind='{"e" if edge else "n"}' AND v.item_id=g.{kind}_id
            AND v.state='PUBLISHED' ORDER BY v.revision DESC FETCH FIRST 1 ROW ONLY) correction
        CROSS APPLY JSON_TABLE({document},'$.evidence[*]' COLUMNS (
            seq FOR ORDINALITY, row_id NUMBER PATH '$.row_id',chunk_pk NUMBER PATH '$.chunk_pk',
            doc VARCHAR2(256) PATH '$.document_id', ver VARCHAR2(256) PATH '$.chunk_set_id',
            cid VARCHAR2(256) PATH '$.chunk_id', element_ids CLOB FORMAT JSON PATH '$.element_ids',
            text_sha256 VARCHAR2(64) PATH '$.text_sha256')) e
        LEFT JOIN readable r ON r.document_id=e.doc AND r.chunk_set_id=e.ver AND r.chunk_id=e.cid
        WHERE g.knowledge_base_id=:kb AND g.build_id=:job {restrict}
        )
        SELECT * FROM checked WHERE visible_count=ref_count {resume}
        ORDER BY item_id,seq FETCH FIRST :row_limit ROWS ONLY""",
        _with_tenant_bind({"kb": kb, "job": build, "row_limit": remaining, **binds}),
    )


def _evidence(row: dict[str, object]) -> Evidence | None:
    if not row["document_id"] or not row["chunk_text"]:
        return None
    chunk = _document_chunk_view_from_row(row)
    version = str(row["chunk_set_id"])
    row_id, pk = _int_value(row["row_id"]), _int_value(row["chunk_pk"])
    if (
        row_id <= 0
        or pk <= 0
        or is_derived_content(chunk.content_kind, chunk.metadata)
        or chunk.metadata.get("chunk_set_id", version) != version
        or sha256(chunk.text.encode()).hexdigest() != row["text_sha256"]
        or json.loads(str(row["element_ids"])) != list(chunk.element_ids)
    ):
        return None
    return Evidence(
        chunk.document_id,
        version,
        chunk.chunk_id,
        chunk.text,
        tuple(chunk.element_ids),
        row_id,
        pk,
        str(row.get("document_name") or ""),
    )


@dataclass
class _Budget:
    remaining: int


def _read(
    connection: OracleConnectionProtocol,
    kb: str,
    filters: Mapping[str, str],
    budget: _Budget,
    *,
    original: bool = False,
    previous_build: str | None = None,
    only: tuple[set[int], set[int] | None] | None = None,
) -> AuthorizedGraph:
    # 管理系の単一 KB 読み取りは追加配分をせず、一度で完結する。
    stream = _projection(
        connection, kb, filters, budget, original=original, previous_build=previous_build, only=only
    )
    return next(graph for graph in stream if graph is not None)


def _projection(
    connection: OracleConnectionProtocol,
    kb: str,
    filters: Mapping[str, str],
    budget: _Budget,
    *,
    original: bool = False,
    previous_build: str | None = None,
    only: tuple[set[int], set[int] | None] | None = None,
) -> Iterator[AuthorizedGraph | None]:
    head = _head(connection, kb)
    if not head:
        yield AuthorizedGraph((), (), True)
        return
    settings = _settings(head)
    roles = settings.display.for_types(settings.config)
    # 再構築前でも、残っている型の表示だけは最新版に合わせる。
    if head["latest_revision"] != settings.revision:
        latest = _settings(
            {
                "revision": head["latest_revision"],
                "config_json": head["latest_json"],
                "config_digest": head["latest_digest"],
            }
        )
        roles.update(latest.display.for_types(latest.config))
    directions = {r.id: r.directed for r in settings.config.relation_types}
    type_names = {
        t.id: t.name for t in (*settings.config.entity_types, *settings.config.relation_types)
    }
    if previous_build and not original:
        raise ValueError
    build = previous_build or str(head["build_id"])
    labels: dict[tuple[str, str, str, str, str], SourceLabel | None] = {}
    nodes: dict[int, AuthorizedNode] = {}
    edges = []
    for edge in (False, True):
        if budget.remaining <= 0:
            break
        rows: list[dict[str, object]] = []
        after = None
        while budget.remaining > 0:
            batch = _rows(
                connection,
                kb,
                build,
                filters,
                edge=edge,
                remaining=budget.remaining,
                node_ids=tuple(nodes),
                review=original,
                after=after,
                **({"only_ids": only[int(edge)]} if only is not None else {}),
            )
            rows.extend(batch)
            budget.remaining -= len(batch)
            if budget.remaining:
                break
            # 別の KB が使わなかった分だけ次の出典から再開する。版と出典の照合は分割しない。
            yield None
            if budget.remaining:
                after = (_int_value(batch[-1]["item_id"]), _int_value(batch[-1]["seq"]))
        for key, group in groupby(rows, lambda r: _int_value(r["item_id"])):
            items = list(group)
            row = items[0]
            # FETCH が複数の出典の途中で切れた場合は、その項目全体を使わない。
            if len(items) != _int_value(row["ref_count"]):
                continue
            refs = tuple(ref for r in items if (ref := _evidence(r)) is not None)
            # 集約した名前や型には非公開の出典が混在し得る。一部しか読めない場合は隠す。
            if not refs or len(refs) != len(items):
                continue
            type_id = str(row["type_id"]) if row["type_id"] else None
            type_name = str(row["type_name"]) if row["type_name"] else None
            edit = GraphEdit()
            if not original and row.get("edit_json") is not None:
                edit = GraphEdit.model_validate(_json_loads(row["edit_json"]))
                if edit.hidden:
                    continue
                if edit.type_id:
                    type_id = edit.type_id
                    type_name = type_names[type_id]
            for ref, source in zip(refs, items, strict=True):
                identity = (kb, build, ref.document_id, ref.chunk_set_id, ref.chunk_id)
                label = _label(source)
                if labels.setdefault(identity, label) != label:
                    labels[identity] = None
            name = str(head["name"])
            if not edge and row["title"]:
                nodes[key] = AuthorizedNode(
                    kb,
                    name,
                    build,
                    key,
                    type_id,
                    type_name,
                    refs,
                    edit.name or str(row["title"]),
                    roles.get(type_id or "", "primary"),
                    (),
                    edit.merge_into,
                    edit.identifier,
                    str(head["tenant_id_hash"]) if head.get("tenant_id_hash") else None,
                    # 空の訂正も管理者による分離になり得る。下書きと表示設定は判定に使わない。
                    normalize_mention=(
                        not original
                        and settings.config.normalize_entities
                        and row.get("edit_json") is None
                    ),
                )
                if row.get("edit_revision") and not original:
                    nodes[key] = replace(nodes[key], revision=_int_value(row["edit_revision"]))
                if edit.description:
                    nodes[key] = replace(
                        nodes[key], description_range=_description(nodes[key], edit)
                    )
                if edit.alias_proofs:
                    node = nodes[key]
                    try:
                        docs = verified(node, edit)
                    except ValueError:
                        continue
                    nodes[key] = replace(
                        node,
                        aliases=tuple(p.value for p in edit.alias_proofs if p.scope == "kb"),
                        document_aliases=tuple(
                            (docs[p.value], p.value)
                            for p in edit.alias_proofs
                            if p.scope == "document"
                        ),
                    )
            elif edge:
                src, tgt = _int_value(row["source_id"]), _int_value(row["target_id"])
                pending = bool(row.get("pending_access"))
                if pending and (not original or row.get("edge_origin") != "manual"):
                    continue
                if src in nodes and tgt in nodes:
                    edges.append(
                        AuthorizedEdge(
                            kb,
                            name,
                            build,
                            key,
                            type_id,
                            type_name,
                            () if pending else refs,
                            src,
                            tgt,
                            row.get("edge_origin") == "manual",
                            directed=directions.get(type_id, True) if type_id else True,
                            requires_proof=pending,
                            mapping=row.get("edge_origin") == "mapping",
                        )
                    )
                    if edit.description:
                        edges[-1] = replace(
                            edges[-1], description_range=_description(edges[-1], edit)
                        )
                    if edit.assessment:
                        from app.clients.graph_assessment import checked

                        edges[-1] = replace(edges[-1], assessment=checked(edges[-1], nodes, edit))
    current = _head(connection, kb)
    if (
        not current
        or current["generation"] != head["generation"]
        or current["build_id"] != head["build_id"]
        or current.get("edit_count") != head.get("edit_count")
    ):
        yield AuthorizedGraph((), (), True)
        return
    yield AuthorizedGraph(tuple(nodes.values()), tuple(edges), False, labels=labels)


def load_authorized_graph(
    connection: OracleConnectionProtocol,
    *,
    knowledge_base_ids: Sequence[str],
    filters: Mapping[str, str] | None = None,
    max_evidence_rows: int = MAX_EVIDENCE_ROWS,
    only: Mapping[str, set[int]] | None = None,
) -> AuthorizedGraph:
    """呼び出し側がプロファイルと要求の積集合を渡す。空なら検索範囲を拡げない。

    `only` は KB ごとのノードの番号。渡すと、大きい Graph でもそのノードと間の関係だけを読む。
    """
    # 順序が異なる画面・回答・MCP で読取範囲を揃える。余りも同じ順に配る。
    keys = sorted(set(knowledge_base_ids))
    budgets = {kb: _Budget(0) for kb in keys}
    streams = {
        kb: _projection(
            connection,
            kb,
            filters or {},
            budgets[kb],
            only=None if only is None else (only.get(kb, set()), None),
        )
        for kb in keys
    }
    graphs: dict[str, AuthorizedGraph] = {}
    remaining = max_evidence_rows
    active = keys
    paused: set[str] = set()
    while active:
        share, extra = divmod(max(0, remaining), len(active))
        # 枠より KB が多い場合は、未読の KB を追加配分より優先する。
        pending: list[str] = []
        waiting: list[str] = []
        for index, kb in enumerate(active):
            budget = budgets[kb]
            budget.remaining = share + int(index < extra)
            if not budget.remaining:
                if extra:
                    waiting.append(kb)
                    continue
                if kb not in paused:
                    graphs[kb] = AuthorizedGraph((), (), True)
                    continue
            remaining -= budget.remaining
            try:
                graph = next(streams[kb])
            except (ValueError, RuntimeError):
                # 壊れた設定や出典を含む KB だけを外す。権限条件を外して再試行しない。
                graph = AuthorizedGraph((), (), True)
            remaining += budget.remaining
            if graph is None:
                paused.add(kb)
                pending.append(kb)
            else:
                graphs[kb] = graph
        active = waiting + pending
    return AuthorizedGraph(
        tuple(node for kb in keys for node in graphs[kb].nodes),
        tuple(edge for kb in keys for edge in graphs[kb].edges),
        remaining <= 0 or any(graph.partial for graph in graphs.values()),
        labels={key: label for graph in graphs.values() for key, label in graph.labels.items()},
    )
