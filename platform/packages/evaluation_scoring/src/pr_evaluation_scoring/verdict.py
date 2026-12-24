"""決まった値から 1 つ選ぶ判定（正しい / 誤り、該当する / しない など）の一致（正解率・F1）。

判定の値の一覧は持たない。値の表記をそろえるのは使う側で、ここは同じ文字列だけを一致とみなす。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass


@dataclass(frozen=True)
class VerdictScore:
    """判定の値 1 つの適合率・再現率・F1。分母が 0 の率は None（F1 は 0）。"""

    verdict: str
    expected_count: int
    stated_count: int
    correct_count: int
    precision: float | None
    recall: float | None
    f1: float


@dataclass(frozen=True)
class VerdictReport:
    """全体の正解率と、値ごとの F1 の平均（macro-F1）。"""

    case_count: int
    unstated_count: int
    accuracy: float
    macro_f1: float
    scores: tuple[VerdictScore, ...]


def verdict_report(pairs: Sequence[tuple[str, str | None]]) -> VerdictReport | None:
    """（期待する判定, 回答が述べた判定）の列を集計する。1 件も無ければ None。

    どの判定も述べていない回答（None）は不一致で、期待する値の再現率を下げる。macro-F1 は、期待か
    回答のどちらかに出た値の全部を同じ重みで平均する（1 つの値だけを答え続けても高くならない）。
    """
    if not pairs:
        return None
    expected = Counter(value for value, _ in pairs)
    stated = Counter(value for _, value in pairs if value is not None)
    correct = Counter(value for value, answer in pairs if value == answer)
    scores = tuple(
        VerdictScore(
            verdict=value,
            expected_count=expected[value],
            stated_count=stated[value],
            correct_count=correct[value],
            precision=correct[value] / stated[value] if stated[value] else None,
            recall=correct[value] / expected[value] if expected[value] else None,
            f1=2 * correct[value] / (expected[value] + stated[value]),
        )
        for value in sorted(expected | stated)
    )
    return VerdictReport(
        case_count=len(pairs),
        unstated_count=len(pairs) - stated.total(),
        accuracy=correct.total() / len(pairs),
        macro_f1=sum(score.f1 for score in scores) / len(scores),
        scores=scores,
    )
