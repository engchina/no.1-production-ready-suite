import { CircleCheck, CircleHelp, ListChecks, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { AnswerGuide } from "@production-ready/system-settings/rag-screens/lib/answer-diagnostics";
import { t } from "@/lib/i18n";

/**
 * 回答に使った業務ガイドの条件の状態（#1287・#7229）。どの条件を分かっているものとして答えたか（値と出所）と、
 * 何が分からなかったかを出す。業務ガイドの名前と版は回答の詳細の見出しのバッジが出すので、ここでは重ねない。
 */
export function AnswerGuideConditions({ guide }: { guide: AnswerGuide }) {
  if (!guide.known.length && !guide.unknown.length) return null;
  return (
    <section
      className="space-y-block rounded-md border border-border bg-surface p-frame"
      aria-label={t("search.answerDetails.guideConditions.title")}
      data-testid="answer-guide-conditions"
    >
      <p className="flex items-center gap-action text-xs font-medium text-fg-muted">
        <ListChecks size={14} aria-hidden />
        {t("search.answerDetails.guideConditions.title")}
      </p>
      {guide.known.length ? (
        <ConditionGroup
          testId="guide-conditions-known"
          icon={CircleCheck}
          iconClassName="text-success-fg"
          title={t("search.answerDetails.guideConditions.known", { count: guide.known.length })}
        >
          {guide.known.map((item) => (
            <li key={item.id} className="break-words">
              <span className="text-fg-muted">{item.label}: </span>
              <span className="font-medium text-fg">{item.value}</span>
              {item.source ? (
                <span className="text-xs text-fg-muted">
                  {t("search.answerDetails.guideConditions.sourceSuffix", {
                    source: t(`search.answerDetails.guideConditions.source.${item.source}`),
                  })}
                </span>
              ) : null}
            </li>
          ))}
        </ConditionGroup>
      ) : null}
      {guide.unknown.length ? (
        <ConditionGroup
          testId="guide-conditions-unknown"
          icon={CircleHelp}
          iconClassName="text-warning-fg"
          title={t("search.answerDetails.guideConditions.unknown", { count: guide.unknown.length })}
        >
          {guide.unknown.map((item) => (
            <li key={item.id} className="break-words">
              <span className="font-medium text-fg">{item.label}</span>
            </li>
          ))}
        </ConditionGroup>
      ) : null}
    </section>
  );
}

function ConditionGroup({
  testId,
  icon: Icon,
  iconClassName,
  title,
  children,
}: {
  testId: string;
  icon: LucideIcon;
  iconClassName: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <div data-testid={testId} className="space-y-text">
      {/* 状態は色だけでなく、アイコンと見出しの文で示す。 */}
      <p className="flex items-center gap-action text-xs font-semibold text-fg">
        <Icon size={14} className={`shrink-0 ${iconClassName}`} aria-hidden />
        {title}
      </p>
      <ul className="space-y-text pl-5 text-sm leading-relaxed">{children}</ul>
    </div>
  );
}
