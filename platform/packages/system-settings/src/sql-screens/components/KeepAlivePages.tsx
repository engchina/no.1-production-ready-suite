import { Suspense, useState, type ComponentProps, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { RenderErrorBoundary } from "@production-ready/ui";

import { useAuth } from "../lib/permissions";
import { WorkspacePage } from "./WorkspaceState";

export interface KeepAlivePage {
  path: string;
  permission: string;
  element: ReactNode;
  /** 本文の高さいっぱいに描く画面（会話の欄の中だけをスクロールする。#2332）。 */
  fillHeight?: boolean;
}

/**
 * 対象画面を lazy-mount(初回訪問時のみ mount)し、以後は unmount せず `display` で表示を切替える。
 * 未訪問ページは描画しないので初回ロードでの eager fetch を避けられる。
 */
export function KeepAlivePages({ pages, serviceName, loading }: {
  pages: readonly KeepAlivePage[];
  serviceName: ComponentProps<typeof RenderErrorBoundary>["serviceName"];
  /** 画面のコードを読んでいる間の表示。 */
  loading: ReactNode;
}) {
  const { pathname } = useLocation();
  const { hasPermission } = useAuth();
  // 訪問済みのページは state で持つ（render 中に ref を読み書きしない）。初訪問の render で追加する。
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set());
  let mounted = visited;
  if (!visited.has(pathname) && pages.some((page) => page.path === pathname && hasPermission(page.permission))) {
    mounted = new Set(visited).add(pathname);
    setVisited(mounted);
  }

  return (
    <>
      {pages
        .filter((page) => mounted.has(page.path) && hasPermission(page.permission))
        .map((page) => (
          <WorkspacePage key={page.path} page={page.path} active={page.path === pathname} fillHeight={page.fillHeight}>
            {/* 常時 mount の画面は画面ごとに閉じ込める（pathname の key で作り直すと保持した状態が消える。#4800）。 */}
            <RenderErrorBoundary serviceName={serviceName} placement="page">
              <Suspense fallback={loading}>{page.element}</Suspense>
            </RenderErrorBoundary>
          </WorkspacePage>
        ))}
    </>
  );
}
