"""資料を選ぶ面へ返す形。"""

from pr_backend_core.file_review import FileReviewView, selection_limit_message


def test_view_keeps_an_unknown_limit_as_none() -> None:
    view = FileReviewView(selection_limit=None)
    assert view.model_dump() == {"citations": [], "selection_limit": None}
    assert selection_limit_message(5) == "一度に選べる資料は 5 件までです。"
