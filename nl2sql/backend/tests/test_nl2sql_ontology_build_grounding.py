"""Q/A の結合を現行の構築経路で物理列へ結び付ける。"""

import pytest

from app.features.nl2sql.ontology_semantic_layer import bind_qa_sql


def test_join_uses_matched_physical_columns_including_quoted_names() -> None:
    physical = {"APP.ORDERS": {"ID", "CUSTOMER_ID"}, 'SALES."Mixed_Case"': {'"Id"'}}
    sql = 'SELECT o.ID FROM APP.ORDERS o JOIN SALES."Mixed_Case" c ON o.CUSTOMER_ID = c."Id"'
    bound = bind_qa_sql(sql, physical)
    assert bound.joins == [(["APP.ORDERS.CUSTOMER_ID"], ['SALES."Mixed_Case"."Id"'])]
    with pytest.raises(ValueError, match="列"):
        bind_qa_sql(sql.replace('c."Id"', "c.ID"), physical)
    with pytest.raises(ValueError, match="対象外"):
        bind_qa_sql(sql.replace('SALES."Mixed_Case"', "SALES.OTHER"), physical)
