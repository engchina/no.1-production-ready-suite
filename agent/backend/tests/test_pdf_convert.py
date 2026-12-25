"""Word・PowerPoint から PDF への変換（`pdf_convert`。#7197）。

LibreOffice は偽の実行ファイル（PATH の `soffice`）で確かめる: 環境変数・プロファイル、時間切れと
取消で子の process まで止まること、同時の数、作った PDF の検査。実物の変換は、LibreOffice と字体が
ある環境だけで確かめる。値は合成。
"""

from __future__ import annotations

import io
import os
import time
from collections.abc import Callable
from pathlib import Path
from threading import BoundedSemaphore, Timer

import pytest
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DictionaryObject, NameObject
from pytest import MonkeyPatch

from app.features.agent import pdf_convert
from app.features.agent.call_abort import (
    TOOL_CALL_ABORTED_CODE,
    abort_run_calls,
    bind_call_abort,
)
from app.features.agent.docx_document import (
    FONT_NAME,
    DocumentContent,
    ParagraphBlock,
    build_document,
)
from app.features.agent.tools import ExternalToolError

RUN_ID = "run-pdf-convert"
REAL_UNAVAILABLE = pdf_convert.unavailable_reason()
# CI の Agent / Backend が付ける（LibreOffice の導入に失敗しても、実物の変換を飛ばして通さない）。
REAL_REQUIRED = os.environ.get("AGENT_TEST_REQUIRE_LIBREOFFICE") == "1"


def _pdf(*, pages: int = 1, font: DictionaryObject | None = None) -> bytes:
    writer = PdfWriter()
    for _ in range(pages):
        page = writer.add_blank_page(width=595, height=842)
        if font is not None:
            page[NameObject("/Resources")] = DictionaryObject(
                {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
            )
    buffer = io.BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


NOT_EMBEDDED = DictionaryObject(
    {
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    }
)


@pytest.fixture
def soffice(tmp_path: Path, monkeypatch: MonkeyPatch) -> Callable[[str], Path]:
    """PATH の先頭に偽の `soffice` を置く関数（`body` は shell。`$OUT` は記録のフォルダ）。"""
    folder = tmp_path / "bin"
    folder.mkdir()
    monkeypatch.setenv("PATH", f"{folder}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setattr(pdf_convert, "_font_installed", lambda: True)

    def install(body: str) -> Path:
        path = folder / "soffice"
        path.write_text(f'#!/bin/bash\nOUT="{tmp_path}"\n{body}\n', encoding="utf-8")
        path.chmod(0o755)
        return tmp_path

    return install


def _code(data: bytes = b"PK\x03\x04") -> str:
    with pytest.raises(ExternalToolError) as error:
        pdf_convert.convert_to_pdf(data, ".docx")
    return error.value.code


def _is_gone(pid_file: Path) -> bool:
    pid = int(pid_file.read_text())
    for _ in range(50):
        try:
            state = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
        except (FileNotFoundError, ProcessLookupError):
            return True
        if state == "Z":  # 止まっている（親の回収を待つだけ）
            return True
        time.sleep(0.05)
    return False


def test_conversion_uses_a_fresh_profile_and_passes_no_secrets(
    soffice: Callable[[str], Path], monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setenv("SYNTHETIC_SECRET", "synthetic-secret-value")
    out = soffice(
        'env > "$OUT/env"; printf "%s\\n" "$@" > "$OUT/args"; pwd > "$OUT/cwd"\n'
        'cp profile/user/registrymodifications.xcu "$OUT/registry"; cp "$OUT/ready.pdf" input.pdf'
    )
    (out / "ready.pdf").write_bytes(_pdf(pages=2))

    converted = pdf_convert.convert_to_pdf(b"PK\x03\x04", ".docx")

    assert converted.page_count == 2
    assert converted.data == (out / "ready.pdf").read_bytes()
    assert "synthetic-secret-value" not in (out / "env").read_text()
    registry = (out / "registry").read_text(encoding="utf-8")
    # マクロを動かさず、Word・PowerPoint の字体を埋め込む字体に置き換える。
    assert '"DisableMacrosExecution" oor:op="fuse"><value>true<' in registry
    assert f"<value>{FONT_NAME}</value>" in registry
    assert f"<value>{pdf_convert.PDF_FONT_NAME}</value>" in registry
    work = (out / "cwd").read_text().strip()
    # 作業ファイルも変換ごとのフォルダに置く（強制終了しても /tmp に本文を残さない）。
    assert f"TMPDIR={work}\n" in (out / "env").read_text()
    assert f"-env:UserInstallation=file://{work}/profile" in (out / "args").read_text()
    # 変換の後に、元のファイルとプロファイルを残さない。
    assert not Path(work).exists()


def test_timeout_stops_the_child_processes(
    soffice: Callable[[str], Path], monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(pdf_convert, "CONVERT_TIMEOUT_SECONDS", 0.6)
    out = soffice('sleep 60 & echo $! > "$OUT/child"; wait')
    assert _code() == pdf_convert.PDF_TIMEOUT
    assert _is_gone(out / "child")


def test_cancelled_run_stops_the_conversion(soffice: Callable[[str], Path]) -> None:
    out = soffice('sleep 60 & echo $! > "$OUT/child"; wait')
    timer = Timer(0.5, abort_run_calls, [RUN_ID])
    started = time.monotonic()
    with bind_call_abort(RUN_ID) as abort:
        timer.start()
        assert _code() == TOOL_CALL_ABORTED_CODE
    assert abort.interrupted
    assert time.monotonic() - started < 10
    assert _is_gone(out / "child")


def test_busy_server_returns_an_error_instead_of_waiting_forever(
    soffice: Callable[[str], Path], monkeypatch: MonkeyPatch
) -> None:
    soffice("exit 0")
    slots = BoundedSemaphore(1)
    slots.acquire()
    monkeypatch.setattr(pdf_convert, "_slots", slots)
    monkeypatch.setattr(pdf_convert, "QUEUE_TIMEOUT_SECONDS", 0.3)
    assert _code() == pdf_convert.PDF_BUSY


@pytest.mark.parametrize("body", ["exit 1", "exit 0"], ids=["exit-code", "no-output"])
def test_failed_conversion_is_an_error(soffice: Callable[[str], Path], body: str) -> None:
    soffice(body)
    assert _code() == pdf_convert.PDF_FAILED
    # 枠を返すので、次の変換が待たされない。
    assert _code() == pdf_convert.PDF_FAILED


@pytest.mark.parametrize(
    "data",
    [b"%PDF-1.7 broken", _pdf(pages=0), _pdf(font=NOT_EMBEDDED)],
    ids=["broken", "no-page", "font-not-embedded"],
)
def test_unusable_pdf_is_not_returned(soffice: Callable[[str], Path], data: bytes) -> None:
    out = soffice('cp "$OUT/ready.pdf" input.pdf')
    (out / "ready.pdf").write_bytes(data)
    assert _code() == pdf_convert.PDF_FAILED


def test_missing_libreoffice_or_font_is_reported(
    soffice: Callable[[str], Path], monkeypatch: MonkeyPatch
) -> None:
    soffice("exit 0")
    assert pdf_convert.unavailable_reason() is None
    monkeypatch.setattr(pdf_convert, "_font_installed", lambda: False)
    assert "字体" in str(pdf_convert.unavailable_reason())
    monkeypatch.setattr(pdf_convert, "_soffice_path", lambda: None)
    assert "LibreOffice" in str(pdf_convert.unavailable_reason())
    assert _code() == pdf_convert.PDF_UNAVAILABLE


@pytest.mark.skipif(
    REAL_UNAVAILABLE is not None and not REAL_REQUIRED, reason=str(REAL_UNAVAILABLE)
)
def test_real_conversion_embeds_the_japanese_font() -> None:
    source = build_document(
        DocumentContent(title="合成の文書", blocks=[ParagraphBlock("合成の段落。")])
    )

    converted = pdf_convert.convert_to_pdf(source.data, ".docx")

    [page] = PdfReader(io.BytesIO(converted.data)).pages
    assert "合成の段落。" in page.extract_text()
    names = {str(font["/BaseFont"]) for font in pdf_convert._fonts(page["/Resources"])}
    assert names and all("NotoSansCJKjp" in name for name in names), names
