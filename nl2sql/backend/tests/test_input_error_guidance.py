"""入力の検査に接続障害の対処を足さない。"""

import json

import pytest
from starlette.exceptions import HTTPException
from starlette.requests import Request

from app.main import http_exception_problem_handler


@pytest.mark.asyncio
async def test_validation_error_keeps_input_guidance() -> None:
    request = Request({"type": "http", "method": "POST", "path": "/api/test", "headers": []})
    response = await http_exception_problem_handler(
        request, HTTPException(400, "SELECT の文を 1 つだけ入力してください。")
    )
    text = json.dumps(json.loads(bytes(response.body)), ensure_ascii=False)
    assert "データベースの状態と SQL" not in text
    assert "SELECT の文を 1 つだけ" in text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "raw",
    [
        'ORA-00942: table or view "APP"."T1" does not exist\n'
        "Help: https://docs.oracle.com/error-help/db/ora-00942/",
        "DPY-4024: call timeout of 1000 ms exceeded\nORA-03156: timed out",
    ],
)
async def test_oracle_raw_text_is_removed_across_lines(raw: str) -> None:
    """2 行目のヘルプの URL だけが切れて残らず、原文は全部消える（#7707）。"""
    request = Request({"type": "http", "method": "POST", "path": "/api/test", "headers": []})
    response = await http_exception_problem_handler(
        request, HTTPException(502, f"SELECT の実行に失敗しました: {raw}")
    )
    assert json.loads(bytes(response.body))["error_messages"] == [
        "SELECT の実行に失敗しました。データベースの状態と SQL を確認して再試行してください。"
    ]
