import { FieldError } from "@production-ready/ui";
import { useState } from "react";

import { t } from "../lib/i18n";

/**
 * RAG 検索・Wiki 検索・Graph 検索で共通の、未選択のプロファイルと空の質問の確認（#7159）。
 * 「検索」は押せるままにし、足りない欄の下に理由を出して、画面の並びで最初の欄へフォーカスを移す。
 */
export function useRequiredSearchInputs({ profileId, profileInputId, question, questionInputId }: {
  profileId: string | null | undefined;
  profileInputId: string;
  question: string;
  questionInputId: string;
}) {
  const noProfile = !profileId;
  const noQuestion = !question.trim();
  const [rejected, setRejected] = useState({ profile: false, question: false });
  // 埋まった欄の理由は消し、もう一度「検索」を押すまで出さない（キー入力ごとに出さない）。
  if ((rejected.profile && !noProfile) || (rejected.question && !noQuestion)) {
    setRejected({ profile: rejected.profile && noProfile, question: rejected.question && noQuestion });
  }
  const errorId = `${questionInputId}-required`;
  return {
    profileError: rejected.profile ? t("searchAnswerProfiles.scope.required") : undefined,
    /** 質問の欄に渡す。文は `questionError` で行の下に出す（欄の中に出すと、下端でそろえた「検索」がずれる）。 */
    questionProps: {
      required: true,
      ...(rejected.question && { "aria-invalid": true, "aria-describedby": errorId, textareaClassName: "border-danger-fg" }),
    },
    questionError: rejected.question && <FieldError id={errorId} message={t("search.error.questionRequired")} />,
    /** 送る前に呼ぶ。足りない欄があれば false。 */
    check: () => {
      setRejected({ profile: noProfile, question: noQuestion });
      if (noProfile || noQuestion) document.getElementById(noProfile ? profileInputId : questionInputId)?.focus();
      return !noProfile && !noQuestion;
    },
    /** 質問の要らない操作（全体を表示）を始めるときに呼ぶ。 */
    clear: () => setRejected({ profile: false, question: false }),
  };
}
