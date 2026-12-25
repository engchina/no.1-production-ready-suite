import { useState } from "react";

import { t } from "@/lib/i18n";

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
  const [rejected, setRejected] = useState(false);
  const noProfile = !profileId;
  const noQuestion = !question.trim();
  return {
    profileError: rejected && noProfile ? t("searchAnswerProfiles.scope.required") : "",
    questionError: rejected && noQuestion ? t("search.error.questionRequired") : "",
    /** 送る前に呼ぶ。足りない欄があれば false。 */
    check: () => {
      setRejected(noProfile || noQuestion);
      if (noProfile || noQuestion) document.getElementById(noProfile ? profileInputId : questionInputId)?.focus();
      return !noProfile && !noQuestion;
    },
  };
}
