"""route ごとの、監査ログに残す名前（#7231）。

製品は `audit_events({...})` に自分の route を渡し、共通の分と合わせた表を middleware に渡す。
更新系（GET / HEAD / OPTIONS 以外）の route は必ずこの表に載せる: 記録するなら
`operation(画面, 操作)`、状態を変えない（検索・確認・下書きの検証など）なら `NOT_RECORDED`。
載せ忘れは 3 製品のテストが `unnamed_routes` で検出する。GET は、ファイルの出力だけを載せる。
添付（`Content-Disposition: attachment`）で返した応答は、表に無くても middleware が必ず記録する。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Final

from .records import AuditAction, AuditCategory

type RouteKey = tuple[str, str]


@dataclass(frozen=True, slots=True)
class AuditEvent:
    category: AuditCategory
    action: AuditAction
    screen: str
    operation: str
    # 同じ route が画面の表示にも使われるとき、添付で返した応答だけを記録する。
    only_attachment: bool = False


type AuditEvents = Mapping[RouteKey, AuditEvent | None]

NOT_RECORDED: Final = None


def operation(screen: str, name: str) -> AuditEvent:
    """操作ログの 1 件（`screen` は画面の名前、`name` は「〜を〜」の操作の名前）。"""
    return AuditEvent("operation", "operation", screen, name)


def download(screen: str, name: str) -> AuditEvent:
    """画面の表示にも使う GET のうち、ファイルとして渡した応答だけを記録する 1 件。"""
    return AuditEvent("operation", "operation", screen, name, only_attachment=True)


def _access(action: AuditAction, name: str) -> AuditEvent:
    return AuditEvent("access", action, "", name)


LOGIN_EVENT = _access("login", "ログイン")
LOGOUT_EVENT = _access("logout", "ログアウト")
PAGE_VIEW_EVENT = _access("page_view", "画面の表示")
MCP_EVENT = _access("mcp", "MCP の利用")
# 表に名前の無い route が添付を返したとき（載せ忘れても、持ち出しの記録は残す）。
DOWNLOAD_EVENT = operation("", "ファイルをダウンロード")
DENIED_OPERATION = "権限による拒否"

_ACCOUNT = "アカウント"
_USERS = "ユーザー管理"
_ROLES = "ロール管理"
_API_KEYS = "API キー"
_OCI = "OCI 認証"
_STORAGE = "アップロード保存先"
_MODEL = "モデル"
_DATABASE = "データベース"
_TABLES = "システムテーブル"
_APPEARANCE = "外観と証明書"
_QUESTION_TEMPLATES = "質問テンプレート"

# 3 製品で同じ route（`pr_system_settings` の router）。
COMMON_AUDIT_EVENTS: AuditEvents = {
    ("POST", "/auth/login"): LOGIN_EVENT,
    ("POST", "/auth/logout"): LOGOUT_EVENT,
    ("POST", "/audit-logs/page-views"): PAGE_VIEW_EVENT,
    ("POST", "/mcp"): MCP_EVENT,
    ("GET", "/audit-logs/export.csv"): operation("監査ログ", "CSV を出力"),
    ("POST", "/question-templates"): operation(_QUESTION_TEMPLATES, "テンプレートを作成"),
    ("PATCH", "/question-templates/{template_id}"): operation(
        _QUESTION_TEMPLATES, "テンプレートを更新"
    ),
    ("DELETE", "/question-templates/{template_id}"): operation(
        _QUESTION_TEMPLATES, "テンプレートを削除"
    ),
    ("GET", "/question-templates/export"): operation(
        _QUESTION_TEMPLATES, "テンプレートをまとめてダウンロード"
    ),
    ("GET", "/question-templates/{template_id}/export"): operation(
        _QUESTION_TEMPLATES, "テンプレートをダウンロード"
    ),
    ("POST", "/auth/password/change"): operation(_ACCOUNT, "自分のパスワードを変更"),
    ("POST", "/account/api-keys"): operation(_ACCOUNT, "自分の API キーを発行"),
    ("DELETE", "/account/api-keys/{key_id}"): operation(_ACCOUNT, "自分の API キーを削除"),
    ("PUT", "/account/answer-style/enabled"): operation(_ACCOUNT, "回答の書き方を使うかを変更"),
    ("PUT", "/account/answer-style"): operation(_ACCOUNT, "回答の書き方を保存"),
    ("POST", "/account/answer-style/auto"): operation(_ACCOUNT, "回答の書き方を自動に戻す"),
    ("DELETE", "/account/answer-style"): operation(_ACCOUNT, "回答の書き方を消す"),
    ("DELETE", "/security/api-keys/{key_id}"): operation(_API_KEYS, "API キーを削除"),
    ("POST", "/security/users"): operation(_USERS, "ユーザーを登録"),
    ("POST", "/security/users/import/preview"): NOT_RECORDED,
    ("POST", "/security/users/import"): operation(_USERS, "CSV からユーザーを取り込み"),
    ("POST", "/security/users/issue-passwords"): operation(_USERS, "一時パスワードを一括発行"),
    ("PATCH", "/security/users/{user_uuid}"): operation(_USERS, "ユーザーを更新"),
    ("DELETE", "/security/users/{user_uuid}"): operation(_USERS, "ユーザーを削除"),
    ("POST", "/security/users/{user_uuid}/enable"): operation(_USERS, "ユーザーを有効化"),
    ("POST", "/security/users/{user_uuid}/disable"): operation(_USERS, "ユーザーを無効化"),
    ("POST", "/security/users/{user_uuid}/unlock"): operation(_USERS, "ユーザーのロックを解除"),
    ("POST", "/security/users/{user_uuid}/reset-password"): operation(
        _USERS, "パスワードをリセット"
    ),
    ("POST", "/security/roles"): operation(_ROLES, "ロールを登録"),
    ("PATCH", "/security/roles/{role_id}"): operation(_ROLES, "ロールを更新"),
    ("DELETE", "/security/roles/{role_id}"): operation(_ROLES, "ロールを削除"),
    ("POST", "/security/roles/{role_id}/archive"): operation(_ROLES, "ロールをアーカイブ"),
    ("POST", "/security/roles/{role_id}/restore"): operation(_ROLES, "ロールを復元"),
    ("PATCH", "/settings/guardrail"): operation("安全チェック", "設定を保存"),
    ("PUT", "/settings/trace-recording"): operation("軌跡の記録", "設定を保存"),
    ("PUT", "/settings/chat-attachments"): operation("チャットの添付", "設定を保存"),
    ("PUT", "/settings/answer-notice"): operation("回答の注意書き", "設定を保存"),
    ("PATCH", "/settings/oci"): operation(_OCI, "設定を保存"),
    ("POST", "/settings/oci/key-file"): operation(_OCI, "秘密鍵を登録"),
    ("POST", "/settings/oci/config/read"): NOT_RECORDED,
    ("POST", "/settings/oci/config/test"): operation(_OCI, "接続を確認"),
    ("PATCH", "/settings/oci/object-storage"): operation(_STORAGE, "Object Storage の設定を保存"),
    ("POST", "/settings/oci/object-storage/namespace"): NOT_RECORDED,
    ("PATCH", "/settings/upload-storage"): operation(_STORAGE, "設定を保存"),
    ("POST", "/settings/upload-storage/test"): operation(_STORAGE, "保存先を確認"),
    ("PATCH", "/settings/model"): operation(_MODEL, "設定を保存"),
    ("PUT", "/settings/answer-style"): operation(_MODEL, "利用者に合わせた回答の設定を保存"),
    ("POST", "/settings/model/test"): operation(_MODEL, "モデルの接続を確認"),
    ("POST", "/settings/model/usages/switch"): operation(_MODEL, "後継のモデルに切り替え"),
    ("PATCH", "/settings/database"): operation(_DATABASE, "設定を保存"),
    ("POST", "/settings/database/test"): operation(_DATABASE, "接続を確認"),
    ("POST", "/settings/database/wallet"): operation(_DATABASE, "Wallet を登録"),
    ("POST", "/settings/database/wallet/download"): operation(_DATABASE, "Wallet を取得"),
    ("POST", "/settings/database/adb/settings"): operation(_DATABASE, "ADB の設定を保存"),
    ("POST", "/settings/database/adb/start"): operation(_DATABASE, "データベースを起動"),
    ("POST", "/settings/database/adb/stop"): operation(_DATABASE, "データベースを停止"),
    ("POST", "/settings/database/system-tables/initialize"): operation(
        _TABLES, "システムテーブルを作成・更新"
    ),
    ("POST", "/settings/trusted-ca"): operation(_APPEARANCE, "CA 証明書を登録"),
    ("DELETE", "/settings/trusted-ca/{fingerprint}"): operation(_APPEARANCE, "CA 証明書を削除"),
}


def audit_events(product_events: AuditEvents) -> dict[RouteKey, AuditEvent | None]:
    """共通の route の分に、製品の route の分を足した表。"""
    return {**COMMON_AUDIT_EVENTS, **product_events}


def unnamed_routes(
    openapi_paths: Mapping[str, Mapping[str, object]], events: AuditEvents
) -> tuple[list[str], list[str]]:
    """（表に無い更新系の route, 実在しない表の行）。3 製品の網羅のテストで使う。

    `openapi_paths` は `app.openapi()["paths"]`。
    """
    actual = {
        (method.upper(), path.removeprefix("/api"))
        for path, methods in openapi_paths.items()
        for method in methods
    }
    missing = {key for key in actual if key[0] not in {"GET", "HEAD", "OPTIONS"}} - set(events)
    return _names(missing), _names(set(events) - actual)


def _names(keys: Iterable[RouteKey]) -> list[str]:
    return sorted(f"{method} {path}" for method, path in keys)
