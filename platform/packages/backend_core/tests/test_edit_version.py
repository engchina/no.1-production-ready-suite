"""編集の版の照合（#7584）。"""

import pytest
from starlette.exceptions import HTTPException

from pr_backend_core.api.edit_version import (
    EditConflictError,
    edit_etag,
    ensure_edit_version,
    require_if_match,
)


def test_edit_etag_depends_only_on_the_content() -> None:
    first = edit_etag({"name": "対象 A", "config": {"a": 1, "b": 2}})
    assert first == edit_etag({"config": {"b": 2, "a": 1}, "name": "対象 A"})
    assert first != edit_etag({"name": "対象 B", "config": {"a": 1, "b": 2}})


def test_ensure_edit_version_refuses_a_different_version() -> None:
    ensure_edit_version("v1", "v1")
    ensure_edit_version(None, "v1")
    with pytest.raises(EditConflictError):
        ensure_edit_version("v0", "v1")


@pytest.mark.parametrize("header", ["v1", '"v1"', ' "v1" ', 'W/"v1"'])
def test_require_if_match_reads_the_version(header: str) -> None:
    assert require_if_match(header) == "v1"


@pytest.mark.parametrize("header", [None, "", "  ", '""'])
def test_require_if_match_refuses_a_request_without_the_version(header: str | None) -> None:
    with pytest.raises(HTTPException) as error:
        require_if_match(header)
    assert error.value.status_code == 428
