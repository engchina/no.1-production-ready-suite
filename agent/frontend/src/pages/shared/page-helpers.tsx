import { DISPLAY_DATE_TIME, formatDisplayDateTime } from "@production-ready/ui";
import { JsonPreview } from "@production-ready/system-settings/agent-chat";

// 複数の画面で使う小さな表示の部品と helper（旧 AgentRuntimePages.tsx から分けた。#818）。

/** 送信に失敗したとき、最初のエラーの欄へフォーカスを移す（UX 契約 messaging.md §3.2.1）。 */
export function focusField(id: string): void {
  document.getElementById(id)?.focus();
}

export function JsonPanel({ title, value }: { title: string; value: unknown }) {
  return (
    <div className="min-w-0 space-y-text">
      <p className="text-xs font-medium text-fg-muted">{title}</p>
      <JsonPreview value={value} label={title} />
    </div>
  );
}

export function formatDate(value: string) {
  return formatDisplayDateTime(value, DISPLAY_DATE_TIME);
}
