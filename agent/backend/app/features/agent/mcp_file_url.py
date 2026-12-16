"""外部の MCP クライアントが Run の作ったファイルを取る、期限つきの短い URL（#6484・#6486）。

API キーで `POST /api/mcp` を呼ぶ外部のクライアントは Cookie を持たず、画面のダウンロードの API
（`/api/runs/{id}/artifacts/{id}/download`）を使えない。`RunOutput.files[]` に、Cookie・API キー
なしで `GET` できる URL（`download_url`）と期限（`expires_at`）を返す。

- **方式**: URL は短いランダムな ID（`FILE_LINK_ID_LENGTH` 文字の base62。約 119 bit）だけを持ち、
  サーバが ID の記録（Run・成果物・発行した API キー・キーの持ち主・期限）を持つ。LLM が URL を
  写すときに書き換えやすい構造（署名つきのトークンの JSON・時刻。#6486 の前の形）を含めない。
  ファイルの中身は Run の保存先（Oracle の BLOB・メモリ）にあり Object Storage に無いので、PAR は
  使わない。
- **記録**: Run の保存先に持つ（Oracle は `AGENT_RUNTIME_FILE_LINKS`、memory は repository の
  メモリ）。複数の worker・再起動でも引ける。ID そのものは持たず sha256 だけを持つ（表が漏れても
  URL を作れない）。期限を `FILE_LINK_PURGE_AFTER_SECONDS` 過ぎた記録は、記録を足すときに消す。
- **縛るもの**: 記録は「読んでよい対象」を縛るだけで権限は持たない。取得のたびに、キーの今の状態と
  Run を読めるかを確かめ直す（`mcp_server.download_run_file`）。
- **入口**: MCP の入口と同じ path の `GET /api/mcp?file=<ID>`。API Gateway が転送するのは
  `/<製品>/api/mcp` だけなので、Gateway 経由でも届く。
- **残さない**: URL・ID は Run・イベント・監査・ログに保存しない（Nginx の access log は query を
  記録しない。`platform/templates/nginx/logging.conf`）。
"""

from __future__ import annotations

import hashlib
import re
import secrets
import string
from dataclasses import dataclass
from typing import Any

FILE_LINK_TABLE = "AGENT_RUNTIME_FILE_LINKS"
# query の名前（`GET /api/mcp?file=…`）。
FILE_LINK_QUERY = "file"
FILE_LINK_ID_LENGTH = 20
# 期限を過ぎた記録を残す秒数（この間は「期限切れ」と「無い」を分けて返す）。
FILE_LINK_PURGE_AFTER_SECONDS = 86400
_ALPHABET = string.ascii_letters + string.digits
_LINK_ID = re.compile(rf"[0-9A-Za-z]{{{FILE_LINK_ID_LENGTH}}}")


@dataclass(frozen=True, slots=True)
class FileLink:
    """ID の記録（`expires_at` は epoch 秒）。"""

    run_id: str
    artifact_id: str
    key_id: str
    subject: str
    expires_at: int


def _hashed(link_id: str) -> str:
    return hashlib.sha256(link_id.encode("ascii")).hexdigest()


def new_link() -> tuple[str, str]:
    """新しい ID（base62 の乱数）と、記録を引く鍵（ID の sha256）。"""
    link_id = "".join(secrets.choice(_ALPHABET) for _ in range(FILE_LINK_ID_LENGTH))
    return link_id, _hashed(link_id)


def link_hash(link_id: str) -> str | None:
    """受け取った ID の、記録を引く鍵。形の合わない ID は None。"""
    return _hashed(link_id) if _LINK_ID.fullmatch(link_id) else None


def download_url(mcp_url: str, link_id: str) -> str:
    """MCP の入口の URL に ID を付けた、ファイルの URL。"""
    return f"{mcp_url}?{FILE_LINK_QUERY}={link_id}"


# ---- Oracle（`AGENT_RUNTIME_FILE_LINKS`） --------------------------------------------------


def insert_link(cursor: Any, checkpoint_key: str, hashed: str, link: FileLink, now: int) -> None:
    """残す間も過ぎた記録を消してから、記録を足す（呼び出し元が commit する）。"""
    cursor.execute(
        f"DELETE FROM {FILE_LINK_TABLE} "  # nosec B608 - 固定の表名
        "WHERE checkpoint_key = :checkpoint_key AND expires_at < :cutoff",
        {"checkpoint_key": checkpoint_key, "cutoff": now - FILE_LINK_PURGE_AFTER_SECONDS},
    )
    cursor.execute(
        f"""
        INSERT INTO {FILE_LINK_TABLE} (
            checkpoint_key, link_hash, run_id, artifact_id, key_id, subject, expires_at
        ) VALUES (
            :checkpoint_key, :link_hash, :run_id, :artifact_id, :key_id, :subject, :expires_at
        )
        """,  # nosec B608 - 固定の表名
        {
            "checkpoint_key": checkpoint_key,
            "link_hash": hashed,
            "run_id": link.run_id,
            "artifact_id": link.artifact_id,
            "key_id": link.key_id,
            "subject": link.subject,
            "expires_at": link.expires_at,
        },
    )


def read_link(cursor: Any, checkpoint_key: str, hashed: str) -> FileLink | None:
    cursor.execute(
        "SELECT run_id, artifact_id, key_id, subject, expires_at "
        f"FROM {FILE_LINK_TABLE} "  # nosec B608 - 固定の表名
        "WHERE checkpoint_key = :checkpoint_key AND link_hash = :link_hash",
        {"checkpoint_key": checkpoint_key, "link_hash": hashed},
    )
    row = cursor.fetchone()
    if row is None:
        return None
    run_id, artifact_id, key_id, subject, expires_at = row
    return FileLink(str(run_id), str(artifact_id), str(key_id), str(subject), int(expires_at))


__all__ = [
    "FILE_LINK_ID_LENGTH",
    "FILE_LINK_PURGE_AFTER_SECONDS",
    "FILE_LINK_QUERY",
    "FILE_LINK_TABLE",
    "FileLink",
    "download_url",
    "insert_link",
    "link_hash",
    "new_link",
    "read_link",
]
