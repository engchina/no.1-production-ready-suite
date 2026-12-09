"""回答プロンプトの画面の「各段のプロンプト」とコードのずれを防ぐ(#2054)。

- 一覧の各プロンプトの定数は、実行のコード(一覧の定義の外)から参照されている。
- 実行のコードが定義するプロンプトの定数は、一覧に入っているか、載せない理由がある。
- 段・区分・部分には画面の文言(i18n)がある。
"""

from __future__ import annotations

import ast
import importlib
import re
from collections.abc import Iterator
from functools import cache
from pathlib import Path

import pytest

from app.rag.answer_prompts import (
    PROMPT_PHASES,
    PROMPT_STAGES,
    STAGE_PROMPT_REFS,
    readonly_prompt_stages,
)
from tests.frontend_i18n_support import frontend_i18n_text

BACKEND = Path(__file__).resolve().parents[1]
RAG = BACKEND.parent
# 実行のコード(package 名, 置き場所)。テスト・CLI の置き場所は中に無い。
RUNTIME_PACKAGES = (
    ("app", BACKEND / "app"),
    ("rag_engine", RAG / "packages" / "rag_engine" / "rag_engine"),
)
# 一覧を作る module 自身の参照は「使われている」に数えない。
LIST_MODULE = "app.rag.answer_prompts"

# プロンプトの定数とみなす名前(module の直下に置く文字列か dict)。
PROMPT_NAME = re.compile(
    r"^_?[A-Z][A-Z0-9_]*(PROMPT|PROMPT_TEMPLATE|INSTRUCTIONS?|REQUIREMENTS|_RULE)$"
)

# 一覧に載せないプロンプトの定数と、その理由。
EDITABLE_DEFAULT = "編集できるプロンプトの既定値(画面は編集欄で示す)"
PROBE_ONLY = "Enterprise AI の契約の確認の CLI だけ"
NOT_LISTED = {
    "rag_engine.knowledge.prompt_files:DEFAULT_IMAGE_RETRIEVAL_PROMPT": EDITABLE_DEFAULT,
    # 検証・確認の CLI だけが使う(回答・取込・品質評価の経路では使わない)。
    "app.rag.enterprise_ai_probe:DEFAULT_LLM_PROMPT": PROBE_ONLY,
    "app.rag.enterprise_ai_probe:PROBE_SYSTEM_PROMPT": PROBE_ONLY,
    "app.rag.enterprise_ai_probe:DEFAULT_VLM_PROMPT": PROBE_ONLY,
}


def _runtime_files() -> Iterator[tuple[str, Path]]:
    for package, root in RUNTIME_PACKAGES:
        for path in sorted(root.rglob("*.py")):
            parts = path.relative_to(root).with_suffix("").parts
            module = ".".join((package, *parts))
            yield (module.removesuffix(".__init__"), path)


@cache
def _tree(path: Path) -> ast.Module:
    return ast.parse(path.read_text(encoding="utf-8"), filename=str(path))


def _module_level_names(tree: ast.Module) -> Iterator[str]:
    for node in tree.body:
        targets = (
            node.targets
            if isinstance(node, ast.Assign)
            else [node.target]
            if isinstance(node, ast.AnnAssign)
            else []
        )
        for target in targets:
            if isinstance(target, ast.Name):
                yield target.id


def _defined_prompt_constants() -> set[str]:
    """実行のコードが module の直下に置くプロンプトの定数(``module:名前``)。"""
    found: set[str] = set()
    for module, path in _runtime_files():
        if module == LIST_MODULE:
            continue
        names = [name for name in _module_level_names(_tree(path)) if PROMPT_NAME.match(name)]
        if not names:
            continue
        loaded = importlib.import_module(module)
        for name in names:
            if isinstance(getattr(loaded, name, None), str | dict):
                found.add(f"{module}:{name}")
    return found


def _listed_refs() -> list[str]:
    return [ref for stage in PROMPT_STAGES for _, ref in stage.parts]


def _loads(tree: ast.AST, name: str) -> int:
    return sum(
        1
        for node in ast.walk(tree)
        if isinstance(node, ast.Name) and node.id == name and isinstance(node.ctx, ast.Load)
    )


def _imports(tree: ast.AST, module: str, name: str) -> bool:
    return any(
        isinstance(node, ast.ImportFrom)
        and node.module == module
        and any(alias.name == name for alias in node.names)
        for node in ast.walk(tree)
    )


def _runtime_uses(ref: str) -> int:
    """定数を実行のコードが参照する回数(定義の module の中の読み取り + 他の module の import)。"""
    module, _, name = ref.partition(":")
    uses = 0
    for other, path in _runtime_files():
        if other == LIST_MODULE:
            continue
        tree = _tree(path)
        if other == module:
            uses += _loads(tree, name)
        elif _imports(tree, module, name) and _loads(tree, name):
            uses += 1
    return uses


@pytest.mark.parametrize("ref", _listed_refs(), ids=_listed_refs())
def test_listed_prompt_is_used_by_runtime_code(ref: str) -> None:
    assert _runtime_uses(ref) > 0, (
        f"{ref} は実行のコードから使われていません。一覧から外してください。"
    )


def test_runtime_prompt_constants_are_listed_or_explained() -> None:
    defined = _defined_prompt_constants()
    listed = set(_listed_refs())
    missing = sorted(defined - listed - set(NOT_LISTED))
    assert missing == [], (
        f"実行のコードのプロンプトが画面の一覧(PROMPT_STAGES)にありません: {missing}"
    )
    # 載せない理由の一覧に、もう無い定数を残さない。
    assert sorted(set(NOT_LISTED) - defined) == []
    assert listed & set(NOT_LISTED) == set()


def test_stages_follow_processing_order_with_content() -> None:
    stages = readonly_prompt_stages()
    ids = [stage["id"] for stage in stages]
    assert len(ids) == len(set(ids))
    order = [PROMPT_PHASES.index(str(stage["phase"])) for stage in stages]
    assert order == sorted(order), "段は処理の順(PROMPT_PHASES)に並べる"
    for stage in stages:
        prompts = stage["prompts"]
        assert isinstance(prompts, list) and prompts
        for prompt in prompts:
            assert str(prompt["content"]).strip(), f"{stage['id']}.{prompt['id']} が空です"


def test_every_stage_phase_and_part_has_screen_copy() -> None:
    """部品が 2 つ以上の段は、送る順に 1 つの欄にまとめるときの見出しを部品ごとに持つ（#6273）。

    欄のラベル（part.<id>）が要るのは、編集欄の部品と、部品が 1 つの段の部品だけ。
    """
    keys = set(re.findall(r'^\s*"(settings\.answerPrompts\.[^"]+)":', frontend_i18n_text(), re.M))
    expected = {f"settings.answerPrompts.phase.{phase}" for phase in PROMPT_PHASES}
    headings: set[str] = set()
    for stage in readonly_prompt_stages():
        stage_id, parts = str(stage["id"]), stage["prompts"]
        assert isinstance(parts, list)
        expected.add(f"settings.answerPrompts.phase.{stage['phase']}.description")
        expected.add(f"settings.answerPrompts.stage.{stage_id}")
        expected.add(f"settings.answerPrompts.stage.{stage_id}.condition")
        for part in parts:
            if part.get("prompt_key") in STAGE_PROMPT_REFS or len(parts) == 1:
                expected.add(f"settings.answerPrompts.part.{part['id']}")
            if len(parts) > 1:
                headings.add(f"settings.answerPrompts.partHeading.{stage_id}.{part['id']}")
    assert sorted((expected | headings) - keys) == []
    # 使われない見出しを残さない。
    assert sorted({key for key in keys if ".partHeading." in key} - headings) == []


def test_all_runtime_instructions_use_markdown_sections() -> None:
    for stage in readonly_prompt_stages():
        parts = stage["prompts"]
        assert isinstance(parts, list)
        for part in parts:
            # 監査の理由の規則など、Step に連結する部分は小節のまま表示する。
            assert re.search(r"^#{2,3} \S", str(part["content"]), re.M), (stage["id"], part["id"])


def test_every_editable_stage_has_a_runtime_override_lookup() -> None:
    used = {
        node.args[0].value
        for _module, path in _runtime_files()
        for node in ast.walk(_tree(path))
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id == "resolve_prompt"
        and node.args
        and isinstance(node.args[0], ast.Constant)
        and isinstance(node.args[0].value, str)
    }
    assert set(STAGE_PROMPT_REFS) <= used


def test_all_default_stage_instructions_follow_ordered_steps() -> None:
    """追加部品は組立先の Step を継続し、それ以外は Step 1 から始める。"""
    continuations = {
        ("picture_description", "picture"): 6,
        ("picture_description", "table"): 6,
        ("picture_description", "contract"): 7,
        # 生成の system は役割の文（Step 5 まで）に固定の部分と未確定の前提を続けて足す（#4782）。
        # 検索・回答プロファイルの回答の指示に足す文があるときは、役割の文の後に 1 つ足す（#5848）。
        ("generation", "answerInstruction"): 6,
        ("generation", "fixed"): 6,
        ("generation", "assumptionSystem"): 9,
        # 回答生成の user の入力（既定は Step 6 まで）の後ろに足す作り直しの部品（#4586）。
        ("generation", "sourceOnlyDerivation"): 7,
        ("generation", "headerOnlySource"): 7,
    }
    for stage in readonly_prompt_stages():
        parts = stage["prompts"]
        assert isinstance(parts, list)
        for part in parts:
            identity = (str(stage["id"]), str(part["id"]))
            content = str(part["content"])
            if identity in {
                ("audit", "compactRule"),
                ("picture_description", "rules"),
                # 周辺の入力があるときだけ対象の指示（Step 6）の後ろに足す小節。
                ("picture_description", "contextImage"),
                ("picture_description", "contextRecords"),
                ("picture_description", "sourceShapes"),
                ("generation", "evidenceReading"),
                ("generation", "guideRules"),
            }:
                # 判定の理由の書き方は監査の最後の Step 内の追加規則。
                # 読み方は生成の入力の Step 内の追加規則。
                assert content.lstrip().startswith("### ")
                assert not re.search(r"^## ", content, re.M)
                continue
            steps = [int(n) for n in re.findall(r"^## Step (\d+): \S", content, re.M)]
            first = continuations.get(identity, 1)
            assert content.lstrip().startswith(f"## Step {first}:"), identity
            assert steps and steps == list(range(first, first + len(steps))), identity
            assert not re.search(r"^## (?!Step \d+:)", content, re.M), identity


def test_every_catalog_default_is_the_executed_instruction_constant() -> None:
    """画面だけの見出し変換を認めず、既定値と実行用の定数を一致させる。"""
    from app.rag.answer_prompts import prompt_constant

    displayed: dict[tuple[str, str], str] = {}
    for displayed_stage in readonly_prompt_stages():
        parts = displayed_stage["prompts"]
        assert isinstance(parts, list)
        for part in parts:
            displayed[str(displayed_stage["id"]), str(part["id"])] = str(part["content"])
    for stage in PROMPT_STAGES:
        for part_id, ref in stage.parts:
            assert displayed[stage.id, part_id] == prompt_constant(ref)


def test_default_prompt_steps_have_one_blank_line_between_sections() -> None:
    """画面とモデルが使う既定指示の Step 境界を読みやすく揃える。"""
    for stage in readonly_prompt_stages():
        parts = stage["prompts"]
        assert isinstance(parts, list)
        for part in parts:
            lines = str(part["content"]).splitlines()
            for index, line in enumerate(lines):
                if index == 0 or not re.match(r"^## Step \d+:", line):
                    continue
                identity = (stage["id"], part["id"], line)
                assert lines[index - 1] == "", identity
                if index >= 2:
                    assert lines[index - 2].strip(), identity


def test_batch_reading_uses_the_fixed_instruction_not_a_saved_one() -> None:
    import json
    from dataclasses import replace

    from rag_engine.config import get_settings
    from rag_engine.generation.batched_evidence import (
        BATCH_READING_PROMPT,
        BatchReading,
        prepare_batched_evidence,
    )

    from app.rag.answer_prompts import prompt_overrides

    base = get_settings(environ={}, dotenv_path=None)
    providers = {
        key: replace(value, max_output_tokens=100) for key, value in base.llm_providers.items()
    }
    # 根拠の文字予算は入力の上限の 1/2（3000 字。#5813）。
    config = replace(base, llm_providers=providers, answer_max_input_tokens=6000)
    custom = "## Step 1: 合成の保存済み読取指示\n完全な原質問と全文を読む。"
    inputs = [
        {
            "evidence_id": "E1",
            "source_id": "p1",
            "start": 0,
            "end": 6000,
            "text": "合成の原文。" * 1000,
        }
    ]
    calls = []

    def read(system: str, prompt: str, schema: type[BatchReading]) -> BatchReading:
        assert system == BATCH_READING_PROMPT
        values = json.loads(prompt)["evidence"]
        calls.extend(values)
        return schema(findings=[])

    with prompt_overrides({"generation.batchReading": custom}):
        _, _, diagnostic = prepare_batched_evidence(
            inputs,
            config,
            question="合成の質問",
            render=lambda spans: "".join(s["text"] for s in spans),
            evidence_text=lambda spans: "".join(s["text"] for s in spans),
            system="指示",
            schema={},
            read=read,
            unusable_output=lambda error: False,
        )
    assert diagnostic["batch_count"] > 1
    assert sum(value["text"].count("合成の原文。") for value in calls) == 1000
