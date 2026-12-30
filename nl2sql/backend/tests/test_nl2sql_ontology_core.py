"""NL2SQL Ontology core の AST、version、確認 gate の単体テスト。"""

from __future__ import annotations

from app.features.nl2sql.ontology_models import (
    ColumnQueryPolicy,
    IntentDimension,
    IntentEntity,
    IntentMetric,
    IntentRelationshipPath,
    JoinCondition,
    JoinType,
    OntologyEdge,
    OntologyEdgeKind,
    OntologyNode,
    OntologyNodeKind,
    OntologyProvenance,
    OntologyReviewStatus,
    OntologyRevision,
    OntologyRevisionStatus,
    OntologySourceKind,
    PhysicalColumnRef,
    PhysicalMapping,
    PhysicalObjectRef,
    ProfileOntologyView,
    QuestionIntentGraph,
    RelationshipCardinality,
    RelationshipDirection,
)
from app.features.nl2sql.ontology_service import (
    OntologyQuerySessionService,
)
from app.features.nl2sql.sql_semantics import parse_oracle_sql


def _registered_service(
    *,
    column_policies: dict[str, ColumnQueryPolicy] | None = None,
) -> tuple[OntologyQuerySessionService, ProfileOntologyView]:
    service = OntologyQuerySessionService()
    provenance = OntologyProvenance(
        source_kind=OntologySourceKind.MANUAL,
        source_id="test",
    )
    physical = PhysicalObjectRef(
        node_id="node_orders_table",
        owner="APP",
        object_name="ORDERS",
        object_type="table",
    )
    nodes = [
        OntologyNode(
            id="node_orders_table",
            revision_id="revision_1",
            kind=OntologyNodeKind.TABLE,
            technical_name="APP.ORDERS",
            business_name_ja="受注テーブル",
            provenance=provenance,
            review_status=OntologyReviewStatus.APPROVED,
        ),
        OntologyNode(
            id="node_orders_entity",
            revision_id="revision_1",
            kind=OntologyNodeKind.BUSINESS_ENTITY,
            technical_name="orders",
            business_name_ja="受注",
            aliases=["注文"],
            physical_mappings=[PhysicalMapping(object_ref=physical)],
            provenance=provenance,
            review_status=OntologyReviewStatus.APPROVED,
        ),
        OntologyNode(
            id="node_amount_metric",
            revision_id="revision_1",
            kind=OntologyNodeKind.METRIC,
            technical_name="total_amount",
            business_name_ja="受注金額合計",
            physical_mappings=[
                PhysicalMapping(
                    object_ref=physical,
                    column_refs=[
                        PhysicalColumnRef(
                            node_id="node_amount_column",
                            owner="APP",
                            object_name="ORDERS",
                            column_name="AMOUNT",
                        )
                    ],
                )
            ],
            provenance=provenance,
            review_status=OntologyReviewStatus.APPROVED,
        ),
        OntologyNode(
            id="node_customer_dimension",
            revision_id="revision_1",
            kind=OntologyNodeKind.PROPERTY,
            technical_name="customer_id",
            business_name_ja="顧客",
            physical_mappings=[
                PhysicalMapping(
                    object_ref=physical,
                    column_refs=[
                        PhysicalColumnRef(
                            node_id="node_customer_id_column",
                            owner="APP",
                            object_name="ORDERS",
                            column_name="CUSTOMER_ID",
                        )
                    ],
                )
            ],
            provenance=provenance,
            review_status=OntologyReviewStatus.APPROVED,
        ),
        OntologyNode(
            id="node_status_property",
            revision_id="revision_1",
            kind=OntologyNodeKind.PROPERTY,
            technical_name="status",
            business_name_ja="受注状態",
            physical_mappings=[
                PhysicalMapping(
                    object_ref=physical,
                    column_refs=[
                        PhysicalColumnRef(
                            node_id="node_status_column",
                            owner="APP",
                            object_name="ORDERS",
                            column_name="STATUS",
                        )
                    ],
                )
            ],
            provenance=provenance,
            review_status=OntologyReviewStatus.APPROVED,
        ),
        OntologyNode(
            id="node_sold_at_property",
            revision_id="revision_1",
            kind=OntologyNodeKind.PROPERTY,
            technical_name="sold_at",
            business_name_ja="受注日",
            physical_mappings=[
                PhysicalMapping(
                    object_ref=physical,
                    column_refs=[
                        PhysicalColumnRef(
                            node_id="node_sold_at_column",
                            owner="APP",
                            object_name="ORDERS",
                            column_name="SOLD_AT",
                        )
                    ],
                )
            ],
            provenance=provenance,
            review_status=OntologyReviewStatus.APPROVED,
        ),
    ]
    service.register_revision(
        OntologyRevision(
            id="revision_1",
            version=1,
            status=OntologyRevisionStatus.PUBLISHED,
            schema_fingerprint="schema-fingerprint",
        ),
        nodes=nodes,
    )
    view = ProfileOntologyView(
        id="view_sales",
        profile_id="profile_sales",
        ontology_revision_id="revision_1",
        node_ids=[node.id for node in nodes],
        physical_objects=[physical],
        column_policies=column_policies or {},
    )
    service.register_profile_view(view)
    return service, view


def _registered_composite_join_service() -> tuple[
    OntologyQuerySessionService,
    QuestionIntentGraph,
]:
    service = OntologyQuerySessionService()
    provenance = OntologyProvenance(
        source_kind=OntologySourceKind.MANUAL,
        source_id="test",
    )
    order_ref = PhysicalObjectRef(
        node_id="node_orders_table",
        owner="APP",
        object_name="ORDERS",
        object_type="table",
    )
    line_ref = PhysicalObjectRef(
        node_id="node_lines_table",
        owner="APP",
        object_name="ORDER_LINES",
        object_type="table",
    )
    nodes = [
        OntologyNode(
            id="node_orders_table",
            revision_id="revision_join",
            kind=OntologyNodeKind.TABLE,
            technical_name="APP.ORDERS",
            business_name_ja="受注テーブル",
            provenance=provenance,
            review_status=OntologyReviewStatus.APPROVED,
        ),
        OntologyNode(
            id="node_lines_table",
            revision_id="revision_join",
            kind=OntologyNodeKind.TABLE,
            technical_name="APP.ORDER_LINES",
            business_name_ja="受注明細テーブル",
            provenance=provenance,
            review_status=OntologyReviewStatus.APPROVED,
        ),
        OntologyNode(
            id="node_orders_entity",
            revision_id="revision_join",
            kind=OntologyNodeKind.BUSINESS_ENTITY,
            technical_name="orders",
            business_name_ja="受注",
            physical_mappings=[PhysicalMapping(object_ref=order_ref)],
            provenance=provenance,
            review_status=OntologyReviewStatus.APPROVED,
        ),
        OntologyNode(
            id="node_lines_entity",
            revision_id="revision_join",
            kind=OntologyNodeKind.BUSINESS_ENTITY,
            technical_name="order_lines",
            business_name_ja="受注明細",
            physical_mappings=[PhysicalMapping(object_ref=line_ref)],
            provenance=provenance,
            review_status=OntologyReviewStatus.APPROVED,
        ),
    ]
    edge = OntologyEdge(
        id="edge_orders_lines",
        revision_id="revision_join",
        kind=OntologyEdgeKind.FOREIGN_KEY,
        source_node_id="node_orders_entity",
        target_node_id="node_lines_entity",
        relationship_name_ja="受注と明細",
        direction=RelationshipDirection.DIRECTED,
        cardinality=RelationshipCardinality.ONE_TO_MANY,
        join_conditions=[
            JoinCondition(
                left=PhysicalColumnRef(
                    owner="APP",
                    object_name="ORDERS",
                    column_name="TENANT_ID",
                ),
                right=PhysicalColumnRef(
                    owner="APP",
                    object_name="ORDER_LINES",
                    column_name="TENANT_ID",
                ),
                operator="=",
                ordinal=1,
            ),
            JoinCondition(
                left=PhysicalColumnRef(
                    owner="APP",
                    object_name="ORDERS",
                    column_name="ORDER_ID",
                ),
                right=PhysicalColumnRef(
                    owner="APP",
                    object_name="ORDER_LINES",
                    column_name="ORDER_ID",
                ),
                operator="=",
                ordinal=2,
            ),
        ],
        allowed_join_types=[JoinType.INNER],
        provenance=provenance,
        review_status=OntologyReviewStatus.APPROVED,
    )
    service.register_revision(
        OntologyRevision(
            id="revision_join",
            version=1,
            status=OntologyRevisionStatus.PUBLISHED,
        ),
        nodes=nodes,
        edges=[edge],
    )
    view = ProfileOntologyView(
        id="view_join",
        profile_id="profile_join",
        ontology_revision_id="revision_join",
        node_ids=[node.id for node in nodes],
        edge_ids=[edge.id],
        physical_objects=[order_ref, line_ref],
        allowed_path_ids=[edge.id],
    )
    service.register_profile_view(view)
    intent = QuestionIntentGraph(
        question_original="受注と明細を確認",
        question_effective="受注と明細を確認",
        profile_view_id=view.id,
        ontology_revision_id="revision_join",
        entities=[
            IntentEntity(
                id="intent_orders",
                ontology_node_id="node_orders_entity",
                name_ja="受注",
                physical_object_ids=[order_ref.node_id],
            ),
            IntentEntity(
                id="intent_lines",
                ontology_node_id="node_lines_entity",
                name_ja="受注明細",
                physical_object_ids=[line_ref.node_id],
            ),
        ],
        candidate_paths=[
            IntentRelationshipPath(
                id="path_orders_lines",
                name_ja="受注と明細",
                edge_ids=[edge.id],
                node_ids=["node_orders_entity", "node_lines_entity"],
                approved=True,
            )
        ],
        selected_path_id="path_orders_lines",
        limit=20,
        confidence=1.0,
    )
    return service, intent


def _confirmed_intent() -> QuestionIntentGraph:
    return QuestionIntentGraph(
        question_original="顧客別の受注金額合計を表示",
        question_effective="顧客別の受注金額合計を表示",
        profile_view_id="view_sales",
        ontology_revision_id="revision_1",
        entities=[
            IntentEntity(
                id="intent_orders",
                ontology_node_id="node_orders_entity",
                name_ja="受注",
                physical_object_ids=["node_orders_table"],
            )
        ],
        metrics=[
            IntentMetric(
                id="intent_total_amount",
                ontology_node_id="node_amount_metric",
                name_ja="受注金額合計",
                aggregation="SUM",
            )
        ],
        dimensions=[
            IntentDimension(
                id="intent_customer",
                ontology_node_id="node_customer_dimension",
                name_ja="顧客",
            )
        ],
        limit=100,
        confidence=1.0,
    )


def test_sql_semantic_graph_covers_cte_subquery_join_window_and_all_clauses() -> None:
    sql = """
        WITH paid_orders AS (
            SELECT customer_id, amount, sold_at,
                   ROW_NUMBER() OVER (
                       PARTITION BY customer_id ORDER BY sold_at DESC
                   ) AS rn
            FROM APP.ORDERS
            WHERE status = 'PAID'
        )
        SELECT c.name, SUM(p.amount) AS total_amount
        FROM APP.CUSTOMERS c
        JOIN paid_orders p ON p.customer_id = c.id
        WHERE EXISTS (
            SELECT 1 FROM APP.CUSTOMER_FLAGS f
            WHERE f.customer_id = c.id AND f.active = 1
        )
        GROUP BY c.name
        HAVING SUM(p.amount) > 1000
        ORDER BY total_amount DESC
        FETCH FIRST 20 ROWS ONLY
    """

    analysis = parse_oracle_sql(sql, ontology_revision_id="revision_1")

    assert analysis.validation.is_valid is True
    assert analysis.graph is not None
    graph = analysis.graph
    assert [cte.name.upper() for cte in graph.ctes] == ["PAID_ORDERS"]
    assert any(table.is_cte and table.name.upper() == "PAID_ORDERS" for table in graph.tables)
    assert len(graph.subqueries) == 1
    assert len(graph.windows) == 1
    assert graph.joins and graph.joins[0].condition_sql
    assert graph.joins[0].is_cartesian is False
    assert graph.filters and graph.having and graph.groups and graph.orders
    assert graph.aggregates and graph.limit == 20
    assert {column.clause for column in graph.columns} >= {
        "select",
        "join",
        "where",
        "group",
        "having",
        "order",
        "window",
    }
    assert graph.lineage


def test_sql_semantic_graph_binds_star_join_endpoints_from_on_condition() -> None:
    """star join では ON 句が結ぶ表を左端点にする(直前の join の右表ではない)。"""
    star = parse_oracle_sql(
        'SELECT "D"."DEPARTMENT_ID", "E"."EMPLOYEE_ID", "P"."PROJECT_ID" '
        'FROM "ADMIN"."DEPARTMENT" "D" '
        'JOIN "ADMIN"."EMPLOYEE" "E" ON "E"."DEPARTMENT_ID" = "D"."DEPARTMENT_ID" '
        'JOIN "ADMIN"."PROJECT" "P" ON "P"."DEPARTMENT_ID" = "D"."DEPARTMENT_ID"',
        ontology_revision_id="revision_1",
    )
    assert star.graph is not None
    assert [(join.left_source, join.right_source) for join in star.graph.joins] == [
        ("ADMIN.DEPARTMENT D", "ADMIN.EMPLOYEE E"),
        ("ADMIN.DEPARTMENT D", "ADMIN.PROJECT P"),
    ]

    # 別名なしの star join でも表名 qualifier から解決する。
    unaliased = parse_oracle_sql(
        "SELECT 1 FROM ADMIN.DEPARTMENT "
        "JOIN ADMIN.EMPLOYEE ON EMPLOYEE.DEPARTMENT_ID = DEPARTMENT.DEPARTMENT_ID "
        "JOIN ADMIN.PROJECT ON PROJECT.DEPARTMENT_ID = DEPARTMENT.DEPARTMENT_ID",
        ontology_revision_id="revision_1",
    )
    assert unaliased.graph is not None
    assert [join.left_source for join in unaliased.graph.joins] == [
        "ADMIN.DEPARTMENT",
        "ADMIN.DEPARTMENT",
    ]

    # 左深 chain は従来どおり。
    chain = parse_oracle_sql(
        "SELECT 1 FROM APP.T1 X JOIN APP.T2 Y ON Y.ID = X.ID JOIN APP.T3 Z ON Z.ID = Y.ID",
        ontology_revision_id="revision_1",
    )
    assert chain.graph is not None
    assert [join.left_source for join in chain.graph.joins] == ["APP.T1 X", "APP.T2 Y"]


def test_sql_semantic_graph_keeps_positional_join_endpoints_when_unresolvable() -> None:
    """USING / CROSS / 複数表を跨ぐ ON は解決できないため位置ベースへ戻す。"""
    using = parse_oracle_sql(
        "SELECT 1 FROM APP.T1 X JOIN APP.T2 Y USING (ID) JOIN APP.T3 Z USING (ID)",
        ontology_revision_id="revision_1",
    )
    assert using.graph is not None
    assert [join.left_source for join in using.graph.joins] == ["APP.T1 X", "APP.T2 Y"]

    crossed = parse_oracle_sql(
        "SELECT 1 FROM APP.T1 X CROSS JOIN APP.T2 Y",
        ontology_revision_id="revision_1",
    )
    assert crossed.graph is not None
    assert [join.left_source for join in crossed.graph.joins] == ["APP.T1 X"]

    multi = parse_oracle_sql(
        "SELECT 1 FROM APP.T1 X JOIN APP.T2 Y ON Y.ID = X.ID "
        "JOIN APP.T3 Z ON Z.ID = Y.ID AND Z.CODE = X.CODE",
        ontology_revision_id="revision_1",
    )
    assert multi.graph is not None
    assert [join.left_source for join in multi.graph.joins] == ["APP.T1 X", "APP.T2 Y"]


def test_sql_semantic_graph_covers_union_and_rejects_incomplete_or_mutating_sql() -> None:
    union = parse_oracle_sql(
        "SELECT id FROM APP.CUSTOMERS UNION ALL SELECT customer_id FROM APP.ORDERS",
        ontology_revision_id="revision_1",
    )
    assert union.graph is not None
    assert [operation.operator for operation in union.graph.set_operations] == ["union_all"]

    malformed = parse_oracle_sql("SELECT FROM", ontology_revision_id="revision_1")
    assert malformed.graph is None
    assert malformed.validation.blocker_count == 1
    assert malformed.validation.findings[0].code == "SQL_PARSE_FAILED"

    mutation = parse_oracle_sql("DELETE FROM APP.ORDERS", ontology_revision_id="revision_1")
    assert mutation.graph is None
    assert mutation.validation.findings[0].code == "SQL_NOT_READ_ONLY_QUERY"
