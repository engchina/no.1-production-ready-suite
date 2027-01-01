"""編集の版の照合（ほかの人の変更を黙って上書きしない。#7584）。

編集できる対象の応答に、編集できる項目だけから作る版（``etag``）を載せる。更新の要求は、編集を始めた
ときの版を ``If-Match`` で送る。保存先の lock の中で今の版と比べ、違えば保存せずに 409 を返す。
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from typing import Any

from starlette.exceptions import HTTPException

EDIT_CONFLICT_CODE = "EDIT_CONFLICT"
EDIT_CONFLICT_MESSAGE = "ほかの操作で変更されています。最新の内容を読み込んでください。"
EDIT_VERSION_REQUIRED_MESSAGE = (
    "編集を始めたときの版（If-Match）がありません。画面を再読み込みしてください。"
)


class EditConflictError(HTTPException):
    """編集を始めた後に、ほかの操作で対象が変わっている（409。捕まえなければそのまま応答になる）。"""

    def __init__(self) -> None:
        super().__init__(
            status_code=409, detail={"code": EDIT_CONFLICT_CODE, "message": EDIT_CONFLICT_MESSAGE}
        )


def edit_etag(values: Mapping[str, Any]) -> str:
    """編集できる項目の値から版を作る（JSON にできる値。同じ内容なら同じ版）。"""
    canonical = json.dumps(values, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def ensure_edit_version(expected: str | None, current: str) -> None:
    """版が違えば ``EditConflictError``。``None`` は比べない（一部だけを変える内部の操作）。"""
    if expected is not None and expected != current:
        raise EditConflictError


def require_if_match(if_match: str | None) -> str:
    """``If-Match`` の版（引用符なし）。無い要求は 428 で断る（版を付けない保存を通さない）。"""
    version = (if_match or "").strip().removeprefix("W/").strip('"')
    if not version:
        raise HTTPException(status_code=428, detail=EDIT_VERSION_REQUIRED_MESSAGE)
    return version
