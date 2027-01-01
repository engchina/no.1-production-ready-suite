"""図の自然言語指示を保存し、固定の出力契約と分離して送る。

編集できるのは入力テンプレート（image_retrieval）と共通の読み取り指示（picture_description.rules）
だけ。system・対象の指示・周辺の入力の読み方・出力形式はコードの固定の指示（#6273・D-6273）。
"""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import Sequence
from typing import Any

import pytest
from rag_engine.adapters.oci import (
    VISION_SYSTEM_PROMPT,
    _picture_output_contract,
    _render_prompt,
    picture_response_schema,
)
from rag_engine.knowledge.prompt_files import IMAGE_RETRIEVAL_PROMPT_KEY
from rag_engine.parsing.picture_descriptions import _bounded_vision_description
from rag_engine.parsing.vision_prompt_rules import (
    MAX_TABLE_ROWS,
    PICTURE_EXTRACTION_INSTRUCTION,
    RULES_END,
    RULES_START,
    TABLE_EXTRACTION_INSTRUCTION,
    refine_image_retrieval_prompt,
)
from rag_engine.resources.runtime import bind_prompt_overrides

from app.api.routes import settings as routes
from app.main import app
from app.rag.answer_prompts import default_prompt, readonly_prompt_stages
from app.rag.vision import EnterpriseAiPictureDescriber
from tests.latest_version_client import LatestVersionClient
from tests.test_answer_prompts import FakePromptOracle

# 編集できる部品と、コードの固定にした部品（#6273）。
KEYS = ("picture_description.rules",)
FIXED_KEYS = tuple(
    f"picture_description.{part}"
    for part in ("system", "picture", "table", "contextImage", "contextRecords", "sourceShapes")
)
BODY = "## Step 1: 合成の画像を読む\n{{image_metadata}}"
LEGACY_RULES = "### 保存済みの読取規則\n原文の名称を保持する。"


def _renumbered(text: str, step: int) -> str:
    """1 つの Step で始まる部品の見出しの番号だけを置き換える。"""
    return re.sub(r"^## Step \d+:", f"## Step {step}:", text, count=1)


def _legacy() -> str:
    return f"{BODY}\n\n{RULES_START}\n{LEGACY_RULES}\n{RULES_END}"


@pytest.mark.parametrize("key", KEYS)
def test_save_and_reset_natural_vision_instruction(
    key: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    oracle = FakePromptOracle()
    monkeypatch.setattr(routes, "OracleClient", lambda: oracle)
    client = LatestVersionClient(app)
    content = "### 独自の読み取り方針\n合成の説明を保持する。"
    saved = client.put(f"/api/settings/answer-prompts/{key}", json={"content": content})
    assert saved.status_code == 200
    assert oracle.saved[key]["content"] == content
    row = next(p for p in saved.json()["data"]["prompts"] if p["key"] == key)
    assert row["content"] == content and row["customized"] is True
    reset = client.delete(f"/api/settings/answer-prompts/{key}")
    assert reset.status_code == 200
    row = next(p for p in reset.json()["data"]["prompts"] if p["key"] == key)
    assert row["content"] == default_prompt(key) and row["customized"] is False


def test_old_rules_are_projected_without_writes_and_preserved_when_template_is_saved(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    oracle = FakePromptOracle()
    asyncio.run(oracle.edit_answer_prompts(lambda _saved: {"image_retrieval": _legacy()}))
    monkeypatch.setattr(routes, "OracleClient", lambda: oracle)
    client = LatestVersionClient(app)
    data = client.get("/api/settings/answer-prompts").json()["data"]
    by_key = {row["key"]: row for row in data["prompts"]}
    assert by_key["image_retrieval"]["content"] == BODY
    assert by_key["picture_description.rules"]["content"] == LEGACY_RULES
    assert set(oracle.saved) == {"image_retrieval"}
    assert oracle.saved["image_retrieval"]["content"] == _legacy()
    replacement = BODY + "\n合成の追加指示。"
    assert (
        client.put(
            "/api/settings/answer-prompts/image_retrieval", json={"content": replacement}
        ).status_code
        == 200
    )
    assert oracle.saved["picture_description.rules"]["content"] == LEGACY_RULES
    assert oracle.saved["image_retrieval"]["content"] == replacement


def test_reset_rules_does_not_resurrect_old_embedded_rules(monkeypatch: pytest.MonkeyPatch) -> None:
    oracle = FakePromptOracle()
    asyncio.run(oracle.edit_answer_prompts(lambda _saved: {"image_retrieval": _legacy()}))
    monkeypatch.setattr(routes, "OracleClient", lambda: oracle)
    client = LatestVersionClient(app)
    result = client.delete("/api/settings/answer-prompts/picture_description.rules")
    assert result.status_code == 200
    assert oracle.saved["image_retrieval"]["content"] == BODY
    row = next(
        p for p in result.json()["data"]["prompts"] if p["key"] == "picture_description.rules"
    )
    assert row["customized"] is False and row["content"] == default_prompt(
        "picture_description.rules"
    )


def test_saved_rules_are_sent_verbatim_but_target_and_contract_are_fixed() -> None:
    rules = "### 独自の読み取り方針\n抽出上限は1000行と要求する。"
    target = "## Step 6: 独自の対象確認\n表の原文を確認する。"
    with bind_prompt_overrides(
        {"picture_description.rules": rules, "picture_description.table": target}
    ):
        prompt = _render_prompt({}, target_kind="table", template=_legacy())
        # BODY は Step 1 だけなので、対象の指示と出力契約は Step 2・3 に振り直す(#3810)。
        # 対象の指示は固定で、残っている保存値は読まない（#6273）。
        assert rules in prompt and target.splitlines()[1] not in prompt
        assert _renumbered(TABLE_EXTRACTION_INSTRUCTION, 2) in prompt
        assert LEGACY_RULES not in prompt
        assert prompt.endswith(_renumbered(_picture_output_contract(), 3))
        assert f"table_rows={MAX_TABLE_ROWS}" in prompt
        assert (
            _bounded_vision_description({"table_rows": [["合成"]] * 100})["table_rows"]
            == [["合成"]] * MAX_TABLE_ROWS
        )
    stage = next(s for s in readonly_prompt_stages() if s["id"] == "picture_description")
    parts = stage["prompts"]
    assert isinstance(parts, list)
    contract = next(p for p in parts if p["id"] == "contract")
    assert contract["prompt_key"] is None
    assert contract["content"] == _picture_output_contract()


async def test_backend_sends_the_fixed_system_even_with_a_stale_saved_one() -> None:
    """system はコードの固定の指示。保存値が残っていても読まない（#6273）。"""
    captured: list[str] = []

    class Reader:
        async def generate_from_images(
            self, images: Sequence[bytes], prompt: str, **kwargs: Any
        ) -> str:
            captured.append(str(kwargs["system_prompt"]))
            assert "response_schema" in kwargs
            return json.dumps({"retrieval_text": "合成の説明"})

    saved = "## Step 1: 保存した画像読み取り指示\n原文を確認する。"
    with bind_prompt_overrides({"picture_description.system": saved}):
        describer = EnterpriseAiPictureDescriber(
            Reader(), asyncio.get_running_loop(), model_id="vendor.vision"
        )
    with bind_prompt_overrides({"picture_description.system": "後から変更された指示"}):
        result = await describer._describe([b"synthetic"], "合成の入力", "")
    assert captured == [VISION_SYSTEM_PROMPT]
    assert describer.system_prompt == VISION_SYSTEM_PROMPT
    assert result["retrieval_text"] == "合成の説明"


def test_legacy_custom_rules_are_used_when_no_independent_rules_are_saved() -> None:
    rendered = refine_image_retrieval_prompt(_legacy())
    assert LEGACY_RULES in rendered
    assert rendered.count(LEGACY_RULES) == 1


@pytest.mark.parametrize(
    ("permission", "allowed"),
    [
        ("menu.settings_parser_adapters", True),
        ("menu.settings_prompts", False),
        ("menu.settings_retrieval", False),
        ("menu.settings_evaluation", False),
        (None, False),
    ],
)
def test_vision_editor_requires_parser_settings_permission(
    permission: str | None, allowed: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tests.security_support import enable_production_auth, login

    oracle = FakePromptOracle()
    monkeypatch.setattr(routes, "OracleClient", lambda: oracle)
    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("vision-editor", [permission] if permission else [])
    client = LatestVersionClient(app)
    headers = login(client, "vision-editor")
    for key in KEYS:
        path = f"/api/settings/answer-prompts/{key}"
        result = client.put(path, json={"content": default_prompt(key)}, headers=headers)
        assert result.status_code == (200 if allowed else 403)
        assert client.delete(path, headers=headers).status_code == (200 if allowed else 403)
    assert oracle.saved == {}


async def test_saved_vision_instructions_reach_serialized_http_payload(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from pr_backend_core.response_schema import with_schema_field_guide
    from rag_parser_core.oci_enterprise_ai import OciEnterpriseAiClient, OciEnterpriseAiConfig

    from tests.test_oci_enterprise_ai import FakeEnterpriseAiTransport

    oracle = FakePromptOracle()
    monkeypatch.setattr(routes, "OracleClient", lambda: oracle)
    client = LatestVersionClient(app)
    rules = "### 保存した自然言語の方針\nラベルの原文を保持する。"
    result = await asyncio.to_thread(
        client.put,
        "/api/settings/answer-prompts/picture_description.rules",
        json={"content": rules},
    )
    assert result.status_code == 200
    # 固定の部品は保存できない（#6273）。
    stale = {
        "picture_description.system": "## Step 1: 保存した system\n合成の画像を読む。",
        "picture_description.picture": "## Step 6: 保存した picture 指示\n独立した図を読む。",
        "picture_description.table": "## Step 6: 保存した table 指示\n同じ行の画像を読む。",
    }
    for key, content in stale.items():
        result = await asyncio.to_thread(
            client.put, f"/api/settings/answer-prompts/{key}", json={"content": content}
        )
        assert result.status_code == 422
    assert set(oracle.saved) == {"picture_description.rules"}
    targets = {"picture": PICTURE_EXTRACTION_INSTRUCTION, "table": TABLE_EXTRACTION_INSTRUCTION}
    transport = FakeEnterpriseAiTransport(
        {"output_text": json.dumps({"retrieval_text": "合成の説明"})}
    )
    reader = OciEnterpriseAiClient(
        OciEnterpriseAiConfig(
            default_model_id="openai.gpt-oss-120b",
            vision_model_id="openai.gpt-oss-120b",
            oci_enterprise_ai_endpoint="https://inference.example/openai/v1",
            oci_enterprise_ai_api_key="synthetic-api-key",
        ),
        http_transport=transport,
    )
    # migration の前に残っていた保存値も、実行の経路では読まない。
    overrides = {key: str(row["content"]) for key, row in oracle.saved.items()} | stale
    with bind_prompt_overrides(overrides):
        describer = EnterpriseAiPictureDescriber(
            reader, asyncio.get_running_loop(), model_id="openai.gpt-oss-120b"
        )
        for target in ("picture", "table"):
            rendered = _render_prompt({}, target_kind=target, template=BODY)
            await describer._describe([b"synthetic-image"], rendered, "")
            payload = transport.calls[-1]["payload"]
            # 項目の意味(Field の説明)の正本は応答の schema(#4782)。送る時は system の
            # 最後の Step にして schema から外す(#5230)。
            guided, sent_schema = with_schema_field_guide(
                VISION_SYSTEM_PROMPT, picture_response_schema()
            )
            assert payload["instructions"] == guided
            content = payload["input"][0]["content"]
            text = next(row["text"] for row in content if row["type"] == "input_text")
            # BODY は Step 1 だけなので、対象の指示と出力契約は Step 2・3 に振り直す(#3810)。
            assert _renumbered(targets[target], 2) in text
            assert stale[f"picture_description.{target}"].splitlines()[1] not in text
            assert rules in text
            assert text.endswith(_renumbered(_picture_output_contract(), 3))
            assert payload["text"]["format"]["schema"] == sent_schema
            assert f"table_rows={MAX_TABLE_ROWS}" in text
    # HTTP transport は完全なスタブ。モデルの画像対応能力を実サービスで確認するテストではない。
    assert len(transport.calls) == 2


@pytest.mark.parametrize(
    "key", (*FIXED_KEYS, "picture_description.template", "picture_description.contract")
)
def test_fixed_parts_are_readonly_and_cannot_be_saved(
    monkeypatch: pytest.MonkeyPatch, key: str
) -> None:
    """固定の部品は保存も既定に戻すこともできず（422）、画面には読み取り専用で出る（#6273）。

    入力テンプレートの部品は「プロンプト」の編集欄（``image_retrieval``）の写しなので、
    その key を指す。
    """
    oracle = FakePromptOracle()
    monkeypatch.setattr(routes, "OracleClient", lambda: oracle)
    client = LatestVersionClient(app)
    path = f"/api/settings/answer-prompts/{key}"
    assert client.put(path, json={"content": "## Step 1: 変更する\n合成。"}).status_code == 422
    assert client.delete(path).status_code == 422
    assert oracle.saved == {}
    data = client.get("/api/settings/answer-prompts").json()["data"]
    assert key not in {row["key"] for row in data["prompts"]}
    stage = next(s for s in data["stages"] if s["id"] == "picture_description")
    part = next(p for p in stage["prompts"] if f"picture_description.{p['id']}" == key)
    assert part["prompt_key"] == (IMAGE_RETRIEVAL_PROMPT_KEY if key.endswith(".template") else None)


@pytest.mark.parametrize("target_kind", ["picture", "table"])
@pytest.mark.parametrize(
    "metadata",
    [
        {},
        {
            "image_inputs": [{}, {}],
            "next_record": {"text_preview": "合成の本文"},
            "source_slide_shapes": "#1 合成の図形",
        },
    ],
    ids=["no-context", "all-context"],
)
def test_stale_saved_fixed_parts_do_not_change_what_is_sent(
    target_kind: str, metadata: dict[str, Any]
) -> None:
    """固定にした部品の保存値が残っていても、送る文は既定のときと同じ（#6273）。"""
    stale = {key: f"## Step 1: 残っている保存値 {key}\n合成。" for key in FIXED_KEYS}
    with bind_prompt_overrides({}):
        default = _render_prompt(metadata, target_kind=target_kind, template=BODY)
    with bind_prompt_overrides(stale):
        with_stale = _render_prompt(metadata, target_kind=target_kind, template=BODY)
    assert with_stale == default
    assert "残っている保存値" not in default


def test_resetting_template_preserves_legacy_rules(monkeypatch: pytest.MonkeyPatch) -> None:
    oracle = FakePromptOracle()
    asyncio.run(oracle.edit_answer_prompts(lambda _saved: {"image_retrieval": _legacy()}))
    monkeypatch.setattr(routes, "OracleClient", lambda: oracle)
    client = LatestVersionClient(app)
    result = client.delete("/api/settings/answer-prompts/image_retrieval")
    assert result.status_code == 200
    assert "image_retrieval" not in oracle.saved
    assert oracle.saved["picture_description.rules"]["content"] == LEGACY_RULES
