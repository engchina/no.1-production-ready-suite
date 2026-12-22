"""Select AI の候補から一種類の経路計画だけを取り出す。生成文は実行しない。"""

import json
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Annotated, Literal, Self

from pr_backend_core.oracle_errors import oracle_error_codes
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.clients.oracle import OracleConnectionProtocol, _fetch_one
from app.config import get_settings
from app.rag.graph_search import AuthorizedGraph, Item, _id, search_graph
from app.rag.graph_snapshot import snapshot_digest
from app.rag.request_context import current_audit_request_context
from app.rag.signed_url import (
    SignedTokenError,
    SignedUrlUnavailableError,
    issue_signed_token,
    signing_key,
    verify_signed_token,
)
from app.schemas.graph_search import GraphSearchRequest, GraphSearchResult

_Identifier = Annotated[str, StringConstraints(pattern=r"^[A-Z][A-Z0-9_]{0,127}$")]
Reason = Literal[
    "timeout",
    "disabled",
    "scope",
    "unavailable",
    "budget",
    "generation",
    "plan",
    "start",
    "start_invalid",
    "start_mismatch",
]


class SourceBinding(BaseModel):
    """管理者がグラフの定義とは別に確認した表・ビューと列の組。"""

    model_config = ConfigDict(frozen=True, extra="forbid", strict=True)
    vertex_object: _Identifier
    edge_object: _Identifier
    vertex_key: _Identifier
    source_column: _Identifier
    destination_column: _Identifier

    @model_validator(mode="after")
    def distinct_ends(self) -> Self:
        if self.source_column == self.destination_column:
            raise ValueError("始点と終点には別の列を指定してください。")
        return self


class TypeProjection(BaseModel):
    """管理者が一つの物理ラベルに対応付けた業務型。未分類は明示した場合だけ受け付ける。"""

    model_config = ConfigDict(frozen=True, extra="forbid", strict=True)
    node_type_ids: tuple[str, ...] | Literal["unclassified"]
    edge_type_ids: tuple[str, ...] | Literal["unclassified"]

    @field_validator("node_type_ids", "edge_type_ids", mode="before")
    @classmethod
    def validate_ids(cls, value: object) -> object:
        if not isinstance(value, (list, tuple)):
            return value
        if not value or any(not isinstance(x, str) or not x or x.strip() != x for x in value):
            raise ValueError("対応する型の識別子を指定してください。")
        if len(set(value)) != len(value):
            raise ValueError("型の識別子が重複しています。")
        return tuple(value)

    @model_validator(mode="after")
    def single_edge_type(self) -> Self:
        if self.edge_type_ids != "unclassified" and len(self.edge_type_ids) != 1:
            raise ValueError("関係の型は一種類に限定してください。")
        return self

    @staticmethod
    def matches(expected: tuple[str, ...] | Literal["unclassified"], items: Sequence[Item]) -> bool:
        if expected == "unclassified":
            # 型 ID がなくても、抽出時の型名だけを持つ未対応の項目がある。
            return all(item.type_id is None and item.type_name is None for item in items)
        return {item.type_id for item in items} == set(expected)


class GraphPlanPolicy(BaseModel):
    """Select AI の出力形式と DB の辞書で照合する設定。"""

    model_config = ConfigDict(frozen=True, extra="forbid", strict=True)
    enabled: bool = False
    profile: _Identifier
    owner: _Identifier
    graph: _Identifier
    vertex_label: _Identifier
    edge_label: _Identifier
    id_column: _Identifier
    max_hops: int = Field(default=2, ge=1, le=2)
    binding: SourceBinding | None = Field(default=None, exclude_if=lambda value: value is None)

    @classmethod
    def from_json(cls, raw: str) -> Self:
        # 同じキーの後勝ちで管理者の指定を消さない。照合の省略はキー自体がない場合だけ。
        def unique(pairs: list[tuple[str, object]]) -> dict[str, object]:
            values = dict(pairs)
            if len(pairs) != len(values) or ("binding" in values and values["binding"] is None):
                raise ValueError("設定の重複または空の対応指定があります。")
            return values

        return cls.model_validate(json.loads(raw, object_pairs_hook=unique))


class SelectAIPolicy(GraphPlanPolicy):
    """管理側で対応を確認した一つの公開版とプロパティグラフの設定。"""

    knowledge_base_id: str = Field(min_length=1)
    build_id: str = Field(min_length=1)
    node_type_id: str | None = Field(
        default=None, min_length=1, exclude_if=lambda value: value is None
    )
    edge_type_id: str | None = Field(
        default=None, min_length=1, exclude_if=lambda value: value is None
    )
    projection: TypeProjection | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def validate_types(self) -> Self:
        if self.projection is None:
            if (
                not self.node_type_id
                or not self.edge_type_id
                or "projection" in self.model_fields_set
            ):
                raise ValueError("頂点と関係の型を指定してください。")
        elif self.binding is None or {"node_type_id", "edge_type_id"} & self.model_fields_set:
            raise ValueError("型の対応には元の表と列を指定し、従来の型指定を外してください。")
        return self


def parse_policy(raw: str) -> SelectAIPolicy:
    return SelectAIPolicy.from_json(raw)


class TraversalPlan(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid", strict=True)
    root: int = Field(gt=0, lt=10**18)
    hops: int = Field(ge=1, le=2)
    direction: Literal["out", "in"]


@dataclass(frozen=True)
class SelectAIResult:
    result: GraphSearchResult
    fallback_reason: Reason | None
    model_calls: int


def parse_plan(sql: str, policy: GraphPlanPolicy) -> TraversalPlan | None:
    """単一の GRAPH_TABLE、整数起点、ラベル付き片方向、起点を含む有界探索に限定する。"""
    if len(sql) > 8192 or not sql.isascii():
        return None
    alias = r"[a-zA-Z][a-zA-Z0-9_]{0,127}"
    graph = f'"{policy.owner}"\\."{policy.graph}"'
    vertex = f'"{policy.vertex_label}"'
    edge = f'"{policy.edge_label}"'
    column = f'"{policy.id_column}"'
    pattern = (
        rf"SELECT DISTINCT (?P<projection>{alias}) FROM GRAPH_TABLE *\( *{graph} "
        rf"MATCH *\( *(?P<src>{alias}) IS {vertex} *\) *"
        rf"(?P<left><-|-) *"
        rf"\[ *(?P<edge>{alias}) IS {edge} *\] *(?P<right>->|-) *"
        rf"\{{ *0 *, *(?P<hops>[12]) *\}} *\( *(?P<dst>{alias}) IS {vertex} *\) "
        rf"WHERE (?P=src)\.{column} *= *(?P<root>[1-9][0-9]{{0,17}}) "
        rf"COLUMNS *\( *(?P=dst)\.{column} AS (?P=projection) *\) *\)"
    )
    match = re.fullmatch(pattern, " ".join(sql.split()), re.ASCII)
    if not match or len({match[k].upper() for k in ("src", "edge", "dst")}) != 3:
        return None
    arrows = match["left"], match["right"]
    if arrows not in {("-", "->"), ("<-", "-")} or int(match["hops"]) > policy.max_hops:
        return None
    return TraversalPlan(
        root=int(match["root"]),
        hops=int(match["hops"]),
        direction="out" if arrows[0] == "-" else "in",
    )


def _ready(connection: OracleConnectionProtocol, policy: GraphPlanPolicy) -> bool:
    binding = policy.binding
    # 利用者が指定したオブジェクトや、別の表が混ざるプロファイルは使わない。
    # 辞書ビューの結合を一度に展開すると、ハードパースだけで照合の上限を超え得る。
    # OFFSET 0 ROWS で対象を絞る副問合せの境界を残し、行数は制限しない。
    row = _fetch_one(
        connection,
        """WITH elements AS (
          SELECT e.element_name, e.element_kind, e.object_owner, e.object_name, l.label_name
          FROM user_pg_elements e
          LEFT JOIN user_pg_element_labels l
            ON l.graph_name=e.graph_name AND l.element_name=e.element_name
          WHERE e.graph_name=:graph_name
        ), vertex_key AS (
          SELECT v.element_name, k.column_name
          FROM elements v
          JOIN (SELECT element_name, column_name FROM user_pg_keys
                WHERE graph_name=:graph_name OFFSET 0 ROWS) k
            ON k.element_name=v.element_name
          JOIN (SELECT element_name, column_name FROM user_pg_prop_definitions
                WHERE graph_name=:graph_name AND property_name=:id_column OFFSET 0 ROWS) d
            ON d.element_name=k.element_name AND d.column_name=k.column_name
          JOIN (SELECT label_name FROM user_pg_label_properties
                WHERE graph_name=:graph_name AND property_name=:id_column
                  AND data_type='NUMBER' OFFSET 0 ROWS) lp ON lp.label_name=v.label_name
          WHERE v.element_kind='VERTEX' AND v.label_name=:vertex_label AND v.object_owner=USER
            AND (:vertex_object IS NULL OR
                 (v.object_name=:vertex_object AND k.column_name=:vertex_key))
            AND (SELECT COUNT(*) FROM user_pg_keys x
                 WHERE x.graph_name=:graph_name AND x.element_name=k.element_name)=1
        )
        SELECT a.attribute_value AS objects
        FROM (SELECT profile_id FROM user_cloud_ai_profiles
              WHERE profile_name=:profile_name AND status='ENABLED' OFFSET 0 ROWS) p
        JOIN user_cloud_ai_profile_attributes a ON a.profile_id=p.profile_id
        WHERE USER=:owner_name AND SYS_CONTEXT('USERENV','CURRENT_SCHEMA')=USER
        AND a.attribute_name='object_list'
        AND EXISTS (SELECT 1 FROM user_property_graphs g WHERE g.graph_name=:graph_name)
        AND EXISTS (SELECT 1 FROM user_objects o WHERE o.object_name=:graph_name
          AND o.object_type='PROPERTY GRAPH' AND o.status='VALID')
        AND (SELECT COUNT(*) FROM elements)=2
        AND EXISTS (
            SELECT 1 FROM elements e
            JOIN (SELECT edge_tab_name, vertex_tab_name, vertex_col_name, edge_end, edge_col_name
                  FROM user_pg_edge_relationships
                  WHERE graph_name=:graph_name OFFSET 0 ROWS) r ON r.edge_tab_name=e.element_name
            JOIN vertex_key v ON v.element_name=r.vertex_tab_name
                AND v.column_name=r.vertex_col_name
            WHERE e.element_kind='EDGE' AND e.label_name=:edge_label AND e.object_owner=USER
              AND (:edge_object IS NULL OR e.object_name=:edge_object)
            GROUP BY e.element_name
            HAVING COUNT(DISTINCT CASE WHEN r.edge_end IN ('SOURCE','DESTINATION')
                                       THEN r.edge_end END)=2
              AND (:edge_object IS NULL OR (
                COUNT(*)=2
                AND COUNT(CASE WHEN r.edge_end='SOURCE' AND r.edge_col_name=:source_column
                               THEN 1 END)=1
                AND COUNT(CASE WHEN r.edge_end='DESTINATION' AND r.edge_col_name=:destination_column
                               THEN 1 END)=1
              ))
        )
        AND NOT EXISTS (SELECT 1 FROM user_cloud_ai_profile_attributes x
            WHERE x.profile_id=p.profile_id AND x.attribute_name NOT IN
            ('provider','credential_name','region','model','object_list'))""",
        {
            "profile_name": policy.profile,
            "graph_name": policy.graph,
            "owner_name": policy.owner,
            "vertex_label": policy.vertex_label,
            "edge_label": policy.edge_label,
            "id_column": policy.id_column,
            "vertex_object": binding.vertex_object if binding else None,
            "edge_object": binding.edge_object if binding else None,
            "vertex_key": binding.vertex_key if binding else None,
            "source_column": binding.source_column if binding else None,
            "destination_column": binding.destination_column if binding else None,
        },
    )
    return bool(
        row and json.loads(str(row["objects"])) == [{"owner": policy.owner, "name": policy.graph}]
    )


def _generate(connection: OracleConnectionProtocol, profile: str, question: str) -> str:
    row = _fetch_one(
        connection,
        """SELECT DBMS_CLOUD_AI.GENERATE(
        prompt=>:question,profile_name=>:profile_name,action=>'showsql') AS candidate FROM dual""",
        {"question": question, "profile_name": profile},
    )
    return str(row["candidate"]) if row else ""


def timed_out(error: Exception) -> bool:
    return isinstance(error, TimeoutError) or bool(
        {"DPY-4024", "DPI-1067"}.intersection(oracle_error_codes(error))
    )


def compatible(graph: AuthorizedGraph, policy: SelectAIPolicy) -> bool:
    """画面の候補と生成直前の判定は、同じ認可済みの版と型だけを見る。"""
    if (
        graph.partial
        or not graph.nodes
        or not graph.edges
        or any(
            item.knowledge_base_id != policy.knowledge_base_id or item.build_id != policy.build_id
            for item in (*graph.nodes, *graph.edges)
        )
    ):
        return False
    projection = policy.projection
    if projection is None:
        return all(n.type_id == policy.node_type_id for n in graph.nodes) and all(
            e.type_id == policy.edge_type_id for e in graph.edges
        )
    # 未分類と分類済みの混在、設定外の型、許可範囲の縮小で型が欠けた場合は生成しない。
    return (
        all(getattr(e, "directed", None) is True for e in graph.edges)
        and projection.matches(projection.node_type_ids, graph.nodes)
        and projection.matches(projection.edge_type_ids, graph.edges)
    )


def _start_key() -> bytes:
    return signing_key(
        get_settings().app_service_token_secret,
        info=b"rag.graph.start",
        unavailable_message="起点を再指定できません。",
    )


def start_current(request: GraphSearchRequest) -> bool:
    """辞書照合や利用枠のロックを待つ間に切れた確認で生成しない。"""
    if request.select_ai_start_id is None:
        return request.select_ai_start_token is None
    try:
        verify_signed_token(_start_key(), request.select_ai_start_token or "", version="gs1")
        return True
    except (SignedTokenError, SignedUrlUnavailableError):
        return False


def _start_confirmation(
    graph: AuthorizedGraph,
    request: GraphSearchRequest,
    policy: SelectAIPolicy,
    roots: GraphSearchResult,
) -> str | None:
    """初回の実体と原文、質問、閲覧者、配備設定が変われば再指定を受け付けない。"""
    context = current_audit_request_context()
    if (
        not context.user_uuid
        or request.kb_ids != [policy.knowledge_base_id]
        or not request.profile_id
    ):
        return None
    try:
        key = _start_key()
        token = request.select_ai_start_token
        claims = verify_signed_token(key, token, version="gs1") if token else None
        scope = snapshot_digest(
            key,
            graph,
            [
                context.tenant_id_hash,
                context.user_uuid,
                policy.model_dump(),
                request.model_dump(exclude={"select_ai_start_id", "select_ai_start_token"}),
                graph.partial,
                len(graph.nodes),
                len(graph.edges),
            ],
            roots,
        )
        if claims is not None:
            return token if claims.get("scope") == scope else None
        if request.select_ai_start_id is not None:
            return None
        return issue_signed_token(key, version="gs1", claims={"scope": scope})[0]
    except (SignedTokenError, SignedUrlUnavailableError):
        return None


def _plan_prompt(policy: SelectAIPolicy, request: GraphSearchRequest, root: int) -> str:
    """辞書で照合するラベルと識別列を使い、受け付ける経路の形を示す。"""
    limit = min(request.max_hops, policy.max_hops)
    edge = f'[e IS "{policy.edge_label}"]'
    directions = {"out": f"-{edge}->", "in": f"<-{edge}-"}
    choices = []
    for direction, arrow in directions.items():
        if request.direction not in ("both", direction):
            continue
        choices.append(
            f'SELECT DISTINCT found FROM GRAPH_TABLE("{policy.owner}"."{policy.graph}" '
            f'MATCH (s IS "{policy.vertex_label}") {arrow}{{0,{limit}}} '
            f'(t IS "{policy.vertex_label}") WHERE s."{policy.id_column}" = {root} '
            f'COLUMNS (t."{policy.id_column}" AS found))'
        )
    templates = "\n".join(choices)
    if request.direction == "both":
        task = "質問から関係の向きと段数を読み取ってください。"
        output = "下の候補から片方向の SQL を一つだけ返してください。"
    else:
        edge_direction = "に入る" if request.direction == "in" else "から出る"
        task = f"起点 s {edge_direction}辺をたどります。質問から段数だけを読み取ってください。"
        output = (
            f"下の SQL の矢印 {directions[request.direction]} を保ち、SQL だけを返してください。"
        )
    bound = f"段数の指定がなければ上限は {limit} 段です。"
    return f"""## Step 1: 探索条件を確認する
起点の {policy.id_column} は {root} です。{task}

## Step 2: 利用者の質問
{json.dumps(request.question, ensure_ascii=False)}

## Step 3: 起点自身と到達先の識別列を返す
- {output}
- {bound}質問がそれより短い経路を指定した場合だけ段数の上限を下げてください。
- ラベルと列名を保ち、到達先の属性 t."{policy.id_column}" をそのまま使ってください。

### SQL の候補
{templates}"""


def select_ai_search(
    connection: OracleConnectionProtocol,
    graph: AuthorizedGraph,
    request: GraphSearchRequest,
    *,
    policy: SelectAIPolicy | None = None,
    reserve: Callable[[], bool] | None = None,
) -> SelectAIResult:
    """実行枠を確保できた場合に一回だけ生成し、現在の検索候補の範囲で探索する。"""
    calls = 0

    def fallback(reason: Reason) -> SelectAIResult:
        return SelectAIResult(search_graph(graph, request), reason, calls)

    if not policy or not policy.enabled or request.strategy != "keyword":
        return fallback("disabled")
    if (
        not compatible(graph, policy)
        or request.mode != "question"
        or not request.question
        or not request.max_hops
    ):
        return fallback("scope")
    # 生成前に、同じ要求の名前で一致した起点候補を固定する。生成結果から候補を増やさない。
    roots = search_graph(
        graph, request.model_copy(update={"mode": "entity", "max_hops": 0}), named_roots_only=True
    )
    allowed = {node.id for node in roots.nodes if "entity" in node.ranks}
    if roots.truncated or not allowed:
        return fallback("start_invalid" if request.select_ai_start_id is not None else "start")
    # 経路には起点と到達先が必要。1 件の表示枠には収まらないので予約しない。
    if request.limit < 2:
        return fallback("scope")
    if request.select_ai_start_id is not None:
        if (
            request.select_ai_start_id not in allowed
            or len(allowed) < 2
            or not _start_confirmation(graph, request, policy, roots)
        ):
            return fallback("start_invalid")
        # 他の一致候補への置き換えも、生成した計画との照合で拒否する。
        allowed = {request.select_ai_start_id}
    elif len(allowed) > 1:
        outcome = fallback("start")
        # 画面に出ていない実体の識別子は追加しない。絞り込んだ検索のときだけ再指定できる。
        if request.kb_ids == [policy.knowledge_base_id] and request.profile_id:
            choices = [node.id for node in outcome.result.nodes if node.id in allowed]
            if len(choices) == len(allowed):
                token = _start_confirmation(graph, request, policy, roots)
                if token:
                    outcome.result._select_ai_start_ids = choices
                    outcome.result._select_ai_start_token = token
        return outcome
    candidates = [node.item_id for node in graph.nodes if _id(node, "n", node.item_id) in allowed]
    if len(candidates) != 1 or not 0 < candidates[0] < 10**18:
        return fallback("start")
    # 同名の候補の選択はモデルに任せない。原文・周辺の実体・アクセス範囲も渡さない。
    # 署名と権限の確認には元の検索条件を使い、計画だけを絞る。
    direction = roots._only_direction.get(next(iter(allowed)), request.direction)
    prompt = _plan_prompt(
        policy, request.model_copy(update={"direction": direction}), candidates[0]
    )
    try:
        ready = _ready(connection, policy)
    except Exception:
        return fallback("unavailable")
    if not ready:
        return fallback("unavailable")
    if not start_current(request):
        return fallback("start_invalid")
    try:
        approved = reserve is not None and reserve() is True
    except Exception as exc:
        # ロック待ちによる中断と時間枠の超過を区別する。
        if {"ORA-00054", "ORA-30006"}.intersection(oracle_error_codes(exc)):
            return fallback("unavailable")
        return fallback("budget")
    if not approved:
        return fallback("budget")
    calls = 1
    try:
        sql = _generate(connection, policy.profile, prompt)
    except Exception as exc:
        return fallback("timeout" if timed_out(exc) else "generation")
    plan = parse_plan(sql, policy)
    if not plan or plan.hops > request.max_hops or direction not in ("both", plan.direction):
        return fallback("plan")
    root = _id(graph.nodes[0], "n", plan.root)
    if root not in allowed:
        # 生成前の候補不足と区別し、呼び出し済みであることを伝える。
        return fallback("start_mismatch")
    traversal = request.model_copy(
        update={"node_id": root, "direction": plan.direction, "max_hops": plan.hops}
    )
    return SelectAIResult(search_graph(graph, traversal, operation="neighbors"), None, calls)
