"""本人の回答の書き方の API の path（製品の権限の manifest が読む。#7304）。"""

from __future__ import annotations

# ログインだけで使える（自分の分だけを扱い、権限を要しない）操作。
ANSWER_STYLE_ACCOUNT_OPERATIONS: frozenset[tuple[str, str]] = frozenset(
    {
        ("GET", "/account/answer-style"),
        ("PUT", "/account/answer-style"),
        ("DELETE", "/account/answer-style"),
        ("PUT", "/account/answer-style/enabled"),
        ("POST", "/account/answer-style/auto"),
    }
)
ANSWER_STYLE_ACCOUNT_PATHS: frozenset[str] = frozenset(
    path for _method, path in ANSWER_STYLE_ACCOUNT_OPERATIONS
)
