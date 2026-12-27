import { AnswerNotice, ChatAnswer, ChatAnswerBody, ChatSqlBlock, ChatTurn, MessageText } from "@production-ready/ui";

import { t } from "@/lib/i18n";

import { SQL_BLOCK_LABELS } from "./ChatScaffold";

/** 共有された会話（backend の `SharedSqlChat`。D-7303）。 */
export interface SharedSqlChat {
  turns: {
    job_id: string;
    question: string;
    explanation: string;
    sql: string;
    /** 答えられなかった・止めた回答の、定型の文。 */
    note: string;
    notice: string | null;
  }[];
}

/** 共有された会話の質問・SQL・説明（閲覧だけ。結果の行・経過・操作は無い。D-7303）。 */
export function SharedSqlTurns({ chat }: { chat: SharedSqlChat }) {
  return chat.turns.map((turn) => (
    <ChatTurn key={turn.job_id} question={turn.question} testId="shared-chat-turn">
      <ChatAnswer>
        {turn.note ? (
          <p className="text-sm text-fg-muted">{turn.note}</p>
        ) : (
          <ChatAnswerBody className="flex flex-col gap-3 space-y-0">
            <ChatSqlBlock labels={SQL_BLOCK_LABELS} sql={turn.sql} badges={null} />
            {turn.explanation ? <MessageText text={turn.explanation} /> : null}
            <AnswerNotice notice={turn.notice} label={t("answer.notice.label")} />
          </ChatAnswerBody>
        )}
      </ChatAnswer>
    </ChatTurn>
  ));
}
