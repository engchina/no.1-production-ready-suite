import type { CitationTarget } from "../lib/answer-text";
import { t } from "../lib/i18n";

/**
 * 1 つの根拠の行が開く箇所ごとの表示名（RAG 検索と Agent のチャットで共通。#7758）。1 つならそのまま、複数なら
 * 「箇所 n/N」、位置が決まらないものは「位置未確定の候補」を付けて、どのリンクが何を開くか分かるようにする。
 */
export function citationTargetLabel(citation: string, targets: readonly CitationTarget[], index: number): string {
  if (targets.length === 1) return citation;
  const exactCount = targets.filter((entry) => entry.position.kind === "exact").length;
  const unresolvedCount = targets.length - exactCount;
  const unresolved = targets[index].position.kind === "unresolved";
  return t(
    !unresolved
      ? "search.answerText.citationPart"
      : unresolvedCount > 1
        ? "search.answerText.citationCandidatePart"
        : "search.answerText.citationCandidates",
    {
      citation,
      number: unresolved ? index - exactCount + 1 : index + 1,
      total: unresolved ? unresolvedCount : exactCount,
    },
  );
}
