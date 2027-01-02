import { AnswerFooter, ChatAnswer, ChatAnswerBody, ChatTurn } from "@production-ready/ui";

import { AnswerEvidenceBlock, RunAnswerText } from "./AnswerEvidenceView";
import { runAnswerEvidence } from "./answer-evidence";
import type { RunState, ThreadData } from "./api";
import { t } from "./messages";
import { answerNoticeText, answerText } from "./run-artifacts";
import { SharedConversationContext } from "./shared-conversation";

/** 共有された会話の質問・回答・根拠（閲覧だけ。処理の経過・道具の結果・操作は無い。D-7303）。 */
export function SharedThread({ thread }: { thread: ThreadData }) {
  return (
    <SharedConversationContext value={thread.thread_id}>
      {thread.runs.map((run) => (
        <SharedTurn key={run.id} run={run} />
      ))}
    </SharedConversationContext>
  );
}

function SharedTurn({ run }: { run: RunState }) {
  const answer = answerText(run.artifacts) ?? "";
  const evidence = runAnswerEvidence(run.artifacts);
  const withheld = run.withheld_evidence_count ?? 0;
  return (
    <ChatTurn question={run.goal} testId="shared-chat-turn">
      <ChatAnswer>
        <ChatAnswerBody>
          <RunAnswerText runId={run.id} text={answer} evidence={evidence} headingLevel={4} testId={`chat-answer-${run.id}`} />
        </ChatAnswerBody>
        <AnswerFooter
          notice={answerNoticeText(run.artifacts)}
          noticeLabel={t("answer.notice.label")}
          evidence={
            evidence || withheld > 0 ? (
              <AnswerEvidenceBlock
                runId={run.id}
                evidence={evidence}
                withheldCount={withheld}
                idPrefix={`chat-${run.id}`}
                className="border-t border-border px-action pt-text"
              />
            ) : null
          }
        />
      </ChatAnswer>
    </ChatTurn>
  );
}
