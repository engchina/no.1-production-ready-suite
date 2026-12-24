import { Banner } from "../ui/banner";
import { SOURCE_CARRIED_OVER_MESSAGE, SOURCE_VERSION_STALE_MESSAGE } from "./labels";

/**
 * 引用の版を表示できないことの案内（#4092）。再索引の後に起こる通常の状態で、障害ではなく取り直しても変わらないので、
 * 赤いエラーと再試行を出さない。判定は `isSourceVersionStale`。RAG と Agent の根拠のパネルで同じ表示にする。
 */
export function SourceVersionStaleNotice({ message = SOURCE_VERSION_STALE_MESSAGE }: { message?: string }) {
  return (
    <div className="shrink-0" data-testid="source-version-stale-notice">
      <Banner severity="info" title={message} />
    </div>
  );
}

/**
 * 引用の版ではなく、今の版で本文が同じ箇所を表示していることの案内（#4169）。黙って付け替えたように見せないため、
 * 引き継いだ根拠の原文の上に必ず出す。
 */
export function SourceCarriedOverNotice() {
  return (
    <div className="shrink-0" data-testid="source-carried-over-notice">
      <Banner severity="info" title={SOURCE_CARRIED_OVER_MESSAGE} />
    </div>
  );
}
