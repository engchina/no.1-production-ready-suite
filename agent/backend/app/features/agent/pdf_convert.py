"""Word・PowerPoint のファイルを PDF にする（LibreOffice。#7197）。

ツール `pdf_create`（`pdf_tool`）が、`docx_create`・`pptx_create` の作ったファイルだけを渡す。外から
来た Office のファイルは渡さない（Agent のサーバーで開かない）。Run・DB には依らない。

- 変換ごとに新しい利用者のプロファイルを使い、終わったら消す（並行の変換がプロファイルを奪い
  合わない。マクロは無効）。環境変数は最小だけを渡す（接続情報・API キーを子の process に
  渡さない）。
- 字体: Word・PowerPoint の字体（`游ゴシック`）は Linux に無く、任せると中国語の字体などが混ざる。
  プロファイルの置き換えの表で `PDF_FONT_NAME` にし、PDF に埋め込む。
- 時間切れ・Run の取消では、process group ごと止める（`soffice` は子の process を起動するので、
  親だけを止めると残る）。
- 返す前に、PDF として開けること・ページがあること・使った字体が埋め込まれていることを確かめる。
"""

from __future__ import annotations

import io
import logging
import os
import shutil
import signal
import subprocess  # nosec B404 - soffice・fc-list を固定の引数で呼ぶだけ
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from pathlib import Path
from threading import BoundedSemaphore
from time import monotonic
from typing import Any

from pypdf import PdfReader

from app.features.agent.call_abort import (
    TOOL_CALL_ABORTED_CODE,
    TOOL_CALL_ABORTED_MESSAGE,
    current_call_abort,
)
from app.features.agent.docx_document import FONT_NAME as DOCX_FONT_NAME
from app.features.agent.pptx_presentation import FONT_NAME as PPTX_FONT_NAME
from app.features.agent.tools import ExternalToolError

logger = logging.getLogger(__name__)

# PDF に埋め込む字体（配備は `agent/init_script.sh` が入れる）。
PDF_FONT_NAME = "Noto Sans CJK JP"
# 1 回の変換の時間の上限と、同時に動かす数・空きを待つ時間の上限（秒）。
CONVERT_TIMEOUT_SECONDS = 60.0
MAX_CONCURRENT_CONVERSIONS = 2
QUEUE_TIMEOUT_SECONDS = 45.0
_POLL_SECONDS = 0.2

PDF_UNAVAILABLE = "pdf.unavailable"
PDF_BUSY = "pdf.busy"
PDF_TIMEOUT = "pdf.timeout"
PDF_FAILED = "pdf.convert_failed"

_slots = BoundedSemaphore(MAX_CONCURRENT_CONVERSIONS)

_COMMON = "/org.openoffice.Office.Common"


def _font_pair(index: int, name: str) -> str:
    return (
        f'<item oor:path="{_COMMON}/Font/Substitution/FontPairs">'
        f'<node oor:name="_{index}" oor:op="replace">'
        f'<prop oor:name="ReplaceFont" oor:op="fuse"><value>{name}</value></prop>'
        f'<prop oor:name="SubstituteFont" oor:op="fuse"><value>{PDF_FONT_NAME}</value></prop>'
        '<prop oor:name="Always" oor:op="fuse"><value>true</value></prop>'
        '<prop oor:name="OnScreenOnly" oor:op="fuse"><value>false</value></prop>'
        "</node></item>\n"
    )


# 変換ごとに作る LibreOffice のプロファイル（マクロの無効・字体の置き換え）。
_PROFILE_REGISTRY = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<oor:items xmlns:oor="http://openoffice.org/2001/registry"'
    ' xmlns:xs="http://www.w3.org/2001/XMLSchema"'
    ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n'
    f'<item oor:path="{_COMMON}/Security/Scripting">'
    '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>\n'
    f'<item oor:path="{_COMMON}/Security/Scripting">'
    '<prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>\n'
    f'<item oor:path="{_COMMON}/Font/Substitution">'
    '<prop oor:name="Replacement" oor:op="fuse"><value>true</value></prop></item>\n'
    + "".join(
        _font_pair(index, name)
        for index, name in enumerate(sorted({DOCX_FONT_NAME, PPTX_FONT_NAME}))
    )
    + "</oor:items>\n"
)


@dataclass(frozen=True, slots=True)
class ConvertedPdf:
    data: bytes = field(repr=False)
    page_count: int


def _soffice_path() -> str | None:
    return shutil.which("soffice") or shutil.which("libreoffice")


def _font_installed() -> bool:
    command = shutil.which("fc-list")
    if command is None:
        return False
    try:
        listed = subprocess.run(  # nosec B603 - 固定の引数
            [command, f":family={PDF_FONT_NAME}", "family"],
            capture_output=True,
            timeout=10,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return bool(listed.stdout.strip())


def unavailable_reason() -> str | None:
    """PDF にできない理由（できるなら None）。"""
    if _soffice_path() is None:
        return "PDF への変換に使う LibreOffice が、サーバーにありません。"
    if not _font_installed():
        return f"PDF に埋め込む字体（{PDF_FONT_NAME}）が、サーバーにありません。"
    return None


def _raise_if_aborted() -> None:
    abort = current_call_abort()
    if abort is not None and abort.aborted:
        abort.note_interrupted()
        raise ExternalToolError(TOOL_CALL_ABORTED_CODE, TOOL_CALL_ABORTED_MESSAGE)


@contextmanager
def conversion_slot() -> Iterator[None]:
    """同時に動かす数の枠（空かなければ誤り。待つ間の取消にも応じる）。"""
    deadline = monotonic() + QUEUE_TIMEOUT_SECONDS
    while not _slots.acquire(timeout=_POLL_SECONDS):
        _raise_if_aborted()
        if monotonic() >= deadline:
            raise ExternalToolError(
                PDF_BUSY, "ほかの PDF の作成が続いています。少し待ってから呼び直してください。"
            )
    try:
        yield
    finally:
        _slots.release()


def _stop(process: subprocess.Popen[bytes]) -> None:
    """process group ごと止める（`start_new_session` で作ったので、group の ID は PID と同じ）。"""
    with suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGKILL)
    process.wait()


def run_process(command: list[str], *, cwd: Path, timeout_seconds: float) -> int | None:
    """外から来た内容を読む process を動かし、終了コードを返す（時間切れは None）。

    環境変数は最小だけを渡す。時間切れ・Run の取消では、子の process まで止める。
    """
    process = subprocess.Popen(  # nosec B603 - 固定の引数（ファイル名も固定）
        command,
        cwd=cwd,
        env={
            "PATH": os.environ.get("PATH", os.defpath),
            "HOME": str(cwd),
            # 展開した本文の作業ファイル。強制終了では LibreOffice が消さないので、変換ごとの
            # フォルダに置いて一緒に消す。
            "TMPDIR": str(cwd),
            "LANG": "C.UTF-8",
        },
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    deadline = monotonic() + timeout_seconds
    try:
        while True:
            try:
                return process.wait(timeout=_POLL_SECONDS)
            except subprocess.TimeoutExpired:
                _raise_if_aborted()
                if monotonic() >= deadline:
                    return None
    finally:
        _stop(process)


def _run(command: list[str], *, cwd: Path) -> None:
    code = run_process(command, cwd=cwd, timeout_seconds=CONVERT_TIMEOUT_SECONDS)
    if code is None:
        raise ExternalToolError(
            PDF_TIMEOUT,
            f"PDF の作成が {CONVERT_TIMEOUT_SECONDS:g} 秒以内に終わりませんでした。"
            "内容を減らして作り直してください。",
        )
    if code != 0:
        logger.warning("agent_pdf_convert_failed", extra={"exit_code": code})
        raise ExternalToolError(PDF_FAILED, "PDF を作れませんでした。")


def _fonts(resources: Any) -> Iterator[Any]:
    """ページの resources の字体（グラフなどの Form XObject の中も見る）。"""
    resources = resources.get_object() if resources is not None else {}
    fonts = resources.get("/Font")
    for item in (fonts.get_object() if fonts is not None else {}).values():
        yield item.get_object()
    objects = resources.get("/XObject")
    for item in (objects.get_object() if objects is not None else {}).values():
        form = item.get_object()
        if form.get("/Subtype") == "/Form":
            yield from _fonts(form.get("/Resources"))


def _is_embedded(font: Any) -> bool:
    if font.get("/Subtype") == "/Type3":
        return True  # 字形を PDF の中に持つ
    descendants = font.get("/DescendantFonts")
    if descendants is not None:
        return all(_is_embedded(item.get_object()) for item in descendants.get_object())
    descriptor = font.get("/FontDescriptor")
    return descriptor is not None and any(
        key in descriptor.get_object() for key in ("/FontFile", "/FontFile2", "/FontFile3")
    )


def _checked(data: bytes) -> ConvertedPdf:
    """渡してよい PDF か（開ける・ページがある・字体が埋め込まれている）。"""
    try:
        pages = PdfReader(io.BytesIO(data)).pages
        count = len(pages)
        embedded = all(_is_embedded(font) for page in pages for font in _fonts(page["/Resources"]))
    except Exception as exc:  # 壊れた PDF は pypdf がさまざまな例外にする
        logger.warning("agent_pdf_unreadable", exc_info=True)
        raise ExternalToolError(PDF_FAILED, "作った PDF を開けませんでした。") from exc
    if count == 0 or not embedded:
        logger.warning("agent_pdf_invalid", extra={"page_count": count, "embedded": embedded})
        raise ExternalToolError(PDF_FAILED, "作った PDF のページか字体に不足があります。")
    return ConvertedPdf(data=data, page_count=count)


def convert_to_pdf(data: bytes, extension: str) -> ConvertedPdf:
    """Office のファイル（`extension` は `.docx` か `.pptx`）を PDF にする。"""
    reason = unavailable_reason()
    soffice = _soffice_path()
    if reason is not None or soffice is None:
        raise ExternalToolError(PDF_UNAVAILABLE, reason or "PDF を作れません。")
    with conversion_slot(), tempfile.TemporaryDirectory(prefix="agent-pdf-") as folder:
        root = Path(folder)
        profile = root / "profile"
        (profile / "user").mkdir(parents=True)
        (profile / "user" / "registrymodifications.xcu").write_text(
            _PROFILE_REGISTRY, encoding="utf-8"
        )
        source = root / f"input{extension}"
        source.write_bytes(data)
        _run(
            [
                soffice,
                f"-env:UserInstallation={profile.as_uri()}",
                "--headless",
                "--norestore",
                "--convert-to",
                "pdf",
                "--outdir",
                str(root),
                str(source),
            ],
            cwd=root,
        )
        output = root / "input.pdf"
        # LibreOffice は変換に失敗しても終了コード 0 を返すことがある。
        if not output.is_file():
            logger.warning("agent_pdf_no_output")
            raise ExternalToolError(PDF_FAILED, "PDF を作れませんでした。")
        converted = output.read_bytes()
    return _checked(converted)


__all__ = [
    "CONVERT_TIMEOUT_SECONDS",
    "PDF_BUSY",
    "PDF_FAILED",
    "PDF_FONT_NAME",
    "PDF_TIMEOUT",
    "PDF_UNAVAILABLE",
    "QUEUE_TIMEOUT_SECONDS",
    "ConvertedPdf",
    "conversion_slot",
    "convert_to_pdf",
    "run_process",
    "unavailable_reason",
]
