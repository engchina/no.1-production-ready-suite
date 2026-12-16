"""成果物のファイルを取る署名つきの URL のトークン（#6484。`mcp_file_url`）。

API を通した取得・拒否（期限切れ・改ざん・別の Run / キー）は `test_artifact_files.py`。ここは
トークンの署名・形式・期限の検査だけ。鍵は合成の値。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json

import pytest

from app.features.agent.mcp_file_url import (
    FILE_URL_MAX_TTL_SECONDS,
    FileUrlTokenError,
    download_url,
    issue_file_token,
    verify_file_token,
)

SECRET = "synthetic-service-token-secret-6484-0123456789"
NOW = 1_800_000_000.0
CLAIMS = {"run_id": "run-a", "artifact_id": "artifact-a", "key_id": "key-a", "subject": "user-a"}
# トークンの中の名前の対象（`_resign` が作る）。
PAYLOAD = {"run": "run-a", "art": "artifact-a", "key": "key-a", "sub": "user-a"}


def _issue(**changes: object) -> str:
    issued = issue_file_token(
        SECRET,
        **{**CLAIMS, "ttl_seconds": 900, "now": NOW, **changes},  # type: ignore[arg-type]
    )
    assert issued is not None
    return issued[0]


def _resign(payload: dict[str, object]) -> str:
    """鍵を知っている発行者が作った、形の違うトークン（検査が署名だけに頼らないことを見る）。"""
    prk = hmac.new(b"production-ready-agent", SECRET.encode(), hashlib.sha256).digest()
    key = hmac.new(prk, b"agent-mcp-file-url-v1\x01", hashlib.sha256).digest()
    body = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    signature = hmac.new(key, f"af1.{body}".encode(), hashlib.sha256).digest()
    return f"af1.{body}.{base64.urlsafe_b64encode(signature).decode().rstrip('=')}"


def test_token_round_trips_the_bound_targets() -> None:
    issued = issue_file_token(SECRET, **CLAIMS, ttl_seconds=900, now=NOW)

    assert issued is not None
    token, expires_at = issued
    claims = verify_file_token(SECRET, token, now=NOW + 899)
    assert (claims.run_id, claims.artifact_id, claims.key_id, claims.subject) == tuple(
        CLAIMS.values()
    )
    assert claims.expires_at == expires_at == int(NOW) + 900
    # query にそのまま入れられる文字だけ。
    assert set(token) <= set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.")
    assert download_url("https://gw.example.test/suite/agent/api/mcp", token) == (
        f"https://gw.example.test/suite/agent/api/mcp?file_token={token}"
    )


def test_expired_token_is_rejected_as_expired() -> None:
    token = _issue()

    with pytest.raises(FileUrlTokenError) as error:
        verify_file_token(SECRET, token, now=NOW + 900)
    assert error.value.expired


_EXPIRED = _resign({**PAYLOAD, "iat": 1, "exp": 2})


@pytest.mark.parametrize(
    "token",
    [
        _EXPIRED,
        _resign({"run": "run-a", "art": "artifact-a", "key": "key-a", "iat": int(NOW), "exp": 0}),
        # 期限が上限より長い・発行が未来・数でない時刻・欠けた対象。
        _resign(
            {
                **PAYLOAD,
                "iat": int(NOW),
                "exp": int(NOW) + FILE_URL_MAX_TTL_SECONDS + 1,
            }
        ),
        _resign(
            {
                **PAYLOAD,
                "iat": int(NOW) + 600,
                "exp": int(NOW) + 900,
            }
        ),
        _resign(
            {
                **PAYLOAD,
                "iat": True,
                "exp": int(NOW) + 900,
            }
        ),
        _resign({"run": "run-a", "art": "", "key": "key-a", "sub": "user-a", "iat": 1, "exp": 9}),
        _resign(["not", "an", "object"]),  # type: ignore[arg-type]
        "",
        "af1.only-two",
        "af1.あ.x",
        "v0." + _issue().split(".", 1)[1],
    ],
    ids=[
        "expired-long-ago",
        "missing-subject",
        "ttl-too-long",
        "issued-in-the-future",
        "bool-time",
        "empty-artifact",
        "not-an-object",
        "empty",
        "two-parts",
        "non-ascii",
        "other-version",
    ],
)
def test_malformed_tokens_are_invalid(token: str) -> None:
    with pytest.raises(FileUrlTokenError) as error:
        verify_file_token(SECRET, token, now=NOW)
    # 期限切れとして扱う（403 で取り直しを案内する）のは、形の正しい期限切れだけ。
    expected = verify_file_token(SECRET, token, now=1.5) if token == _EXPIRED else None
    assert error.value.expired is (expected is not None)


def test_tampered_or_foreign_tokens_are_invalid() -> None:
    version, body, signature = _issue().split(".")
    other = _issue(run_id="run-b").split(".")[1]

    for token in (f"{version}.{other}.{signature}", f"{version}.{body}.{signature[::-1]}"):
        with pytest.raises(FileUrlTokenError) as error:
            verify_file_token(SECRET, token, now=NOW)
        assert not error.value.expired
    with pytest.raises(FileUrlTokenError):
        verify_file_token("another-synthetic-secret-6484-0123456789", _issue(), now=NOW)


def test_no_url_without_a_long_enough_secret() -> None:
    assert issue_file_token("short", **CLAIMS, ttl_seconds=900, now=NOW) is None
    with pytest.raises(FileUrlTokenError):
        verify_file_token("", _issue(), now=NOW)


@pytest.mark.parametrize("ttl", [59, FILE_URL_MAX_TTL_SECONDS + 1])
def test_ttl_outside_the_range_is_refused(ttl: int) -> None:
    with pytest.raises(ValueError):
        issue_file_token(SECRET, **CLAIMS, ttl_seconds=ttl, now=NOW)
