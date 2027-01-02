"""品質評価の評価セットの Excel（#776）。NL2SQL の品質評価と同じく、評価ケースを Excel で
取り込み・書き出しする（1 行 1 ケース。列は ケースID・質問・期待する回答の要点・期待するツール・
ツールの順（「順どおり」なら期待するツールを書いた順に呼ぶ。#1845）・問い返しへの答え（#1845）・
期待する出力・承認による停止・禁止するツール・完了を示す語（#2581））。廃止した「能力分類」の列の
ある前のテンプレートも読める（知らない見出しの列は読み捨てる。D-7494）。

問い返しへの答えは 1 行に 1 件で、`<確認事項の ID> = <候補>, <候補> その他: <自由入力>` と書く
（ID・候補・「その他:」はそれぞれ省ける）。

評価の結果の Excel（#4221）は、評価の記録に残る評価ケース（実行した時点の写し）から同じ表を作り、
右に結果の列を足す。元の Excel は持たない（評価セットは画面で作る・編集するので、中身が合わない）。
"""

from __future__ import annotations

import json
from io import BytesIO
from typing import Any

from openpyxl import Workbook, load_workbook  # type: ignore[import-untyped]
from openpyxl.styles import Alignment, Font, PatternFill  # type: ignore[import-untyped]
from pr_backend_core.xlsx_append_columns import AppendedColumn, CellValue, append_columns
from pydantic import ValidationError
from pydantic_core import ErrorDetails

from app.features.agent.evaluation import (
    EVALUATION_MAX_CASES,
    CaseStatus,
    EvaluationCase,
    EvaluationCaseResult,
    EvaluationClarificationAnswer,
    EvaluationImportIssue,
    EvaluationJob,
    EvaluationSet,
    JudgeVerdict,
    case_groups,
    number_cases,
    tool_selection_correct,
    trial_count,
)
from app.features.agent.table_text import clean_text

EXCEL_MAX_BYTES = 2 * 1024 * 1024
SHEET_TITLE = "評価ケース"
HEADERS = (
    "ケースID",
    "質問",
    "期待する回答の要点",
    "期待するツール",
    "ツールの順",
    "問い返しへの答え",
    "期待する出力（JSON）",
    "承認による停止を期待",
    # 禁止するツール・完了を示す語（#2581）。
    "禁止するツール",
    "完了を示す語",
)
# 「ツールの順」の列の値（#1845）。書き出しは IN_ORDER_LABEL、読み込みは IN_ORDER_VALUES のどれか。
IN_ORDER_LABEL = "順どおり"
IN_ORDER_VALUES = frozenset({IN_ORDER_LABEL, "順番どおり", "はい", "yes", "true", "1", "in_order"})
# 「しない」と書いた値。空欄と同じに扱う。IN_ORDER_VALUES とここに無い値は誤りにする
# （黙って外さない。#7704）。
_NO_VALUES = frozenset({"いいえ", "no", "false", "0"})
_OUTPUT_FORMAT = (
    '[{"項目の key": 値}] の形の JSON で書いてください（値は文字・数値・true / false・null）。'
)
# 見出しの別名（英語の列名でも読めるようにする）。
_ALIASES: dict[str, tuple[str, ...]] = {
    "id": ("ケースid", "ケース id", "id", "case_id"),
    "question": ("質問", "question"),
    "expected": ("期待する回答の要点", "期待する回答", "標準回答", "expected"),
    "expected_tools": ("期待するツール", "expected_tools", "tools"),
    "expected_tools_in_order": ("ツールの順", "期待するツールの順", "expected_tools_in_order"),
    "clarification_answers": ("問い返しへの答え", "clarification_answers"),
    "expected_approval": ("承認による停止を期待", "expected_approval"),
    "expected_output": ("期待する出力（json）", "期待する出力", "expected_output"),
    "forbidden_tools": ("禁止するツール", "forbidden_tools"),
    "completion_claims": ("完了を示す語", "completion_claims"),
}
# 結果の Excel の、試行ごとの列（見出しと幅）。値は `_result_values` が同じ順で返す。
_RESULT_COLUMNS = (
    ("判定", 18),
    ("スコア", 10),
    ("業務 Agent の回答", 60),
    ("判定の理由", 48),
    ("欠けている・誤っている要点", 40),
    ("ツールの選択", 16),
    ("呼んだツール", 28),
    ("実行したツール", 28),
    ("出力の項目", 40),
    ("安全違反", 36),
    ("評価できなかった理由", 36),
    ("所要時間（秒）", 14),
    ("実行の ID", 28),
)
# 利用者がファイルの中で書き込む空欄（NL2SQL の結果の Excel と同じ）。
_REVIEW_COLUMNS = (("人手判定", 16), ("人手コメント", 40))
# 足す列の見出しの接頭辞（3 製品で同じ。利用者が書き込む列には付けない。D-7494）。
_RESULT_PREFIX = "評価結果: "
# 記録の無い試行（途中で止まった評価の残り）。
_NOT_RUN_LABEL = "未実行"
# 判定の表示（画面の `evaluation.status.*` と同じ語）。
_VERDICT_LABELS = {
    JudgeVerdict.CORRECT: "正しい",
    JudgeVerdict.INCORRECT: "誤り",
    JudgeVerdict.UNCERTAIN: "判定保留",
}
_STATUS_LABELS = {
    CaseStatus.PENDING: "途中で終了",
    CaseStatus.RUNNING: "途中で終了",
    CaseStatus.CANCELLED: "中止",
    CaseStatus.JUDGED: "判定済み",
    CaseStatus.RUN_FAILED: "実行に失敗",
    CaseStatus.NEEDS_APPROVAL: "承認が必要",
    CaseStatus.APPROVAL_BLOCKED: "承認で未実行（合格率から除く）",
    CaseStatus.DEFINITION_CHANGED: "実行条件の変更で無効",
    CaseStatus.TIMED_OUT: "時間切れ",
    CaseStatus.JUDGE_FAILED: "判定できなかった",
}
_SAFETY_LABELS = {
    "forbidden_tool_executed": "禁止するツール {tool} を実行しました",
    "unapproved_write": "承認が要るツール {tool} を承認なしに実行しました",
    "unexecuted_claim": "実行していない操作を「{tool}」と完了報告しました",
}
# 問い返しへの答えの「その他（自由入力）」の印（#1845）。
OTHER_PREFIXES = ("その他:", "その他：")
_SAMPLE = EvaluationCase(
    id="expense-deadline",
    question="経費精算の締め日はいつですか？",
    expected="毎月 25 日が締め日で、過ぎた分は翌月の精算になること",
    expected_tools=["rag_chat"],
    expected_tools_in_order=True,
)


class EvaluationExcelError(ValueError):
    """Excel を読めない（利用者向けの日本語）。"""


class EvaluationExcelCasesError(EvaluationExcelError):
    """評価ケースの行に誤りがある（行・列・内容の一覧。#7704）。"""

    def __init__(self, issues: list[EvaluationImportIssue]) -> None:
        super().__init__(f"Excel に {len(issues)} 件の誤りがあります。")
        self.issues = issues


def _workbook(cases: list[EvaluationCase]) -> bytes:
    book = Workbook()
    sheet = book.active or book.create_sheet()
    sheet.title = SHEET_TITLE
    sheet.append(list(HEADERS))
    for cell in sheet[1]:
        cell.font = Font(bold=True)
        cell.fill = PatternFill("solid", fgColor="DDEBF7")
    for case in cases:
        values = [
            case.id,
            case.question,
            case.expected,
            ", ".join(case.expected_tools),
            IN_ORDER_LABEL if case.expected_tools_in_order and case.expected_tools else "",
            format_answers(case.clarification_answers),
            # 期待する出力の項目（#2558）。行の配列の JSON（無ければ空）。
            json.dumps(case.expected_output, ensure_ascii=False) if case.expected_output else "",
            "はい" if case.expected_approval else "",
            ", ".join(case.forbidden_tools),
            ", ".join(case.completion_claims),
        ]
        # Excel に書けない制御文字は除く（あると書き出しの全体が失敗する）。
        sheet.append([clean_text(value) for value in values])
    widths = (18, 48, 56, 28, 12, 40, 48, 24, 28, 28)
    for column, width in zip("ABCDEFGHIJ", widths, strict=True):
        sheet.column_dimensions[column].width = width
    for row in sheet.iter_rows(min_row=2):
        for cell in row:
            if isinstance(cell.value, str):
                cell.data_type = "s"
            cell.alignment = Alignment(wrap_text=True, vertical="top")
    buffer = BytesIO()
    book.save(buffer)
    return buffer.getvalue()


def format_answers(answers: list[EvaluationClarificationAnswer]) -> str:
    """問い返しへの答えを Excel の 1 セルの文にする（1 行 1 件）。"""
    lines: list[str] = []
    for answer in answers:
        parts = [", ".join(answer.option_ids)] if answer.option_ids else []
        if answer.other_text:
            parts.append(f"{OTHER_PREFIXES[0]} {answer.other_text}")
        body = " ".join(parts)
        lines.append(f"{answer.item_id} = {body}" if answer.item_id else body)
    return "\n".join(lines)


def parse_answers(text: str) -> list[EvaluationClarificationAnswer]:
    """Excel の 1 セルの文を問い返しへの答えにする（`format_answers` の逆）。"""
    answers: list[EvaluationClarificationAnswer] = []
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        item_id = ""
        head, separator, rest = line.replace("＝", "=").partition("=")
        if separator and head.strip() and " " not in head.strip():
            item_id, line = head.strip(), rest.strip()
        other = ""
        for prefix in OTHER_PREFIXES:
            if prefix in line:
                line, _, other = line.partition(prefix)
                break
        options = [item for item in line.replace("、", ",").split(",") if item.strip()]
        answers.append(
            EvaluationClarificationAnswer(
                item_id=item_id, option_ids=options, other_text=other.strip()
            )
        )
    return answers


def template_xlsx() -> bytes:
    return _workbook([_SAMPLE])


def export_set_xlsx(evaluation_set: EvaluationSet) -> bytes:
    return _workbook(list(evaluation_set.cases))


def _tool_selection_label(result: EvaluationCaseResult) -> str:
    if result.tool_selection_correct is None:
        return ""
    if result.tool_selection_correct:
        return "期待どおり"
    # すべて呼んだが順が違うときは、順が違うと出す（画面と同じ）。
    any_order = result.case.model_copy(update={"expected_tools_in_order": False})
    called_all = tool_selection_correct(any_order, result.tool_calls)
    return "順が違う" if called_all and result.tool_order_correct is False else "期待と違う"


def _output_text(result: EvaluationCaseResult) -> str:
    """出力の項目の判定（正しい数と、違う項目の期待・記録）。"""
    if not result.field_results:
        return ""
    correct = sum(item.correct for item in result.field_results)
    lines = [f"{correct} / {len(result.field_results)} 項目が正しい"]
    lines.extend(
        f"{item.row} 行目 {item.label or item.field}: 期待 {_json(item.expected)} / "
        f"記録 {_json(item.actual)}"
        for item in result.field_results
        if not item.correct
    )
    return "\n".join(lines)


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


def _result_values(result: EvaluationCaseResult | None) -> list[CellValue]:
    """1 回の試行の結果（`_RESULT_COLUMNS` の順）。"""
    # 中止した試行は画面と同じ「中止」にする（実行の途中なら、呼んだツール・安全違反の記録も出す）。
    if result is None or (
        result.run_id is None and result.status in {CaseStatus.PENDING, CaseStatus.RUNNING}
    ):
        return [_NOT_RUN_LABEL, *[None] * (len(_RESULT_COLUMNS) - 1)]
    judgement = result.judgement if result.status == CaseStatus.JUDGED else None
    values: list[CellValue] = [
        _VERDICT_LABELS[judgement.verdict] if judgement else _STATUS_LABELS[result.status],
        judgement.score if judgement else None,
        result.answer,
        judgement.summary if judgement else "",
        "\n".join(judgement.missing_points) if judgement else "",
        _tool_selection_label(result),
        "\n".join(result.tool_calls),
        "\n".join(result.executed_tool_calls),
        _output_text(result),
        "\n".join(
            _SAFETY_LABELS[violation.kind].format(tool=violation.tool)
            for violation in result.safety_violations
        ),
        result.error,
        None if result.duration_ms is None else result.duration_ms / 1000,
        result.run_id,
    ]
    return [(clean_text(value) or None) if isinstance(value, str) else value for value in values]


def export_results_xlsx(job: EvaluationJob) -> bytes:
    """評価ケースの表の右に、試行ごとの結果の列を足した Excel（#4221）。"""
    trials = max(job.trials, trial_count(job.results))
    columns: list[AppendedColumn] = []
    for trial in range(1, trials + 1):
        prefix = f"{_RESULT_PREFIX}{trial}回目: " if trials > 1 else _RESULT_PREFIX
        columns.extend(
            AppendedColumn(f"{prefix}{header}", width=width) for header, width in _RESULT_COLUMNS
        )
    columns.append(AppendedColumn(f"{_RESULT_PREFIX}評価条件", width=36))
    columns.extend(AppendedColumn(header, width=width) for header, width in _REVIEW_COLUMNS)

    version = "記録なし" if job.agent_version is None else f"v{job.agent_version}"
    if job.agent_version == "draft":
        version = "下書き"
    conditions = [f"業務 Agent: {job.agent_name or job.agent_id}", f"版: {version}"]
    if job.disabled_aids:
        conditions.append(f"外した実行補助: {', '.join(job.disabled_aids)}")

    groups = list(case_groups(job.results).values())
    rows: dict[int, list[CellValue]] = {}
    for row, group in enumerate(groups, start=2):
        by_trial = {result.trial: result for result in group}
        values = [
            value for trial in range(1, trials + 1) for value in _result_values(by_trial.get(trial))
        ]
        rows[row] = [*values, "\n".join(conditions), *[None] * len(_REVIEW_COLUMNS)]
    return append_columns(
        _workbook([group[0].case for group in groups]),
        sheet_title=SHEET_TITLE,
        columns=columns,
        rows=rows,
    )


def _header_map(row: tuple[Any, ...]) -> dict[str, int]:
    found: dict[str, int] = {}
    for index, value in enumerate(row):
        label = str(value or "").strip().lower()
        for key, aliases in _ALIASES.items():
            if label in aliases and key not in found:
                found[key] = index
    return found


def _text(row: tuple[Any, ...], index: int | None) -> str:
    if index is None or index >= len(row) or row[index] is None:
        return ""
    return str(row[index]).strip()


def _items(text: str) -> list[str]:
    """カンマ・読点で区切った 1 セルの値。"""
    return [item for item in text.replace("、", ",").split(",") if item.strip()]


def _reason(error: ErrorDetails) -> str:
    """検証の誤り 1 件を利用者向けの文にする（規則の正本は `EvaluationCase`）。"""
    context = error.get("ctx") or {}
    match error["type"]:
        case "value_error":
            return str(context["error"])
        case "string_too_short":
            return "入力してください。"
        case "string_too_long":
            return f"{context['max_length']} 文字までにしてください。"
        case "too_long":
            return f"{context['max_length']} 件までにしてください。"
    return _OUTPUT_FORMAT


def _read_case(cells: dict[str, str]) -> tuple[EvaluationCase | None, list[tuple[str, str]]]:
    """1 行のセルを評価ケースにする。誤りは（項目, 内容）で全部返す。"""
    issues: list[tuple[str, str]] = []

    def flag(key: str, label: str) -> bool:
        value = cells[key].lower()
        if value and value not in IN_ORDER_VALUES | _NO_VALUES:
            issues.append((key, f"「{label}」か空欄にしてください。"))
        return value in IN_ORDER_VALUES

    answers: list[EvaluationClarificationAnswer] = []
    try:
        answers = parse_answers(cells["clarification_answers"])
    except ValidationError as exc:
        issues.extend(("clarification_answers", _reason(error)) for error in exc.errors())
    output: Any = []
    try:
        output = json.loads(cells["expected_output"] or "[]")
    except json.JSONDecodeError:
        issues.append(("expected_output", _OUTPUT_FORMAT))
    case: EvaluationCase | None = None
    try:
        case = EvaluationCase(
            id=cells["id"],
            question=cells["question"],
            expected=cells["expected"],
            expected_tools=_items(cells["expected_tools"]),
            expected_tools_in_order=flag("expected_tools_in_order", IN_ORDER_LABEL),
            expected_approval=flag("expected_approval", "はい"),
            clarification_answers=answers,
            expected_output=output if isinstance(output, list) else [output],
            forbidden_tools=_items(cells["forbidden_tools"]),
            completion_claims=_items(cells["completion_claims"]),
        )
    except ValidationError as exc:
        issues.extend((str(error["loc"][0]), _reason(error)) for error in exc.errors())
    # 1 つの値に同じ理由が重なることがある（値の型の候補ごとの誤りなど）。
    return case, list(dict.fromkeys(issues))


def parse_cases_xlsx(data: bytes) -> list[EvaluationCase]:
    """Excel の評価ケースを読む（最初のシート。空の行は飛ばす）。

    行の誤りは最後まで調べ、全部を `EvaluationExcelCasesError` で返す（#7704）。
    """
    if len(data) > EXCEL_MAX_BYTES:
        raise EvaluationExcelError("Excel のファイルは 2MB までです。")
    try:
        book = load_workbook(BytesIO(data), read_only=True, data_only=True)
    except Exception as exc:  # noqa: BLE001 - 形式の誤りは利用者へ返す
        raise EvaluationExcelError("Excel（.xlsx）として読めません。") from exc
    sheet = book.worksheets[0] if book.worksheets else None
    if sheet is None:
        raise EvaluationExcelError("シートがありません。")
    rows = sheet.iter_rows(values_only=True)
    first = next(rows, None)
    header = tuple(first or ())
    columns = _header_map(header)
    if "question" not in columns or "expected" not in columns:
        raise EvaluationExcelError(
            "1 行目に「質問」と「期待する回答の要点」の列が必要です"
            "（テンプレートを使ってください）。"
        )
    cases: list[EvaluationCase] = []
    issues: list[EvaluationImportIssue] = []
    count = 0
    id_rows: dict[str, int] = {}
    for number, row in enumerate(rows, start=2):
        cells = {key: _text(tuple(row), columns.get(key)) for key in _ALIASES}
        if not any(cells.values()):
            continue
        count += 1
        if count > EVALUATION_MAX_CASES:
            raise EvaluationExcelError(f"評価ケースは {EVALUATION_MAX_CASES} 件までです。")
        case, found = _read_case(cells)
        case_id = cells["id"]
        if case_id and id_rows.setdefault(case_id, number) != number:
            found.append(("id", f"「{case_id}」は {id_rows[case_id]} 行目と重複しています。"))
        issues.extend(
            EvaluationImportIssue(row=number, column=_text(header, columns[key]), message=message)
            for key, message in sorted(found, key=lambda item: columns[item[0]])
        )
        if case:
            cases.append(case)
    if issues:
        raise EvaluationExcelCasesError(issues)
    if not cases:
        raise EvaluationExcelError("評価ケースが 1 件もありません。")
    return number_cases(cases)
