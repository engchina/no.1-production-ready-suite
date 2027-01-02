"""ファイルの先頭の印（magic）から、中身の形式を見分ける（会話の添付と RAG の文書で共通。#7956）。

拡張子は名前の付け間違いや変換の失敗で中身と食い違うので、受け取るときに中身の印と照らす。
テキストには印が無いので `None` になる（UTF-16 は NUL を含むので、NUL の有無では見分けない）。
"""

from typing import Final, Literal

FileSignature = Literal["pdf", "zip", "ole", "png", "jpeg", "gif", "webp"]

_SIGNATURES: Final[tuple[tuple[bytes, FileSignature], ...]] = (
    (b"%PDF-", "pdf"),
    (b"PK\x03\x04", "zip"),  # .docx / .pptx / .xlsx
    (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", "ole"),  # .doc / .ppt / .xls・パスワード付きの Office
    (b"\x89PNG\r\n\x1a\n", "png"),
    (b"\xff\xd8\xff", "jpeg"),
    (b"GIF87a", "gif"),
    (b"GIF89a", "gif"),
)


def file_signature(data: bytes) -> FileSignature | None:
    """先頭の印が示す形式。印が無い（テキストなど）か、表に無い形式なら `None`。"""
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return next((name for magic, name in _SIGNATURES if data.startswith(magic)), None)
