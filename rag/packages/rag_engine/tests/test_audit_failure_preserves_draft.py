"""監査の実行失敗と材料不足を区別し、初回の有用な本文を保つ。"""

from typing import Never

import pytest

from rag_engine.generation import grounded

QUESTION = "対象Aの画面を開く方法は？"


def test_generation_failure_is_outside_audit_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = []

    def fail(*args: object, **kwargs: object) -> Never:
        calls.append(True)
        raise RuntimeError("generation failed")

    def unexpected_images(*args: object, **kwargs: object) -> Never:
        pytest.fail("画像なしで画像の生成経路が呼ばれました")

    with pytest.raises(RuntimeError, match="generation failed"):
        grounded.run_round(
            QUESTION, [], None, prompt="p", image_paths=[], provider_id=None, parse_text=fail, parse_images=unexpected_images
        )
    assert calls == [True]
