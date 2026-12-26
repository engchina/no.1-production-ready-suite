"""段ごとの保存値の反映・分離・差し込み口の契約。"""

import asyncio

import pytest
from rag_engine.resources.runtime import (
    bind_prompt_overrides,
    resolve_prompt,
    saved_prompt_overrides,
)

from app.rag.answer_prompts import STAGE_PROMPT_REFS, default_prompt, validate_prompt


@pytest.mark.asyncio
async def test_saved_instructions_are_isolated_between_tasks_and_threads() -> None:
    ready = asyncio.Event()
    count = 0

    async def request(value: str) -> tuple[str, str]:
        nonlocal count
        with bind_prompt_overrides({"evaluation.correctness": value}):
            count += 1
            if count == 2:
                ready.set()
            await ready.wait()
            direct = resolve_prompt("evaluation.correctness", "builtin")
            threaded = await asyncio.to_thread(resolve_prompt, "evaluation.correctness", "builtin")
            return direct, threaded

    assert list(await asyncio.gather(request("first"), request("second"))) == [
        ("first", "first"),
        ("second", "second"),
    ]
    assert resolve_prompt("evaluation.correctness", "builtin") == "builtin"
    assert saved_prompt_overrides() is None


@pytest.mark.parametrize("key", STAGE_PROMPT_REFS)
def test_builtin_stage_prompts_pass_placeholder_validation(key: str) -> None:
    validate_prompt(key, default_prompt(key))


def test_stage_template_requires_original_input_tokens() -> None:
    key = "image_retrieval"
    default = default_prompt(key)
    validate_prompt(key, default)
    with pytest.raises(ValueError, match="placeholder"):
        validate_prompt(key, "## Step 1: 入力の差し込み口を削除した指示")
