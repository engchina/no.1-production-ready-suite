import { FlaskConical, Sparkles } from "lucide-react";
import { useState } from "react";

import {
  MessageText,
  ApiErrorBanner,
  Banner,
  Button,
  FieldActionRow,
  FieldError,
  ProcessingIndicator,
  TextareaField,
  isSubmitEnter,
} from "@production-ready/ui";

import { CitationCard } from "@production-ready/system-settings/rag-screens/search/CitationCard";
import { AnswerText } from "@production-ready/system-settings/rag-screens/search/AnswerText";
import { useAuth } from "@/components/security/AuthProvider";
import type { SupportGuideDraftTryData } from "@/lib/api";
import { citationCountLabel } from "@production-ready/system-settings/rag-screens/lib/chunk-metadata";
import { canViewDocumentSource } from "@production-ready/system-settings/rag-screens/lib/document-view";
import { t } from "@/lib/i18n";
import { useTrySupportGuideDraft } from "@/lib/queries";

/**
 * 保存した下書きで試しに答える（#1288）。公開の版は変えず、試した回答は利用者の回答の履歴・
 * フィードバック・評価に入らない（backend が回答の記録に印を残して外す）。
 *
 * 試すのは保存した下書き（`draft_revision`）なので、未保存の変更があるときは押せない。結果は操作の行の直下に出し、次に試すまで残す（UX 契約 messaging.md §10）。
 */
export function SupportGuideDraftTry({
  searchAnswerProfileId,
  guideId,
  draftRevision,
  dirty,
  disabled,
}: {
  searchAnswerProfileId: string;
  guideId: string;
  draftRevision: number;
  dirty: boolean;
  disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const [queryError, setQueryError] = useState<string | null>(null);
  const run = useTrySupportGuideDraft(searchAnswerProfileId);
  const result = run.data ?? null;
  const inputId = `support-guide-try-query-${guideId}`;

  const submit = () => {
    if (run.isPending || dirty || disabled) return;
    if (!query.trim()) {
      setQueryError(t("supportGuides.check.required", { field: t("supportGuides.try.query") }));
      document.getElementById(inputId)?.focus();
      return;
    }
    setQueryError(null);
    run.mutate({
      guideId,
      query: query.trim(),
      draftRevision,
    });
  };

  return (
    <div className="min-w-0 space-y-block" data-testid="support-guide-try">
      <FieldActionRow
        actions={
          <Button
            icon={FlaskConical}
            loading={run.isPending}
            disabled={dirty || disabled}
            onClick={submit}
            data-testid="support-guide-try-run"
          >
            {t("supportGuides.try.run")}
          </Button>
        }
        footer={
          queryError ? (
            <FieldError id={`${inputId}-error`} message={queryError} />
          ) : dirty ? (
            <p className="text-xs text-fg-muted" data-testid="support-guide-try-save-first">
              <MessageText text={t("supportGuides.try.saveFirst")} />
            </p>
          ) : null
        }
      >
        {/* Enter で試し、Shift+Enter で改行する（IME の変換を確定する Enter では試さない）。 */}
        <TextareaField
          id={inputId}
          width="full"
          label={t("supportGuides.try.query")}
          value={query}
          rows={2}
          maxLength={2000}
          required
          placeholder={t("supportGuides.try.queryPlaceholder")}
          disabled={run.isPending}
          aria-invalid={queryError ? true : undefined}
          aria-describedby={queryError ? `${inputId}-error` : undefined}
          onChange={(event) => {
            setQuery(event.target.value);
            setQueryError(null);
          }}
          onKeyDown={(event) => {
            if (isSubmitEnter(event) && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
        />
      </FieldActionRow>

      <div aria-live="polite" className="space-y-block" data-testid="support-guide-try-result">
        {run.isPending ? (
          <ProcessingIndicator
            active
            label={t("supportGuides.try.running")}
            operationKey={`support-guide-try-${guideId}`}
            placement="action"
            activityIcon="none"
            testId="support-guide-try-processing"
          />
        ) : run.isError ? (
          <ApiErrorBanner
            error={run.error}
            fallback={t("supportGuides.try.error")}
            testId="support-guide-try-error"
          />
        ) : result ? (
          <DraftTryResult result={result} />
        ) : null}
      </div>
    </div>
  );
}

function DraftTryResult({ result }: { result: SupportGuideDraftTryData }) {
  // この画面の権限（`menu.search_answer_profiles`）だけでは原文を読めないので、根拠は抜粋だけを見せる（D-7644）。
  const canPreview = canViewDocumentSource(useAuth().hasPermission);
  const guide = result.guide;
  const seconds = (result.elapsed_ms / 1000).toFixed(1);
  const title = result.guide_used
    ? t("supportGuides.try.used")
    : guide
      ? t("supportGuides.try.usedOther", { title: guide.title })
      : t("supportGuides.try.unused");
  return (
    <div className="min-w-0 space-y-block" data-testid="support-guide-try-answer">
      <Banner severity={result.guide_used ? "info" : "warning"} title={title}>
        <div className="space-y-text">
          {result.guide_used ? null : <p>{t("supportGuides.try.unusedHint")}</p>}
          <p className="tnum">{t("supportGuides.try.duration", { seconds })}</p>
        </div>
      </Banner>

      {guide && result.guide_used ? (
        <dl className="grid min-w-0 gap-x-block gap-y-action text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
          {guide.known_conditions.length > 0 ? (
            <>
              <dt className="text-xs font-medium text-fg-muted">{t("supportGuides.try.known")}</dt>
              <dd className="min-w-0 break-words text-fg" data-testid="support-guide-try-known">
                {guide.known_conditions
                  .map((item) =>
                    t("supportGuides.try.conditionValue", { label: item.label, value: item.value ?? "" }),
                  )
                  .join(t("supportGuides.try.separator"))}
              </dd>
            </>
          ) : null}
          {guide.unknown_conditions.length > 0 ? (
            <>
              <dt className="text-xs font-medium text-fg-muted">{t("supportGuides.try.unknown")}</dt>
              <dd className="min-w-0 break-words text-fg" data-testid="support-guide-try-unknown">
                {guide.unknown_conditions
                  .map((item) => item.label)
                  .join(t("supportGuides.try.separator"))}
              </dd>
            </>
          ) : null}
        </dl>
      ) : null}

      <section className="min-w-0 space-y-action rounded-md border border-border bg-surface p-frame">
        <h5 className="flex items-center gap-action text-sm font-semibold text-fg">
          <Sparkles size={16} className="text-accent-fg" aria-hidden />
          {t("supportGuides.try.answer")}
        </h5>
        <AnswerText text={result.answer} citations={canPreview ? result.citations : []} />
        {result.notice ? (
          <Banner severity="info" title={t("answer.notice.label")}>
            <p className="whitespace-pre-wrap break-words">{result.notice}</p>
          </Banner>
        ) : null}
      </section>

      {result.citations.length > 0 ? (
        <section className="min-w-0 space-y-action">
          <h5 className="text-sm font-semibold text-fg">
            {citationCountLabel(result.citations)}
          </h5>
          {/* trace_id を渡さない（試した回答にはフィードバックを付けない）。 */}
          <ul className="bounded-scroll-area-lg space-y-action pr-text">
            {result.citations.map((chunk, index) => (
              <CitationCard key={chunk.chunk_id} chunk={chunk} index={index} sourceKind="answer" preview={canPreview} />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
