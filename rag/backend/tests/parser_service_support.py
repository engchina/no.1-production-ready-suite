"""解析サービスの HTTP の応答を、同じ解析の実装で作るテスト用の差し替え。"""

from __future__ import annotations

import pytest
from rag_parser_core.registry import run_external_adapter
from rag_parser_core.result import ParseResponse

from app.clients.parser_service import ParserServiceClient


def serve_parse_in_process(monkeypatch: pytest.MonkeyPatch, data: bytes, content_type: str) -> None:
    """``POST /parse`` に、``data`` を実際の解析(rag_parser_core)へ渡した結果を返す。

    client の応答の読み方と失敗の文を、そのまま通す(``runner`` ごと差し替えない)。
    """

    def post(self: ParserServiceClient, backend: str, url: str, **kwargs: object) -> object:
        result = run_external_adapter(backend, data, None, content_type)
        return ParseResponse.from_result(result).model_dump(mode="json")

    monkeypatch.setattr(ParserServiceClient, "_post_parse_json", post)
