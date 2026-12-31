import type { SupportGuideContent } from "@/lib/api";
import { t } from "@/lib/i18n";
import { referenceLocation } from "@/lib/support-guide-form";

/** 業務ガイドの内容を読むだけの表示（公開の履歴の「この版を見る」）。 */
export function SupportGuideContentView({ content }: { content: SupportGuideContent }) {
  const options = new Map(
    content.questions.flatMap((question) =>
      question.options.map((option) => [`${question.id}:${option.id}`, option.label] as const),
    ),
  );
  return (
    <dl className="min-w-0 space-y-block text-sm text-fg" data-testid="support-guide-content">
      <Item label={t("supportGuides.field.title")}>{content.title}</Item>
      {content.when_to_use ? (
        <Item label={t("supportGuides.field.whenToUse")}>{content.when_to_use}</Item>
      ) : null}
      {content.questions.length > 0 ? (
        <Item label={t("supportGuides.section.questions")}>
          <ul className="list-disc space-y-text pl-5">
            {content.questions.map((question) => (
              <li key={question.id}>
                {question.question}（{question.options.map((option) => option.label).join("／")}）
              </li>
            ))}
          </ul>
        </Item>
      ) : null}
      <Item label={t("supportGuides.section.steps")}>
        <ol className="list-decimal space-y-action pl-5">
          {content.steps.map((step) => (
            <li key={step.id}>
              {step.instruction}
              {step.cases.length > 0 ? (
                <Note label={t("supportGuides.field.cases")}>
                  {step.cases.map((item) => options.get(`${item.question_id}:${item.option_id}`)).join("／")}
                </Note>
              ) : null}
              {step.references.map((reference) => {
                const location = referenceLocation(reference);
                return (
                  <Note key={reference.document_id} label={t("supportGuides.field.references")}>
                    {reference.title || reference.document_id}
                    {location ? `（${location}）` : ""}
                  </Note>
                );
              })}
            </li>
          ))}
        </ol>
      </Item>
      {content.handoff ? <Item label={t("supportGuides.field.handoff")}>{content.handoff}</Item> : null}
    </dl>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-text min-w-0">
      <dt className="text-xs font-medium text-fg-muted">{label}</dt>
      <dd className="whitespace-pre-wrap break-words">{children}</dd>
    </div>
  );
}

function Note({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <span className="block text-xs text-fg-muted">
      {label}: {children}
    </span>
  );
}
