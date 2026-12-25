import { MessageText, Banner, CombinedBanner, RunUsedModels, type CombinedBannerItem } from "@production-ready/ui";
import { answerCitationMissing, answerFromApprovedFaq, parseAnswerDiagnostics, responseModelsText } from "@/lib/answer-diagnostics";
import { t } from "@/lib/i18n";

/**
 * 処理の詳細に出す、回答時点のモデルの記録。補助の工程が縮退した回答は、その工程の名前も出す。
 */
export function AnswerDetailsPanel({ diagnostics, recordedModels = [] }: { diagnostics: unknown; recordedModels?: readonly string[] }) {
  const data = parseAnswerDiagnostics(diagnostics);
  const models = [
    ...(data?.models.llm ? [{ label: t("search.answerDetails.model.llm"), value: data.models.llm.label, title: data.models.llm.modelId, modelId: data.models.llm.modelId }] : []),
    // provider が応答で返したモデル（#5699）。上の LLM は要求したモデル（登録名）。
    ...(data?.models.llm ? [{ label: t("search.answerDetails.model.responded"), value: responseModelsText(data.models.llm), valueKind: data.models.llm.responseModelIds?.length ? "identifier" as const : "displayName" as const }] : []),
    ...(data?.models.embedding ? [{ label: t("search.answerDetails.model.embedding"), value: data.models.embedding, valueKind: "identifier" as const }] : []),
    ...(data?.models.rerank ? [{ label: t("search.answerDetails.model.rerank"), value: data.models.rerank, valueKind: "identifier" as const }] : []),
  ];
  const used = <RunUsedModels models={[...models, ...recordedModels.map(value => ({ label: t("search.answerDetails.model.llm"), value, valueKind: "identifier" as const }))]} />;
  const degradedSteps = data?.degradedSteps ?? [];
  const retrievalCounts = data?.retrievalCounts ?? null;
  if (degradedSteps.length === 0 && !retrievalCounts) return used;
  return (
    <div className="grid min-w-0 gap-2">
      {used}
      {retrievalCounts ? (
        // 検索の件数（#4735）。内訳と点数は出さない。
        <p className="text-xs leading-5 text-fg-muted" data-testid="answer-retrieval-counts">
          {t("search.answerDetails.retrievalCounts", retrievalCounts)}
        </p>
      ) : null}
      {degradedSteps.length > 0 ? (
        // 失敗して省いた補助の工程（#4681）。回答の本文には出さない。
        <div data-testid="answer-degraded-steps">
          <Banner severity="warning" title={t("search.answerDetails.degraded.title")}>
            <p>{t("search.answerDetails.degraded.hint")}</p>
            <ul className="mt-1 list-disc pl-5">
              {degradedSteps.map((label) => (
                <li key={label}>{label}</li>
              ))}
            </ul>
          </Banner>
        </div>
      ) : null}
    </div>
  );
}

/**
 * 回答を読むときに要る案内（登録済みQ&Aの回答・公開の業務ガイドを読めなかった・資料では決まらない値がある）。
 * 回答の本文の下に出す（「詳細」に畳まない。#2096）。同じ回答の案内（安全チェックの注意など）は `extra` で渡し、
 * 1 つの枠にまとめる（同じ回答の案内の枠は 1 つ。messaging.md §3.4.3。#5183）。
 */
export function AnswerNotices({
  diagnostics,
  savedMessage = null,
  extra = [],
}: {
  diagnostics: unknown;
  savedMessage?: unknown;
  extra?: ReadonlyArray<CombinedBannerItem | null | false | undefined>;
}) {
  return <CombinedBanner testId="answer-notices" items={[...answerNoticeItems(diagnostics, savedMessage), ...extra]} />;
}

/**
 * 資料で答えた本文に、再試行の後も引用の印が無かった回答の案内（#5391）。取得した資料を引用とは見せず、根拠の一覧で
 * 確かめてもらう。チャット・RAG 検索・実行履歴の回答の下に出す。該当しなければ null。
 */
export function citationMissingNoticeItem(diagnostics: unknown, savedMessage: unknown = null): CombinedBannerItem | null {
  if (!answerCitationMissing(diagnostics, savedMessage)) return null;
  return {
    id: "citation-missing",
    severity: "warning",
    title: t("search.answerDetails.citationMissing.title"),
    testId: "answer-citation-missing",
    children: <p><MessageText text={t("search.answerDetails.citationMissing.body")} /></p>,
  };
}

/** 回答の診断から、回答を読むときに要る案内の項目を作る。 */
export function answerNoticeItems(diagnostics: unknown, savedMessage: unknown = null): CombinedBannerItem[] {
  const data = parseAnswerDiagnostics(diagnostics);
  // 利用者が選んだ登録済みQ&Aの回答をそのまま返した回答（保存した回答は会話のメッセージから読む。#5107）。
  const fromFaq = answerFromApprovedFaq(diagnostics, savedMessage);
  const items: CombinedBannerItem[] = [];
  if (fromFaq) {
    // 検索と回答の生成をしていないこと（引用が無い理由）を、見出しと文で示す。
    items.push({
      id: "faq-direct",
      severity: "info",
      title: t("search.answerDetails.faqDirect.title"),
      testId: "answer-faq-direct",
      children: <p className="break-words">{t("search.answerDetails.faqDirect.body")}</p>,
    });
  }
  const citationMissing = citationMissingNoticeItem(diagnostics, savedMessage);
  if (citationMissing) items.push(citationMissing);
  if (data?.guideLoadFailed) {
    // 公開の業務ガイドを読めず、使わずに答えた（ガイドが無かったときと区別する。#1278 / #1287）。
    items.push({
      id: "guide-load-failed",
      severity: "warning",
      title: t("search.answerDetails.guideLoadFailed.title"),
      testId: "answer-guide-load-failed",
      children: <p><MessageText text={t("search.answerDetails.guideLoadFailed.body")} /></p>,
    });
  }
  if (data && (data.externalDataRequired || data.externalDataItems.length)) {
    // 資料では決まらない値（rag_poc の「外部データ確認」。#651）。
    items.push({
      id: "external-data",
      severity: "warning",
      title: t("search.answerDetails.externalData.title"),
      testId: "answer-external-data",
      children: (
        <>
          <p><MessageText text={t("search.answerDetails.externalData.hint")} /></p>
          {data.externalDataItems.length ? (
            <ul className="mt-1 list-disc pl-5">
              {data.externalDataItems.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : null}
        </>
      ),
    });
  }
  return items;
}
