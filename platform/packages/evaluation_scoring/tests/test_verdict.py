"""判定の一致（正解率・F1）の計算を確かめる。"""

import pytest

from pr_evaluation_scoring import verdict_report


def test_no_pairs_is_not_measured() -> None:
    assert verdict_report([]) is None


def test_always_answering_one_value_does_not_get_a_high_macro_f1() -> None:
    """半分ずつの問で 1 つの値だけを答えると、その値の F1 は 2/3、macro-F1 は 1/3。"""
    report = verdict_report([("可", "可"), ("否", "可")])
    assert report is not None
    assert report.accuracy == 0.5
    assert {score.verdict: score.f1 for score in report.scores} == pytest.approx(
        {"可": 2 / 3, "否": 0.0}
    )
    assert report.macro_f1 == pytest.approx(1 / 3)


def test_unstated_verdict_counts_as_a_mismatch() -> None:
    report = verdict_report([("可", "可"), ("可", None), ("否", "否")])
    assert report is not None
    assert (report.case_count, report.unstated_count) == (3, 1)
    assert report.accuracy == pytest.approx(2 / 3)
    allowed = next(score for score in report.scores if score.verdict == "可")
    assert (allowed.precision, allowed.recall) == (1.0, 0.5)


def test_value_stated_but_never_expected_lowers_the_average() -> None:
    report = verdict_report([("可", "否")])
    assert report is not None
    assert report.macro_f1 == 0.0
    denied = next(score for score in report.scores if score.verdict == "否")
    assert denied.recall is None and denied.precision == 0.0
