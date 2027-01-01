"""rag_engine のテストの共通の準備。"""

import pytest
from pr_backend_core import ai_queue


@pytest.fixture(autouse=True)
def _fresh_ai_queue(monkeypatch: pytest.MonkeyPatch) -> None:
    """AI の API の順番待ち（#7639）をテストごとに作り直し、429 でも実時間で待たない。"""
    monkeypatch.setattr(ai_queue, "_queues", {})
    monkeypatch.setattr(ai_queue, "MAX_WAIT_SECONDS", 0.0)
