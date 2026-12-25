"""Graph の認証情報（`RAG_OCI_CRED`）が使えるかの確認と、失敗の原因の見分け（#7199）。

Oracle のメッセージの文は版と言語で変わり、接続先も含む。番号だけで見分け、
文は応答とログに出さない。
"""

import json
import logging
from contextlib import closing
from time import perf_counter
from typing import Any, Literal, cast

from pr_backend_core.oracle_errors import oracle_error_codes

from app.clients.graph_limits import GRAPH_CREDENTIAL_NAME, embedding_params
from app.clients.oracle import (
    OracleClient,
    OracleConnectionProtocol,
    _fetch_one,
    oracle_error_log_fields,
)
from app.config import Settings

logger = logging.getLogger(__name__)

# 埋め込みを待つ上限。通常は 1 秒ほど。画面の要求の時間切れ（30 秒）より先に結果を返す。
CHECK_TIMEOUT_MS = 15_000

CredentialProblem = Literal["MISSING", "DENIED"]
CheckStatus = Literal["OK", "MISSING", "DENIED", "MODEL_UNSET", "MODEL", "UNKNOWN"]


def credential_problem(
    conn: OracleConnectionProtocol, error: BaseException
) -> CredentialProblem | None:
    """外部のモデルの呼び出しの失敗が、認証情報のせいと分かるときだけ、その種類を返す。"""
    codes = oracle_error_codes(error)
    # DB の中からモデルを呼んだ失敗は `ORA-20002` に包まれ、下 3 桁が HTTP の状態になる（実機）。
    if "ORA-20002" not in codes:
        return None
    if "ORA-20401" in codes:
        return "DENIED"
    if "ORA-20001" not in codes:
        return None
    # 認証情報が無いときの `ORA-20001` はほかの失敗でも使う番号なので、有無を確かめる。
    row = _fetch_one(
        conn,
        "SELECT COUNT(*) AS found FROM user_credentials WHERE credential_name=:name",
        {"name": GRAPH_CREDENTIAL_NAME},
    )
    return "MISSING" if row and not row["found"] else None


def check_credential(client: OracleClient, settings: Settings) -> tuple[CheckStatus, int]:
    """DB の中から短い文を 1 回埋め込み、（結果, かかったミリ秒）を返す。抽出モデルは呼ばない。"""
    params = embedding_params(settings)
    if not params["model"]:
        return "MODEL_UNSET", 0
    # 使ったことのある接続は、作り直す前の鍵を覚えている（実機で確認）。必ず新しい接続で確かめる。
    with closing(client.open_dedicated_connection()) as conn:
        cast(Any, conn).call_timeout = CHECK_TIMEOUT_MS
        started = perf_counter()
        status: CheckStatus = "OK"
        try:
            _fetch_one(
                conn,
                """SELECT VECTOR_DIMENSION_COUNT(DBMS_VECTOR_CHAIN.UTL_TO_EMBEDDING(
                    :text,JSON(:params))) AS dimensions FROM dual""",
                {"text": "接続の確認", "params": json.dumps(params)},
            )
        except Exception as exc:
            logger.warning("graph_credential_check_failed", extra=oracle_error_log_fields(exc))
            if "ORA-20404" in oracle_error_codes(exc):
                status = "MODEL"
            else:
                status = credential_problem(conn, exc) or "UNKNOWN"
        return status, round((perf_counter() - started) * 1000)
