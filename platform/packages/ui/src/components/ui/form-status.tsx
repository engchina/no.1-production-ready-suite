import { cn } from "../../lib/utils";

import { toneIcon, toneRole, toneText, type FeedbackTone } from "./feedback-tone";
import { MessageText } from "./message-text";

/**
 * FormStatus（フォーム/アクション結果）。
 * 保存・接続テスト等のボタン近傍に直近結果を 1 行で表示する。
 * `message` が空のときは何も描画しない。
 * `size="xs"` は欄の下の案内・警告（説明と同じ小さい字・12px のアイコン・標準の太さ）。#6255
 */
export function FormStatus({
  tone,
  message,
  size = "sm",
  className,
}: {
  tone: FeedbackTone;
  message?: string | null;
  size?: "sm" | "xs";
  className?: string;
}) {
  if (!message) return null;
  const Icon = toneIcon[tone];

  return (
    <p
      role={toneRole(tone)}
      className={cn(
        "pr-message-text inline-flex min-w-0 items-start gap-action leading-relaxed",
        size === "xs" ? "text-xs" : "text-sm font-medium",
        toneText[tone],
        className
      )}
    >
      <span className="pr-icon-line">
        <Icon size={size === "xs" ? 12 : 16} aria-hidden />
      </span>
      <MessageText text={message} />
    </p>
  );
}
