"""質問テンプレートの DDL と SQL を、一時の表を使って実 Oracle で確かめる（#7273）。"""

from __future__ import annotations

import os
from collections.abc import Iterator
from uuid import uuid4

import pytest
from pr_system_settings.question_templates import records
from pr_system_settings.question_templates.records import (
    OracleQuestionTemplateStore,
    QuestionTemplate,
    QuestionTemplateQuery,
)

from app.oracle_connection import connect_platform_oracle

pytestmark = pytest.mark.skipif(
    os.environ.get("AGENT_RUN_ORACLE_INTEGRATION") != "1",
    reason="実 Oracle の結合テストだけで実行する",
)


@pytest.fixture
def store(monkeypatch: pytest.MonkeyPatch) -> Iterator[OracleQuestionTemplateStore]:
    """本番と同じ DDL で一時の表を作り、終わったら消す（共通の表には触らない）。"""
    suffix = uuid4().hex[:12].upper()
    table = f"TMP_QT_{suffix}"
    with connect_platform_oracle() as connection, connection.cursor() as cursor:
        try:
            for statement in records.QUESTION_TEMPLATE_DDL:
                cursor.execute(
                    statement.replace("PK_PLATFORM_QUESTION_TEMPLATES", f"PK_QT_{suffix}")
                    .replace("IX_PLATFORM_QUESTION_TPL_OWNER", f"IX_QT_{suffix}")
                    .replace(records.QUESTION_TEMPLATE_TABLE, table)
                )
            monkeypatch.setattr(records, "QUESTION_TEMPLATE_TABLE", table)
            yield OracleQuestionTemplateStore(connect_platform_oracle)
        finally:
            cursor.execute(f"DROP TABLE IF EXISTS {table} PURGE")


def test_oracle_store_round_trip(store: OracleQuestionTemplateStore) -> None:
    owner, other = str(uuid4()), str(uuid4())
    # 4,000 bytes を超える本文・改行・引用符・絵文字。
    body = '=1+1\n"引用" と 😀\n' + "あ" * 3900

    def add(name: str, owner_user_uuid: str | None, description: str = "") -> QuestionTemplate:
        template = QuestionTemplate(
            str(uuid4()), owner_user_uuid, name, description, body, ("agent", "rag")
        )
        store.create(template)
        return template

    shared = add("手順 10", None, "100%_確認")
    mine = add("手順 2", owner)
    theirs = add("手順 1", other)

    # 名前の順（数字は数として比べる）。他人の個人の行は、件数にも入らない。
    rows, total = store.search(QuestionTemplateQuery(owner), limit=1, offset=1)
    assert ([row.template_id for row in rows], total) == ([shared.template_id], 2)
    assert (rows[0].body, rows[0].description) == (body, "100%_確認")
    everyone, _ = store.search(QuestionTemplateQuery(None))
    assert [row.template_id for row in everyone] == [
        theirs.template_id,
        mine.template_id,
        shared.template_id,
    ]
    for query, expected in (
        (QuestionTemplateQuery(owner, kind="shared"), 1),
        (QuestionTemplateQuery(owner, kind="personal"), 1),
        (QuestionTemplateQuery(owner, product="rag"), 2),
        (QuestionTemplateQuery(owner, product="nl2sql"), 0),
        (QuestionTemplateQuery(owner, keyword="手順 %_"), 1),
    ):
        assert store.search(query)[1] == expected

    changed = QuestionTemplate(mine.template_id, owner, "手順 3", "", "短い本文", ("nl2sql",))
    assert store.update(changed, expected_version=1)
    assert not store.update(changed, expected_version=1)
    saved = store.get(mine.template_id)
    assert saved is not None and saved.updated_at is not None
    assert (saved.name, saved.body, saved.products, saved.version) == (
        "手順 3",
        "短い本文",
        ("nl2sql",),
        2,
    )
    assert not store.delete(mine.template_id, expected_version=1)
    assert store.delete(mine.template_id, expected_version=2)
    assert store.get(mine.template_id) is None
