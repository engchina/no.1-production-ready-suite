import { useState } from "react";
import { ClampedText, Disclosure, MarkdownText } from "@production-ready/ui";

import { t } from "@/lib/i18n";

/**
 * 一覧のツールの説明（#7681）。説明はモデルに渡す Markdown の全文なので、一覧には先頭の段落を 2 行まで出し、
 * 続きがあるときだけ同じ場所で全文を開けるようにする。全文は右の詳細（ツール）では `MarkdownText` で直接出す。
 */
export function ToolDescription({ name, text }: { name: string; text: string }) {
  const [clamped, setClamped] = useState(false);
  const full = text.trim();
  const [summary] = full.split(/\n\s*\n/, 1);
  if (!full) return null;
  return (
    <div className="min-w-0 space-y-text" data-tool-description="">
      <ClampedText text={summary} onClampedChange={setClamped} className="text-xs leading-5 text-fg-muted" />
      {clamped || summary !== full ? (
        <Disclosure
          variant="plain"
          size="sm"
          summary={t("tool.fullDescription")}
          summaryProps={{ "aria-label": `${name}: ${t("tool.fullDescription")}` }}
        >
          <MarkdownText text={full} headingLevel={3} className="text-xs text-fg" />
        </Disclosure>
      ) : null}
    </div>
  );
}
