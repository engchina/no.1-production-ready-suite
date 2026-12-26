"""添付の解析を、時間とメモリの上限を付けた別の process で行う（3 製品共通。#7123）。

壊れた・細工したファイルが parser のメモリや時間を使い切っても、製品の process を巻き込まない。
親は原本を標準入力で渡し、解析の結果（JSON）を標準出力で受け取る。質問の取消しと期限では、解析の
process を終わらせる。子の環境変数には、起動に要るものだけを渡す（接続の設定・資格情報は渡さない）。

`python -m pr_system_settings.chat_attachments.isolation` が子の入口。
"""

from __future__ import annotations

import base64
import json
import os
import subprocess  # nosec B404 - 自分の module だけを、固定の引数で起動する
import sys
import tempfile
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Final

from .errors import ChatAttachmentError
from .limits import (
    MAX_PARSE_PROCESSES,
    MAX_PARSED_JSON_BYTES,
    PARSE_MEMORY_BYTES,
    PARSE_TIMEOUT_SECONDS,
    VISUAL_TIMEOUT_SECONDS,
)
from .models import AttachmentVisual, ChatAttachmentKind, ParsedAttachment
from .parsing import extract_visuals, parse_document, pdf_page_image, pdf_page_sizes

_POLL_SECONDS: Final = 0.1
_CHILD_ENV_NAMES: Final = ("PATH", "LANG", "LC_ALL", "PYTHONPATH", "VIRTUAL_ENV", "TMPDIR")
# 子の終了コード（メモリの上限）。ほかの 0 以外の終了は、外からの停止・想定外の失敗。
_OUT_OF_MEMORY: Final = 3
# 時間切れの code（機械の負荷でも起きるので、サービスが回数を決めて試し直す）。
PARSE_TIMEOUT_CODE: Final = "CHAT_ATTACHMENT_PARSE_TIMEOUT"
_SLOTS = threading.BoundedSemaphore(MAX_PARSE_PROCESSES)


class AttachmentReadStopped(Exception):
    """質問の取消し・期限で、読み取りを途中でやめた。"""


@dataclass(frozen=True)
class ReadControl:
    """読み取りをやめる条件（質問の取消しと、この質問で待つ期限）。"""

    cancelled: Callable[[], bool] = lambda: False
    # `time.monotonic()` の値（None は期限なし）。
    deadline: float | None = None

    @property
    def stopped(self) -> bool:
        return self.cancelled() or (self.deadline is not None and time.monotonic() >= self.deadline)

    def check(self) -> None:
        if self.stopped:
            raise AttachmentReadStopped


def _too_heavy(
    file_name: str, reason: str, *, code: str = "CHAT_ATTACHMENT_TOO_HEAVY"
) -> ChatAttachmentError:
    return ChatAttachmentError(
        422,
        f"「{file_name}」を読み取れません。{reason}ファイルを分けて添付してください。",
        code=code,
    )


def parse_isolated(
    file_name: str,
    data: bytes,
    kind: ChatAttachmentKind,
    control: ReadControl,
    *,
    timeout_seconds: float = PARSE_TIMEOUT_SECONDS,
) -> ParsedAttachment:
    """別の process で `parse_document` を実行する（失敗は `ChatAttachmentError`）。"""
    body = _run({"file_name": file_name, "kind": kind}, data, control, timeout_seconds)
    return ParsedAttachment.model_validate_json(body)


def extract_isolated(
    file_name: str, data: bytes, visuals: Sequence[AttachmentVisual], control: ReadControl
) -> dict[str, bytes]:
    """別の process で画像を取り出す（`visual_id` → JPEG。取り出せない場所は含めない）。"""
    request: dict[str, object] = {
        "file_name": file_name,
        "visuals": [item.model_dump() for item in visuals],
    }
    found = json.loads(_run(request, data, control, VISUAL_TIMEOUT_SECONDS))
    return {visual_id: base64.b64decode(image) for visual_id, image in found.items()}


def page_sizes_isolated(
    file_name: str, data: bytes, control: ReadControl
) -> list[tuple[float, float]]:
    """別の process で PDF の頁の大きさ（pt）を読む（プレビュー）。"""
    request: dict[str, object] = {"file_name": file_name, "sizes": True}
    found = json.loads(_run(request, data, control, VISUAL_TIMEOUT_SECONDS))
    return [(width, height) for width, height in found]


def render_page_isolated(
    file_name: str, data: bytes, page_number: int, dpi: int, control: ReadControl
) -> bytes:
    """別の process で PDF の 1 頁を描く（PNG。プレビュー）。"""
    request: dict[str, object] = {"file_name": file_name, "page": page_number, "dpi": dpi}
    return base64.b64decode(_run(request, data, control, VISUAL_TIMEOUT_SECONDS))


def _run(
    request: dict[str, object], data: bytes, control: ReadControl, timeout_seconds: float
) -> bytes:
    while not _SLOTS.acquire(timeout=_POLL_SECONDS):
        control.check()
    try:
        control.check()
        return _communicate(request, data, control, timeout_seconds)
    finally:
        _SLOTS.release()


def _communicate(
    request: dict[str, object], data: bytes, control: ReadControl, timeout_seconds: float
) -> bytes:
    file_name = str(request["file_name"])
    header = json.dumps(request).encode() + b"\n"
    limit = time.monotonic() + timeout_seconds
    # 入力は名前の無い一時ファイルで渡す（pipe だと、`communicate` を時間切れの後に呼び直したとき、
    # 送り残した入力が渡らず、子が待ち続ける）。
    with tempfile.TemporaryFile() as source:
        source.write(header)
        source.write(data)
        source.seek(0)
        process = subprocess.Popen(  # nosec B603 - 引数は固定。利用者の値は標準入力で渡す
            [sys.executable, "-B", "-m", __name__],
            stdin=source,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env={name: os.environ[name] for name in _CHILD_ENV_NAMES if name in os.environ},
        )
    with process:
        while True:
            try:
                output, _ = process.communicate(timeout=_POLL_SECONDS)
                break
            except subprocess.TimeoutExpired:
                if control.stopped:
                    process.kill()
                    raise AttachmentReadStopped from None
                if time.monotonic() >= limit:
                    process.kill()
                    raise _too_heavy(
                        file_name, "読み取りに時間がかかりすぎます。", code=PARSE_TIMEOUT_CODE
                    ) from None
            except BaseException:
                process.kill()
                raise
    if process.returncode == _OUT_OF_MEMORY:
        raise _too_heavy(file_name, "読み取りに必要なメモリが上限を超えました。")
    if process.returncode != 0 or not output:
        # 製品の再起動・OOM killer などの外からの停止。入力のせいにせず、試し直せる失敗にする。
        raise RuntimeError(f"attachment parser exited with {process.returncode}")
    body = output[1:]
    if output[:1] == b"E":
        error = json.loads(body)
        raise ChatAttachmentError(error["status"], error["message"], code=error["code"])
    return body


def _limit_resources() -> None:
    import resource

    resource.setrlimit(resource.RLIMIT_AS, (PARSE_MEMORY_BYTES, PARSE_MEMORY_BYTES))
    seconds = int(PARSE_TIMEOUT_SECONDS) + 1
    resource.setrlimit(resource.RLIMIT_CPU, (seconds, seconds))
    # parser はファイルを書かない。
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))


def _child() -> int:
    _limit_resources()
    header = json.loads(sys.stdin.buffer.readline())
    try:
        data = sys.stdin.buffer.read()
        if "visuals" in header:
            visuals = [AttachmentVisual.model_validate(item) for item in header["visuals"]]
            result = json.dumps(extract_visuals(data, visuals))
        elif "sizes" in header:
            result = json.dumps(pdf_page_sizes(header["file_name"], data))
        elif "page" in header:
            result = pdf_page_image(header["file_name"], data, header["page"], header["dpi"])
        else:
            result = parse_document(header["file_name"], data, header["kind"]).model_dump_json()
        body = b"P" + result.encode()
        if len(body) > MAX_PARSED_JSON_BYTES:
            raise _too_heavy(header["file_name"], "読み取った内容が大きすぎます。")
    except ChatAttachmentError as exc:
        body = (
            b"E"
            + json.dumps(
                {"status": exc.status_code, "message": exc.public_message, "code": exc.code}
            ).encode()
        )
    except MemoryError:
        return _OUT_OF_MEMORY
    sys.stdout.buffer.write(body)
    sys.stdout.buffer.flush()
    return 0


if __name__ == "__main__":
    sys.exit(_child())
