import { createContext, type ReactNode, useContext } from "react";

const DownloadScopeContext = createContext(true);

/**
 * 中の表・グラフの「ダウンロード」を出さない区画（共有された会話の閲覧。D-7303）。`SharedChatContent`
 * （system-settings）が包むので、製品は使わない。
 */
export function WithoutDownloads({ children }: { children: ReactNode }) {
  return <DownloadScopeContext.Provider value={false}>{children}</DownloadScopeContext.Provider>;
}

/** 表・グラフの部品が「ダウンロード」を出してよいか（既定 true）。 */
export function useDownloadsAllowed(): boolean {
  return useContext(DownloadScopeContext);
}
