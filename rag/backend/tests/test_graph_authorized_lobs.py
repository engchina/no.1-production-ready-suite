"""出典の取得に限定して LOB を直接読み取る。"""

from hashlib import sha256
from unittest.mock import Mock

import pytest

from app.clients import graph_authorized as auth
from app.clients.oracle_read_stats import lobs_as_values_enabled, read_lobs_as_values


@pytest.mark.parametrize("nested", [False, True])
def test_value_read_scope_recovers_on_timeout(
    monkeypatch: pytest.MonkeyPatch, nested: bool
) -> None:
    from contextlib import nullcontext

    calls = 0

    def fetch(*args: object) -> list[dict[str, object]]:
        nonlocal calls
        assert lobs_as_values_enabled()
        calls += 1
        if calls == 1:
            raise TimeoutError
        return []

    monkeypatch.setattr(auth, "_fetch_all", fetch)
    with read_lobs_as_values() if nested else nullcontext():
        with pytest.raises(TimeoutError):
            auth._rows(Mock(), "A", "v", {}, edge=False, remaining=2)
        assert lobs_as_values_enabled() == nested
        assert auth._rows(Mock(), "A", "v", {}, edge=False, remaining=2) == []
        assert lobs_as_values_enabled() == nested
    assert not lobs_as_values_enabled()


def test_long_multibyte_text_and_invalid_element_json() -> None:
    text = "合成原文🌕" * 10000
    row = {
        "document_id": "a",
        "chunk_set_id": "v",
        "chunk_id": "c",
        "chunk_text": text,
        "chunk_index": 1,
        "row_id": 1,
        "chunk_pk": 1,
        "text_sha256": sha256(text.encode()).hexdigest(),
        "metadata_json": {},
        "element_ids": "[]",
    }
    proof = auth._evidence(row)
    assert proof is not None and proof.text == text
    with pytest.raises(ValueError):
        auth._evidence({**row, "element_ids": "["})
