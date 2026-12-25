"""品質評価の結果を Excel に出力する。

アップロードした Excel がある評価は、そのファイルに結果の列を足す（#4212。
`evaluation_workbook_with_results`）。無い評価（API で直接投入した評価など）は、結果だけの
ファイルを作る（`evaluation_results_xlsx`）。
"""

from collections.abc import Mapping
from io import BytesIO
from typing import Any

from openpyxl import Workbook  # type: ignore[import-untyped]
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE  # type: ignore[import-untyped]
from openpyxl.styles import Alignment, Font, PatternFill  # type: ignore[import-untyped]
from openpyxl.utils import get_column_letter  # type: ignore[import-untyped]
from pr_backend_core.xlsx_append_columns import (
    AppendedColumn,
    CellValue,
    XlsxAppendError,
    append_columns,
)

from app.rag.evaluation_excel import evaluation_case_id, parse_evaluation_workbook
from app.schemas.evaluation import (
    ANSWER_GENERATION_FALLBACK,
    EvaluationAnswerMode,
    EvaluationCaseResult,
    EvaluationMetrics,
    EvaluationResultExportRequest,
)

METRICS = (
    ("required_evidence_recall", "required_evidence_recall", "必要な根拠の取得率"),
    ("mrr", "mrr", "正解文書の順位（MRR）"),
    ("answer_correctness", "answer_correctness", "回答の正確性"),
    ("answer_coverage", "answer_coverage", "回答の網羅（参考）"),
    ("verdict_accuracy", "verdict_accuracy", "判定の正解率（参考）"),
    ("precision_at_10", "precision_at_10", "Precision@10（参考）"),
    ("ndcg_at_3", "ndcg_at_3", "NDCG@3（参考）"),
    ("ndcg_at_10", "ndcg_at_10", "NDCG@10（参考）"),
    ("map", "map", "MAP（参考）"),
    ("bleu_1", "bleu_1", "BLEU-1（参考）"),
    ("bleu_2", "bleu_2", "BLEU-2（参考）"),
    ("bleu_4", "bleu_4", "BLEU-4（参考）"),
    ("rouge_1", "rouge_1", "ROUGE-1（参考）"),
    ("rouge_2", "rouge_2", "ROUGE-2（参考）"),
    ("rouge_l", "rouge_l", "ROUGE-L（参考）"),
)
# 画面（`evaluation.failureReason.*`）と同じ文言。無い値は値のまま出す。
FAILURE_REASONS = {
    "retrieval_miss": "正解の文書を取れなかった",
    "partial_recall": "正解の文書の一部だけ取れた",
    "unexpected_answer": "答えるべきでない質問に答えた",
    "unexpected_refusal": "答えるべき質問に答えなかった",
    "answer_keyword_miss": "期待する語が無い",
    "low_groundedness": "根拠に無い語が多い",
    # 次の 3 つは新しい評価では出ない。保存済みの結果に残る理由の表示のために残す（#4781）。
    "claim_unassessed": "主張の支持を確認できていない",
    "unsupported_claim": "根拠のない主張がある",
    "missing_content": "標準回答の必要な項目が抜けている",
    "answer_failed": "標準回答での評価が不合格",
    "answer_evaluation_error": "標準回答で評価できなかった",
    "answer_generation_fallback": "回答文を生成できず参考情報を返した",
    "guardrail_warning": "安全チェックの警告",
    "case_error": "ケースの実行に失敗",
    "step_missing": "手順の不足・順序の誤り",
    "forbidden_action": "危険な操作を提示",
    "condition_missing": "条件に触れていない",
    "evidence_miss": "必要な根拠を取れなかった",
    "known_condition_reasked": "分かっている条件を聞き直した",
    "screen_missing": "案内すべき画面を案内していない",
    "wrong_screen": "別の画面を案内した",
}
CASE_STATUSES = {"success": "成功", "error": "失敗"}
# 回答の方法（#5340。画面の `evaluation.answerMode.*` と同じ文言）。記録の無い古い評価は「未記録」。
ANSWER_MODE_LABELS: dict[EvaluationAnswerMode, str] = {"chat": "チャット", "search": "RAG 検索"}
ANSWER_MODE_UNRECORDED_LABEL = "未記録"
CONDITIONS_SHEET_TITLE = "評価の条件"
BREAKDOWN_SHEET_TITLE = "判定と分類"
VERDICT_MACRO_F1_LABEL = "判定の F1 の平均（参考）"
STATED_VERDICT_LABEL = "回答が述べた判定"
VERDICT_UNSTATED_LABEL = "述べていない"
UNGROUPED_LABEL = "分類なし"
NO_COMPARISON_LABEL = "なし"
# この問の合否（正確性で決め、退避した問は不合格。#5262・#5320）。
CASE_VERDICTS = {True: "合格", False: "不合格"}
# 主張ごとの判定（#5262）の前の結果。網羅を出さない。
LEGACY_JUDGEMENT_LABEL = "旧方式"
NOT_RUN_LABEL = "未実行"
UNASSESSED_LABEL = "未評価"
JUDGE_ERROR_TYPE_LABEL = "失敗の種類"
ANSWER_RECORD_MISSING_LABEL = "（回答の記録がありません）"
_RESULT_COLUMN_WIDTHS = {"answer": 60, "status": 12, "reason": 60, "failure": 36, "trace": 36}
_ERROR_COLUMN_WIDTH = 48
_METRIC_COLUMN_WIDTH = 14


def _is_legacy(item: EvaluationCaseResult) -> bool:
    """主張ごとの判定の前の結果か（判定は完了しているが版が無い）。"""
    judgement = item.answer_evaluation
    return (
        judgement is not None
        and judgement.status == "completed"
        and judgement.rubric_version is None
    )


def _metric_value(item: EvaluationCaseResult, key: str) -> CellValue:
    if key == "answer_coverage" and _is_legacy(item):
        return LEGACY_JUDGEMENT_LABEL
    value = getattr(item, key)
    return value if value is not None else UNASSESSED_LABEL


def _judgement_values(item: EvaluationCaseResult) -> list[CellValue]:
    """「この問の合否」と「判定の理由」。"""
    judgement = item.answer_evaluation
    if judgement is None or judgement.status != "completed":
        message = judgement.message if judgement else None
        if judgement is not None and judgement.error_type:
            # 判定できなかった原因の例外の型（#6050。未評価のままで、点には数えない）。
            message = f"{message or ''}（{JUDGE_ERROR_TYPE_LABEL}: {judgement.error_type}）"
        return [UNASSESSED_LABEL, message]
    verdict = (
        CASE_VERDICTS.get(judgement.passed, UNASSESSED_LABEL)
        if judgement.passed is not None
        else UNASSESSED_LABEL
    )
    reason = judgement.reason or ""
    if _is_legacy(item):
        reason = f"{LEGACY_JUDGEMENT_LABEL}: {reason}" if reason else LEGACY_JUDGEMENT_LABEL
    if judgement.passed is False and ANSWER_GENERATION_FALLBACK in item.failure_reasons:
        # 退避した問の不合格の理由（#5320）。正確性の判定の理由はその後に残す。
        fallback = FAILURE_REASONS[ANSWER_GENERATION_FALLBACK]
        reason = f"{fallback}\n{reason}" if reason else fallback
    return [verdict, reason or None]


def _stated_verdict(item: EvaluationCaseResult) -> CellValue:
    """回答が述べた判定（#7147）。期待する判定の無い行は空欄、読めなかった行は理由。"""
    reading = item.verdict_reading
    if reading is None:
        return None
    if reading.status != "completed":
        return f"{UNASSESSED_LABEL}（{reading.message}）" if reading.message else UNASSESSED_LABEL
    return reading.stated or VERDICT_UNSTATED_LABEL


def _write_breakdown(sheet: Any, groups: list[tuple[str, str, EvaluationMetrics]]) -> None:
    """判定の値ごとの F1 と、分類ごとの結果（#7147）。"""

    def rate(value: float | None) -> float | str:
        return UNASSESSED_LABEL if value is None else value

    _append(
        sheet,
        ["条件", "種類", "名前", "件数", "正解率・再現率", "適合率", "F1", "回答の正確性"],
    )
    for title, _profile, result in groups:
        for score in result.verdict_summary.scores if result.verdict_summary else ():
            _append(
                sheet,
                [
                    title,
                    "判定",
                    score.verdict,
                    score.expected_count,
                    rate(score.recall),
                    rate(score.precision),
                    score.f1,
                    None,
                ],
            )
        for name, summary in result.group_breakdown.items():
            _append(
                sheet,
                [
                    title,
                    "分類",
                    name or UNGROUPED_LABEL,
                    summary.case_count,
                    rate(summary.metrics.get("verdict_accuracy")),
                    None,
                    rate(summary.verdict_macro_f1),
                    rate(summary.metrics.get("answer_correctness")),
                ],
            )
    _format(sheet, [16, 12, 36, 12, 18, 12, 12, 18])
    for row in sheet.iter_rows(min_row=2, min_col=5):
        for cell in row:
            cell.number_format = "0.0%"


def answer_mode_label(answer_mode: EvaluationAnswerMode | None) -> str:
    """回答の方法の表示（記録の無い古い評価は「未記録」）。"""
    return ANSWER_MODE_LABELS[answer_mode] if answer_mode else ANSWER_MODE_UNRECORDED_LABEL


def _append(sheet: Any, values: list[Any]) -> None:
    sheet.append([ILLEGAL_CHARACTERS_RE.sub("", v) if isinstance(v, str) else v for v in values])
    for cell in sheet[sheet.max_row]:
        if isinstance(cell.value, str):
            cell.value = ILLEGAL_CHARACTERS_RE.sub("", cell.value)
            cell.data_type = "s"
        cell.alignment = Alignment(vertical="top", wrap_text=True)


def _format(sheet: Any, widths: list[int]) -> None:
    sheet.freeze_panes = "B2"
    sheet.auto_filter.ref = sheet.dimensions
    sheet.sheet_view.showGridLines = False
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.print_title_rows = "1:1"
    for cell in sheet[1]:
        cell.font = Font(bold=True)
        cell.fill = PatternFill("solid", fgColor="DDEBF7")
    for index, width in enumerate(widths, 1):
        sheet.column_dimensions[get_column_letter(index)].width = width


def evaluation_results_xlsx(
    metrics: EvaluationMetrics,
    inputs: EvaluationResultExportRequest,
    *,
    partial_of_total: int | None = None,
    evidence: Mapping[str, str] | None = None,
    answer_mode: EvaluationAnswerMode | None = None,
) -> bytes:
    """全ページ分の結果を出す。文字列は式として評価させない。

    `partial_of_total` は途中までの結果（#4208）の全ケースの数で、概要の末尾に範囲を書く。
    「評価の条件」のシートに主条件・比較対象・回答の方法（#5340）を書く。
    """
    workbook = Workbook()
    overview = workbook.active
    assert overview is not None
    overview.title = "概要"
    groups = [("主条件", inputs.profile_name or "主条件", metrics)]
    if metrics.comparison:
        groups.append(
            (
                "比較対象",
                inputs.compare_profile_name or metrics.comparison.search_answer_profile_id,
                metrics.comparison.metrics,
            )
        )
    _append(overview, ["指標", *[title + ": " + profile for title, profile, _ in groups]])
    _append(overview, ["ケース数", *[result.case_count for _, _, result in groups]])
    for key, _, title in METRICS:
        _append(
            overview,
            [
                title,
                *[
                    getattr(result, key) if getattr(result, key) is not None else "未評価"
                    for _, _, result in groups
                ],
            ],
        )
    if any(result.verdict_summary for _, _, result in groups):
        _append(
            overview,
            [
                VERDICT_MACRO_F1_LABEL,
                *[
                    result.verdict_summary.macro_f1 if result.verdict_summary else UNASSESSED_LABEL
                    for _, _, result in groups
                ],
            ],
        )
    if partial_of_total is not None:
        saved = metrics.case_count + (
            metrics.comparison.metrics.case_count if metrics.comparison else 0
        )
        _append(overview, ["途中までの結果", f"全 {partial_of_total} ケースのうち {saved} ケース"])
    conditions = workbook.create_sheet(CONDITIONS_SHEET_TITLE)
    _append(conditions, ["項目", "値"])
    _append(conditions, ["主条件", groups[0][1]])
    _append(conditions, ["比較対象", groups[1][1] if len(groups) > 1 else NO_COMPARISON_LABEL])
    _append(conditions, ["回答の方法", answer_mode_label(answer_mode)])
    _format(conditions, [24, 48])
    if any(result.verdict_summary or result.group_breakdown for _, _, result in groups):
        _write_breakdown(workbook.create_sheet(BREAKDOWN_SHEET_TITLE), groups)
    rows = {row.case_id: row for row in inputs.rows}
    cases = {case.id: case for case in inputs.cases}
    for title, _profile, result in groups:
        sheet = workbook.create_sheet(title + "の結果")
        _append(
            sheet,
            [
                "ケース ID",
                "質問",
                "期待する根拠",
                "標準回答",
                "必須の回答要点",
                *[label for _, _, label in METRICS],
                "この問の合否",
                "判定の理由",
                "状態",
                "失敗理由",
                "Trace",
                "エラー",
                "回答に使用した根拠",
                "期待する判定",
                STATED_VERDICT_LABEL,
                "分類",
            ],
        )
        for item in result.case_results:
            row = rows.get(item.case_id)
            case = cases.get(item.case_id)
            _append(
                sheet,
                [
                    item.case_id,
                    row.question if row else case.query if case else "",
                    "\n".join(row.evidence) if row else "\n".join(item.relevant_document_ids),
                    (case.standard_answer if case else row.standard_answer_preview if row else "")
                    or "",
                    "\n".join(
                        case.required_answer_points
                        if case
                        else row.required_answer_points or []
                        if row
                        else []
                    ),
                    *[_metric_value(item, key) for _, key, _ in METRICS],
                    *_judgement_values(item),
                    CASE_STATUSES.get(item.status, item.status),
                    "\n".join(
                        FAILURE_REASONS.get(reason, reason) for reason in item.failure_reasons
                    ),
                    item.trace_id,
                    item.error_message or "",
                    (evidence or {}).get(item.trace_id, ""),
                    item.verdict_reading.expected
                    if item.verdict_reading
                    else case.expected_verdict
                    if case
                    else None,
                    _stated_verdict(item),
                    item.group,
                ],
            )
            for cell in sheet[sheet.max_row][5 : 5 + len(METRICS)]:
                cell.number_format = "0.0%"
        _format(
            sheet,
            [24, 48, 40, 60, 40, *([20] * len(METRICS)), 12, 60, 12, 36, 36, 48, 60, 18, 24, 18],
        )
    _format(overview, [36, *([36] * len(groups))])
    for row in overview.iter_rows(min_row=3, min_col=2):
        for cell in row:
            cell.number_format = "0.0%"
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def _result_columns(prefix: str) -> list[AppendedColumn]:
    return [
        AppendedColumn(f"{prefix}: 回答", width=_RESULT_COLUMN_WIDTHS["answer"]),
        *[
            AppendedColumn(f"{prefix}: {label}", kind="percent", width=_METRIC_COLUMN_WIDTH)
            for _, _, label in METRICS
        ],
        AppendedColumn(f"{prefix}: この問の合否", width=_RESULT_COLUMN_WIDTHS["status"]),
        AppendedColumn(f"{prefix}: 判定の理由", width=_RESULT_COLUMN_WIDTHS["reason"]),
        AppendedColumn(f"{prefix}: 状態", width=_RESULT_COLUMN_WIDTHS["status"]),
        AppendedColumn(f"{prefix}: 失敗理由", width=_RESULT_COLUMN_WIDTHS["failure"]),
        AppendedColumn(f"{prefix}: Trace", width=_RESULT_COLUMN_WIDTHS["trace"]),
        AppendedColumn(f"{prefix}: エラー", width=_ERROR_COLUMN_WIDTH),
        AppendedColumn(f"{prefix}: 回答に使用した根拠", width=60),
        AppendedColumn(f"{prefix}: {STATED_VERDICT_LABEL}", width=24),
    ]


def _result_values(
    item: EvaluationCaseResult | None, answers: Mapping[str, str], evidence: Mapping[str, str]
) -> list[CellValue]:
    if item is None:
        # 途中までの結果（#4208）で実行していない行。
        blank: list[CellValue] = [None] * (1 + len(METRICS) + 2)
        return [*blank, NOT_RUN_LABEL, None, None, None, None, None]
    answer: str | None = answers.get(item.trace_id)
    if answer is None and item.status == "success":
        answer = ANSWER_RECORD_MISSING_LABEL
    metrics: list[CellValue] = [_metric_value(item, key) for _, key, _ in METRICS]
    return [
        answer,
        *metrics,
        *_judgement_values(item),
        CASE_STATUSES.get(item.status, item.status),
        "\n".join(FAILURE_REASONS.get(reason, reason) for reason in item.failure_reasons) or None,
        item.trace_id,
        item.error_message,
        evidence.get(item.trace_id) or None,
        _stated_verdict(item),
    ]


def evaluation_workbook_with_results(
    data: bytes,
    metrics: EvaluationMetrics,
    answers: Mapping[str, str],
    *,
    evidence: Mapping[str, str] | None = None,
    answer_mode: EvaluationAnswerMode | None = None,
) -> bytes:
    """アップロードした Excel のケースの行の右に、結果の列を足したファイルを返す。

    行はケースの ID（行番号から決まる。`evaluation_case_id`）で決め、質問の文字では探さない。結果の
    無い行（途中までの結果）は状態を「未実行」にする。`answers` は trace の ID → 回答の本文。
    列の見出しには回答の方法（#5340。「評価結果（チャット）」）を入れる。記録の無い古い評価は
    方法を入れない。
    """
    parsed = parse_evaluation_workbook(data)
    if parsed.sheet_title is None or not parsed.rows:
        raise XlsxAppendError("ケースのシートを読めません。")
    groups = [("主条件", metrics)]
    if metrics.comparison:
        groups.append(("比較対象", metrics.comparison.metrics))
    mode = ANSWER_MODE_LABELS[answer_mode] if answer_mode else None
    columns: list[AppendedColumn] = []
    for title, _result in groups:
        labels = [label for label in (title if metrics.comparison else None, mode) if label]
        columns.extend(
            _result_columns(f"評価結果（{'・'.join(labels)}）" if labels else "評価結果")
        )
    by_case = [{item.case_id: item for item in result.case_results} for _, result in groups]
    rows: dict[int, list[CellValue]] = {}
    for row in parsed.rows:
        case_id = evaluation_case_id(row.row)
        rows[row.row] = [
            value
            for results in by_case
            for value in _result_values(results.get(case_id), answers, evidence or {})
        ]
    return append_columns(data, sheet_title=parsed.sheet_title, columns=columns, rows=rows)
