import type { ReactNode } from "react";
import {
  Banner,
  Disclosure,
  FormStatus,
  MessageText,
  StatusBadge,
} from "@production-ready/ui";

import { t } from "./messages";
import { cn } from "@production-ready/ui";

export type SettingsTestResultTone = "success" | "warning" | "danger";
export type SettingsTestResultValue = string | number | boolean;

export interface SettingsTestResultDetail {
  label: string;
  value: SettingsTestResultValue;
}

export interface SettingsTestResultPanelProps {
  tone: SettingsTestResultTone;
  message: string;
  elapsedMs?: number;
  checkedAt?: string;
  details?: readonly SettingsTestResultDetail[];
  troubleshooting?: readonly string[];
  errorType?: string | null;
  /** backend が秘密情報を伏せた、利用者に提示できる診断本文。 */
  rawError?: string | null;
  className?: string;
  testId?: string;
  /** 段階ごとの結果などの追加内容。失敗と警告は「詳細」の前に出し、成功は「詳細」の中に入れる。 */
  children?: ReactNode;
}

/**
 * システム設定の接続・モデルテスト結果を同じ情報階層で表示する（UX 契約 messaging.md §10。#705）。
 *
 * 成功は塗りの面の無い 1 行（要約・所要時間・閉じた「詳細」）、失敗と警告はパネル（#7427）。
 * 失敗では、確認ポイントを常に出し、技術的な詳細（key/value・エラー種別）の「詳細」を開いて出す。
 * 画面の外に出たときの誘導は、呼び出し側の `ActionResultRegion` が受け持つ。
 */
export function SettingsTestResultPanel({
  tone,
  message,
  elapsedMs,
  checkedAt,
  details = [],
  troubleshooting = [],
  errorType,
  rawError,
  className,
  testId,
  children,
}: SettingsTestResultPanelProps) {
  const errorDetail = tone === "danger" ? rawError?.trim() : undefined;
  const success = tone === "success";
  const timing =
    elapsedMs !== undefined || checkedAt ? (
      <p className="flex flex-wrap gap-x-block gap-y-text text-xs text-fg-muted">
        {elapsedMs !== undefined ? (
          <span className="tnum">
            {t("settings.testResult.elapsed")}: {elapsedMs} ms
          </span>
        ) : null}
        {checkedAt ? (
          <span>
            {t("settings.testResult.checkedAt")}: {checkedAt}
          </span>
        ) : null}
      </p>
    ) : null;
  const disclosure =
    details.length > 0 || (tone === "danger" && errorType) || errorDetail || (success && children) ? (
      <Disclosure
        variant="plain"
        size="sm"
        summary={t("settings.testResult.details")}
        defaultOpen={tone === "danger"}
        // 開いても見出しが動かないように、1 行の残りの幅を先に取る。
        className={success ? "min-w-[min(100%,16rem)] flex-1" : undefined}
      >
        <div className="space-y-action">
          {success ? children : null}
          {details.length > 0 ? (
            <dl className="grid min-w-0 gap-x-block gap-y-text text-xs text-fg-muted sm:grid-cols-2">
              {details.map((detail) => (
                <div key={detail.label} className="min-w-0">
                  <dt className="break-words font-medium text-fg">{detail.label}</dt>
                  <dd className="break-words tnum">{String(detail.value)}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {tone === "danger" && errorType ? (
            <div className="flex flex-wrap items-center gap-action">
              <span className="text-xs font-semibold text-fg">
                {t("settings.testResult.errorType")}
              </span>
              <StatusBadge variant="danger" label={errorType} />
            </div>
          ) : null}
          {errorDetail ? (
            <div className="min-w-0 space-y-text text-xs">
              <p className="font-semibold text-fg">{t("settings.testResult.errorDetail")}</p>
              <p className="break-words whitespace-pre-wrap text-fg-muted">{errorDetail}</p>
            </div>
          ) : null}
        </div>
      </Disclosure>
    ) : null;

  return (
    <div
      data-settings-test-result=""
      data-tone={tone}
      data-testid={testId}
      className={cn("min-w-0", className)}
    >
      {success ? (
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-block gap-y-text">
          {/* 行の baseline をアイコンではなく要約の文字に合わせる。 */}
          <FormStatus tone="success" message={message} className="[&>:last-child]:self-baseline" />
          {timing}
          {disclosure}
        </div>
      ) : (
        <Banner severity={tone} title={message}>
          <div className="min-w-0 space-y-action">
            {timing}
            {children}
            {troubleshooting.length > 0 ? (
              <div className="space-y-text">
                <p className="text-xs font-semibold text-fg">
                  {t("settings.testResult.troubleshooting")}
                </p>
                <ul className="list-disc space-y-text pl-5 text-xs leading-relaxed text-fg/90">
                  {troubleshooting.map((item) => (
                    <li key={item} className="min-w-0 break-words">
                      <MessageText text={item} />
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {disclosure}
          </div>
        </Banner>
      )}
    </div>
  );
}

export function toSettingsTestResultDetails(
  values: Readonly<Record<string, SettingsTestResultValue | null | undefined>>
): SettingsTestResultDetail[] {
  return Object.entries(values).flatMap(([label, value]) =>
    value === null || value === undefined || value === "" ? [] : [{ label, value }]
  );
}
