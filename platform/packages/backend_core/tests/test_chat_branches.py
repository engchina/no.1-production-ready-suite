"""チャットの会話の分岐の木（#7236・D-7236）。"""

from __future__ import annotations

from pr_backend_core.chat_branches import CHAT_BRANCH_ROOT, ChatBranches


def test_turns_without_parent_are_one_line() -> None:
    """D-7236: この機能より前の会話は、1 本の並びとして読む。"""
    branches = ChatBranches([("a", None), ("b", None), ("c", None)])

    assert branches.leaf(None) == "c"
    assert branches.path("c") == ["a", "b", "c"]
    assert branches.neighbours("b") == (None, None)


def test_retry_of_first_turn_does_not_include_later_turns() -> None:
    """D-7236: 1 つ目をやり直した分岐に、元の 2・3 つ目を混ぜない。元の分岐も残る。"""
    branches = ChatBranches([("a", None), ("b", None), ("c", None), ("a2", CHAT_BRANCH_ROOT)])

    assert branches.path("a2") == ["a2"]
    assert branches.path("c") == ["a", "b", "c"]
    assert branches.neighbours("a") == (None, "a2")
    assert branches.neighbours("a2") == ("a", None)
    assert branches.latest_leaf("a") == "c"


def test_continuing_the_original_branch_keeps_its_own_turns() -> None:
    branches = ChatBranches(
        [("a", CHAT_BRANCH_ROOT), ("b", "a"), ("b2", "a"), ("c", "b"), ("c2", "b2"), ("b3", "a")]
    )

    assert branches.path("c") == ["a", "b", "c"]
    assert branches.path("c2") == ["a", "b2", "c2"]
    assert branches.neighbours("b2") == ("b", "b3")
    assert branches.latest_leaf("b") == "c"
    assert branches.latest_leaf("a") == "b3"
    assert branches.leaf("c2") == "c2"
    assert branches.leaf("deleted") == "b3"


def test_active_turn_with_a_continuation_opens_the_newest_one() -> None:
    """最後に使った分岐の記録が古くても（別のタブの送信・前の版が足した往復）、続きを隠さない。"""
    raced = ChatBranches([("a", CHAT_BRANCH_ROOT), ("b", "a"), ("a2", CHAT_BRANCH_ROOT)])
    assert raced.leaf("a") == "b"
    assert raced.leaf("a2") == "a2"

    # 前の版は親を書かない（None）。並びの 1 つ前の続きになり、会話に残る。
    restored = ChatBranches(
        [("a", CHAT_BRANCH_ROOT), ("b", "a"), ("a2", CHAT_BRANCH_ROOT), ("c", None), ("d", None)]
    )
    assert restored.path(restored.leaf("a2")) == ["a2", "c", "d"]
    # 別の分岐を選んでいたときも、切り替えて開ける。
    assert restored.path(restored.leaf("b")) == ["a", "b"]
    assert restored.latest_leaf(restored.neighbours("a")[1] or "") == "d"


def test_unknown_parent_becomes_a_root() -> None:
    """親が見つからない・自分を指す記録は、ほかの分岐を混ぜず、循環もしない。"""
    branches = ChatBranches([("a", None), ("b", "missing"), ("c", "c"), ("d", "e"), ("e", "d")])

    assert branches.path("b") == ["b"]
    assert branches.path("c") == ["c"]
    assert branches.path("e") == ["d", "e"]
    assert branches.latest_leaf("d") == "d"


def test_clock_going_back_does_not_break_the_line() -> None:
    """続きの往復が、親より前の時刻で並んでも、つながりは親で決まる。"""
    branches = ChatBranches([("b", "a"), ("a", CHAT_BRANCH_ROOT)])

    assert branches.path("b") == ["a", "b"]
    assert branches.latest_leaf("a") == "b"
    assert branches.leaf(None) == "b"


def test_empty_conversation() -> None:
    branches = ChatBranches([])

    assert branches.leaf(None) is None
    assert branches.path(None) == []
    assert "a" not in branches
