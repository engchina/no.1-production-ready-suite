"""設定の画面と同じく、読んだ版を `If-Match` に付けて保存するテスト用の client（D-7584・#7588）。

版を求めること・違う版を断ることは、`test_settings_edit_conflicts.py` と
`test_edit_version_coverage.py` が確かめる。ほかのテストは、保存の中身だけを確かめればよい。
"""

from collections.abc import Mapping
from typing import Any
from urllib.parse import urlsplit

import httpx

from app.schemas.settings import POST_PARSE_SETTING_FIELDS
from tests.support import AsgiTestClient

_PROMPTS = "/api/settings/answer-prompts"
_KNOWLEDGE_EDIT = "/runtime-knowledge/edit"


def _version(data: Mapping[str, Any], path: str, body: Mapping[str, Any]) -> str | None:
    if path.startswith(f"{_PROMPTS}/"):
        key = path.rsplit("/", 1)[1]
        return next((item["etag"] for item in data["prompts"] if item["key"] == key), "unknown")
    if path.endswith(_KNOWLEDGE_EDIT):
        return next(
            (term["etag"] for term in data["terms"] if term["term"] == body.get("selected")), None
        )
    if body.get("connections"):
        backend = body["connections"][0]["backend"]
        return next(
            (item["etag"] for item in data["connections"] if item["backend"] == backend), "unknown"
        )
    if path.endswith("/parser-adapters") and set(body) & set(POST_PARSE_SETTING_FIELDS):
        return str(data["post_parse_etag"])
    version = data.get("etag")
    return None if version is None else str(version)


class LatestVersionClient(AsgiTestClient):
    def request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        headers = dict(kwargs.get("headers") or {})
        path = urlsplit(url).path
        versioned = path.startswith("/api/settings/") and method in {"PATCH", "PUT", "DELETE"}
        if (versioned or path.endswith(_KNOWLEDGE_EDIT)) and "If-Match" not in headers:
            source = _PROMPTS if path.startswith(_PROMPTS) else path.removesuffix("/edit")
            read = super().request("GET", source, headers=headers)
            body = kwargs.get("json")
            if read.status_code == 200:
                version = _version(
                    read.json()["data"], path, body if isinstance(body, dict) else {}
                )
                if version is not None:
                    headers["If-Match"] = version
            kwargs["headers"] = headers
        return super().request(method, url, **kwargs)
