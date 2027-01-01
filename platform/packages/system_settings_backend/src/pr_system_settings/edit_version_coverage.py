"""更新の API が編集の版を照合するかの検査（3 製品のテストが使う。D-7584・#7588）。

版を求めない更新の API を足すと、製品の ``tests/test_edit_version_coverage.py`` が失敗する。
複数の項目をまとめて保存するなら ``require_if_match`` で版を求め、要らないなら理由を一覧に書く。
OpenAPI に ``If-Match`` があるかだけを見る。受け取って比べない実装は、機能ごとの競合のテストで
確かめる。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

# 本文で版を送る API の項目（どれも必須のときだけ、照合していると見なす）。
_VERSION_FIELDS = frozenset(
    {"version", "revision", "base_revision", "base_etag", "expected_revision"}
)

# 3 製品に同じ経路で載る API（製品に無いものは無視する）。
SHARED_UPDATES_WITHOUT_VERSION: Mapping[str, str] = {
    "PATCH /api/settings/model": "画面は base_revision を必ず送る",
    "PUT /api/settings/trace-recording": "1 つの値だけを変える",
    "PUT /api/account/answer-style/enabled": "1 つの値だけを変える（本人だけのデータ）",
}


def _requires_version(operation: Mapping[str, Any], schemas: Mapping[str, Any]) -> bool:
    parameters = operation.get("parameters", [])
    if any(p["in"] == "header" and p["name"].lower() == "if-match" for p in parameters):
        return True
    for content in operation.get("requestBody", {}).get("content", {}).values():
        schema = content.get("schema", {})
        if "$ref" in schema:
            schema = schemas[schema["$ref"].rsplit("/", 1)[1]]
        if _VERSION_FIELDS & set(schema.get("required", [])):
            return True
    return False


def updates_without_version(openapi: Mapping[str, Any]) -> set[str]:
    """OpenAPI の PUT / PATCH のうち、編集の版を必須にしていないもの（``"PATCH /api/..."``）。"""
    schemas = openapi.get("components", {}).get("schemas", {})
    return {
        f"{method.upper()} {path}"
        for path, item in openapi["paths"].items()
        for method in ("put", "patch")
        if method in item and not _requires_version(item[method], schemas)
    }


def assert_updates_require_version(
    openapi: Mapping[str, Any], product_updates: Mapping[str, str]
) -> None:
    """理由の無い「版を求めない更新」と、もう要らない理由が無いことを確かめる。"""
    found = updates_without_version(openapi)
    missing = found - set(product_updates) - set(SHARED_UPDATES_WITHOUT_VERSION)
    if missing:
        raise AssertionError(
            "編集の版（If-Match）を求めない更新の API です。`require_if_match` で版を求めるか、"
            f"要らない理由を一覧に書いてください（D-7584）: {sorted(missing)}"
        )
    # 共通の一覧は、製品に無い API を飛ばす。
    shared = {
        f"{method.upper()} {path}" for path, item in openapi["paths"].items() for method in item
    } & set(SHARED_UPDATES_WITHOUT_VERSION)
    stale = (set(product_updates) | shared) - found
    if stale:
        raise AssertionError(
            "版を求めるようになったか、無くなった API です。一覧から消してください: "
            f"{sorted(stale)}"
        )


# 版を別の API の応答で返す設定（1 つの画面に、別々に保存する区画がある）。
_VERSION_SOURCES = {
    "/api/settings/oci/object-storage": ("/api/settings/upload-storage", "object_storage_etag"),
    "/api/settings/database/adb/settings": ("/api/settings/database", "adb_etag"),
}


def latest_settings_headers(
    client: Any, url: str, headers: Mapping[str, str] | None = None
) -> dict[str, str]:
    """共通の設定を読み、その版を ``If-Match`` に付ける（画面が読んでから保存するのと同じ）。"""
    source, key = _VERSION_SOURCES.get(url, (url, "etag"))
    data = client.get(source, headers=dict(headers or {})).json()["data"]
    return {**(headers or {}), "If-Match": f'"{data[key]}"'}
