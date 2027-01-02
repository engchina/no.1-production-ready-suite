import { cn, excerptDisplayText, parseExcerpt, resolveContentLang } from "@production-ready/ui";

/**
 * 表を含む抜粋を「セル / セル」の行にする。表が無ければ null（#7767）。
 * 抜粋は原文の先頭を文字数で切ったものなので、表の途中で終わることがある。最後の行を閉じ、区切りの行が無い
 * 1 行だけの表には区切りの行を足してから、根拠の抜粋と同じ見分け方に渡す。行の形だけで見分ける。
 */
export function tableExcerpt(excerpt: string): string | null {
  const lines = excerpt.trimEnd().split("\n");
  // 表の最後の、値を持たない行（途中で切れた区切りの行を含む）。
  if (lines.length > 1 && /^\s*\|[\s|:-]*$/.test(lines[lines.length - 1])) lines.pop();
  const last = lines.length - 1;
  if (/^\s*\|/.test(lines[last])) {
    if (!/(?<!\\)\|\s*$/.test(lines[last])) lines[last] += " |";
    const cells = lines[last].match(/(?<!\\)\|/g)!.length - 1;
    if (cells > 1 && !/^\s*\|/.test(lines[last - 1] ?? "")) lines.push(`|${" --- |".repeat(cells)}`);
  }
  const closed = lines.join("\n");
  return parseExcerpt(closed, { markdownTables: true }).some((block) => block.kind === "table") ? excerptDisplayText(closed) : null;
}

/**
 * Wiki の一覧の抜粋。表でない文は、改行を空白にして続けて 2 行で出す。表は行ごとに、根拠のカードと同じ 3 行で出す
 * （表の前に見出しがあると、2 行では列の名前までしか見えない）。
 */
export function ListExcerpt({ text, className }: { text: string; className?: string }) {
  const table = tableExcerpt(text);
  return (
    <span lang={resolveContentLang(undefined, text)} className={cn("text-xs text-fg-muted", table === null ? "line-clamp-2 whitespace-normal" : "line-clamp-3 whitespace-pre-line", className)}>
      {table ?? text.replace(/\s*\n\s*/g, " ")}
    </span>
  );
}
