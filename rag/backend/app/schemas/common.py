"""共通スキーマ。

汎用 envelope（ApiResponse / Page / HealthData / JsonValue）は共有 backend インフラ
`production-ready-backend-core`（pr_backend_core）へ移管した。3 サービスで同一契約を共有する。

DB の状態（`GET /api/ready/database`）の型も 3 製品共通（`pr_system_settings.database_status`。
#325）を re-export する。
- ok: 設定済みかつ実接続成功(検索・取込など DB 機能を利用できる)
- not_configured: 接続情報が未設定/不足(まず設定が必要)
- unreachable: 設定済みだが起動していない/到達できない(まず DB 起動が必要)
- setup_required: 接続済みだが RAG system schema の作成・更新が必要
"""

from pr_backend_core.schemas import ApiResponse, HealthData, JsonValue, Page
from pr_system_settings.database_status import DatabaseAvailability, DatabaseStatusData
from pydantic import BaseModel, Field

# 互換のため re-export（既存の `from app.schemas.common import ApiResponse` 等を維持）。
__all__ = [
    "ApiResponse",
    "Page",
    "HealthData",
    "JsonValue",
    "DatabaseAvailability",
    "DatabaseStatusData",
    "ChatBranchRequest",
]


class ChatBranchRequest(BaseModel):
    """質問をどの往復の後に付けるか（#7236）。送信と、送信の前の照会で同じ値を渡す。"""

    # 1 つ前の質問の id。``root`` は会話の最初（最初の質問のやり直し）。無ければ会話で最後に使った
    # 分岐の末端。
    parent_message_id: str | None = Field(default=None, min_length=1, max_length=64)
