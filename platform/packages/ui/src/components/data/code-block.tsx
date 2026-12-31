/**
 * SQL・JSON・コマンドなど、書かれたとおりに見せる文字の枠（#7509）。3 製品のコード表示はこの部品だけで出す。
 *
 * 決めるのは内容・読み上げ名・面の種類だけ。文字の大きさ・余白・折り返し・高さは部品が決め、画面ごとに変えない
 * （`className` と高さの引数は持たない）。
 * - 長い行は折り返す。横のスクロールは出さない。
 * - 高さは内容に合わせ、24rem（低い画面では画面の 70%）を超えたときだけ縦にスクロールする。
 *
 * チャットの回答の中のコードは `MarkdownText` と `ChatSqlBlock` が出す（会話の流れの中では縦のスクロールを重ねない）。
 */
import { cn } from "../../lib/utils";

const SURFACE_CLASS = {
  code: "bg-surface text-sm leading-6",
  sunken: "bg-surface-sunken text-xs leading-5",
} as const;

export interface CodeBlockProps {
  children: string;
  /** 領域の読み上げ名（翻訳済み）。スクロールする領域に Tab で入ったときに読まれる。 */
  label: string;
  /**
   * - `code`（既定）: 画面の主な内容として読む SQL・DDL・プロンプト・Markdown の原文。両テーマで暗い面・14px。
   * - `sunken`: 詳細の中で補助として見る JSON・コマンド・例。灰色の面・12px。
   */
  surface?: keyof typeof SURFACE_CLASS;
  /** 内容の言語（`sql` / `json` など）。`data-language` に出す。 */
  language?: string;
  testId?: string;
}

export function CodeBlock({ children, label, surface = "code", language, testId }: CodeBlockProps) {
  return (
    <pre
      // 中身があふれたときにキーボードで読めるようにする（WCAG 2.1.1。#6293）。
      tabIndex={0}
      role="region"
      aria-label={label}
      data-surface={surface === "code" ? "code" : undefined}
      data-code-block={surface}
      data-language={language}
      data-testid={testId}
      className={cn(
        "max-h-[min(24rem,70dvh)] w-full min-w-0 overflow-y-auto whitespace-pre-wrap rounded-md border border-border p-frame font-mono text-fg [overflow-wrap:anywhere]",
        SURFACE_CLASS[surface]
      )}
    >
      <code>{children}</code>
    </pre>
  );
}
