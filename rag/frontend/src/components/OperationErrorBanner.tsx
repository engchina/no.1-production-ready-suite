import { ApiErrorBanner, Button } from "@production-ready/ui";
import { RefreshCw } from "lucide-react";

import { t } from "@/lib/i18n";

import { operationErrorReason } from "@/lib/operation-error";

/**
 * 利用者が始めた操作（保存・削除・取り込み・再公開など）の失敗を、起点の操作の直下に出す
 * （UX 契約 messaging.md §10.1・§10.3。#6212）。
 *
 * 共有の `ApiErrorBanner` に、要約 = 失敗した操作の文・次の行 = API が返した理由を渡す（技術的な詳細は開いた
 * 「詳細」）。別の操作の文・汎用の文を要約にしない。同じ失敗を Toast に重ねない。`error` が無ければ描かない。
 */
export function OperationErrorBanner({
  error,
  operation,
  onRetry,
  testId,
  className,
}: {
  error: unknown;
  /** 失敗した操作の文（「〜できませんでした。」）。 */
  operation: string;
  /** Banner の右に「再試行」を出す（最新の状態を読み直してやり直す操作など）。 */
  onRetry?: () => void;
  testId?: string;
  className?: string;
}) {
  if (!error) return null;
  return (
    <ApiErrorBanner
      error={error}
      fallback={operation}
      summary={operation}
      nextAction={operationErrorReason(error, operation)}
      action={
        onRetry ? (
          <Button type="button" variant="secondary" size="sm" icon={RefreshCw} onClick={onRetry}>
            {t("common.retry")}
          </Button>
        ) : undefined
      }
      testId={testId}
      className={className}
    />
  );
}
