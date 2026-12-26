"""設定を足さない環境で、主要な形式が取り込みの前の検査を通る（#7269）。

ほかのテストは conftest が解析エンジンを Unstructured に変えた設定を使うので、配備の既定との
食い違いに気付けない。ここは Settings の既定に、配備の unit（`init_script.sh`）が渡す値だけを足す。
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

import pytest
from dotenv import dotenv_values

from app import config as config_module
from app.api.routes import documents as documents_route
from app.config import FileTypeDefaultEntry, Settings
from app.rag.file_type_defaults import builtin_file_type_default, classify_file_type
from app.rag.parser_source_guard import ParserSourceBlock, parser_source_block
from app.rag.source_profile import build_source_profile
from app.schemas.document import DocumentProcessingConfig

FLAG_ENV = "RAG_PARSER_STRUCTURED_RECORDS_JSONL_ENABLED"
FLAG = "rag_parser_structured_records_jsonl_enabled"


BACKEND_DIR = Path(__file__).resolve().parents[1]


@pytest.fixture(autouse=True)
def _deployed_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in list(os.environ):
        if name.startswith(("RAG_PARSER_", "RAG_PREPROCESS_")) and not name.endswith("_FILE"):
            monkeypatch.delenv(name)
    init_script = (BACKEND_DIR.parent / "init_script.sh").read_text(encoding="utf-8")
    values = re.findall(r"^Environment=(RAG_P(?:ARSER|REPROCESS)_\w+)=(\S+)$", init_script, re.M)
    assert ("RAG_PREPROCESS_ENABLED", "true") in values
    for name, value in values:
        monkeypatch.setenv(name, value)


def _block(settings: Settings, extension: str) -> ParserSourceBlock | None:
    """アップロードと取り込みの開始が使うのと同じ解決と検査。"""
    file_name = f"sample{extension}"
    resolved, _ = documents_route._merge_document_processing_config(
        DocumentProcessingConfig(), settings, file_type=classify_file_type(file_name, None)
    )
    profile = build_source_profile(
        original_file_name=file_name,
        sanitized_file_name=file_name,
        content_type=None,
        file_size_bytes=16,
        content_sha256="a" * 64,
    )
    return parser_source_block(resolved, profile)


@pytest.mark.parametrize(
    "extension",
    [
        ".pdf",
        ".docx",
        ".xlsx",
        ".pptx",
        ".jpg",
        ".jpeg",
        ".png",
        # 同じ行の既定で変換する旧形式と CSV。
        ".doc",
        ".ppt",
        ".xls",
        ".csv",
    ],
)
def test_shipped_defaults_pass_the_source_check(extension: str) -> None:
    assert _block(Settings(_env_file=None), extension) is None


def test_env_example_matches_the_shipped_default() -> None:
    example = dotenv_values(BACKEND_DIR / ".env.example")
    assert example[FLAG_ENV] == "true"
    assert Settings.model_fields[FLAG].default is True


def test_saved_file_without_the_flag_uses_the_shipped_default() -> None:
    settings = Settings(_env_file=None)
    config_module._load_parser_adapters(settings, {"adapter_backend": "docling"})
    assert _block(settings, ".xlsx") is None


@pytest.mark.parametrize("source", ["env", "parser-settings"])
def test_explicitly_disabled_environment_keeps_following_the_global_default(
    source: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """保存済みの無効の値は変えない（行の全体が全体の既定に従い、理由を画面に出す）。"""
    if source == "env":
        monkeypatch.setenv(FLAG_ENV, "false")
    else:
        saved = tmp_path / "parser-settings.json"
        saved.write_text(json.dumps({"structured_records_jsonl_enabled": False}), encoding="utf-8")
        monkeypatch.setenv("RAG_PARSER_SETTINGS_FILE", str(saved))
    settings = Settings(_env_file=None)
    config_module.load_persisted_parser_settings(settings)

    entry, reason = builtin_file_type_default(settings, "excel")
    assert entry == FileTypeDefaultEntry()
    assert reason is not None and FLAG_ENV in reason
    block = _block(settings, ".xlsx")
    assert block is not None
    assert block.code == "parser_source_unsupported"
    assert "Excel→JSONL を選ぶと" in block.message
    assert _block(settings, ".docx") is None


def test_saving_the_excel_row_works_even_when_the_flag_is_disabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """更新手順の案内（形式別の既定で Excel の行を保存する）で、無効の環境も取り込める。"""
    monkeypatch.setenv(FLAG_ENV, "false")
    settings = Settings(_env_file=None)
    settings._file_type_defaults = {
        "excel": FileTypeDefaultEntry(
            preprocess_profile="excel_to_jsonl",
            parser_adapter_backend="structured_records_jsonl",
            chunking_strategy="fixed_delimiter",
        )
    }
    assert _block(settings, ".xlsx") is None
