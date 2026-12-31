import { X } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SideSheet } from "../ui/side-sheet";

type Chrome = { label: string; closeLabel: string; onClose: () => void; actions?: ReactNode };

const ChromeContext = createContext<Chrome | null>(null);

export interface GraphInspectorProps extends Chrome {
  /** 詳細の領域の名前（翻訳済み。「詳細」）。何も選んでいないときの見える見出しにもなる。 */
  label: string;
  closeLabel: string;
  onClose: () => void;
  /** 見出しの右、閉じるボタンの左に置く操作（前へ / 次へ）。 */
  actions?: ReactNode;
  open: boolean;
  /** 図の横に並べられない幅。画面の下からのシートで出す。 */
  narrow: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * 図の横の詳細の枠（#7143）。広い幅は図の右の `aside`、狭い幅は下からのシート。
 *
 * 中身は上から `GraphInspectorHeader` → `Tabs`（`pr-graph-inspector-tabs`）→ 本文（`pr-graph-inspector-body`。
 * ここだけスクロールする）→ 操作（`pr-graph-inspector-foot`。どのタブでも見える）。左右の余白は
 * structure/graph-workspace.css が 1 か所で持ち、見出し・タブ・本文・操作の左端をそろえる。
 */
export function GraphInspector({ label, closeLabel, onClose, actions, open, narrow, className, children }: GraphInspectorProps) {
  const content = open && <ChromeContext.Provider value={{ label, closeLabel, onClose, actions }}>{children}</ChromeContext.Provider>;
  if (narrow) {
    return (
      <SideSheet inGraphScreen side="bottom" open={open} onClose={onClose} title={label} closeLabel={closeLabel}
        initialFocus="dialog" headerHidden bodyClassName="p-0 [scrollbar-gutter:auto]">
        {content}
      </SideSheet>
    );
  }
  return open ? <aside aria-label={label} className={cn("pr-graph-inspector-panel", className)}>{content}</aside> : null;
}

export interface GraphInspectorHeaderProps {
  /** 選んだ対象の種類（「担当者」など）。 */
  kind?: ReactNode;
  /** 選んだ対象の名前。省くと詳細の領域の名前（何も選んでいないとき）。 */
  title?: ReactNode;
  /** 名前の下の補足（文書名・章節など）。 */
  meta?: ReactNode;
  /** 見出しの段。画面の見出しの次の段にする。 */
  as?: "h2" | "h3";
}

/** 詳細の見出し。選んだ対象の種類と名前を出し、右に前へ / 次へと閉じるボタンを置く。 */
export function GraphInspectorHeader({ kind, title, meta, as: Heading = "h3" }: GraphInspectorHeaderProps) {
  const chrome = useContext(ChromeContext);
  return (
    <div className="pr-graph-inspector-head">
      <div className="min-w-0 flex-1 space-y-text [overflow-wrap:anywhere]">
        {kind ? <p className="text-xs text-fg-muted">{kind}</p> : null}
        <Heading className="text-base font-semibold leading-snug">{title ?? chrome?.label}</Heading>
        {meta ? <p className="text-xs leading-relaxed text-fg-muted">{meta}</p> : null}
      </div>
      {chrome && (
        <div className="flex shrink-0 items-center gap-text">
          {chrome.actions}
          <Button type="button" size="sm" variant="ghost" iconOnly icon={X} aria-label={chrome.closeLabel} onClick={chrome.onClose} />
        </div>
      )}
    </div>
  );
}
