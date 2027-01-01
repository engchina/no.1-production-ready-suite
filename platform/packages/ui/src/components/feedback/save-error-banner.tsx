import { RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { toast } from "../../store/toast-store";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { useConfirm } from "../ui/confirm-dialog";

/** 編集を始めた後にほかの操作で対象が変わり、保存しなかったときの `error_code`（3 製品で共通。#7584）。 */
export const EDIT_CONFLICT_CODE = "EDIT_CONFLICT";

export interface SaveErrorBannerProps {
  /** 保存の失敗の文言（原因 + 次の行動。i18n 済みの文字列か `ApiError.message`）。空なら何も描かない。 */
  message?: string | null;
  /**
   * 保存を試みるたびに変わる値（TanStack Query の `mutation.submittedAt` など）。同じ文言の失敗が
   * 続いたときも、Banner を画面に入れ直す。
   */
  attemptKey?: string | number;
  title?: string;
  testId?: string;
  className?: string;
  /**
   * 競合（`EDIT_CONFLICT_CODE`）のときに渡す。「最新の内容を読み込む」を出し、確認の後に呼ぶ。最新を読み直して
   * 入力を置き換え、読めなければ reject する（入力は残す）。
   */
  onReloadLatest?: () => Promise<void>;
}

function ReloadLatestButton({ onReload, onFailed }: { onReload: () => Promise<void>; onFailed: (failed: boolean) => void }) {
  const confirm = useConfirm();
  const [loading, setLoading] = useState(false);
  const reload = async () => {
    const ok = await confirm({
      title: "最新の内容を読み込みますか？",
      description: "入力中の内容は失われます。",
      confirmLabel: "破棄して読み込む",
      tone: "warning",
      dismissOnOverlay: false,
    });
    if (!ok) return;
    setLoading(true);
    onFailed(false);
    try {
      await onReload();
      toast.success("最新の内容を読み込みました。");
    } catch {
      onFailed(true);
    } finally {
      setLoading(false);
    }
  };
  return (
    <Button type="button" size="sm" variant="secondary" icon={RefreshCw} loading={loading} onClick={() => void reload()}>
      最新の内容を読み込む
    </Button>
  );
}

/**
 * 詳細・作成・編集の画面（全画面のエディタ）の、欄に結び付かない保存の失敗（#585）。
 * UX 契約 messaging.md §3.3.1: 確定の行（フォームの末尾の `FormActionBar`）の**直上**に 1 つだけ置き（#1786）、
 * 同じ失敗を Toast やフォームの下の `FormStatus` に重ねない。欄に結び付く失敗は欄の直下（`FieldError`）に出す。
 *
 * - danger の `Banner`（`role="alert"`）なので、出たときに読み上げる。フォーカスは動かさない。
 * - 長いフォームの途中から（入力欄の Enter などで）保存したときも気づけるよう、失敗が出たら
 *   Banner を画面の中ほどへ入れる。Banner の直下が確定の行なので、ボタンと失敗が並んで見える。
 * - 次の保存を始めるまで残す（呼び出し側は mutation の `error` をそのまま渡す）。
 */
export function SaveErrorBanner({
  message,
  attemptKey,
  title,
  testId,
  className,
  onReloadLatest,
}: SaveErrorBannerProps) {
  // 読み直しに失敗した保存の試み。次に保存したら、その試みの理由を出す。
  const [failedReload, setFailedReload] = useState<{ attemptKey: typeof attemptKey } | null>(null);
  const reloadFailed = failedReload !== null && failedReload.attemptKey === attemptKey;
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!message) return;
    const element = ref.current;
    // jsdom / happy-dom には scrollIntoView が無いことがある。
    if (typeof element?.scrollIntoView !== "function") return;
    // 中央へ寄せると、上端に貼り付く（lg 以上の）PageHeader に隠れない。
    element.scrollIntoView({ block: "center", inline: "nearest" });
  }, [message, attemptKey]);

  if (!message) return null;
  return (
    <div ref={ref} data-testid={testId} className={className}>
      <Banner
        severity="danger"
        title={title}
        action={
          onReloadLatest ? (
            <ReloadLatestButton
              onReload={onReloadLatest}
              onFailed={(failed) => setFailedReload(failed ? { attemptKey } : null)}
            />
          ) : undefined
        }
      >
        {onReloadLatest && reloadFailed ? "最新の内容を読み込めませんでした。もう一度お試しください。" : message}
      </Banner>
    </div>
  );
}
