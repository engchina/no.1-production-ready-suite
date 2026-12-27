"""ダウンロードのファイル名と `Content-Disposition`（3 製品共通）。"""

from __future__ import annotations

import re
import unicodedata
from urllib.parse import quote

# ファイル名の長さの上限（拡張子を含む文字数）と、名前が空になったときの名前。
FILE_NAME_MAX_CHARS = 120
DEFAULT_FILE_STEM = "file"
# パス区切りと、OS がファイル名に使えない文字（1 文字ずつ `_` にする）。
_UNSAFE_NAME_CHARS = re.compile(r'[\\/:*?"<>|]')


def clean_file_name(name: str) -> str:
    """パス区切り・OS が使えない文字は `_` にし、制御文字などの見えない文字は除く。"""
    text = "".join(
        " " if char.isspace() else char
        for char in unicodedata.normalize("NFC", name)
        if char.isspace() or unicodedata.category(char) not in {"Cc", "Cf", "Cs", "Co", "Cn"}
    )
    return " ".join(_UNSAFE_NAME_CHARS.sub("_", text).split())


def file_name_with_extension(name: str, extension: str, *, default: str = DEFAULT_FILE_STEM) -> str:
    """安全な形にして上限で切った名前に、拡張子（`.docx` など）を付ける。"""
    stem = clean_file_name(name).strip(" .")[: FILE_NAME_MAX_CHARS - len(extension)].rstrip(" .")
    return f"{stem or default}{extension}"


def attachment_disposition(file_name: str) -> str:
    """ダウンロードの `Content-Disposition`（ASCII の `filename` と RFC 5987 の `filename*`）。"""
    extension = file_name[file_name.rfind(".") :] if "." in file_name else ""
    fallback = file_name if file_name.isascii() else f"download{extension}"
    return f"attachment; filename=\"{fallback}\"; filename*=UTF-8''{quote(file_name, safe='')}"
