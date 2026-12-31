import {
  RunProgressCard, TracePartialNotice, ChatProgress, RunProcessDetails, type CallBodyLoader, type ChatProgressStep, type ChatProgressTerminalStatus } from "@production-ready/ui";

import { t } from "../lib/i18n";
import { AnswerDetailsPanel } from "./AnswerDetailsPanel";

/**
 * 検索（RAG 検索・Wiki 検索）の「処理の経過」（#2096）。3 製品共通の `ChatProgress`（工程の一覧。実行中は開いて
 * 行が増え、今の行に Spinner と経過時間。完了したら閉じる。#2265）と、その中の末尾の「処理の詳細」（回答の記録の詳細。
 * 技術的な詳細は既定で閉じる。messaging.md §10）を 1 か所にまとめ、回答・検索結果の上に置く（#2115）。
 *
 * 工程の行は実行の trace（span の木）の投影で、共通の span の表の snapshot から作る（#3226 の案 A）。実行中も読み直す
 * たびに行が増え、2 つ目の表示（「トレースの詳細」）は出さない。trace id は「処理の詳細」の先頭に出す（`traceId`）。
 * 書けなかった span がある記録（`partial`）は、開いた中身の末尾に「一部の処理だけを記録しています。」を出す。
 *
 * 「処理の詳細」は回答の補足ではなく処理の経過に属する技術的な詳細なので、処理の経過を開いたときだけタイムラインの
 * 後ろに出し、閉じると一緒に隠れる（#2325。回答の本文との間に独立して置かない）。段階の記録の無い回答（段階が 0 件）は
 * 処理の経過の行が無いので、「処理の詳細」を単独で出す。
 */
export function AnswerProcess({
  steps,
  loadCallBody,
  active,
  terminalStatus,
  startedAt,
  elapsedMs,
  progressKey,
  diagnostics,
  traceId,
  partial = false,
  readTruncated = false,
  droppedSpans = 0,
  testId,
  className,
}: {
  steps: ChatProgressStep[];
  loadCallBody?: CallBodyLoader;
  /** 処理中か。省略時は段階から決める。 */
  active?: boolean;
  terminalStatus?: ChatProgressTerminalStatus | null;
  /** 処理全体の開始（実行中の経過時間の起点）。 */
  startedAt?: string | number | null;
  /** 完了後の全体の所要時間。省略時は段階の時刻から。 */
  elapsedMs?: number | null;
  progressKey?: string | null;
  /** 回答の記録の診断（`diagnostics.answer`）。完了後の「処理の詳細」に出す。実行中は渡さない。 */
  diagnostics?: unknown;
  /** 処理の経過の trace id（span のイベントの `trace_id`。「処理の詳細」に出す）。 */
  traceId?: string;
  /** 書けなかった span がある（一部の処理だけを記録している）。 */
  partial?: boolean;
  readTruncated?: boolean;
  droppedSpans?: number;
  /** `ChatProgress` の testId（`-summary` / `-current` / `-step-<id>` など）。囲みは `-process`、「処理の詳細」は `-details`。 */
  testId?: string;
  className?: string;
}) {
  const details = diagnostics ? <AnswerDetailsPanel diagnostics={diagnostics} /> : null;
  const incomplete = partial || readTruncated || droppedSpans > 0;
  if (steps.length === 0 && !details && !traceId && !incomplete) return null;
  // 実行の詳細の「処理の経過」の節と同じ共有の部品・名前（`RunProcessDetails`。#2325）。
  const detailsDisclosure = details || traceId ? (
    <RunProcessDetails
      traceId={traceId}
      title={t("answer.process.details")}
      summaryTestId={testId ? `${testId}-details` : undefined}
    >
      {details}
    </RunProcessDetails>
  ) : null;
  return (
    <section
      className={className}
      aria-label={t("answer.process.title")}
      data-testid={testId ? `${testId}-process` : undefined}
    >
      {steps.length > 0 ? (
        <ChatProgress
          loadCallBody={loadCallBody}
          steps={steps}
          active={active}
          terminalStatus={terminalStatus}
          startedAt={startedAt}
          elapsedMs={elapsedMs}
          progressKey={progressKey}
          // 表に書けなかった span がある（#3226。3 製品共通の案内を段の一覧の後ろに出す）。
          partial={partial}
          readTruncated={readTruncated}
          droppedSpans={droppedSpans}
          footer={detailsDisclosure}
          testId={testId}
        />
      ) : (
        <RunProgressCard>
          <TracePartialNotice partial={partial} readTruncated={readTruncated} droppedSpans={droppedSpans} testId={testId ? `${testId}-partial` : undefined} />
          {detailsDisclosure}
        </RunProgressCard>
      )}
    </section>
  );
}
