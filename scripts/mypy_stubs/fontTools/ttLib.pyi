"""font-fallback-metrics.py が読むフォントの表と書き出し。"""

from io import BytesIO
from typing import Literal, overload

class _Head:
    unitsPerEm: int

class _Hhea:
    ascent: int
    descent: int
    lineGap: int

class _Hmtx:
    def __getitem__(self, glyph: str) -> tuple[int, int]: ...

class TTFont:
    def __init__(self, file: str | BytesIO) -> None: ...
    def __contains__(self, tag: str) -> bool: ...
    @overload
    def __getitem__(self, tag: Literal["head"]) -> _Head: ...
    @overload
    def __getitem__(self, tag: Literal["hhea"]) -> _Hhea: ...
    @overload
    def __getitem__(self, tag: Literal["hmtx"]) -> _Hmtx: ...
    def getBestCmap(self) -> dict[int, str] | None: ...
    def save(self, file: BytesIO) -> None: ...
