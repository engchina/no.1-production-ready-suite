"""引用をたどる起点の生成は、許可・料金枠・有効な目次がそろったときに一度だけ行う。"""

import json
from collections.abc import Callable
from time import monotonic
from unittest.mock import Mock

import pytest

from app.config import get_settings
from app.rag import graph_citation_plan as plan

_POLICY = {
    "enabled": True,
    "profile_id": "p",
    "knowledge_base_ids": ["b", "a"],
    "profile": "MODEL",
    "owner": "OWNER",
    "graph": "DEMO",
}
_SQL = """SELECT DISTINCT found FROM GRAPH_TABLE("OWNER"."DEMO"
 MATCH (s IS "SECTION") -[e IS "CITES"]->{0,2} (t IS "SECTION")
 WHERE s."ID" = 2 COLUMNS (t."ID" AS found))"""


@pytest.fixture
def service(monkeypatch: pytest.MonkeyPatch) -> Mock:
    settings = get_settings()
    monkeypatch.setattr(settings, "graph_citation_policy_json", json.dumps(_POLICY))
    monkeypatch.setattr(settings, "graph_select_ai_hourly_calls", 7)
    client = Mock()
    client.conn.call_timeout = 0
    client.db.open_dedicated_connection.return_value = client.conn
    client.generate.return_value = _SQL
    client.ready.return_value = True
    client.current.return_value = True

    def reserve(conn: object, limit: int, deadline: float, *, validate: Callable[[], bool]) -> bool:
        assert conn is client.conn and limit == 7 and deadline > monotonic()
        return validate()

    client.reserve.side_effect = reserve
    monkeypatch.setattr(plan, "OracleClient", lambda: client.db)
    monkeypatch.setattr(plan, "reserve_plan_call", client.reserve)
    monkeypatch.setattr(plan, "_generate", client.generate)
    monkeypatch.setattr(plan, "_ready", client.ready)
    return client


async def _choose(service: Mock, titles: list[str] | None = None) -> int | None:
    return await plan.choose(
        "p",
        ["a", "b"],
        "見出し　乙ではどの文書を参照しますか。",
        ["見出し甲", "見出し乙"] if titles is None else titles,
        still_current=service.current,
    )


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("資料A第2節を参照してください。", 1),
        ("資料A　 第2節を参照してください。", 1),
        ("資料A第1節を参照してください。", None),
    ],
)
async def test_requires_literal_selected_heading(
    service: Mock, query: str, expected: int | None
) -> None:
    result = await plan.choose(
        "p", ["a", "b"], query, ["資料A 第1節", "資料A 第2節"], still_current=service.current
    )
    assert result == expected
    service.generate.assert_called_once()


@pytest.mark.parametrize(
    "question",
    [
        "資料A 第2節は対象外です。",
        "資料A 第2節への言及があります。",
        "資料A 第2節の2を参照してください。",
        "資料A 第1節と資料A 第2節を参照してください。",
    ],
)
async def test_forwards_full_question_and_respects_abstention(service: Mock, question: str) -> None:
    # 意味の判定は実モデルで別途検証する。ここでは入力と見送り時の契約を確かめる。
    service.generate.return_value = "SELECT 0 FROM DUAL"
    result = await plan.choose(
        "p", ["a", "b"], question, ["資料A 第1節", "資料A 第2節"], still_current=service.current
    )
    assert result is None
    service.generate.assert_called_once()
    prompt = service.generate.call_args.args[2]
    rules, data = prompt.split("## Step 2:")
    assert service.generate.return_value in rules
    assert json.loads(data.split("質問: ")[1].splitlines()[0]) == question
    service.conn.cursor.assert_not_called()


async def test_uses_only_position_after_rechecking(service: Mock) -> None:
    assert await _choose(service) == 1
    service.reserve.assert_called_once()
    service.generate.assert_called_once()
    conn, profile, prompt = service.generate.call_args.args
    assert conn is service.conn and profile == "MODEL"
    assert json.loads(prompt.split("見出し候補: ")[1].splitlines()[0]) == [
        {"id": 1, "title": "見出し甲"},
        {"id": 2, "title": "見出し乙"},
    ]
    assert service.current.call_count == service.ready.call_count == 2
    service.conn.cursor.assert_not_called()
    service.conn.close.assert_called_once()
    assert service.conn.call_timeout == 0


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "{}",
        "{",
        json.dumps({k: v for k, v in _POLICY.items() if k != "enabled"}),
        json.dumps({**_POLICY, "enabled": "true"}),
        json.dumps({**_POLICY, "profile_id": "other"}),
        json.dumps({**_POLICY, "knowledge_base_ids": ["a"]}),
        json.dumps({**_POLICY, "knowledge_base_ids": ["a", "a", "b"]}),
        json.dumps({**_POLICY, "max_hops": 1}),
        json.dumps({**_POLICY, "vertex_label": "not an identifier"}),
        json.dumps({**_POLICY, "unknown": 1}),
        '{"enabled":false,' + json.dumps(_POLICY)[1:],
    ],
)
async def test_invalid_or_wrong_scope_never_connects(
    service: Mock, monkeypatch: pytest.MonkeyPatch, raw: str
) -> None:
    monkeypatch.setattr(get_settings(), "graph_citation_policy_json", raw)
    assert await _choose(service) is None
    service.db.open_dedicated_connection.assert_not_called()


@pytest.mark.parametrize(
    "titles",
    [
        [],
        [""],
        ["重複", "重複"],
        ["資料 甲", "資料甲"],
        [str(i) for i in range(201)],
        ["a" * 12001],
        ["例" * 10000],
    ],
)
async def test_never_truncates_or_guesses(service: Mock, titles: list[str]) -> None:
    assert await _choose(service, titles) is None
    service.reserve.assert_not_called()
    service.generate.assert_not_called()


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT 0 FROM DUAL",
        _SQL + " UNION ALL SELECT 1 FROM dual",
        _SQL.replace("DEMO", "OTHER"),
        _SQL.replace("= 2", "= 3"),
        _SQL.replace("0,2", "0,1"),
        _SQL.replace("0,2", "0,3"),
        _SQL.replace("-[", "<-[").replace("]->", "]-"),
    ],
)
async def test_rejects_invalid_plan(service: Mock, sql: str) -> None:
    service.generate.return_value = sql
    assert await _choose(service) is None
    service.generate.assert_called_once()
    service.conn.cursor.assert_not_called()


@pytest.mark.parametrize("check", ["current", "ready"])
@pytest.mark.parametrize("before", [True, False])
async def test_rejects_changed_catalog_or_db_graph(service: Mock, check: str, before: bool) -> None:
    getattr(service, check).side_effect = [False] if before else [True, False]
    assert await _choose(service) is None
    assert service.generate.call_count == (0 if before else 1)


async def test_quota_refusal(service: Mock) -> None:
    service.reserve.side_effect = None
    service.reserve.return_value = False
    assert await _choose(service) is None
    service.generate.assert_not_called()


async def test_disabled_during_reservation(service: Mock, monkeypatch: pytest.MonkeyPatch) -> None:
    def disable(*args: object) -> bool:
        monkeypatch.setattr(get_settings(), "graph_select_ai_hourly_calls", 0)
        return True

    service.current.side_effect = disable
    assert await _choose(service) is None
    service.generate.assert_not_called()


async def test_expiry_after_model(service: Mock, monkeypatch: pytest.MonkeyPatch) -> None:
    def late(*args: object) -> str:
        monkeypatch.setattr(plan, "monotonic", lambda: float("inf"))
        return _SQL

    service.generate.side_effect = late
    assert await _choose(service) is None
    service.generate.assert_called_once()


async def test_generation_failure_is_not_retried(service: Mock) -> None:
    service.generate.side_effect = TimeoutError
    assert await _choose(service) is None
    service.generate.assert_called_once()
    service.conn.close.assert_called_once()


@pytest.mark.parametrize(
    "question",
    ["資料B第2節を参照してください。", "第2節を参照してください。", "作業を担当する人は誰ですか。"],
)
async def test_no_literal_heading_skips_reservation_and_generation(
    service: Mock, question: str
) -> None:
    result = await plan.choose(
        "p", ["a", "b"], question, ["資料A 第1節", "資料A 第2節"], still_current=service.current
    )
    assert result is None
    service.db.open_dedicated_connection.assert_not_called()
    service.reserve.assert_not_called()
    service.generate.assert_not_called()
