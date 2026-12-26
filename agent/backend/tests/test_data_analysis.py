"""添付の集計（#7267）: `sandbox_run` の集計結果の CSV を、回答の表・グラフ・Excel が参照する。

Sandbox とモデルは `test_sandbox` の fake。外部への通信はしない。
"""

from __future__ import annotations

from typing import Any

import anyio
import pytest
import test_sandbox
from agents.testing import assistant_message, function_call
from mcp_support import fake_product_mcp
from pytest import MonkeyPatch
from test_sandbox import (
    AGENT_ID,
    CONFIG,
    FakeSandboxApi,
    _invoke,
    _run_id,
    _script,
)
from test_xlsx_tool import _chart, _column, _sheet, _source, _workbook

from app.features.agent import builtin_runtime
from app.features.agent.answer_data import (
    DataReferenceError,
    data_index,
    register_data_result,
    with_table_references,
)
from app.features.agent.config import runtime_config_store
from app.features.agent.file_tool_support import MAX_FILES_PER_RUN
from app.features.agent.runtime import (
    AgentProfile,
    RunStatus,
    RunStep,
    StepStatus,
    runtime_repository,
)
from app.features.agent.sandbox_files import (
    MAX_TABLE_CELL_CHARS,
    MAX_TABLE_COLUMNS,
    MAX_TABLE_ROWS,
    read_table,
)
from app.features.agent.skills import DATA_ANALYSIS_SKILL_ID, XLSX_CREATE_SKILL_ID
from app.features.agent.tools import ToolCall, ToolPolicyDecision, ToolResult

api = test_sandbox.api

SALES = "\ufeff部門,売上（円）,構成比（%）\r\n甲,1200000.50,75.0\r\n乙,400000,25.0\r\n丙,,\r\n"
CHECKS = "確認したこと,結果\n読んだ行数,5\n除いた行数,2\n"
TABLE = "| 部門 | 売上（円） |\n| --- | --- |\n| 甲 | 1200000.50 |\n| 乙 | 400000 |\n| 丙 |  |"


def _outcome(*tables: dict[str, Any]) -> tuple[RunStep, dict[str, Any]]:
    """`tables` を返した `sandbox_run` の step と、登録した metadata。"""
    output = {"exit_code": 0, "tables": list(tables)}
    step = RunStep(
        id="step-1",
        kind="tool",
        status=StepStatus.COMPLETED,
        run_id="run-1",
        tool_call=ToolCall(name="sandbox_run"),
        tool_result=ToolResult(name="sandbox_run", success=True, output=output),
    )
    metadata: dict[str, Any] = {}
    register_data_result(metadata, step.id, output)
    return step, metadata


def _render(answer: str, *tables: dict[str, Any]) -> str:
    step, metadata = _outcome(*tables)
    return data_index([step], metadata).render(answer)


def _table(csv_text: str, name: str = "集計.csv") -> dict[str, Any]:
    return read_table(name, csv_text.encode())


def test_run_shows_the_csv_values_as_a_chart_table_and_excel(
    api: FakeSandboxApi,
    monkeypatch: MonkeyPatch,
) -> None:
    """集計の CSV → 回答の表とグラフ・Excel のグラフの値が一致する。モデルは値を書かない。"""
    fake_product_mcp(monkeypatch)
    runtime_repository.delete_agent(AGENT_ID)
    runtime_repository.create_agent(
        AgentProfile(
            id=AGENT_ID, name=AGENT_ID, skill_ids=[DATA_ANALYSIS_SKILL_ID, XLSX_CREATE_SKILL_ID]
        )
    )
    monkeypatch.setattr(
        builtin_runtime.ToolPolicy, "decide", lambda *_args, **_kwargs: ToolPolicyDecision.ALLOW
    )
    api.files["/workspace/output/売上.csv"] = SALES.encode()
    api.files["/workspace/output/確認.csv"] = CHECKS.encode()
    names = ["売上.csv", "確認.csv"]
    book = {
        "title": "部門別",
        "sheets": [
            _sheet(
                columns=[_column("text"), _column("number"), _column("number", format="decimal1")],
                rows=[],
                source=_source("T1", "1-2", "1-3"),
                chart=_chart("column", 1, [2]),
            )
        ],
    }
    model = _script(
        monkeypatch,
        [
            function_call(
                "sandbox_run",
                {"command": "python3 a.py", "output_files": names, "answer_tables": names},
                call_id="c1",
            )
        ],
        [function_call("xlsx_create", book, call_id="c2")],
        [
            assistant_message(
                "甲は [[cell:T1:R1:C2]] 円です。\n\n[[table:T1:rows=*:cols=1,2:chart=column]]\n\n"
                "[[table:T2]]"
            )
        ],
    )
    run_id = _run_id()
    anyio.run(builtin_runtime.execute_run, run_id)
    run = runtime_repository.get_run(run_id)
    assert run.status == RunStatus.COMPLETED, run.events[-1].model_dump_json()
    [answer] = [item for item in run.artifacts if item.kind == "answer"]
    assert answer.content["text"] == (
        f"甲は 1200000.50 円です。\n\n<!-- chart:column -->\n{TABLE}\n\n"
        "| 確認したこと | 結果 |\n| --- | --- |\n| 読んだ行数 | 5 |\n| 除いた行数 | 2 |"
    )
    # モデルには、参照の番号とグラフの書き方が渡る。
    assert "chart=column" in str(model.calls[0].system_instructions)
    assert "[[table:T2]]" in str(model.calls[1].input)
    created = run.steps[1].tool_result
    assert created is not None and created.success, created
    workbook, _data = _workbook(run_id, (created.output or {})["file"]["artifact_id"])
    sheet = workbook.worksheets[0]
    assert [[cell.value for cell in row] for row in sheet["A2:C3"]] == [
        ["甲", 1200000.5, 75],
        ["乙", 400000, 25],
    ]
    # % の値（75.0）の列は、スキルのとおり decimal1 なら 100 倍されずに「75.0」と出る。
    assert sheet["C2"].number_format == "#,##0.0"
    [chart] = vars(sheet)["_charts"]
    assert chart.series[0].val.numRef.f.endswith("$B$2:$B$3")


def test_sandbox_off_gives_no_chart_instructions_and_no_tool(
    api: FakeSandboxApi,
    monkeypatch: MonkeyPatch,
) -> None:
    runtime_config_store.set_sandbox(CONFIG.model_copy(update={"enabled": False}))
    model = _script(monkeypatch, [assistant_message("集計は、いま使えません。")])
    run_id = _run_id()
    anyio.run(builtin_runtime.execute_run, run_id)
    assert runtime_repository.get_run(run_id).status == RunStatus.COMPLETED
    assert "chart=column" not in str(model.calls[0].system_instructions)
    assert api.commands == []


def test_only_named_csv_outputs_become_tables(api: FakeSandboxApi) -> None:
    api.files["/workspace/output/a.csv"] = SALES.encode()
    api.files["/workspace/output/b.csv"] = b"x,x\n1,2\n"
    run_id = _run_id()
    result = _invoke(
        run_id,
        output_files=["a.csv", "b.csv", "c.csv"],
        answer_tables=["a.csv", "b.csv", "c.csv"],
    )
    output = result.output or {}
    assert [item["file_name"] for item in output["tables"]] == ["a.csv"]
    # 表にできない CSV も、利用者へのファイルとしては残る。
    assert [item["file_name"] for item in output["files"]] == ["a.csv", "b.csv"]
    assert [item["file_name"] for item in output["table_errors"]] == ["b.csv"]
    assert [item["file_name"] for item in output["file_errors"]] == ["c.csv"]
    plain = _invoke(run_id, output_files=["a.csv"]).output or {}
    assert "tables" not in plain
    assert MAX_FILES_PER_RUN > 3
    for wrong in (["d.csv"], ["a.csv", "メモ.txt"]):
        before = len(api.commands)
        refused = _invoke(run_id, output_files=["a.csv", "メモ.txt"], answer_tables=wrong)
        assert refused.error_code == "sandbox.answer_table"
        assert len(api.commands) == before


@pytest.mark.parametrize(
    ("data", "message"),
    [
        (b"", "列の名前"),
        (b"a,\n1,2\n", "列の名前"),
        (b"a,b\n1\n", "列の数"),
        ("部門\n甲\n".encode("cp932"), "UTF-8"),
        (b"a\n" + b"1\n" * (MAX_TABLE_ROWS + 1), "行"),
        (",".join(map(str, range(MAX_TABLE_COLUMNS + 1))).encode(), "列"),
        (b"a\n" + b"x" * (MAX_TABLE_CELL_CHARS + 1), "文字"),
    ],
)
def test_unusable_csv_is_explained(data: bytes, message: str) -> None:
    with pytest.raises(ValueError, match=message):
        read_table("a.csv", data)


def test_two_tables_of_one_command_keep_their_own_cells() -> None:
    """同じ位置に同じ値がある 2 つの表を取り違えない。"""
    first, second = _table("項目,値\n甲,1\n"), _table("項目,値\n甲,1\n乙,2\n")
    assert _render("[[table:T1]]", first, second).endswith("| 甲 | 1 |")
    cells = "| 項目 | 値 |\n|---|---|\n| [[cell:T1:R1:C1]] | [[cell:T1:R1:C2]] |"
    assert _render(cells, first, second).endswith("| 甲 | 1 |")
    step, metadata = _outcome(first, second)
    assert step.tool_result is not None and step.tool_result.output is not None
    referenced = with_table_references(step.id, step.tool_result.output, metadata=metadata)
    assert [item["answer_data"]["table"] for item in referenced["tables"]] == [
        "[[table:T1]]",
        "[[table:T2]]",
    ]


def test_written_table_beside_the_aggregate_is_kept() -> None:
    """集計とレビューを 1 つの回答にまとめても、指摘の表（番号・行の位置）を差し戻さない。"""
    findings = "| 番号 | 位置 |\n|---|---|\n| 1 | 12 行目 |"
    rendered = _render(f"{findings}\n\n[[table:T1:rows=1:cols=1,2]]", _table(SALES))
    assert rendered.startswith(findings) and rendered.endswith("| 甲 | 1200000.50 |")
    # 参照と手書きの値を同じ行に混ぜた表は、今までどおり断る。
    with pytest.raises(DataReferenceError):
        _render("| 部門 | 売上 |\n|---|---|\n| [[cell:T1:R1:C1]] | 5 |", _table(SALES))


def test_unregistered_tables_are_not_referable() -> None:
    step, _metadata = _outcome(_table(SALES))
    with pytest.raises(DataReferenceError):
        data_index([step], {}).render("[[table:T1]]")


@pytest.mark.parametrize(
    ("reference", "reason"),
    [
        ("rows=*:cols=1,2:chart=area", "対応していない種類"),
        ("rows=*:cols=1:chart=column", "値の列は"),
        ("rows=*:cols=2,1:chart=column", "数値でない値"),
        ("rows=*:cols=1,2:chart=pie", "空の値"),
        ("rows=1-2:cols=1,2,3:chart=pie", "円は 1 個"),
        ("rows=3:cols=1,2:chart=bar", "すべて空"),
    ],
)
def test_impossible_chart_keeps_the_table_and_says_why(reference: str, reason: str) -> None:
    """描けない指定で Run を失敗にしない。表と、描かなかった理由を出す。"""
    rendered = _render(f"[[table:T1:{reference}]]", _table(SALES))
    assert rendered.startswith("| ") and "<!--" not in rendered
    assert "グラフは表示していません（" in rendered and reason in rendered


@pytest.mark.parametrize(("kind", "limit"), [("line", 20), ("pie", 8)])
def test_chart_limits(kind: str, limit: int) -> None:
    def rendered(count: int) -> str:
        rows = "".join(f"{index}月,{index}\n" for index in range(1, count + 1))
        return _render(f"[[table:T1:rows=*:cols=*:chart={kind}]]", _table("月,件数\n" + rows))

    assert rendered(limit).startswith(f"<!-- chart:{kind} -->\n| 月 | 件数 |")
    assert f"{limit} 個まで" in rendered(limit + 1)


def test_chart_mark_written_by_the_model_is_removed() -> None:
    """手書きの表・ほかの表を、モデルが書いた印でグラフにしない。"""
    assert _render("<!-- chart:pie -->\n[[table:T1:rows=1:cols=1,2]]", _table(SALES)) == (
        "| 部門 | 売上（円） |\n| --- | --- |\n| 甲 | 1200000.50 |"
    )
    assert data_index([]).render("<!--chart:pie-->\n| a | b |\n|---|---|\n| x | 1 |") == (
        "| a | b |\n|---|---|\n| x | 1 |"
    )
