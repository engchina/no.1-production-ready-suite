"""共通 `.env` の書き出し（`format_env_value` / `write_env_values`）の往復のテスト（#1112）。

secret を画面から保存した値と、再起動後に python-dotenv（pydantic-settings も同じ）で読み戻した値が
同じになること（前後の空白・`${...}`・引用符・改行）。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from dotenv import dotenv_values
from pydantic_settings import BaseSettings, SettingsConfigDict

from pr_system_settings.env_file import (
    _EXAMPLE_KEY_RE,
    _example_layout,
    format_env_value,
    write_env_values,
)

ROUND_TRIP_VALUES = [
    "plain",
    "  pass with spaces  ",
    " ",
    "a${HOME}b",
    "${PLATFORM_ORACLE_USER}",
    "${:-x}",
    "$${HOME}",
    "abc${",
    "a$b$",
    "${HOME:-fallback}",
    'quote"inside',
    "single'quote",
    "back\\slash",
    "back\\slash with space",
    "trailing backslash\\",
    "hash # inside",
    "hash#inside",
    "line1\nline2",
    "cr\rlf",
    "tab\tinside",
    "日本語のパスワード",
    "=equals=",
]


@pytest.mark.parametrize("value", ROUND_TRIP_VALUES, ids=range(len(ROUND_TRIP_VALUES)))
def test_write_env_values_round_trips_with_python_dotenv(tmp_path: Path, value: str) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text("PLATFORM_ORACLE_USER=APP\n", encoding="utf-8")

    write_env_values(env_file, {"PLATFORM_SECRET": value}, section_comment="# secret")

    assert dotenv_values(env_file)["PLATFORM_SECRET"] == value
    # 次の保存で行が崩れない（値が 1 行に収まり、ほかの key を壊さない）。
    write_env_values(env_file, {"PLATFORM_OTHER": "x"}, section_comment="# other")
    values = dotenv_values(env_file)
    assert values["PLATFORM_SECRET"] == value
    assert values["PLATFORM_ORACLE_USER"] == "APP"
    assert values["PLATFORM_OTHER"] == "x"


def test_write_env_values_round_trips_with_pydantic_settings(tmp_path: Path) -> None:
    """製品の Settings（pydantic-settings の `env_file`）で読んでも同じ値になる。"""
    env_file = tmp_path / ".env"
    password = "  Pa${HOME}ss \"w'rd\\  "
    write_env_values(env_file, {"PLATFORM_ORACLE_PASSWORD": password}, section_comment="# DB")

    class _Settings(BaseSettings):
        model_config = SettingsConfigDict(env_file=env_file, env_prefix="PLATFORM_")

        oracle_password: str = ""

    assert _Settings().oracle_password == password


def test_format_env_value_keeps_simple_values_unquoted() -> None:
    assert format_env_value("") == ""
    assert format_env_value("ap-tokyo-1") == "ap-tokyo-1"
    assert format_env_value("/u01/data/rag") == "/u01/data/rag"
    assert format_env_value("a b") == '"a b"'


EXAMPLE = """# 見本
# ===== 接続 =====
# 接続先
P_HOST=
P_PORT=1
# ===== モデル =====
# キー
P_KEY=
# P_LIMIT=3
P_MODE=a
# ===== 記録 =====
P_TRACE=1
"""


@pytest.mark.parametrize(
    ("current", "values", "expected"),
    [
        pytest.param(
            "P_KEY=x\nP_MODE=a\n",
            {"P_LIMIT": "5"},
            "P_KEY=x\nP_LIMIT=5\nP_MODE=a\n",
            id="前の変数の後ろ",
        ),
        pytest.param(
            "# ===== モデル =====\n# 説明\nP_LIMIT=3\n",
            {"P_KEY": "x"},
            "# ===== モデル =====\nP_KEY=x\n# 説明\nP_LIMIT=3\n",
            id="後の変数の説明の前",
        ),
        pytest.param(
            "P_HOST=h\n\nP_TRACE=1\n",
            {"P_KEY": "x", "P_MODE": "b"},
            "P_HOST=h\n\n# ===== モデル =====\nP_KEY=x\nP_MODE=b\n\nP_TRACE=1\n",
            id="区分ごと足す",
        ),
        pytest.param(
            "P_HOST=h\n",
            {"OTHER": "x"},
            "P_HOST=h\n\n# 追加\nOTHER=x\n",
            id="見本に無い変数は末尾",
        ),
        pytest.param(
            "",
            {"P_KEY": "x", "P_HOST": "h"},
            "# ===== 接続 =====\nP_HOST=h\n\n# ===== モデル =====\nP_KEY=x\n",
            id="空のファイル",
        ),
    ],
)
def test_new_values_follow_the_example_order(
    tmp_path: Path, current: str, values: dict[str, str], expected: str
) -> None:
    """新しい変数は、見本と同じ区分・順の位置に入る（#7214）。"""
    (tmp_path / ".env.example").write_text(EXAMPLE, encoding="utf-8")
    env_file = tmp_path / ".env"
    env_file.write_text(current, encoding="utf-8")

    write_env_values(env_file, values, section_comment="# 追加")

    assert env_file.read_text(encoding="utf-8") == expected
    assert {k: dotenv_values(env_file)[k] for k in values} == values


def test_new_values_are_appended_without_an_example(tmp_path: Path) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text("P_MODE=a\n", encoding="utf-8")

    write_env_values(env_file, {"P_KEY": "x"}, section_comment="# 追加")

    assert env_file.read_text(encoding="utf-8") == "P_MODE=a\n\n# 追加\nP_KEY=x\n"


@pytest.mark.parametrize(
    "example",
    [
        "platform/.env.example",
        "rag/backend/.env.example",
        "nl2sql/backend/.env.example",
        "agent/backend/.env.example",
    ],
)
def test_examples_keep_every_variable_in_a_section(example: str) -> None:
    """見本の変数は 1 回だけ、種類ごとの区分（`# ===== … =====`）の中に置く（#7214）。"""
    path = Path(__file__).resolve().parents[4] / example
    listed = [
        match.group(1)
        for line in path.read_text(encoding="utf-8").splitlines()
        if (match := _EXAMPLE_KEY_RE.match(line)) and "=local is permitted" not in line
    ]
    in_sections = [key for _, keys in _example_layout(path) for key in keys]

    assert len(listed) == len(set(listed))
    assert set(listed) <= set(in_sections)
