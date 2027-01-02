"""共通認証のユースケース（3製品共通。NL2SQL の実装を基準に移設。#212）。

ログイン・ロック・セッション・CSRF・パスワード変更・構成管理者・ユーザー CRUD・ロールの基本操作・
最後の管理者の保護・製品をまたぐ権限昇格の防止を持つ。製品は継承して、実効権限の組み立て
（`_role_permissions` / `_build_principal`）や製品固有の条件を上書きする。
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import logging
import re
import secrets
import threading
from collections.abc import Callable, Iterable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace as dataclass_replace
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from pathlib import Path
from typing import Any, Protocol
from uuid import uuid4

from dotenv import dotenv_values

from ..answer_notice import AnswerNoticeProvider, AnswerNoticeRecord, InMemoryAnswerNoticeStore
from ..answer_style.records import AnswerStyleProvider, InMemoryAnswerStyleStore
from ..audit_log.records import AuditLogEntry, InMemoryAuditLogStore
from ..audit_log.writer import AUDIT_LOG_DEFAULT_RETENTION_DAYS, AuditLog
from ..chat_attachments.settings import (
    ChatAttachmentSettingsProvider,
    InMemoryChatAttachmentSettingsStore,
)
from ..chat_attachments.store import ChatAttachmentStore, InMemoryChatAttachmentStore
from ..chat_sharing.records import ChatShareStore, InMemoryChatShareStore
from ..env_file import write_env_values
from ..question_templates.records import InMemoryQuestionTemplateStore, QuestionTemplateStore
from ..run_history.records import InMemoryRunHistoryStore, RunHistoryStore
from ..trace_recording import InMemoryTraceRecordingStore, TraceRecordingProvider
from ..users_roles import (
    PasswordPolicyError,
    generate_temporary_password,
    is_valid_login_user_id,
    validate_password,
)
from .api_keys import (
    API_KEY_MAX_PER_USER,
    DEFAULT_API_KEY_CALLS_PER_MINUTE,
    ApiKeyCreateRequest,
    ApiKeyRecord,
    ApiKeyStore,
    InMemoryApiKeyStore,
    api_key_rate_limiter,
    new_api_key,
    parse_api_key_id,
    token_matches,
)
from .deleted_users import deleted_user_name, name_at, shown_name
from .domain import (
    CONFIGURED_SYSTEM_ADMIN_USER_UUID,
    FIXED_ADMIN_LOGIN_USER_ID,
    LOCAL_DEBUG_USER_UUID,
    REGISTRATION_SOURCE_CSV,
    SYSTEM_ADMIN_ROLE_CODE,
    SYSTEM_ADMIN_ROLE_DISPLAY_NAME,
    SYSTEM_ADMIN_ROLE_ID,
    Principal,
    RoleRecord,
    SessionRecord,
    UserIdentity,
    UserRecord,
)
from .errors import (
    CSRF_INVALID_CODE,
    LoginFailed,
    LoginRateLimited,
    SecurityApiError,
    SecurityConflict,
    SecurityMigrationRequired,
    SecurityNotFound,
)
from .login_throttle import LoginThrottle, LoginThrottleLimits
from .oauth import (
    OAUTH_TOKEN_INVALID_CODE,
    OAUTH_TOKEN_INVALID_MESSAGE,
    OAUTH_USER_UNKNOWN_MESSAGE,
    McpOAuthConfig,
    mcp_oauth_config,
    oauth_record,
    oauth_record_user,
    verify_oauth_token,
)
from .passwords import hash_password, verify_dummy_password, verify_password
from .service_token import verify_service_token
from .store import (
    PLATFORM_AUTH_TABLES,
    PRODUCT_ROLE_PERMISSION_TABLES,
    AuthStore,
    OracleAuthStore,
)
from .user_import import (
    DEFAULT_USER_IMPORT_COLUMNS,
    USER_IMPORT_CONFIRMATION,
    USER_IMPORT_DELETE_AFTER_DAYS,
    UserImportPlan,
    parse_user_csv,
    plan_user_import,
    user_import_columns,
)
from .visibility import can_view_all_users_data

logger = logging.getLogger(__name__)

_SECURITY_CONFLICT_TITLES = {
    "SECURITY_USER_LOGIN_ID_CONFLICT": "ユーザーを作成できません",
    "SECURITY_ROLE_CODE_CONFLICT": "ロールを作成できません",
    "SECURITY_ROLE_CODE_RESERVED": "ロールを作成できません",
}
# SYSTEM_ADMIN は構成管理者（.env の system_admin）だけが持ち、DB のユーザーに付けない（#1792）。
_SYSTEM_ADMIN_CONFIG_ONLY_MESSAGE = (
    "システム管理者のロールは構成管理者（system_admin）だけが持つため、割り当てられません。"
)
_SYSTEM_ADMIN_ROLE_CODE_RESERVED_MESSAGE = (
    "SYSTEM_ADMIN は組み込みロール専用のコードです。別のロールコードを入力してください。"
)
_CONFIGURED_SYSTEM_ADMIN_TOKEN_TYPE = "configured-system-admin"  # nosec B105
# 表示名は名前だけにし、ロールを括弧で連結しない（#1644）。画面はサイドナビの 1 行目だけが
# ログイン ID（`system_admin`）、それ以外の画面は表示名「システム管理者」を出す（#1696）。
_CONFIGURED_SYSTEM_ADMIN_DISPLAY_NAME = "システム管理者"
_ADMIN_PASSWORD_PATTERN = re.compile(
    r'^(?!.*admin)(?=.*[0-9])(?=.*[a-z])(?=.*[A-Z])(?!.*["]).{12,30}$'
)
# 一括発行の hash の計算を並べる数（argon2 は 1 つで数十 MiB のメモリを使う）。
_PASSWORD_HASH_WORKERS = 4
_CROSS_PRODUCT_DENIED_MESSAGE = (
    "このロールには、あなたが持たない他の製品の権限が含まれています。"
    "システム管理者に割り当てを依頼してください。"
)
# API キーの認証の失敗（#1805）。誤り・削除済みは区別しない（キーの有無を推測させない）。
API_KEY_INVALID_MESSAGE = "API キーが無効です（誤り・失効済み）。"
API_KEY_EXPIRED_MESSAGE = "API キーの有効期限が切れています。新しいキーを作成してください。"
API_KEY_INVALID_CODE = "SECURITY_API_KEY_INVALID"
API_KEY_PRODUCT_FORBIDDEN_CODE = "SECURITY_API_KEY_PRODUCT_FORBIDDEN"
API_KEY_RATE_LIMITED_CODE = "SECURITY_API_KEY_RATE_LIMITED"
_PRODUCT_LABELS = {"rag": "RAG", "nl2sql": "NL2SQL", "agent": "Agent"}


class AuthSettings(Protocol):
    app_admin_login_user_id: str
    app_admin_login_user_password: str
    app_auth_absolute_timeout_hours: int
    app_auth_idle_timeout_minutes: int
    app_auth_failed_login_limit: int
    app_auth_lockout_minutes: int
    app_auth_login_attempt_limit: int
    app_auth_login_ip_attempt_limit: int
    app_auth_login_attempt_window_minutes: int
    app_auth_password_min_length: int
    app_auth_password_max_length: int
    app_auth_argon2_time_cost: int
    app_auth_argon2_memory_kib: int
    app_auth_argon2_parallelism: int


def _now() -> datetime:
    return datetime.now(UTC)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _identity(user: UserRecord | None) -> UserIdentity | None:
    if user is None:
        return None
    return UserIdentity(user.user_uuid, user.login_user_id, user.display_name, user.affiliation)


def _aware(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


def _b64url_encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _b64url_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def constant_time_equal(left: str, right: str) -> bool:
    return hmac.compare_digest(left.encode("utf-8"), right.encode("utf-8"))


# 構成管理者の token の署名鍵の PBKDF2-HMAC-SHA256 の反復回数
# （OWASP Password Storage Cheat Sheet）。
CONFIGURED_ADMIN_TOKEN_KEY_ITERATIONS = 600_000


@lru_cache(maxsize=4)
def _derive_configured_admin_token_key(prefix: str, login_user_id: str, password: str) -> bytes:
    """構成管理者の token の HMAC の鍵を、パスワードから PBKDF2-HMAC-SHA256 で導出する（#1646）。

    以前はパスワードの SHA-256 1 回で、token が漏れるとパスワードをオフラインで高速に総当たり
    できた。遅い KDF で 1 回の試行の費用を上げ、同じ資格情報の鍵はプロセス内で再利用する
    （token の発行・検証のたびに導出しない。パスワードを変えると別の鍵になる）。salt は
    3 製品で同じ鍵にするため、接頭辞と login ID から決める（どの製品の token も
    ほかの製品で検証できる。#1565）。
    """
    return hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        f"{prefix}:{login_user_id}".encode(),
        CONFIGURED_ADMIN_TOKEN_KEY_ITERATIONS,
    )


class AuthService:
    """共通認証のサービス。製品は継承してクラス属性と hook を上書きする。"""

    # 製品のキー（`PRODUCT_ROLE_PERMISSION_TABLES` のキー）。他製品の権限テーブルの判定に使う。
    product_key: str = ""
    principal_class: type[Principal] = Principal
    role_class: type[RoleRecord] = RoleRecord
    # アーカイブ済みを含む全ロールを参照できる権限（ロール管理・権限管理など）。
    role_catalog_permissions: frozenset[str] = frozenset()
    # 構成管理者の token の接頭辞。3 製品で共通にし、1 回のログインで全製品を使えるようにする
    # （署名の鍵も製品に依存しない。#1565）。製品で上書きしない。
    configured_admin_token_prefix: str = "platform-system-admin-v1"  # nosec B105 - token の接頭辞
    admin_login_env_key: str = "PLATFORM_ADMIN_LOGIN_USER_ID"
    admin_password_env_key: str = "PLATFORM_ADMIN_LOGIN_USER_PASSWORD"  # nosec B105
    migration_hint: str = "security migration を適用してから再試行してください。"
    # ORA-00942 のとき「migration が必要」と判定する object。製品は自分のテーブルを足す。
    schema_object_names: frozenset[str] = frozenset(PLATFORM_AUTH_TABLES)

    def __init__(self, store: AuthStore, settings: AuthSettings) -> None:
        self.store = store
        self.settings = settings
        self._bootstrap_lock = threading.Lock()
        self._bootstrap_checked = False
        # ログインの試行の回数の制限（#1087）。DB の store なら記録を `PLATFORM_LOGIN_ATTEMPTS` に
        # 置き、3 製品・全 worker で共有して数える（#1173）。鍵は共通の secret から導く。
        # 表が無い・DB の停止中はプロセス内で数える（構成管理者は DB なしでログインできる）。
        self.login_throttle = LoginThrottle(
            shared_store=store.login_attempt_store()
            if isinstance(store, OracleAuthStore)
            else None,
            key_secret=str(getattr(settings, "app_service_token_secret", "") or ""),
        )
        # 外部の MCP クライアント向けの API キー（#1805）。DB の store なら `PLATFORM_API_KEYS`
        # （3 製品で共有）、それ以外（テスト）はプロセスの中。
        self.api_key_store: ApiKeyStore = (
            store.api_key_store() if isinstance(store, OracleAuthStore) else InMemoryApiKeyStore()
        )
        # 回答の注意書き（製品ごと。#2405・#2449）。DB の store なら `PLATFORM_ANSWER_NOTICE` の
        # この製品の行、それ以外（テスト）はプロセスの中。製品のチャットは
        # `answer_notice.current_text()` で読む。
        self.answer_notice = AnswerNoticeProvider(
            store.answer_notice_store(self.product_key)
            if isinstance(store, OracleAuthStore)
            else InMemoryAnswerNoticeStore()
        )
        # 会話の添付（#2517）。DB の store なら `PLATFORM_CHAT_ATTACHMENTS`（3 製品で共有）、
        # それ以外
        # （テスト）はプロセスの中。製品は `ChatAttachmentService` に渡す。
        self.chat_attachment_store: ChatAttachmentStore = (
            store.chat_attachment_store()
            if isinstance(store, OracleAuthStore)
            else InMemoryChatAttachmentStore()
        )
        self.trace_recording = TraceRecordingProvider(
            store.trace_recording_store()
            if isinstance(store, OracleAuthStore)
            else InMemoryTraceRecordingStore()
        )
        # 監査ログ（3 製品で共有。#7231）。製品の middleware が記録し、lifespan の終わりに
        # `close()` する。
        self.audit_log = AuditLog(
            store.audit_log_store()
            if isinstance(store, OracleAuthStore)
            else InMemoryAuditLogStore(),
            retention_days=self._audit_log_retention_days,
            daily=self._daily_cleanup,
        )
        # 質問テンプレート（3 製品で共有。#7273）。
        self.question_templates: QuestionTemplateStore = (
            store.question_template_store()
            if isinstance(store, OracleAuthStore)
            else InMemoryQuestionTemplateStore()
        )
        # 実行履歴の一覧（3 製品で共有。#7353）。
        self.run_history: RunHistoryStore = (
            store.run_history_store()
            if isinstance(store, OracleAuthStore)
            else InMemoryRunHistoryStore()
        )
        # 会話の共有（製品ごと。D-7303）。
        self.chat_shares: ChatShareStore = (
            store.chat_share_store(self.product_key)
            if isinstance(store, OracleAuthStore)
            else InMemoryChatShareStore()
        )
        # 利用者ごとの回答の書き方（使うのは RAG の回答だけ。#7304）。
        self.answer_style = AnswerStyleProvider(
            store.answer_style_store()
            if isinstance(store, OracleAuthStore)
            else InMemoryAnswerStyleStore()
        )
        # チャットの添付を使うか（製品ごと。既定は無効。#2517）。
        self.chat_attachment_settings = ChatAttachmentSettingsProvider(
            store.chat_attachment_settings_store(self.product_key)
            if isinstance(store, OracleAuthStore)
            else InMemoryChatAttachmentSettingsStore()
        )

    # ---- bootstrap ----

    def bootstrap(self) -> bool:
        self._ensure_configured_system_admin_ready()
        return False

    def ensure_bootstrapped(self) -> None:
        """process ごとに一度だけ、構成管理者の設定を確認する。"""
        if self._bootstrap_checked:
            return
        with self._bootstrap_lock:
            if self._bootstrap_checked:
                return
            self.bootstrap()
            self._bootstrap_checked = True

    # ---- login / session ----

    def login(
        self,
        login_user_id: str,
        password: str,
        *,
        request_id: str = "",
        client_ip: str = "",
    ) -> tuple[Principal, str, str]:
        """ログインする。失敗が多すぎる送信元には 429 を返す（#1087）。

        構成管理者・DB のユーザー・存在しないユーザーのどれでも、同じ数え方と同じ応答にする
        （ユーザーの有無を分からなくする。#1105）。制限中はパスワードを照合しない。
        """
        normalized_login_user_id = login_user_id.strip()
        # 照合の前に試行を記録してから数える（同時の試行で上限を超えない。#1173）。
        attempt = self.login_throttle.begin(
            normalized_login_user_id, client_ip, self._login_throttle_limits()
        )
        if attempt.retry_after_seconds is not None:
            logger.warning(
                "auth_login_rate_limited",
                extra={
                    "request_id": request_id,
                    "client_ip": client_ip,
                    "retry_after_seconds": attempt.retry_after_seconds,
                },
            )
            raise LoginRateLimited(attempt.retry_after_seconds)
        try:
            result = self._authenticate_login(normalized_login_user_id, password)
        except LoginFailed:
            self.login_throttle.record_failure(attempt)
            raise
        except BaseException:
            # 照合の結果が出なかった（DB のエラーなど）。失敗として数えない。
            self.login_throttle.cancel(attempt)
            raise
        self.login_throttle.record_success(attempt)
        return result

    def _login_throttle_limits(self) -> LoginThrottleLimits:
        return LoginThrottleLimits(
            per_login_and_ip=self.settings.app_auth_login_attempt_limit,
            per_ip=self.settings.app_auth_login_ip_attempt_limit,
            window_seconds=self.settings.app_auth_login_attempt_window_minutes * 60,
        )

    def _authenticate_login(
        self, normalized_login_user_id: str, password: str
    ) -> tuple[Principal, str, str]:
        if normalized_login_user_id == FIXED_ADMIN_LOGIN_USER_ID:
            _, configured_password = self._ensure_configured_system_admin_ready()
            if constant_time_equal(password, configured_password):
                return self._create_configured_system_admin_session()
            raise LoginFailed(self._configured_admin_identity())
        if normalized_login_user_id.casefold() == FIXED_ADMIN_LOGIN_USER_ID:
            raise LoginFailed()
        try:
            user = self.store.get_user_by_login_user_id(normalized_login_user_id.casefold())
        except Exception as exc:
            self._raise_security_migration_if_needed(exc)
            raise
        now = _now()
        if (
            user is None
            or user.status != "ACTIVE"
            or not user.password_issued
            or (user.locked_until is not None and _aware(user.locked_until) > now)
        ):
            # 存在しない・無効・ロック中でも同じ重さの照合をしてから同じ 401 を返し、
            # 応答時間でユーザーの有無・状態を分からなくする（OWASP。#1105）。
            self._verify_dummy_password(password)
            raise LoginFailed(_identity(user))
        verified, updated_hash = self._verify_password(password, user.password_hash)
        if not verified:
            failed_count = user.failed_login_count + 1
            locked_until = None
            if failed_count >= self.settings.app_auth_failed_login_limit:
                locked_until = now + timedelta(minutes=self.settings.app_auth_lockout_minutes)
                failed_count = 0
            self.store.record_login_failure(
                user.user_uuid, failed_count=failed_count, locked_until=locked_until
            )
            raise LoginFailed(_identity(user))
        self.store.record_login_success(user.user_uuid, password_hash=updated_hash)
        token = secrets.token_urlsafe(32)
        csrf_token = secrets.token_urlsafe(32)
        session = SessionRecord(
            session_id=str(uuid4()),
            user_uuid=user.user_uuid,
            token_hash=hash_token(token),
            csrf_token_hash=hash_token(csrf_token),
            idle_expires_at=now + timedelta(minutes=self.settings.app_auth_idle_timeout_minutes),
            absolute_expires_at=now
            + timedelta(hours=self.settings.app_auth_absolute_timeout_hours),
            last_seen_at=now,
        )
        self.store.create_session(session)
        try:
            principal = self._principal_for(user, session)
        except Exception as exc:
            self._raise_security_migration_if_needed(exc)
            raise
        return principal, token, csrf_token

    def authenticate_session(self, token: str) -> Principal:
        if not token:
            raise SecurityApiError(401, "ログインしてください。")
        configured_admin = self._authenticate_configured_system_admin_session(token)
        if configured_admin is not None:
            return configured_admin
        session = self.store.get_session_by_token_hash(hash_token(token))
        now = _now()
        if session is None or session.revoked_at is not None:
            raise SecurityApiError(401, "ログインしてください。")
        if _aware(session.idle_expires_at) <= now or _aware(session.absolute_expires_at) <= now:
            self.store.revoke_session(session.session_id)
            raise SecurityApiError(
                401, "セッションの有効期限が切れました。再度ログインしてください。"
            )
        user = self.store.get_user(session.user_uuid)
        if user is None or user.status != "ACTIVE":
            self.store.revoke_session(session.session_id)
            raise SecurityApiError(401, "ログインしてください。")
        idle_expires = min(
            now + timedelta(minutes=self.settings.app_auth_idle_timeout_minutes),
            _aware(session.absolute_expires_at),
        )
        self.store.touch_session(session.session_id, last_seen_at=now, idle_expires_at=idle_expires)
        session.idle_expires_at = idle_expires
        try:
            return self._principal_for(user, session)
        except Exception as exc:
            self._raise_security_migration_if_needed(exc)
            raise

    def verify_csrf(self, principal: Principal, cookie_token: str, header_token: str) -> None:
        if (
            not cookie_token
            or not header_token
            or not hmac.compare_digest(cookie_token, header_token)
        ):
            raise SecurityApiError(
                403,
                "リクエストの安全性を確認できません。画面を再読込してください。",
                code=CSRF_INVALID_CODE,
            )
        if not hmac.compare_digest(hash_token(header_token), principal.csrf_token_hash):
            raise SecurityApiError(
                403,
                "リクエストの安全性を確認できません。画面を再読込してください。",
                code=CSRF_INVALID_CODE,
            )

    def revoke_session_token(self, token: str) -> None:
        """ブラウザが持っていたセッションを失効させる（ログインのときに呼ぶ。#1565）。

        Cookie は 3 製品で共有するため、別の製品でログインし直したときに古いセッションを
        残さない（session fixation の対策）。構成管理者の token は DB の行を持たないので何もしない。
        失効できなくても（DB の停止中など）ログインは妨げない。
        """
        if not token or token.startswith(self.configured_admin_token_prefix + "."):
            return
        try:
            session = self.store.get_session_by_token_hash(hash_token(token))
            if session is not None and session.revoked_at is None:
                self.store.revoke_session(session.session_id)
        except Exception:
            logger.warning("auth_previous_session_revoke_failed", exc_info=True)

    def logout(self, principal: Principal, *, request_id: str = "", client_ip: str = "") -> None:
        if self._is_configured_system_admin_principal(principal):
            return
        self.store.revoke_session(principal.session_id)

    def change_password(
        self,
        principal: Principal,
        current_password: str,
        new_password: str,
        *,
        request_id: str = "",
        client_ip: str = "",
    ) -> Principal:
        if self._is_configured_system_admin_principal(principal):
            _, configured_password = self._ensure_configured_system_admin_ready()
            if not constant_time_equal(current_password, configured_password):
                raise SecurityApiError(400, "現在のパスワードを確認してください。")
            self._assert_password_changed(current_password, new_password)
            self._validate_configured_system_admin_password_for_change(new_password)
            self._write_configured_system_admin_password(new_password)
            self.settings.app_admin_login_user_id = FIXED_ADMIN_LOGIN_USER_ID
            self.settings.app_admin_login_user_password = new_password
            return principal
        user = self.store.get_user(principal.user_uuid)
        if user is None or not self._verify_password(current_password, user.password_hash)[0]:
            raise SecurityApiError(400, "現在のパスワードを確認してください。")
        self._assert_password_changed(current_password, new_password)
        self._validate_new_password(new_password, user.login_user_id)
        self.store.set_password(
            user.user_uuid, self._hash_password(new_password), force_change=False
        )
        self.store.revoke_user_sessions(user.user_uuid)
        # 現 session は revoke 済み。呼び出し側は cookie を削除して再ログインさせる。
        return principal

    @staticmethod
    def _assert_password_changed(current_password: str, new_password: str) -> None:
        """一時パスワードなど、今のパスワードをそのまま使い続けさせない（#7946）。

        現在のパスワードの照合が通った後に呼ぶ（先に断ると、照合の結果が分かる）。
        """
        if not constant_time_equal(current_password, new_password):
            return
        message = "現在と違うパスワードを入力してください。"
        raise SecurityApiError(
            400,
            message,
            code="SECURITY_PASSWORD_UNCHANGED",
            field_errors=(
                {
                    "pointer": "/new_password",
                    "code": "SECURITY_PASSWORD_UNCHANGED",
                    "message": message,
                },
            ),
        )

    # ---- users ----

    def list_users(self) -> list[UserRecord]:
        try:
            return self.store.list_users()
        except Exception as exc:
            self._raise_security_migration_if_needed(exc)
            raise

    def history_user_identities(
        self, actor: Principal, user_uuids: list[str]
    ) -> dict[str, UserIdentity]:
        if not actor.is_system_admin:
            raise SecurityApiError(403, "履歴の実行者情報はシステム管理者のみ確認できます。")
        return self.display_identities(user_uuids)

    def display_identities(self, user_uuids: list[str]) -> dict[str, UserIdentity]:
        """画面に出す利用者の名前（UUID → identity）。引けない利用者は省く。

        構成管理者は認証テーブルに存在しないため、公開 identity（表示名「システム管理者」）を
        補完する。権限の判定は呼び出し側が行う（#1696）。
        """
        stored_uuids = [
            user_uuid
            for user_uuid in user_uuids
            if user_uuid and user_uuid != CONFIGURED_SYSTEM_ADMIN_USER_UUID
        ]
        identities = self.store.get_user_identities(stored_uuids) if stored_uuids else {}
        if CONFIGURED_SYSTEM_ADMIN_USER_UUID in user_uuids:
            identities[CONFIGURED_SYSTEM_ADMIN_USER_UUID] = self._configured_admin_identity()
        return identities

    def display_names(self, user_uuids: Iterable[str]) -> dict[str, str]:
        """画面に出す利用者の名前（UUID → 名前）。削除済みの利用者は「名前（削除済み）」（D-7684）。

        名前が残っていない利用者は省き、画面は「（削除済みのユーザー）」と出す。今いる利用者だけを
        引くとき（共有の相手・削除済みの判定）は `display_identities` を使う。権限の判定は
        呼び出し側が行う（#1696）。
        """
        wanted = [uuid for uuid in dict.fromkeys(user_uuids) if uuid]
        names = {
            uuid: shown_name(identity.display_name, identity.login_user_id)
            for uuid, identity in self.display_identities(wanted).items()
        }
        return names | self.deleted_user_names(uuid for uuid in wanted if uuid not in names)

    def deleted_user_names(self, user_uuids: Iterable[str]) -> dict[str, str]:
        """削除済みの利用者の「名前（削除済み）」（UUID → 名前）。名前が残っていない人は省く。"""
        wanted = [uuid for uuid in user_uuids if uuid]
        if not wanted:
            return {}
        return {
            uuid: deleted_user_name(user)
            for uuid, user in self.store.get_deleted_users(wanted).items()
        }

    def display_names_by_login(
        self, records: Iterable[tuple[str, datetime | None]]
    ) -> dict[tuple[str, datetime | None], str]:
        """ログイン ID だけを記録した項目の名前（（ログイン ID, 記録の日時）→ 名前）。

        同じログイン ID で作り直した別の人と混ぜないように、記録の日時に使っていた人を選ぶ。
        名前が分からない記録は省く。
        """
        wanted = [record for record in dict.fromkeys(records) if record[0].strip()]
        logins = {record: record[0].strip().casefold() for record in wanted}
        names: dict[tuple[str, datetime | None], str] = {}
        stored = {login for login in logins.values() if login != FIXED_ADMIN_LOGIN_USER_ID}
        current, deleted = self.store.login_owners(sorted(stored)) if stored else ({}, [])
        for record, login in logins.items():
            if login == FIXED_ADMIN_LOGIN_USER_ID:
                names[record] = self._configured_admin_identity().display_name
                continue
            same_login = [user for user in deleted if user.login_user_id.casefold() == login]
            if name := name_at(record[1], current.get(login), same_login):
                names[record] = name
        return names

    def _audit_log_retention_days(self) -> int:
        return int(
            getattr(self.settings, "audit_log_retention_days", AUDIT_LOG_DEFAULT_RETENTION_DAYS)
        )

    def _daily_cleanup(self) -> None:
        """監査ログの保存期間の掃除と一緒に、1 日 1 回動かす（例外を出さない）。"""
        self.delete_expired_import_users()
        self.purge_deleted_users()

    def purge_deleted_users(self) -> None:
        """監査ログと同じ保存期間を過ぎた、削除済みの利用者の名前を消す（D-7684）。"""
        days = self._audit_log_retention_days()
        if days <= 0:  # 無期限
            return
        try:
            deleted = self.store.purge_deleted_users(_now() - timedelta(days=days))
        except Exception:
            # 次の日にもう一度試す。
            logger.warning("security_deleted_users_not_purged", exc_info=True)
            return
        if deleted:
            logger.info(
                "security_deleted_users_purged", extra={"rows": deleted, "retention_days": days}
            )

    @staticmethod
    def _configured_admin_identity() -> UserIdentity:
        return UserIdentity(
            user_uuid=CONFIGURED_SYSTEM_ADMIN_USER_UUID,
            login_user_id=FIXED_ADMIN_LOGIN_USER_ID,
            display_name=_CONFIGURED_SYSTEM_ADMIN_DISPLAY_NAME,
        )

    def create_user(
        self,
        *,
        login_user_id: str,
        display_name: str,
        role_ids: list[str],
        temporary_password: str | None,
        actor: Principal,
        request_id: str = "",
        client_ip: str = "",
    ) -> tuple[UserRecord, str]:
        normalized_role_ids = list(dict.fromkeys(role_ids))
        if SYSTEM_ADMIN_ROLE_ID in normalized_role_ids:
            raise SecurityApiError(409, _SYSTEM_ADMIN_CONFIG_ONLY_MESSAGE)
        self._assert_actor_can_assign_roles(actor, normalized_role_ids)
        normalized_login_user_id = login_user_id.strip()
        if normalized_login_user_id.casefold() == FIXED_ADMIN_LOGIN_USER_ID:
            raise SecurityApiError(409, "system_admin は構成管理者専用のログインユーザー ID です。")
        password = temporary_password or generate_temporary_password()
        self._validate_new_password(password, normalized_login_user_id)
        user = UserRecord(
            user_uuid=str(uuid4()),
            login_user_id=normalized_login_user_id,
            display_name=display_name.strip(),
            password_hash=self._hash_password(password),
            status="ACTIVE",
            force_password_change=True,
            failed_login_count=0,
            locked_until=None,
            version=1,
            role_ids=normalized_role_ids,
        )
        try:
            created = self.store.create_user(user)
        except (SecurityConflict, SecurityNotFound) as exc:
            raise self._store_error(exc) from exc
        return created, password

    def update_user(
        self,
        user_uuid: str,
        *,
        expected_version: int,
        display_name: str,
        status: str,
        role_ids: list[str],
        actor: Principal,
        request_id: str = "",
        client_ip: str = "",
    ) -> UserRecord:
        current = self.store.get_user(user_uuid)
        if current is None:
            raise SecurityApiError(404, "ユーザーが見つかりません。")
        self._assert_actor_can_manage_user(actor, current)
        if (
            current.registration_source == REGISTRATION_SOURCE_CSV
            and display_name.strip() != current.display_name
        ):
            raise SecurityApiError(
                409, "CSV で登録したユーザーの表示名は、CSV を取り込んで変えてください。"
            )
        normalized_role_ids = list(dict.fromkeys(role_ids))
        current_roles = [self.get_role(role_id) for role_id in current.role_ids]
        is_admin = any(role and role.role_code == SYSTEM_ADMIN_ROLE_CODE for role in current_roles)
        next_roles = [self.get_role(role_id) for role_id in normalized_role_ids]
        remains_admin = any(
            role and role.role_code == SYSTEM_ADMIN_ROLE_CODE for role in next_roles
        )
        grants_system_admin = (
            SYSTEM_ADMIN_ROLE_ID in normalized_role_ids
            and SYSTEM_ADMIN_ROLE_ID not in current.role_ids
        )
        # 既存の割り当ての解除はできるが、どの DB のユーザーにも新たに付けない（#1792）。
        if grants_system_admin:
            raise SecurityApiError(409, _SYSTEM_ADMIN_CONFIG_ONLY_MESSAGE)
        self._assert_actor_can_assign_roles(
            actor, normalized_role_ids, existing_role_ids=current.role_ids
        )
        # すでに無効な管理者は有効な管理者の数に入らないので、変えてよい（#7279）。
        if (
            is_admin
            and current.status == "ACTIVE"
            and (status != "ACTIVE" or not remains_admin)
            and self.store.count_active_system_admins() <= 1
        ):
            raise SecurityApiError(409, "最後のシステム管理者は無効化または権限解除できません。")
        try:
            updated = self.store.update_user(
                user_uuid,
                expected_version=expected_version,
                display_name=display_name.strip(),
                status=status,
                role_ids=normalized_role_ids,
            )
        except (SecurityConflict, SecurityNotFound) as exc:
            raise self._store_error(exc) from exc
        if status != "ACTIVE":
            self.store.revoke_user_sessions(user_uuid)
        return updated

    def delete_user(
        self,
        user_uuid: str,
        *,
        expected_version: int,
        actor: Principal,
        request_id: str = "",
        client_ip: str = "",
    ) -> UserRecord:
        current = self.store.get_user(user_uuid)
        if current is None:
            raise SecurityApiError(404, "ユーザーが見つかりません。")
        self._assert_actor_can_manage_user(actor, current)
        if actor.user_uuid == user_uuid:
            raise SecurityApiError(
                409,
                "ログイン中のユーザー自身は削除できません。別の管理者で操作してください。",
                code="SECURITY_USER_DELETE_SELF_FORBIDDEN",
            )
        if current.is_bootstrap_admin:
            raise SecurityApiError(
                409, "初期システム管理者は削除できません。", code="SECURITY_USER_DELETE_PROTECTED"
            )
        if current.status != "DISABLED":
            raise SecurityApiError(
                409,
                "ユーザーを先に無効化してから削除してください。",
                code="SECURITY_USER_DELETE_REQUIRES_DISABLED",
            )
        try:
            self._delete_stored_user(user_uuid, expected_version)
        except (SecurityConflict, SecurityNotFound) as exc:
            raise self._store_error(exc) from exc
        return current

    def _delete_stored_user(self, user_uuid: str, expected_version: int) -> None:
        self.store.delete_user(user_uuid, expected_version=expected_version)
        # 回答の書き方（#7304）は、DB の store では利用者と同じ transaction で消している。
        if not isinstance(self.store, OracleAuthStore):
            self.answer_style.store.delete(user_uuid)
        # 利用者として動く API キーも消す（無効な利用者のキーは認証で拒否するが一覧に残さない）。
        try:
            self.api_key_store.delete_owned_by(user_uuid)
        except Exception:  # noqa: BLE001 - キーの掃除はユーザーの削除を止めない
            logger.warning("security_api_keys_not_deleted", extra={"user_uuid": user_uuid})

    # ---- CSV からの取り込み（#7233） ----

    def user_import_columns(self) -> tuple[str, str, str, str]:
        return user_import_columns(
            str(getattr(self.settings, "user_import_columns", DEFAULT_USER_IMPORT_COLUMNS))
        )

    def _user_import_decision(
        self, content: bytes, role_id: str, actor: Principal
    ) -> Callable[[list[UserRecord]], UserImportPlan]:
        """CSV と新しいユーザーのロールを確かめ、今のユーザーから変更を決める関数を返す。"""
        if role_id == SYSTEM_ADMIN_ROLE_ID:
            raise SecurityApiError(409, _SYSTEM_ADMIN_CONFIG_ONLY_MESSAGE)
        self._assert_actor_can_assign_roles(actor, [role_id])
        columns = self.user_import_columns()
        rows = parse_user_csv(content, columns)
        # ロールの権限の判定は SQL を使うので、反映の lock の前に済ませる。
        roles = self.list_roles()
        manageable = self._assignable_role_ids(actor, roles) | {
            role.role_id for role in self.list_roles(include_archived=True) if role.archived
        }
        return lambda users: plan_user_import(
            rows,
            users,
            login_column=columns[0],
            actor_uuid=actor.user_uuid,
            can_manage=lambda user: set(user.role_ids) <= manageable,
        )

    def preview_user_import(
        self, content: bytes, *, role_id: str, actor: Principal
    ) -> UserImportPlan:
        """反映したときの変更（何も変えない）。直す所があれば `UserImportRejected`。"""
        return self._user_import_decision(content, role_id, actor)(self.list_users())

    def import_users(
        self, content: bytes, *, role_id: str, digest: str, confirmation: str, actor: Principal
    ) -> UserImportPlan:
        """確認した内容（`digest`）のままなら、まとめて反映する。"""
        decide = self._user_import_decision(content, role_id, actor)

        def confirmed(users: list[UserRecord]) -> UserImportPlan:
            plan = decide(users)
            if not hmac.compare_digest(plan.digest(role_id), digest):
                raise SecurityApiError(
                    409,
                    "確認した後にユーザーかファイルが変わりました。もう一度、内容を確認してください。",
                    code="SECURITY_USER_IMPORT_CHANGED",
                )
            if plan.confirmation_required and confirmation.strip() != USER_IMPORT_CONFIRMATION:
                raise SecurityApiError(
                    409,
                    f"無効にするユーザーが多いため、「{USER_IMPORT_CONFIRMATION}」と入力してください。",
                    code="SECURITY_USER_IMPORT_CONFIRMATION_REQUIRED",
                )
            return plan

        try:
            return self.store.apply_user_import(confirmed, role_id=role_id)
        except (SecurityConflict, SecurityNotFound) as exc:
            raise self._store_error(exc) from exc

    def issue_passwords(
        self, user_uuids: Sequence[str], *, actor: Principal
    ) -> list[tuple[UserRecord, str]]:
        """一時パスワードをまとめて発行する。

        無効なユーザー・もう自分のパスワードに変えたユーザー・初期管理者・操作者が管理できない
        ユーザーには発行しない（結果に入れない）。1 人のために、ほかの人への発行を止めない。
        """
        wanted = set(user_uuids)
        users = [
            user
            for user in self.list_users()
            if user.user_uuid in wanted
            and user.status == "ACTIVE"
            and user.force_password_change
            and not user.is_bootstrap_admin
        ]
        role_ids = list(dict.fromkeys(role_id for user in users for role_id in user.role_ids))
        roles = [role for role in self.get_roles(role_ids) if not role.archived]
        denied = {role.role_id for role in roles} - self._assignable_role_ids(actor, roles)
        users = [user for user in users if denied.isdisjoint(user.role_ids)]
        passwords = {user.user_uuid: generate_temporary_password() for user in users}
        for user in users:
            self._validate_new_password(passwords[user.user_uuid], user.login_user_id)
        with ThreadPoolExecutor(_PASSWORD_HASH_WORKERS) as pool:
            hashes = dict(
                zip(passwords, pool.map(self._hash_password, passwords.values()), strict=True)
            )
        issued = self.store.issue_passwords(hashes) if hashes else set()
        self.login_throttle.forgive([u.login_user_id for u in users if u.user_uuid in issued])
        return [(user, passwords[user.user_uuid]) for user in users if user.user_uuid in issued]

    def delete_expired_import_users(self) -> None:
        """CSV に無くて無効にしたユーザーを、決めた日数の後に消す（1 日 1 回。#7233）。"""
        cutoff = _now() - timedelta(days=USER_IMPORT_DELETE_AFTER_DAYS)
        try:
            expired = [
                user
                for user in self.store.list_users()
                if user.registration_source == REGISTRATION_SOURCE_CSV
                and user.status == "DISABLED"
                and user.import_disabled_at is not None
                and _aware(user.import_disabled_at) < cutoff
            ]
        except Exception:
            # 次の日にもう一度試す。
            logger.warning("security_expired_users_not_read", exc_info=True)
            return
        for user in expired:
            try:
                self._delete_stored_user(user.user_uuid, user.version)
            except (SecurityConflict, SecurityNotFound):
                continue  # 別のプロセスが先に消したか、読んだ後に変わった
            except Exception:
                # 次の日にもう一度試す。
                logger.warning(
                    "security_expired_user_not_deleted",
                    extra={"user_uuid": user.user_uuid},
                    exc_info=True,
                )
                continue
            self.audit_log.record(
                AuditLogEntry(
                    category="operation",
                    action="operation",
                    product=self.product_key,
                    screen="ユーザー管理",
                    operation=f"無効化から {USER_IMPORT_DELETE_AFTER_DAYS} 日後の自動削除",
                    target_id=user.user_uuid,
                    target_name=f"{user.display_name}（{user.login_user_id}）",
                    result="success",
                    user_name="システム（自動）",
                    http_method="-",
                    route="-",
                )
            )

    def reset_password(
        self,
        user_uuid: str,
        temporary_password: str | None,
        *,
        actor: Principal,
        request_id: str = "",
        client_ip: str = "",
    ) -> tuple[UserRecord, str]:
        user = self.store.get_user(user_uuid)
        if user is None:
            raise SecurityApiError(404, "ユーザーが見つかりません。")
        self._assert_actor_can_manage_user(actor, user)
        password = temporary_password or generate_temporary_password()
        self._validate_new_password(password, user.login_user_id)
        self.store.set_password(user_uuid, self._hash_password(password), force_change=True)
        self.login_throttle.forgive([user.login_user_id])
        self.store.revoke_user_sessions(user_uuid)
        updated = self.store.get_user(user_uuid)
        if updated is None:
            raise SecurityApiError(404, "ユーザーが見つかりません。")
        return updated, password

    def unlock_user(
        self, user_uuid: str, *, actor: Principal, request_id: str = "", client_ip: str = ""
    ) -> UserRecord:
        user = self.store.get_user(user_uuid)
        if user is None:
            raise SecurityApiError(404, "ユーザーが見つかりません。")
        self._assert_actor_can_manage_user(actor, user)
        self.store.record_login_success(user_uuid)
        self.login_throttle.forgive([user.login_user_id])
        updated = self.store.get_user(user_uuid)
        if updated is None:
            raise SecurityApiError(404, "ユーザーが見つかりません。")
        return updated

    # ---- roles ----

    def list_roles(self, *, include_archived: bool = False) -> Sequence[RoleRecord]:
        try:
            return self.store.list_roles(include_archived=include_archived)
        except Exception as exc:
            self._raise_security_migration_if_needed(exc)
            raise

    def get_role(self, role_id: str) -> RoleRecord | None:
        try:
            return self.store.get_role(role_id)
        except Exception as exc:
            self._raise_security_migration_if_needed(exc)
            raise

    def get_roles(self, role_ids: Sequence[str]) -> Sequence[RoleRecord]:
        """指定したロールを指定の順に一括で読む（無いものは除く。#793）。"""
        try:
            return list(self.store.get_roles(role_ids))
        except Exception as exc:
            self._raise_security_migration_if_needed(exc)
            raise

    def list_roles_for_actor(
        self, actor: Principal, *, include_archived: bool = False
    ) -> list[RoleRecord]:
        if actor.has_any_permission(self.role_catalog_permissions):
            return list(self.list_roles(include_archived=include_archived))
        roles = self.list_roles(include_archived=False)
        assignable = self._assignable_role_ids(actor, roles)
        return [role for role in roles if role.role_id in assignable]

    def get_role_for_actor(self, role_id: str, actor: Principal) -> RoleRecord | None:
        role = self.get_role(role_id)
        if role is None:
            return None
        if actor.has_any_permission(self.role_catalog_permissions):
            return role
        if self._actor_can_assign_role(actor, role):
            return role
        return None

    def create_role(
        self,
        *,
        role_code: str,
        display_name: str,
        description: str,
        actor: Principal,
        request_id: str = "",
        client_ip: str = "",
    ) -> RoleRecord:
        """ロール管理画面の新規作成（基本情報だけ）。"""
        normalized_role_code = self._assert_role_code_not_reserved(role_code)
        role = self.role_class(
            role_id=str(uuid4()),
            role_code=normalized_role_code,
            display_name=display_name.strip(),
            description=description.strip(),
            is_built_in=False,
            archived=False,
            version=1,
        )
        try:
            return self.store.create_role(role)
        except SecurityConflict as exc:
            raise self._store_error(exc) from exc

    def update_role(
        self,
        role_id: str,
        *,
        expected_version: int,
        display_name: str | None = None,
        description: str | None = None,
        actor: Principal,
        request_id: str = "",
        client_ip: str = "",
    ) -> RoleRecord:
        """ロール管理画面の基本情報の更新。製品固有のデータは現在値を保つ。"""
        current = self._editable_role(role_id)
        current.display_name = (
            current.display_name if display_name is None else display_name.strip()
        )
        current.description = current.description if description is None else description.strip()
        try:
            return self.store.update_role(current, expected_version=expected_version)
        except (SecurityConflict, SecurityNotFound) as exc:
            raise self._store_error(exc) from exc

    def archive_role(
        self,
        role_id: str,
        *,
        expected_version: int,
        actor: Principal,
        request_id: str = "",
        client_ip: str = "",
    ) -> RoleRecord:
        role = self.get_role(role_id)
        if role is None:
            raise SecurityApiError(404, "ロールが見つかりません。")
        if role.is_built_in:
            raise SecurityApiError(409, "組み込み SYSTEM_ADMIN ロールはアーカイブできません。")
        try:
            return self.store.archive_role(role_id, expected_version=expected_version)
        except (SecurityConflict, SecurityNotFound) as exc:
            raise self._store_error(exc) from exc

    def restore_role(
        self,
        role_id: str,
        *,
        expected_version: int,
        actor: Principal,
        request_id: str = "",
        client_ip: str = "",
    ) -> RoleRecord:
        role = self.get_role(role_id)
        if role is None:
            raise SecurityApiError(404, "ロールが見つかりません。")
        if role.is_built_in:
            raise SecurityApiError(409, "組み込み SYSTEM_ADMIN ロールは復元できません。")
        if not role.archived:
            raise SecurityApiError(409, "ロールはアーカイブされていません。")
        # アーカイブ中の実効権限は空。復元は全権限の再付与として検証する。
        self._assert_actor_can_restore_role(actor, role)
        if not actor.is_system_admin and not self._cross_product_permissions_within_actor(
            actor, [role.role_id]
        ):
            raise SecurityApiError(403, _CROSS_PRODUCT_DENIED_MESSAGE)
        try:
            return self.store.restore_role(role_id, expected_version=expected_version)
        except (SecurityConflict, SecurityNotFound) as exc:
            raise self._store_error(exc) from exc

    def delete_role(
        self,
        role_id: str,
        *,
        expected_version: int,
        actor: Principal,
        request_id: str = "",
        client_ip: str = "",
    ) -> RoleRecord:
        role = self.get_role(role_id)
        if role is None:
            raise SecurityApiError(404, "ロールが見つかりません。")
        if role.is_built_in:
            raise SecurityApiError(
                409,
                "組み込み SYSTEM_ADMIN ロールは削除できません。",
                code="SECURITY_ROLE_DELETE_PROTECTED",
            )
        if not role.archived:
            raise SecurityApiError(
                409,
                "ロールを先にアーカイブしてから削除してください。",
                code="SECURITY_ROLE_DELETE_REQUIRES_ARCHIVED",
            )
        self._assert_role_deletable(role)
        try:
            self.store.delete_role(role_id, expected_version=expected_version)
        except (SecurityConflict, SecurityNotFound) as exc:
            raise self._store_error(exc) from exc
        return role

    def _editable_role(self, role_id: str) -> RoleRecord:
        current = self.get_role(role_id)
        if current is None:
            raise SecurityApiError(404, "ロールが見つかりません。")
        if current.is_built_in:
            raise SecurityApiError(409, "組み込み SYSTEM_ADMIN ロールは変更できません。")
        if current.archived:
            raise SecurityApiError(409, "アーカイブ済みロールは変更できません。")
        return current

    @staticmethod
    def _assert_role_code_not_reserved(role_code: str) -> str:
        normalized_role_code = role_code.strip().upper()
        if normalized_role_code == SYSTEM_ADMIN_ROLE_CODE:
            raise SecurityApiError(
                409,
                _SYSTEM_ADMIN_ROLE_CODE_RESERVED_MESSAGE,
                code="SECURITY_ROLE_CODE_RESERVED",
                title=_SECURITY_CONFLICT_TITLES["SECURITY_ROLE_CODE_RESERVED"],
                field_errors=(
                    {
                        "pointer": "/role_code",
                        "code": "reserved",
                        "message": _SYSTEM_ADMIN_ROLE_CODE_RESERVED_MESSAGE,
                    },
                ),
            )
        return normalized_role_code

    # ---- product hooks ----

    def all_permissions(self) -> set[str]:
        """システム管理者・構成管理者・local debug に与える全権限（製品のカタログ）。"""
        return set()

    def _role_permissions(self, roles: Sequence[RoleRecord]) -> set[str]:
        """有効なロールから、この製品の実効権限を組み立てる。"""
        return set()

    def _build_principal(
        self, user: UserRecord, session: SessionRecord, active_roles: list[RoleRecord]
    ) -> Principal:
        return self.principal_class(**self._principal_kwargs(user, session, active_roles))

    def _principal_kwargs(
        self, user: UserRecord, session: SessionRecord, active_roles: list[RoleRecord]
    ) -> dict[str, Any]:
        roles = sorted(active_roles, key=lambda role: role.role_code)
        # 組み込みのシステム管理者のロールは、権限の行を持たない。一覧を直接見る判定
        # （Graph と Wiki の構築）でも弾かれないよう、構成管理者と同じ全権限にする（#7217）。
        is_system_admin = any(role.role_code == SYSTEM_ADMIN_ROLE_CODE for role in roles)
        return {
            "user_uuid": user.user_uuid,
            "login_user_id": user.login_user_id,
            "display_name": user.display_name,
            "status": user.status,
            "force_password_change": user.force_password_change,
            "role_codes": [role.role_code for role in roles],
            "role_display_names": [role.display_name for role in roles],
            "permissions": self.all_permissions()
            if is_system_admin
            else self._role_permissions(active_roles),
            "session_id": session.session_id,
            "csrf_token_hash": session.csrf_token_hash,
            "role_ids": [role.role_id for role in active_roles],
            "affiliation": user.affiliation,
        }

    def _role_within_actor(self, actor: Principal, role: RoleRecord) -> bool:
        """この製品の権限で、ロールが操作者の権限に収まるか（製品の暗黙権限の展開を含む）。"""
        return True

    def _assert_actor_can_restore_role(self, actor: Principal, role: RoleRecord) -> None:
        """この製品の権限で、ロールを復元してよいか。"""

    def _assert_role_deletable(self, role: RoleRecord) -> None:
        """製品固有の削除条件（例: Data Grant が残っていないこと）。"""

    # ---- principal ----

    def principal_for_worker(self, user_uuid: str) -> Principal:
        """受理後の非対話実行でも現在の user/role 権限を再計算する。"""
        if user_uuid == CONFIGURED_SYSTEM_ADMIN_USER_UUID:
            login_user_id, _ = self._ensure_configured_system_admin_ready()
            return self._configured_system_admin_principal(
                login_user_id=login_user_id,
                session_id="configured-system-admin:worker",
                csrf_token_hash="",  # nosec B106 - worker は browser session を作成しない
            )
        user = self.store.get_user(user_uuid)
        # OAuth の利用者は Suite のパスワードを使わないので、初回の変更を求めない（#6022）。OAuth で
        # 始めた Run・製品間の呼び出しもここを通る。API キーは `_api_key_principal` が別に断る。
        if (
            user is None
            or user.status != "ACTIVE"
            or (user.force_password_change and self.mcp_oauth_config() is None)
        ):
            raise SecurityApiError(403, "生成を受け付けたユーザーの実行権限を確認できません。")
        return self.principal_for_user(user)

    def principal_for_user(self, user: UserRecord) -> Principal:
        """登録済みのユーザーの今の権限（ログインはしない。有効かどうかは呼び出し側が見る）。"""
        return self._principal_for(user, self._worker_session(user.user_uuid))

    @staticmethod
    def _worker_session(user_uuid: str) -> SessionRecord:
        current = _now()
        return SessionRecord(
            session_id="worker",
            user_uuid=user_uuid,
            token_hash="",  # nosec B106 - 認証 token として保存・使用しない
            csrf_token_hash="",  # nosec B106 - worker は browser session を作成しない
            idle_expires_at=current,
            absolute_expires_at=current,
            last_seen_at=current,
        )

    def search_active_principals(self, keyword: str, *, limit: int) -> list[Principal]:
        """名前・ログイン ID・所属の一部に合う有効なユーザーを、今の権限で返す（D-7303）。

        ロールは一括で読む。呼び出し側は、権限で絞ってから名前だけを返す。
        """
        try:
            users = self.store.search_active_users(keyword, limit=limit)
        except Exception as exc:
            self._raise_security_migration_if_needed(exc)
            raise
        role_ids = list(dict.fromkeys(item for user in users for item in user.role_ids))
        roles = {role.role_id: role for role in self.get_roles(role_ids) if not role.archived}
        return [
            self._build_principal(
                user,
                self._worker_session(user.user_uuid),
                [roles[item] for item in user.role_ids if item in roles],
            )
            for user in users
        ]

    def service_token_claims(self, token: str, *, audience: str) -> dict[str, Any]:
        """署名・宛先・期限を確かめたサービストークンの claims。"""
        secret = str(getattr(self.settings, "app_service_token_secret", "") or "")
        return verify_service_token(secret, token, audience=audience)

    def authenticate_service_token(
        self, token: str, *, audience: str
    ) -> tuple[Principal, dict[str, Any]]:
        """サービストークン（#230）の `sub` の利用者として、現在の権限で principal を作る。"""
        claims = self.service_token_claims(token, audience=audience)
        try:
            principal = self.principal_for_worker(str(claims["sub"]))
        except SecurityApiError as exc:
            if exc.status_code != 403:
                raise
            raise SecurityApiError(
                403, "呼び出し元の利用者は無効か、初回パスワード変更が済んでいません。"
            ) from None
        return principal, claims

    # ---- 回答の注意書き（#2405） ----

    def load_answer_notice(self) -> AnswerNoticeRecord:
        """設定の画面に出す回答の注意書き（表が未作成なら 409 の migration が必要）。"""
        return self._api_key_call(self.answer_notice.load)

    def save_answer_notice(
        self, record: AnswerNoticeRecord, expected_etag: str
    ) -> AnswerNoticeRecord:
        """回答の注意書きを、編集の版が合うときだけ保存する（次の回答から効く）。"""
        return self._api_key_call(lambda: self.answer_notice.save(record, expected_etag))

    # ---- API keys（#1805） ----

    def _api_key_call[T](self, operation: Callable[[], T]) -> T:
        try:
            return operation()
        except Exception as exc:
            self._raise_security_migration_if_needed(exc)
            raise

    def list_api_keys(self, actor: Principal, *, all_users: bool = False) -> list[ApiKeyRecord]:
        """自分のキー（`all_users` は管理の画面の全員の分。権限は呼び出し元の manifest が判定）。"""
        records = self._api_key_call(self.api_key_store.list)
        if all_users:
            return records
        return [record for record in records if record.owner_user_uuid == actor.user_uuid]

    def api_key_names(self, actor: Principal, key_ids: Iterable[str]) -> dict[str, str]:
        """見ている利用者が見られる API キーの ID → 名前（実行履歴の「MCP（キーの名前）」。#3348）。

        既存のキーの一覧（`list_api_keys`）を、見ている利用者の権限で引く: system_admin は全員の
        キー、それ以外は自分のキーだけ（「AI 活用」のデータの見え方と同じ。`visibility`）。
        見られないキー・削除したキーは返さない（呼び出し側は「MCP」だけを出す）。名前のほかは
        返さない。
        """
        wanted = {key_id for key_id in key_ids if key_id}
        if not wanted:
            return {}
        records = self.list_api_keys(actor, all_users=can_view_all_users_data(actor))
        return {record.key_id: record.name for record in records if record.key_id in wanted}

    def create_api_key(
        self, request: ApiKeyCreateRequest, *, actor: Principal
    ) -> tuple[ApiKeyRecord, str]:
        """自分のキーを作る（セルフサービス）。戻り値の token（秘密）は呼び出し元が 1 回だけ返す。

        キーは発行した利用者として動く。別の利用者として動くキー（連携用の利用者など）は持たない。
        """
        owned = self.list_api_keys(actor)
        if len(owned) >= API_KEY_MAX_PER_USER:
            raise SecurityApiError(
                409,
                f"API キーは 1 人 {API_KEY_MAX_PER_USER} 件までです。"
                "使わないキーを失効させてから作成してください。",
                code="SECURITY_API_KEY_LIMIT",
            )
        record, token = new_api_key(
            name=request.name,
            owner_user_uuid=actor.user_uuid,
            products=list(request.products),
            expires_in_days=request.expires_in_days,
            resource_scopes={str(key): value for key, value in request.resource_scopes.items()},
        )
        self._api_key_call(lambda: self.api_key_store.create(record))
        return record, token

    def revoke_api_key(
        self, key_id: str, *, actor: Principal, any_user: bool = False
    ) -> ApiKeyRecord:
        """キーを失効させる（削除。すぐに使えなくなる）。

        自分のキーだけ（`any_user` は管理の画面。権限は呼び出し元の manifest が判定）。
        ほかの利用者のキーは 404（有無を知らせない）。
        """
        record = self._api_key_call(lambda: self.api_key_store.get(key_id))
        if record is None or (not any_user and record.owner_user_uuid != actor.user_uuid):
            raise SecurityApiError(404, "API キーが見つかりません。")
        self._api_key_call(lambda: self.api_key_store.delete(key_id))
        return record

    def authenticate_api_key(
        self,
        token: str,
        *,
        local_principal: Callable[[], Principal],
        local_enabled: bool,
    ) -> tuple[Principal, ApiKeyRecord]:
        """API キーの利用者（実行する利用者の現在のロールから、毎回権限を組み立てる）。

        - 誤り・失効済み: 401。期限切れ: 401（別の文言）。この製品が選ばれていない: 403。
        - local で作ったキー（実行する利用者が local の利用者）は local でだけ使える。
        """
        key_id = parse_api_key_id(token)
        if key_id is None:
            raise SecurityApiError(401, API_KEY_INVALID_MESSAGE, code=API_KEY_INVALID_CODE)
        record = self._api_key_call(lambda: self.api_key_store.get(key_id))
        if record is None or not token_matches(record, token):
            raise SecurityApiError(401, API_KEY_INVALID_MESSAGE, code=API_KEY_INVALID_CODE)
        return self._api_key_principal(
            record, local_principal=local_principal, local_enabled=local_enabled, touch=True
        )

    def principal_for_api_key(
        self,
        key_id: str,
        *,
        local_principal: Callable[[], Principal],
        local_enabled: bool,
    ) -> tuple[Principal, ApiKeyRecord]:
        """キーの ID から、キーの今の状態で利用者を組み立てる（キーの秘密は確かめない）。

        Agent の MCP のファイルの短い URL（#6484・#6486）のように、キーで認証した呼び出しが
        発行した別の資格情報を読むときに、そのキーが今も有効か（削除・期限切れ・製品・利用者）を
        確かめ直すために使う。呼び出しの回数の上限は同じく数え、最後に使った日時は変えない。
        """
        if oauth_record_user(key_id) is not None:
            return self._principal_for_oauth_record(key_id)
        record = self._api_key_call(lambda: self.api_key_store.get(key_id))
        if record is None:
            raise SecurityApiError(401, API_KEY_INVALID_MESSAGE, code=API_KEY_INVALID_CODE)
        return self._api_key_principal(
            record, local_principal=local_principal, local_enabled=local_enabled, touch=False
        )

    def _api_key_principal(
        self,
        record: ApiKeyRecord,
        *,
        local_principal: Callable[[], Principal],
        local_enabled: bool,
        touch: bool,
    ) -> tuple[Principal, ApiKeyRecord]:
        key_id = record.key_id
        now = _now()
        if record.expired(now):
            raise SecurityApiError(401, API_KEY_EXPIRED_MESSAGE, code=API_KEY_INVALID_CODE)
        if self.product_key not in record.products:
            product = _PRODUCT_LABELS.get(self.product_key, self.product_key)
            raise SecurityApiError(
                403,
                f"この API キーは {product} では使えません。"
                "キーの「使える製品」を確認してください。",
                code=API_KEY_PRODUCT_FORBIDDEN_CODE,
            )
        self._limit_api_key_calls(record)
        if touch:
            try:
                self.api_key_store.touch_last_used(key_id, now=now)
            except Exception:  # noqa: BLE001 - 最後に使った日時の保存は認証を止めない
                logger.warning("security_api_key_last_used_not_saved", extra={"key_id": key_id})
        if record.owner_user_uuid == LOCAL_DEBUG_USER_UUID:
            if not local_enabled:
                raise SecurityApiError(401, API_KEY_INVALID_MESSAGE, code=API_KEY_INVALID_CODE)
            principal = local_principal()
        else:
            try:
                principal = self.principal_for_worker(record.owner_user_uuid)
                if principal.force_password_change:
                    raise SecurityApiError(403, "初回のパスワード変更が済んでいません。")
            except SecurityApiError as exc:
                if exc.status_code != 403:
                    raise
                raise SecurityApiError(
                    403,
                    "API キーで動く利用者が無効か、初回のパスワード変更が済んでいません。",
                ) from None
        return dataclass_replace(principal, session_id=f"api-key:{key_id}"), record

    # ---- OAuth（#6022） ----

    def mcp_oauth_config(self) -> McpOAuthConfig | None:
        """この製品の MCP の入口の OAuth の設定（無効なら None）。"""
        return mcp_oauth_config(self.settings, self.product_key)

    def authenticate_oauth_token(self, token: str) -> tuple[Principal, ApiKeyRecord]:
        """OAuth の access token の利用者（権限は API キーと同じく、今のロールから組み立てる）。

        設定した claim と、ログインユーザー ID が同じ有効な利用者だけを通す。登録はしない。固定の
        管理者（`system_admin`）は、認可サーバーに同じ名前の人を作るだけで使えてしまうため通さない。
        """
        config = self.mcp_oauth_config()
        if config is None:
            raise SecurityApiError(401, OAUTH_TOKEN_INVALID_MESSAGE, code=OAUTH_TOKEN_INVALID_CODE)
        claims = verify_oauth_token(config, token)
        login_user_id = claims.get(config.user_claim)
        user = None
        if (
            isinstance(login_user_id, str)
            and is_valid_login_user_id(login_user_id)
            and login_user_id.casefold() != FIXED_ADMIN_LOGIN_USER_ID
        ):
            normalized = login_user_id.casefold()
            user = self._api_key_call(lambda: self.store.get_user_by_login_user_id(normalized))
        if user is None:
            logger.info("mcp_oauth_user_not_found", extra={"claim": config.user_claim})
            raise SecurityApiError(401, OAUTH_USER_UNKNOWN_MESSAGE, code=OAUTH_TOKEN_INVALID_CODE)
        return self._oauth_principal(oauth_record(user.user_uuid, self.product_key, claims))

    def _principal_for_oauth_record(self, key_id: str) -> tuple[Principal, ApiKeyRecord]:
        """OAuth の呼び出しが発行したファイルの URL などを読むときに、利用者を確かめ直す。

        token は持たないので、OAuth が今も有効な設定で、利用者が有効かを見る。
        """
        user_uuid = oauth_record_user(key_id)
        if user_uuid is None or self.mcp_oauth_config() is None:
            raise SecurityApiError(401, OAUTH_TOKEN_INVALID_MESSAGE, code=OAUTH_TOKEN_INVALID_CODE)
        record = dataclass_replace(oauth_record(user_uuid, self.product_key, {}), key_id=key_id)
        return self._oauth_principal(record)

    def _oauth_principal(self, record: ApiKeyRecord) -> tuple[Principal, ApiKeyRecord]:
        self._limit_api_key_calls(record)
        try:
            principal = self.principal_for_worker(record.owner_user_uuid)
        except SecurityApiError as exc:
            if exc.status_code != 403:
                raise
            raise SecurityApiError(
                401, OAUTH_USER_UNKNOWN_MESSAGE, code=OAUTH_TOKEN_INVALID_CODE
            ) from None
        return dataclass_replace(principal, session_id=record.key_id), record

    def _limit_api_key_calls(self, record: ApiKeyRecord) -> None:
        """キーごとの 1 分あたりの呼び出しの回数（`PLATFORM_API_KEY_CALLS_PER_MINUTE`。#1874）。

        超えたら 429 と `Retry-After`（秒）。MCP のクライアントはこの時間の後に呼び直す。
        """
        configured = getattr(
            self.settings, "app_api_key_calls_per_minute", DEFAULT_API_KEY_CALLS_PER_MINUTE
        )
        limit = int(configured if configured is not None else DEFAULT_API_KEY_CALLS_PER_MINUTE)
        retry_after = api_key_rate_limiter.acquire(record.key_id, limit=limit)
        if retry_after is None:
            return
        raise SecurityApiError(
            429,
            f"この{'クライアント' if oauth_record_user(record.key_id) else ' API キー'}の"
            f"呼び出しが多すぎます（1 分あたり {limit} 回まで）。"
            f"{retry_after} 秒ほど待ってから呼び直してください。",
            code=API_KEY_RATE_LIMITED_CODE,
            retryable=True,
            headers={"Retry-After": str(retry_after)},
        )

    def _principal_for(self, user: UserRecord, session: SessionRecord) -> Principal:
        # 要求ごとに通る経路のため、ロールの数によらず一括で読む（#793）。
        roles = self.get_roles(user.role_ids)
        active_roles = [role for role in roles if not role.archived]
        return self._build_principal(user, session, active_roles)

    # ---- configured system admin ----

    def _create_configured_system_admin_session(self) -> tuple[Principal, str, str]:
        now = _now()
        configured_login_user_id, _ = self._ensure_configured_system_admin_ready()
        csrf_token = secrets.token_urlsafe(32)
        session_id = f"configured-system-admin:{uuid4()}"
        payload = {
            "type": _CONFIGURED_SYSTEM_ADMIN_TOKEN_TYPE,
            "sid": session_id,
            "user_uuid": CONFIGURED_SYSTEM_ADMIN_USER_UUID,
            "login_user_id": configured_login_user_id,
            "csrf_hash": hash_token(csrf_token),
            "exp": int(
                (now + timedelta(hours=self.settings.app_auth_absolute_timeout_hours)).timestamp()
            ),
        }
        token = self._sign_configured_system_admin_payload(payload)
        principal = self._configured_system_admin_principal(
            login_user_id=configured_login_user_id,
            session_id=session_id,
            csrf_token_hash=str(payload["csrf_hash"]),
        )
        return principal, token, csrf_token

    def _authenticate_configured_system_admin_session(self, token: str) -> Principal | None:
        prefix = self.configured_admin_token_prefix + "."
        if not token.startswith(prefix):
            return None
        try:
            payload_segment, signature = token.removeprefix(prefix).split(".", 1)
        except ValueError as exc:
            raise SecurityApiError(401, "ログインしてください。") from exc
        expected_signature = self._configured_system_admin_signature(payload_segment)
        if not hmac.compare_digest(signature, expected_signature):
            raise SecurityApiError(401, "ログインしてください。")
        try:
            payload = json.loads(_b64url_decode(payload_segment).decode("utf-8"))
        except (TypeError, ValueError, UnicodeDecodeError, binascii.Error) as exc:
            raise SecurityApiError(401, "ログインしてください。") from exc
        if payload.get("type") != _CONFIGURED_SYSTEM_ADMIN_TOKEN_TYPE:
            raise SecurityApiError(401, "ログインしてください。")
        login_user_id = str(payload.get("login_user_id") or payload.get("login") or "")
        configured_login_user_id, _ = self._ensure_configured_system_admin_ready()
        if not constant_time_equal(login_user_id, configured_login_user_id):
            raise SecurityApiError(401, "ログインしてください。")
        try:
            expires_at = int(payload.get("exp"))
        except (TypeError, ValueError) as exc:
            raise SecurityApiError(401, "ログインしてください。") from exc
        if expires_at <= int(_now().timestamp()):
            raise SecurityApiError(
                401, "セッションの有効期限が切れました。再度ログインしてください。"
            )
        session_id = str(payload.get("sid") or "")
        csrf_token_hash = str(payload.get("csrf_hash") or "")
        if not session_id.startswith("configured-system-admin:") or not csrf_token_hash:
            raise SecurityApiError(401, "ログインしてください。")
        return self._configured_system_admin_principal(
            login_user_id=login_user_id,
            session_id=session_id,
            csrf_token_hash=csrf_token_hash,
        )

    def _sign_configured_system_admin_payload(self, payload: dict[str, object]) -> str:
        payload_segment = _b64url_encode(
            json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
        )
        signature = self._configured_system_admin_signature(payload_segment)
        return f"{self.configured_admin_token_prefix}.{payload_segment}.{signature}"

    def _configured_system_admin_signature(self, payload_segment: str) -> str:
        return _b64url_encode(
            hmac.new(
                self._configured_system_admin_token_key(),
                payload_segment.encode("ascii"),
                hashlib.sha256,
            ).digest()
        )

    def _configured_system_admin_token_key(self) -> bytes:
        """構成管理者の token の署名鍵。3 製品で同じ鍵にする（製品の名前を含めない。#1565）。

        資格情報は共通 `.env` の `PLATFORM_ADMIN_LOGIN_*` なので、どの製品で発行した token も
        ほかの製品で検証できる。パスワードを変えると、発行済みの token はすべて無効になる。
        """
        configured_login_user_id, configured_password = self._ensure_configured_system_admin_ready()
        return _derive_configured_admin_token_key(
            self.configured_admin_token_prefix,
            configured_login_user_id,
            configured_password,
        )

    def _ensure_configured_system_admin_ready(self) -> tuple[str, str]:
        login_user_id, password = self._configured_system_admin_credentials()
        if login_user_id != FIXED_ADMIN_LOGIN_USER_ID:
            raise SecurityApiError(
                503,
                "構成管理者の認証情報が正しく設定されていません。"
                f"{self.admin_login_env_key} は system_admin に固定してください。",
            )
        self._validate_configured_system_admin_password(password)
        return login_user_id, password

    def _platform_env_file(self) -> Path | None:
        """構成管理者の資格情報を置く共通 `.env`（#211）。

        製品が返す。None なら Settings（環境変数）だけを使う。
        """
        return None

    def _configured_system_admin_credentials(self) -> tuple[str, str]:
        """構成管理者の (login_user_id, password)。

        画面で変更したパスワードを再起動なしで反映するため、共通 `.env` の値を毎回読む。
        `.env` になければ Settings（環境変数）の値を使う。
        """
        env_file = self._platform_env_file()
        values = dotenv_values(env_file) if env_file is not None and env_file.is_file() else {}
        login_user_id = values.get(self.admin_login_env_key)
        password = values.get(self.admin_password_env_key)
        if login_user_id is None:
            login_user_id = self.settings.app_admin_login_user_id
        if password is None:
            password = self.settings.app_admin_login_user_password
        return login_user_id.strip(), password

    def _validate_configured_system_admin_password(self, password: str) -> None:
        if (
            password == "TODO"  # nosec B105
            or "\r" in password
            or "\n" in password
            or not _ADMIN_PASSWORD_PATTERN.match(password)
        ):
            raise SecurityApiError(
                503,
                "構成管理者の認証情報が設定されていません。"
                f"{self.admin_login_env_key} と {self.admin_password_env_key} を設定してください。",
            )

    @staticmethod
    def _validate_configured_system_admin_password_for_change(password: str) -> None:
        if (
            password == "TODO"  # nosec B105
            or "\r" in password
            or "\n" in password
            or not _ADMIN_PASSWORD_PATTERN.match(password)
        ):
            raise SecurityApiError(
                400,
                "新しいパスワードは 12〜30 文字で、大文字・小文字・数字を含め、"
                "admin と二重引用符を含めないでください。",
            )

    def _write_configured_system_admin_password(self, password: str) -> None:
        """構成管理者のパスワードを共通 `.env` へ書き戻す。"""
        env_file = self._platform_env_file()
        if env_file is None:
            raise SecurityApiError(409, "構成管理者のパスワードは .env で変更してください。")
        write_env_values(
            env_file,
            {
                self.admin_login_env_key: FIXED_ADMIN_LOGIN_USER_ID,
                self.admin_password_env_key: password,
            },
            section_comment="# 構成管理者（共通認証）",
        )

    def _configured_system_admin_principal(
        self,
        *,
        login_user_id: str,
        session_id: str,
        csrf_token_hash: str,
    ) -> Principal:
        return self.principal_class(
            user_uuid=CONFIGURED_SYSTEM_ADMIN_USER_UUID,
            login_user_id=login_user_id,
            display_name=_CONFIGURED_SYSTEM_ADMIN_DISPLAY_NAME,
            status="ACTIVE",
            force_password_change=False,
            role_codes=[SYSTEM_ADMIN_ROLE_CODE],
            role_display_names=[SYSTEM_ADMIN_ROLE_DISPLAY_NAME],
            permissions=self.all_permissions(),
            session_id=session_id,
            csrf_token_hash=csrf_token_hash,
            password_change_allowed=True,
        )

    @staticmethod
    def _is_configured_system_admin_principal(principal: Principal) -> bool:
        return (
            principal.user_uuid == CONFIGURED_SYSTEM_ADMIN_USER_UUID
            and principal.session_id.startswith("configured-system-admin:")
        )

    # ---- escalation ----

    def _assert_actor_can_assign_roles(
        self,
        actor: Principal,
        role_ids: list[str],
        *,
        existing_role_ids: Iterable[str] = (),
    ) -> None:
        existing_role_id_set = set(existing_role_ids)
        roles: list[RoleRecord] = []
        for role_id in role_ids:
            role = self.get_role(role_id)
            if role is None or role.archived:
                if role_id in existing_role_id_set:
                    continue
                raise SecurityApiError(404, "指定された有効なロールが見つかりません。")
            roles.append(role)
        assignable = self._assignable_role_ids(actor, roles)
        if any(role.role_id not in assignable for role in roles):
            raise SecurityApiError(403, "このロールを割り当てる権限がありません。")

    def _assert_actor_can_manage_user(self, actor: Principal, user: UserRecord) -> None:
        if actor.is_system_admin:
            return
        roles = [
            role
            for role_id in user.role_ids
            if (role := self.get_role(role_id)) is not None and not role.archived
        ]
        assignable = self._assignable_role_ids(actor, roles)
        if any(role.role_id not in assignable for role in roles):
            raise SecurityApiError(403, "このユーザーを管理する権限がありません。")

    def _actor_can_assign_role(self, actor: Principal, role: RoleRecord) -> bool:
        return role.role_id in self._assignable_role_ids(actor, [role])

    def _assignable_role_ids(self, actor: Principal, roles: Sequence[RoleRecord]) -> set[str]:
        """操作者が割り当ててよいロール。この製品の判定と、他製品の権限の判定の両方を通るもの。"""
        if actor.is_system_admin:
            return {role.role_id for role in roles}
        candidates = [
            role
            for role in roles
            if role.role_code != SYSTEM_ADMIN_ROLE_CODE
            and not role.archived
            and self._role_within_actor(actor, role)
        ]
        if not candidates:
            return set()
        allowed = self._cross_product_allowed_role_ids(actor, [role.role_id for role in candidates])
        return {role.role_id for role in candidates if role.role_id in allowed}

    def _cross_product_permissions_within_actor(
        self, actor: Principal, role_ids: Sequence[str]
    ) -> bool:
        return set(role_ids) <= self._cross_product_allowed_role_ids(actor, role_ids)

    def _cross_product_allowed_role_ids(
        self, actor: Principal, role_ids: Sequence[str]
    ) -> set[str]:
        """他製品の権限テーブルで、ロールの権限コードが操作者の有効ロールの権限に収まるもの。

        他製品の暗黙権限の展開はこの製品では分からないため、生のコードで比べる（厳しい側）。
        """
        tables = [
            table
            for key, table in PRODUCT_ROLE_PERMISSION_TABLES.items()
            if key != self.product_key
        ]
        if not tables:
            return set(role_ids)
        codes = self.store.role_permission_codes([*role_ids, *actor.role_ids], tables=tables)
        allowed: set[str] = set()
        for role_id in role_ids:
            if all(
                codes[table].get(role_id, set())
                <= {
                    code
                    for actor_role_id in actor.role_ids
                    for code in codes[table].get(actor_role_id, set())
                }
                for table in tables
            ):
                allowed.add(role_id)
        return allowed

    # ---- helpers ----

    def _hash_password(self, password: str) -> str:
        return hash_password(
            password,
            time_cost=self.settings.app_auth_argon2_time_cost,
            memory_kib=self.settings.app_auth_argon2_memory_kib,
            parallelism=self.settings.app_auth_argon2_parallelism,
        )

    def _verify_password(self, password: str, password_hash: str) -> tuple[bool, str | None]:
        return verify_password(
            password,
            password_hash,
            time_cost=self.settings.app_auth_argon2_time_cost,
            memory_kib=self.settings.app_auth_argon2_memory_kib,
            parallelism=self.settings.app_auth_argon2_parallelism,
        )

    def _verify_dummy_password(self, password: str) -> None:
        verify_dummy_password(
            password,
            time_cost=self.settings.app_auth_argon2_time_cost,
            memory_kib=self.settings.app_auth_argon2_memory_kib,
            parallelism=self.settings.app_auth_argon2_parallelism,
        )

    def _validate_new_password(self, password: str, login_user_id: str) -> None:
        try:
            validate_password(
                password,
                login_user_id=login_user_id,
                min_length=self.settings.app_auth_password_min_length,
                max_length=self.settings.app_auth_password_max_length,
            )
        except PasswordPolicyError as exc:
            raise SecurityApiError(400, str(exc)) from exc

    def _schema_object_names(self) -> frozenset[str]:
        return self.schema_object_names | frozenset(
            getattr(self.store, "schema_object_names", frozenset())
        )

    def _raise_security_migration_if_needed(self, exc: Exception) -> None:
        object_names = self._schema_object_names()
        message = str(exc).upper()
        if not isinstance(exc, SecurityMigrationRequired) and not (
            "ORA-00942" in message and any(name in message for name in object_names)
        ):
            return
        object_name = (
            exc.object_name
            if isinstance(exc, SecurityMigrationRequired)
            else next((name for name in object_names if name in message), "UNKNOWN")
        )
        raw = exc.__cause__ if isinstance(exc, SecurityMigrationRequired) and exc.__cause__ else exc
        code_match = re.search(r"\bORA-\d{5}\b", str(raw).upper())
        logger.error(
            "security_schema_migration_required",
            extra={
                "database_object": object_name,
                "oracle_error_code": code_match.group(0) if code_match else "ORA-00942",
                "error_code": "SECURITY_SCHEMA_MIGRATION_REQUIRED",
            },
        )
        raise SecurityApiError(
            409,
            "アプリケーション認証/RBAC の schema migration が未適用です。" + self.migration_hint,
            code="SECURITY_SCHEMA_MIGRATION_REQUIRED",
            title="セキュリティ初期化が必要です",
        ) from exc

    @staticmethod
    def _store_error(exc: Exception) -> SecurityApiError:
        if isinstance(exc, SecurityNotFound):
            return SecurityApiError(404, str(exc))
        if isinstance(exc, SecurityConflict):
            field_errors = (
                ({"pointer": exc.pointer, "code": exc.field_code, "message": str(exc)},)
                if exc.pointer
                else ()
            )
            return SecurityApiError(
                409,
                str(exc),
                code=exc.code,
                title=_SECURITY_CONFLICT_TITLES.get(exc.code),
                field_errors=field_errors,
            )
        return SecurityApiError(409, str(exc))
