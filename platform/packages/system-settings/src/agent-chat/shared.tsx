import { formatPaginationNumber, type PaginationLabels } from "@production-ready/ui";

import type { ToolCall } from "./api";
import { t } from "./messages";
import { sandboxFileNames } from "./run-history";

/**
 * 共通の Pagination / OffsetPagination / PagedDataTable に渡す Agent の文言（件数の範囲・ページ番号の入力・
 * 最初へ / 前へ / 次へ / 最後へ・表示件数。i18n。#1891）。数値は共通の `formatPaginationNumber`（3 製品で同じ書式）。
 */
export function agentPaginationLabels(): PaginationLabels {
  const n = formatPaginationNumber;
  return {
    summary: ({ start, end, total }) => t("pager.range", { start: n(start), end: n(end), total: n(total) }),
    pageIndicator: (page, total) => t("pager.page", { page: n(page), total: n(total) }),
    pageCount: (total) => t("pager.pageCount", { total: n(total) }),
    cursorPage: (page) => t("pager.cursorPage", { page: n(page) }),
    pageInput: t("pager.pageInput"),
    pageOutOfRange: (total) => t("pager.outOfRange", { total: n(total) }),
    first: t("pager.first"),
    prev: t("pager.prev"),
    next: t("pager.next"),
    last: t("pager.last"),
    pageSize: t("pager.pageSize"),
    pageSizeOption: (size) => t("pager.pageSizeOption", { count: n(size) }),
    ariaLabel: t("pager.label"),
  };
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** 中でスクロールする JSON。キーボードで入り矢印キーで読めるようにする（axe scrollable-region-focusable。#4802）。 */
export function JsonPreview({ value, label }: { value: unknown; label?: string }) {
  return (
    <pre
      tabIndex={0}
      role={label ? "region" : undefined}
      aria-label={label}
      className="mt-2 max-h-64 w-full min-w-0 max-w-full overflow-auto rounded-md border border-border bg-surface-sunken p-3 text-xs leading-5 text-fg"
    >
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

/** 引数（コマンド）を読まずに判断させないツール。名前だけの確認で承認できる画面は、確認の中に引数を出す（#5131）。 */
export const isCommandTool = (name: string) => name === "sandbox_run";

/**
 * 承認するツールの呼び出しの引数。`sandbox_run` はコマンドを改行のまま等幅で出し（承認する人が読んで判断する。
 * #5131）、ほかのツールは JSON で出す。
 */
export function ToolCallArguments({ call }: { call: ToolCall }) {
  const { name, arguments: value } = call;
  const command = isCommandTool(name) ? value?.command : undefined;
  if (typeof command !== "string") return <JsonPreview value={value ?? {}} label={t("approval.arguments")} />;
  const files = sandboxFileNames(call);
  return (
    <div className="min-w-0 space-y-1">
      <pre
        tabIndex={0}
        role="region"
        aria-label={t("approval.command")}
        className="mt-2 max-h-96 w-full min-w-0 max-w-full overflow-auto rounded-md border border-border bg-surface-sunken p-3 font-mono text-xs leading-5 text-fg"
      >
        {command}
      </pre>
      {/* 枠の中で切れて見える長いコマンドも、続きがあると分かるように行数を出す。 */}
      <p className="flex flex-wrap gap-x-4 text-xs text-fg-muted">
        <span>{t("approval.commandLines", { lines: command.trimEnd().split("\n").length })}</span>
        {typeof value?.timeout_seconds === "number" ? (
          <span>{t("approval.commandTimeout", { seconds: value.timeout_seconds })}</span>
        ) : null}
      </p>
      <CommandFiles label={t("approval.inputFiles")} names={files.input} />
      <CommandFiles label={t("approval.registeredFiles")} names={files.registered} />
      <CommandFiles label={t("approval.outputFiles")} names={files.output} />
    </div>
  );
}

/** コマンドに渡す・コマンドから受け取るファイルの名前（#5130・#7268）。無ければ何も出さない。 */
function CommandFiles({ label, names }: { label: string; names: string[] }) {
  if (!names.length) return null;
  return (
    <div className="pt-1 text-xs">
      <p className="text-fg-muted">{label}</p>
      <ul className="list-disc pl-5" aria-label={label}>
        {names.map((name, index) => (
          <li key={index} className="break-all text-fg">
            {name}
          </li>
        ))}
      </ul>
    </div>
  );
}
