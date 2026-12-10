"""工程の span の表示用のデータ（処理の経過は trace の投影。#3226）。

処理の経過の行は span（`pr_backend_core.observability.tracing`）で、工程を測る span に
表示用のデータ（`SpanDisplay`: 種類 `kind`・名前の値 `params`・開いて見る詳細
`details`）を付ける。種類と値は、画面の工程の定義（`frontend/src/lib/chat-progress.ts`
の `CHAT_PROGRESS_DEFINITIONS`）が名前・計測値を付けるときの key で、次の 2 つにする。

- 回答フローの工程（`rag_engine` の `_execution_step` の span `rag.engine.stage`）:
  種類 ``answer_step``。値は工程名 ``name``・
  LLM の回数 ``llm_calls``（送り直しで送信が多ければ ``llm_sends``）・結果の説明
  ``note``（「該当なし」など）。
- 回答フローの外の工程（会話を踏まえた質問の書き換え・質問から条件の読み取り・
  回答の安全チェック・回答の記録の保存）: 工程の名前（``history_rewrite`` など）を
  種類にする。

全体を包む工程（`answer` / `evidence` / `retrieval`）と技術の span（モデルの呼び出し・埋め込み・
並べ替え）は種類を付けず、画面が共通の規則（段の名前・技術の span の名前）で名前を付ける。

工程の利用者向けの名前（名詞。RAG の画面と同じ文言）は、共通の span の表の書き手が
`span_display_name` で span の名前の値 ``display_name`` に書く（#3272）。別の製品の画面
（Agent の実行の詳細）は RAG の工程の定義を持たず、この名前をそのまま出す。
"""

from __future__ import annotations

import re
from collections.abc import Mapping

from pr_backend_core.chat_progress import ChatProgressStepDetails, chat_progress_details
from pr_backend_core.observability.tracing import SpanUpdate

from app.rag.step_details import step_details_model

# 回答フローの工程の種類（値の ``name`` が工程名）。
ANSWER_STEP_KIND = "answer_step"

# 回答フローの外の工程のうち、種類を付けるもの（工程の名前を種類にする）。
PIPELINE_STEP_KINDS: frozenset[str] = frozenset(
    {
        "history_rewrite",
        "approved_faq_candidates",
        "clarification_candidates",
        "small_talk_reply",
        "approved_faq_answer",
        "query_guardrail",
        "answer_guardrail",
        "answer_record_save",
    }
)

# 工程の失敗の詳細の行（段を開いて見る。利用者向けの短い要約とコード。#2342）。
_STEP_FAILURE_SUMMARY: Mapping[str, str] = {
    "answer_record_save": "回答の記録をデータベースに保存できませんでした。回答は表示しています。",
}
_STEP_FAILURE_DEFAULT = "この工程でエラーが発生しました。"

# 回答の記録の工程の状態のうち、結果の説明ではないもの（完了・例外で中断）。
_PLAIN_STEP_STATUSES: frozenset[str] = frozenset(
    {"", "complete", "completed", "done", "ok", "skipped", "failed", "エラーで中断"}
)
# 例外で止まった工程の状態（`rag_engine` の `_execution_step`）。
ANSWER_STEP_FAILED_STATUS = "エラーで中断"

type DisplayParams = dict[str, str | int | float | bool]

# 進捗の工程（SSE の `stage`。span の属性 `pr.stage`）の利用者向けの名前。時間切れの文言（ERROR
# として保存する回答・SSE の error event・MCP の 504）と、span に書く工程の名前（#3272）に使う。
# 画面の進捗の表示名は frontend の i18n（`search.stage.*`。`src/lib/answer-progress.ts`）と同じ
# 名前にする（frontend の `answer-process.test.ts` が照合する）。
ANSWER_STAGE_LABELS: dict[str, str] = {
    "retrieval": "文書から根拠の候補を検索する",
    "history_rewrite": "質問を補い、検索が要るかを分ける",
    "approved_faq_candidates": "登録済み Q&A の候補を探す",
    "clarification_candidates": "確認の候補を作る",
    "small_talk_reply": "検索せずに短く応じる",
    "approved_faq_answer": "選んだ登録済み Q&A の回答を返す",
    "attachment_evidence": "会話の添付から根拠を選ぶ",
    "answer": "質問の条件を整理して回答を作る",
    "evidence": "質問の条件を整理して根拠を探す",
    "query_guardrail": "質問に安全上の問題がないか検査する",
    "answer_guardrail": "回答に安全上の問題がないか検査する",
    "answer_record_save": "質問と回答と根拠の記録を保存する",
    "chat_message_save": "回答を会話に保存する",
}
# 回答フローの工程名（`rag_engine` の `_execution_step`）→ 利用者向けの名前（#2096）。画面の
# `frontend/src/lib/answer-process.ts` の `answerStepDisplayName`（i18n の `answer.step.*`）と
# 同じ名前にする（frontend の `answer-process.test.ts` が照合する）。工程名はログ・記録の識別に
# 使うので変えない。
ANSWER_STEP_DISPLAY_NAMES: dict[str, str] = {
    "質問の理解": "質問から対象と条件を読み取る",
    "用語・同義語の確認": "一致する用語の別名を検索文に加える",
    "検索文をまとめ、検索語を作る": "検索文をまとめ、検索語を作る",
    "用語・同義語による検索文の追加": "用語・同義語による検索文の追加",
    "質問に足す文の追加": "プロファイルの文を質問に足す",
    "回答生成での用語・同義語の使用": "回答生成での用語・同義語の使用",
    "検索文と検索語の確定": "検索文をまとめ、検索語を作る",
    "回答生成フロー": "根拠を検索して回答を作る",
    "根拠検索フロー": "回答に使う根拠を検索する",
    "文書検索": "検索文から根拠の候補を集める",
    "Rerank": "質問との関連度で候補を並べ替える",
    "文脈の追加": "取得済みの根拠に文脈を加える",
    "画面の選択": "質問に関係する画面を目録から選ぶ",
    "章節の拡張": "関係する章節の原文を根拠に加える",
    "回答に添付する画像": "回答モデルへ渡す根拠画像を準備する",
    "回答文の生成と引用の確認": "回答文を作る",
    "文書ごとの上限": "1 つの文書から採る候補を上限までにする",
    "検索結果の統合（RRF）": "検索結果の統合（RRF）",
    "追加の検索結果統合": "追加の検索結果統合",
    "ベクトル検索": "質問に意味が近い文書の箇所を探す",
    "全文検索": "検索語を含む文書の箇所を探す",
    "検索対象のチャンクの読み込み": "検索対象の文書片を読み込む",
    "要約・抽出値の原文の読み込み": "要約と抽出値の出典の原文を読む",
    "文書の多様性を補う候補の追加": "文書の偏りを補う候補を加える",
    "前後の文脈の読み込み": "根拠の前後の文脈を読み込む",
    "文脈の補完": "根拠ごとに章節・親・前後のどれかで文脈を補う",
    "参照先の根拠の追加": "文書が参照する箇所の根拠を加える",
    "実体・別名による検索拡張": "対象の名前と別名で関連する根拠を探す",
    "根拠の図の切り出し": "根拠の位置から図を切り出す",
    "文書の先頭ページの読み込み": "文書の先頭ページを読み込む",
    # Wiki の段（チャットの Wiki の経路 `wiki_retrieval`・Wiki 検索 `wiki_explorer`。#6247）。
    "Wiki: キーワードの検索": "Wiki: キーワードの検索",
    "Wiki: 目録の読み込み": "Wiki: 目録の読み込み",
    "Wiki: 質問のベクトル化": "Wiki: 質問のベクトル化",
    "Wiki: 案内の候補の検索": "Wiki: 案内の候補の検索",
    "Wiki: 起点の再ランキング": "Wiki: 起点の再ランキング",
    "Wiki: 依存の辿り": "Wiki: 依存の辿り",
    "Wiki: 原文の読み込み": "Wiki: 原文の読み込み",
    "Wiki: 要約と関係の読み込み": "Wiki: 要約と関係の読み込み",
}
# Wiki で選んだ原文の読み込みの段（チャットの Wiki の経路と、選んだ原文からのチャットで同じ名前）。
WIKI_SOURCE_READ_STEP = "Wiki: 原文の読み込み"
_STEP_ATTEMPT = re.compile(r"（(\d+)回目）$")
ANSWER_STAGE_BEFORE_START_LABEL = "検索の準備"
ANSWER_STAGE_UNKNOWN_LABEL = "処理"


def answer_step_display_name(name: str) -> str:
    """回答フローの工程名の利用者向けの名前（回数つきは「文書の検索（2 回目）」の形）。"""
    value = name.strip()
    if not value:
        return ANSWER_STAGE_UNKNOWN_LABEL
    if value in ANSWER_STEP_DISPLAY_NAMES:
        return ANSWER_STEP_DISPLAY_NAMES[value]
    attempt = _STEP_ATTEMPT.search(value)
    base = value[: attempt.start()] if attempt else value
    if attempt is None or base not in ANSWER_STEP_DISPLAY_NAMES:
        return value
    return f"{ANSWER_STEP_DISPLAY_NAMES[base]}（{attempt.group(1)} 回目）"


def span_display_name(update: SpanUpdate) -> str | None:
    """RAG の span の利用者向けの名前（名詞。RAG の画面の工程の名前と同じ。#3272）。

    回答フローの工程（種類 ``answer_step``）は工程名から、回答フローの外の工程と全体を包む工程は
    段（``pr.stage``）から決める。技術の span・知らない段は None（画面が共通の規則で名前を付ける）。
    """
    display = update.display
    if display is not None and display.kind == ANSWER_STEP_KIND:
        name = (display.params or {}).get("name")
        return answer_step_display_name(name) if isinstance(name, str) and name.strip() else None
    stage = update.attributes.get("pr.stage")
    return ANSWER_STAGE_LABELS.get(stage) if isinstance(stage, str) else None


def answer_step_params(values: Mapping[str, object]) -> DisplayParams:
    """回答フローの工程の記録の値（工程名・LLM の回数・送信の回数・状態）を表示の値にする。

    LLM の回数は 1 回以上のときだけ、送信の回数は呼び出しより多いときだけ（#2966）、
    結果の説明は完了・スキップ・中断の状態名以外のときだけ入れる。
    """
    params: DisplayParams = {}
    name = values.get("name")
    if isinstance(name, str) and name.strip():
        params["name"] = name.strip()
    llm_calls = values.get("llm_calls")
    if isinstance(llm_calls, int) and not isinstance(llm_calls, bool) and llm_calls > 0:
        params["llm_calls"] = llm_calls
        llm_sends = values.get("llm_sends")
        if isinstance(llm_sends, int) and not isinstance(llm_sends, bool) and llm_sends > llm_calls:
            params["llm_sends"] = llm_sends
    accepted = values.get("accepted")
    if isinstance(accepted, bool):
        params["accepted"] = accepted
    round_number = values.get("round")
    if isinstance(round_number, int) and not isinstance(round_number, bool) and round_number > 0:
        params["round"] = round_number
    # 本文を保存しない場合も、工程の設定上限と実績を保持する。
    for key in (
        "result_count",
        "depth",
        "max_extra",
        "new_document_limit",
        "present_document_limit",
        "inspected_count",
        "eligible_count",
        "added_count",
        "added_document_count",
        "new_document_count",
        "present_document_count",
        "before_count",
        "after_count",
    ):
        value = values.get(key)
        if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
            params[key] = value
    for key in ("enabled", "condition_met"):
        if isinstance(value := values.get(key), bool):
            params[key] = value
    if isinstance(reused := values.get("reused"), bool):
        params["reused"] = reused
    if isinstance(limit_reached := values.get("limit_reached"), bool):
        params["limit_reached"] = limit_reached
    if isinstance(execution_kind := values.get("execution_kind"), str) and execution_kind in {
        "decision",
        "processing",
    }:
        params["execution_kind"] = execution_kind
    if isinstance(reason := values.get("reason_code"), str) and reason:
        params["reason_code"] = reason
    note = str(values.get("status") or "").strip()
    if note not in _PLAIN_STEP_STATUSES:
        params["note"] = note
    return params


def failure_details(
    kind: str | None,
    attributes: Mapping[str, object] | None = None,
    *,
    base: ChatProgressStepDetails | None = None,
) -> ChatProgressStepDetails | None:
    """失敗した工程の詳細（短い要約とエラーの種類・コード。#2342）。

    例外の本文は入れない（ORA のメッセージ・業務データを出さない）。工程の詳細（``base``）
    があれば、見出しと値はそのまま残し、行の先頭に要約を足す。
    """
    lines = [_STEP_FAILURE_SUMMARY.get(kind or "", _STEP_FAILURE_DEFAULT)]
    values = attributes or {}
    error_type = values.get("error_type")
    error_code = values.get("error_code")
    if isinstance(error_type, str) and error_type:
        lines.append(f"エラーの種類: {error_type}")
    if isinstance(error_code, str | int) and not isinstance(error_code, bool) and str(error_code):
        lines.append(f"エラーコード: {error_code}")
    if base is None:
        return chat_progress_details(lines=lines)
    return chat_progress_details(
        fields=[(field.label, field.value, bool(field.mono)) for field in base.fields],
        lines=[*lines, *base.lines],
        code=[(block.label, block.text, block.language) for block in base.code],
        truncated=bool(base.truncated),
    )


def answer_step_details(details: object, *, failed: bool = False) -> ChatProgressStepDetails | None:
    """回答フローの工程の詳細（`rag_engine` の構造化した詳細）。

    失敗した工程は要約の行を先頭に足す。
    """
    model = step_details_model(details)
    return failure_details(ANSWER_STEP_KIND, base=model) if failed else model
