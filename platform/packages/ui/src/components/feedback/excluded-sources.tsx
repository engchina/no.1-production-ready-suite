import { FilterX, RotateCcw } from "lucide-react";
import { useRef, useState } from "react";

import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { SideSheet } from "../ui/side-sheet";
import { MessageText } from "../ui/message-text";

export interface ExcludedSource {
  id: string;
  name: string;
}

export interface ExcludedSourcesLabels {
  /** 件数の案内（「この会話では 3 件の資料を外しています」）。 */
  notice: string;
  /** 一覧を開くボタン。 */
  open: string;
  /** 一覧の見出し（「外している資料（3 件）」）。 */
  title: string;
  /** 戻した後にどうなるかの説明。 */
  help: string;
  restore: string;
  restoreAll: string;
  close: string;
  /** 戻せなかったときの文（API の文が無いとき）。 */
  error: string;
}

interface Props {
  items: ExcludedSource[];
  labels: ExcludedSourcesLabels;
  /** 資料を戻す（渡した id のすべて）。失敗は reject で伝える。 */
  onRestore: (ids: string[]) => Promise<void>;
  disabled?: boolean;
  testId?: string;
}

/**
 * 検索から外している資料の案内と、戻すための一覧（#6053）。
 *
 * 外した資料は明示的に戻すまで検索に使わない。足りない回答の原因に気づけるよう、質問を入れる場所の近くに件数を
 * 常に出し、そこから一覧を開いて 1 件ずつ・まとめて戻せる。外している資料が無ければ何も出さない。
 */
export function ExcludedSources({ items, labels, onRestore, disabled, testId = "excluded-sources" }: Props) {
  const [open, setOpen] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [error, setError] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  if (!items.length && !open) return null;
  const busy = restoring !== null;
  async function restore(ids: string[], key: string) {
    if (busy) return;
    setRestoring(key);
    setError("");
    try {
      await onRestore(ids);
      // すべて戻したら、開いたままにする一覧が無いので閉じる。
      if (ids.length >= items.length) setOpen(false);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : labels.error);
    } finally {
      setRestoring(null);
    }
  }
  return (
    <>
      {items.length > 0 && (
        <p className="flex min-w-0 flex-wrap items-center gap-x-action gap-y-text text-xs text-fg-muted" data-testid={testId}>
          <span className="flex min-w-0 items-center gap-text" role="status">
            <FilterX size={14} className="shrink-0" aria-hidden />
            <span>{labels.notice}</span>
          </span>
          <Button ref={opener} variant="ghost" size="sm" disabled={disabled} aria-haspopup="dialog" onClick={() => setOpen(true)}>
            {labels.open}
          </Button>
        </p>
      )}
      <SideSheet
        side="right"
        size="md"
        fullScreenBelowSm
        initialFocus="dialog"
        open={open}
        onClose={() => {
          if (!busy) setOpen(false);
        }}
        title={labels.title}
        closeLabel={labels.close}
        returnFocusRef={opener}
        bodyClassName="flex min-h-0 flex-col gap-action"
        footer={
          <div className="space-y-action">
            {error && <Banner severity="danger">{error}</Banner>}
            <div className="flex flex-wrap items-center gap-action">
              <Button
                icon={RotateCcw}
                loading={restoring === "all"}
                disabled={busy || !items.length}
                onClick={() => void restore(items.map((item) => item.id), "all")}
              >
                {labels.restoreAll}
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => setOpen(false)}>
                {labels.close}
              </Button>
            </div>
          </div>
        }
      >
        <p className="shrink-0 text-sm text-fg-muted"><MessageText text={labels.help} /></p>
        <ul className="min-h-0 flex-1 space-y-action overflow-y-auto overscroll-contain" aria-label={labels.title}>
          {items.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-action rounded-md border border-border bg-surface p-action">
              <span className="min-w-0 break-all text-sm">{item.name}</span>
              <Button
                variant="secondary"
                size="sm"
                icon={RotateCcw}
                loading={restoring === item.id}
                disabled={busy}
                onClick={() => void restore([item.id], item.id)}
              >
                {labels.restore}
              </Button>
            </li>
          ))}
        </ul>
      </SideSheet>
    </>
  );
}
