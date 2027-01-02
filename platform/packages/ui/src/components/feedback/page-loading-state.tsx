import { PageBody } from "../app-shell/PageBody";
import { ListSkeleton, Skeleton } from "../ui/skeleton";
import { TimedLoadingState } from "./processing-state";

export interface PageLoadingStateProps {
  /** 処理の名前。画面のコードの読み込みは既定のまま使う（#7788）。 */
  label?: string;
  operationKey?: string | number | null;
  testId?: string;
}

/**
 * ページ全体が使えない初期処理（認証の確認・DB の状態の確認・画面のコードの読み込み）の読み込み中（placement は page）。
 * ほかの領域と同じく、本文の先頭に本文と同じ幅の行で処理の名前と経過時間を出し、その下を本文の形の Skeleton で
 * 覆う（画面の中央に浮かせない。#2510）。`AppShell` の外（ログインの確認中など）でも同じ本文の幅と余白で出す。
 * `PageBody` は常に全幅なので、読み込み後に幅が変わらない（#3311・#7507）。
 */
export function PageLoadingState({ label = "画面を読み込んでいます", operationKey, testId }: PageLoadingStateProps) {
  return (
    <PageBody>
      <TimedLoadingState label={label} operationKey={operationKey} placement="page" testId={testId}>
        <Skeleton className="h-24 w-full" />
        <ListSkeleton rows={{ base: 3, md: 5 }} />
      </TimedLoadingState>
    </PageBody>
  );
}
