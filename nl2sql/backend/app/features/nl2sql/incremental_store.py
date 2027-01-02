"""NL2SQL の増分永続化 Repository。

起動時に業務データを hydrate しないことを最優先にし、profile、schema catalog、
operation document を entity 単位で読み書きする。Oracle 実装は DDL を一切実行せず、
versioned migration が適用済みであることだけを確認する。
"""

from __future__ import annotations

import copy
import hashlib
import json
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Iterable, Mapping, Sequence
from contextlib import AbstractContextManager, suppress
from datetime import UTC, datetime, timedelta
from importlib import import_module
from typing import Any, Literal, NamedTuple, Protocol, cast

from pr_backend_core.api import (
    InvalidCursorError,
    ListSort,
    decode_cursor,
    encode_cursor,
    offset_fetch_binds,
    offset_fetch_clause,
    sort_order_by_sql,
    sort_rows,
    text_sort_sql,
)
from pr_backend_core.name_order import natural_name_key
from pr_backend_core.oracle_name_order import (
    names_keyset_after_sql,
    natural_name_order_sql,
)
from pr_backend_core.text_match import contains_match, match_contains_sql, match_key

from .incremental_observability import record_cache, record_repository
from .japanese_collation import japanese_collation_key
from .models import (
    DbAdminObjectPage,
    Nl2SqlProfile,
    ProfileSummary,
    ProfileSummaryPage,
    SchemaCatalog,
    SchemaCatalogHead,
    SchemaColumn,
    SchemaConstraintDetail,
    SchemaObjectDetail,
    SchemaObjectPage,
    SchemaObjectSummary,
    SchemaRefreshJob,
    SchemaRefreshJobStatus,
    SchemaRefreshMode,
    SchemaRefreshTargetObject,
    SchemaTable,
    SchemaViewDependency,
)
from .object_identity import catalog_match_key, normalize_object_part, object_name_tokens
from .object_visibility import (
    filter_user_visible_catalog,
    is_user_visible_schema_object,
    physical_catalog_table,
    user_visible_object_sql_filters,
    user_visible_object_sql_predicate,
)
from .oracle_lob import configure_clob_fetch_as_text, execute_with_clob
from .trace_bodies import confirm_saved_body, register_state_document, release_deleted_bodies

PROFILE_NAMESPACE = "profiles"
SCHEMA_NAMESPACE = "schema"
MANAGEMENT_SAMPLE_COLLECTION = "management_table_samples"
# DB 構造の保存で、1 つの対象だけを前の内容に戻したときの知らせ（owner と名前・例外。#7794）。
type SchemaObjectFailure = Callable[[tuple[str, str], Exception], None]
STATE_NAMESPACE = "state"
# 業務プロファイルの Oracle の資産（DBMS_CLOUD_AI のプロファイル）を書く実行の印（#7610・#7611）。
# 動いている process が期限を延ばすので、落ちたら期限の後に次が動く。
PROFILE_ASSETS_LOCK_COLLECTION = "profile_assets_lock"
PROFILE_ASSETS_LEASE_SECONDS = 60.0
ProfileAssetsOperation = Literal["sync", "delete"]
REQUIRED_MIGRATION_VERSIONS = (3, 5, 6)
# schema snapshot（NL2SQL_SCHEMA_OBJECTS）から業務の object だけを読む条件（#1710）。
_VISIBLE_SNAPSHOT_OBJECT_SQL = user_visible_object_sql_predicate(
    object_column="OBJECT_NAME", owner_column="OWNER_NAME"
)


class IncrementalStoreError(RuntimeError):
    """増分 store の公開可能な基底例外。"""


class IncrementalStoreNotMigrated(IncrementalStoreError):
    """必要な versioned migration が未適用。"""


class SchemaRefreshActiveJobConflict(IncrementalStoreError):
    """指定対象の再取得は、既存jobへ合流せず完了を待つ。"""

    code = "schema_refresh_active_job"


class SchemaRefreshExecutionLost(IncrementalStoreError):
    """DB 構造更新の実行権限が失効している。"""


class IncrementalVersionConflict(IncrementalStoreError):
    """ETag が現在値と一致しない。"""

    def __init__(self, current_etag: str = "") -> None:
        super().__init__("保存対象が別のリクエストで更新されています。")
        self.current_etag = current_etag


class ProfileAssetsBusy(IncrementalStoreError):
    """同じ業務プロファイルの Oracle の資産を、別の実行が書いている（#7610・#7611）。"""

    def __init__(self, operation: ProfileAssetsOperation) -> None:
        deleting = operation == "delete"
        super().__init__(
            "この業務プロファイルは削除中です。一覧で削除の結果を確かめてください。"
            if deleting
            else "この業務プロファイルは Oracle へ反映中です。完了後にもう一度実行してください。"
        )
        self.operation = operation
        self.code = "PROFILE_DELETING" if deleting else "PROFILE_SYNC_RUNNING"


def assert_profile_not_deleting(lock: Mapping[str, Any] | None) -> None:
    """削除中の業務プロファイルへの保存を断る（反映中の保存はできる）。"""
    if _live_profile_assets_operation(lock) == "delete":
        raise ProfileAssetsBusy("delete")


def claimed_profile_assets_lock(
    lock: Mapping[str, Any] | None, *, owner: str, operation: ProfileAssetsOperation
) -> dict[str, Any]:
    """空いていれば、反映か削除の実行の印を返す。行 lock の中で呼ぶ。"""
    running = _live_profile_assets_operation(lock)
    if running is not None:
        raise ProfileAssetsBusy(running)
    return {"owner": owner, "operation": operation, "expires_at": profile_assets_lock_expiry()}


def profile_assets_lock_expiry() -> str:
    return (datetime.now(UTC) + timedelta(seconds=PROFILE_ASSETS_LEASE_SECONDS)).isoformat()


def _live_profile_assets_operation(
    lock: Mapping[str, Any] | None,
) -> ProfileAssetsOperation | None:
    expires_at = str((lock or {}).get("expires_at") or "")
    if lock is None or not expires_at or datetime.fromisoformat(expires_at) <= datetime.now(UTC):
        return None
    return "delete" if lock.get("operation") == "delete" else "sync"


def management_sample_id(owner: str, object_name: str) -> str:
    return hashlib.sha256(_canonical_json([owner, object_name]).encode()).hexdigest()


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _canonical_json(value: Any) -> str:
    return json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )


# 共通の取得（#6355）の結果のうち、専用の列を持たない項目（annotation・ビューの定義・値の採取の
# 結果・列のドメイン）は DETAIL_JSON にまとめて保存する。
_SCHEMA_OBJECT_DETAIL_FIELDS = ("annotations", "view_definition", "profiled_at")
_SCHEMA_COLUMN_DETAIL_FIELDS = ("annotations", "profile", "domain_name")


def _schema_object_detail_json(table: SchemaTable) -> str:
    return _canonical_json(table.model_dump(mode="json", include=set(_SCHEMA_OBJECT_DETAIL_FIELDS)))


def _schema_column_detail_json(column: SchemaColumn) -> str:
    return _canonical_json(
        column.model_dump(mode="json", include=set(_SCHEMA_COLUMN_DETAIL_FIELDS))
    )


def _schema_detail_fields(raw: Any) -> dict[str, Any]:
    """DETAIL_JSON を SchemaTable / SchemaColumn の引数にする（無い行・壊れた値は既定のまま）。"""
    if not raw:
        return {}
    try:
        value = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    if not isinstance(value, dict):
        return {}
    return {
        key: item
        for key, item in value.items()
        if key in _SCHEMA_OBJECT_DETAIL_FIELDS or key in _SCHEMA_COLUMN_DETAIL_FIELDS
    }


def _merge_refresh_targets(
    left: Sequence[SchemaRefreshTargetObject],
    right: Sequence[SchemaRefreshTargetObject],
) -> list[SchemaRefreshTargetObject]:
    merged: dict[tuple[str, str], SchemaRefreshTargetObject] = {}
    for target in [*left, *right]:
        # target は辞書ビュー上の名前。大文字化すると同名表が潰れる（#563）。
        key = (target.owner, target.object_name)
        current = merged.get(key)
        if current is None:
            merged[key] = target.model_copy(update={"owner": key[0], "object_name": key[1]})
            continue
        expected_state = current.expected_state
        if target.expected_state != "unknown":
            expected_state = target.expected_state
        object_type = current.object_type
        if target.object_type != "unknown":
            object_type = target.object_type
        merged[key] = current.model_copy(
            update={"object_type": object_type, "expected_state": expected_state}
        )
    return list(merged.values())


def _coalesce_pending_refresh_job(
    active: SchemaRefreshJob,
    candidate: SchemaRefreshJob,
) -> SchemaRefreshJob:
    if active.status != SchemaRefreshJobStatus.PENDING:
        return active
    if active.mode == SchemaRefreshMode.FULL:
        return active
    if candidate.mode == SchemaRefreshMode.FULL:
        return active.model_copy(
            update={
                "mode": SchemaRefreshMode.FULL,
                "source": candidate.source,
                "target_objects": [],
                "requires_full_refresh": False,
            }
        )
    return active.model_copy(
        update={
            "target_objects": _merge_refresh_targets(
                active.target_objects,
                candidate.target_objects,
            ),
            "source": active.source if active.source == candidate.source else "coalesced",
        }
    )


def _memory_document_payload(value: Mapping[str, Any]) -> dict[str, Any]:
    """Memory store の索引用 metadata を Oracle と同じ公開 payload から除外する。"""

    return {
        key: copy.deepcopy(item)
        for key, item in value.items()
        if key not in {"_entity_id", "_profile_id", "_status", "_updated_at"}
    }


_HISTORY_QUERY_FIELDS = ("question", "generated_sql", "feedback_comment")

# 業務プロファイルのオントロジーの成果物（`NL2SQL_ONTOLOGY_ARTIFACTS`）は `PROFILE_ID` の列を
# 持たない。所有者は payload の `profile_id` か、`session_id` の `profile-ontology:<profile_id>`
# （`ontology_definition_service.profile_ontology_session_id`）で表す。存在しない業務プロファイルの
# 成果物（今回の分と、前に削除した業務プロファイルの残り）を消す。所有者の無い成果物（ontology の
# revision の成果物など）には触らない（#1743）。
_PROFILE_ONTOLOGY_SESSION_PREFIX = "profile-ontology:"
_DELETE_ORPHAN_PROFILE_ONTOLOGY_ARTIFACTS_SQL = (
    "DELETE FROM NL2SQL_ONTOLOGY_ARTIFACTS a WHERE "
    "(JSON_VALUE(a.PAYLOAD_JSON, '$.profile_id' RETURNING VARCHAR2(128)) IS NOT NULL "
    "AND NOT EXISTS (SELECT 1 FROM NL2SQL_PROFILES p WHERE p.PROFILE_ID = "
    "JSON_VALUE(a.PAYLOAD_JSON, '$.profile_id' RETURNING VARCHAR2(128)))) "
    "OR (a.SESSION_ID LIKE :session_prefix || '%' "
    "AND NOT EXISTS (SELECT 1 FROM NL2SQL_PROFILES p WHERE p.PROFILE_ID = "
    "SUBSTR(a.SESSION_ID, LENGTH(:session_prefix) + 1)))"
)
# 存在しない業務プロファイルの、終わったオントロジーのジョブの記録（#1758）。実行中のものは削除の
# 後に取り消す（`ontology_build_service.cancel_profile_jobs`）ため、worker が読む行は消さない。
# 全体のジョブ（`PROFILE_ID` が `-`。公開など）には触らない。
_DELETE_ORPHAN_FINISHED_ONTOLOGY_JOBS_SQL = (
    "DELETE FROM NL2SQL_ONTOLOGY_JOBS j WHERE j.PROFILE_ID <> '-' "
    "AND j.STATUS IN ('succeeded', 'succeeded_with_warnings', 'failed', 'cancelled') "
    "AND NOT EXISTS (SELECT 1 FROM NL2SQL_PROFILES p WHERE p.PROFILE_ID = j.PROFILE_ID)"
)


def purge_orphan_profile_ontology_records(cursor: Any) -> tuple[int, int]:
    """存在しない業務プロファイルの、オントロジーの成果物と終わったジョブの記録を消す（#1758）。

    commit は呼び出し側が行う（業務プロファイルの削除と同じ transaction・system schema の
    初期化）。NL2SQL の 2 つの表だけを対象にし、他の製品の表には触らない。消した件数
    （成果物、ジョブの記録）を返す。
    """

    cursor.execute(
        _DELETE_ORPHAN_PROFILE_ONTOLOGY_ARTIFACTS_SQL,
        {"session_prefix": _PROFILE_ONTOLOGY_SESSION_PREFIX},
    )
    artifacts = _rowcount(cursor)
    cursor.execute(_DELETE_ORPHAN_FINISHED_ONTOLOGY_JOBS_SQL)
    return artifacts, _rowcount(cursor)


def _rowcount(cursor: Any) -> int:
    value = getattr(cursor, "rowcount", 0)
    return value if isinstance(value, int) and value > 0 else 0


def _state_document_filter_value(value: object) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value or "")


def state_document_payload_matches(
    payload: Mapping[str, Any],
    *,
    payload_filters: Mapping[str, str] | None = None,
    payload_any_filters: Mapping[str, str] | None = None,
    payload_exclude_filters: Mapping[str, str] | None = None,
    payload_present_filters: Mapping[str, bool] | None = None,
) -> bool:
    """payload の条件（memory の実装。SQL の `_payload_*_predicates` と同じ意味。#1954）。

    - `payload_filters`: すべての key が値に等しい（AND）。
    - `payload_any_filters`: いずれかの key が値に等しい（OR。実行した人など）。
      空でない mapping の値がすべて空なら、どれにも一致しない。
    - `payload_exclude_filters`: どの key も値に等しくない（値が無い文書は一致する）。
    - `payload_present_filters`: key の値が空でない（True）・空か無い（False）。#1955
    空の値の key は条件にしない。
    """
    for key, expected in (payload_filters or {}).items():
        if expected and _state_document_filter_value(payload.get(key)) != expected:
            return False
    if payload_any_filters:
        candidates = [(key, value) for key, value in payload_any_filters.items() if value]
        if not any(
            _state_document_filter_value(payload.get(key)) == value for key, value in candidates
        ):
            return False
    for key, excluded in (payload_exclude_filters or {}).items():
        if excluded and _state_document_filter_value(payload.get(key)) == excluded:
            return False
    for key, present in (payload_present_filters or {}).items():
        if bool(_state_document_filter_value(payload.get(key))) != present:
            return False
    return True


def _state_document_created_since_matches(
    collection: str, payload: Mapping[str, Any], created_since: str
) -> bool:
    """実行日時（`created_at`）が `created_since` 以後か（memory の実装。#1955）。

    比べるのは UTC の ISO 8601 の文字列（保存の値と同じ形。Oracle の `_state_document_where`）。
    """
    if not created_since:
        return True
    value = str(_state_document_sort_value(collection, payload, "created_at") or "")
    return value >= created_since


def _normalize_profile_id_filter(profile_ids: Iterable[str] | None) -> set[str] | None:
    if profile_ids is None:
        return None
    return {str(item or "").strip() for item in profile_ids if str(item or "").strip()}


# 実行履歴の一覧で選べる並べ替えのキー（#1764。既定は実行日時の新しい順）。
HISTORY_SORT_KEYS = ("created_at", "question")
HISTORY_SORT_DIRECTIONS = ("asc", "desc")
# 質問の並べ替えで比べる先頭の文字数（#1777）。JAPANESE_M の NLSSORT の値は
# 1 文字あたり約 8 バイトで、MAX_STRING_SIZE=STANDARD の上限（2000 バイト）にも
# 収まる長さにする（ADB は EXTENDED で 32767 バイト）。
HISTORY_QUESTION_SORT_PREFIX_CHARS = 200
# 質問の並べ替えの Oracle の言語ソート（日本語の辞書順。#1777）。memory の store は
# japanese_collation_key で同じ順を近似する。
HISTORY_QUESTION_NLS_SORT = "JAPANESE_M"


def normalize_state_document_sort(
    collection: str, sort_key: str, direction: str
) -> tuple[str, str]:
    """並べ替えのキーと向きを検証して返す。実行履歴の他の collection は更新日時の新しい順だけ。"""
    key = sort_key or "created_at"
    order = direction or "desc"
    if order not in HISTORY_SORT_DIRECTIONS:
        raise ValueError("direction が不正です。")
    if collection != "history":
        if key != "created_at" or order != "desc":
            raise ValueError("この一覧は並べ替えを指定できません。")
        return key, order
    if key not in HISTORY_SORT_KEYS:
        raise ValueError("sort が不正です。")
    return key, order


def _state_document_sort_value(
    collection: str, value: Mapping[str, Any], sort_key: str = "created_at"
) -> str:
    if collection == "history":
        if sort_key == "question":
            # Oracle の実装と同じく、先頭の HISTORY_QUESTION_SORT_PREFIX_CHARS 文字で比べる。
            return str(value.get("question") or "")[:HISTORY_QUESTION_SORT_PREFIX_CHARS] or " "
        return str(value.get("created_at") or value.get("_updated_at") or "")
    return str(value.get("_updated_at") or "")


def state_document_order_key(
    collection: str, sort_value: str, entity_id: str, sort_key: str = "created_at"
) -> tuple[Any, str]:
    """memory の store の並べ替えと keyset の比較のキー（Oracle の ORDER BY と同じ順）。

    ``sort_value`` は ``_state_document_sort_value`` の値（カーソルにもこの値を入れる）。
    実行履歴の質問は日本語の辞書順（JAPANESE_M の近似）で比べ、同じ値は ``entity_id`` で順を決める。
    """
    if collection == "history" and sort_key == "question":
        return japanese_collation_key(sort_value), entity_id
    return sort_value, entity_id


def _state_document_text_sql(key: str, length: int = 128) -> str:
    return (
        f"JSON_VALUE(PAYLOAD_JSON, '$.{key}' RETURNING VARCHAR2({length} CHAR) "
        "TRUNCATE NULL ON ERROR)"
    )


# フィードバックの一覧の、列見出しでの並べ替え（#7461。`GET /feedback`）。日時は画面に出す値
# （評価した日時。無ければ実行日時）。質問は実行履歴と同じ日本語の辞書順。
HISTORY_LIST_SORT_SQL: dict[str, str] = {
    "question": text_sort_sql(
        _state_document_text_sql("question", HISTORY_QUESTION_SORT_PREFIX_CHARS)
    ),
    "rating": _state_document_text_sql("feedback_rating"),
    "rated_at": (
        f"COALESCE({_state_document_text_sql('feedback_updated_at')}, "
        f"{_state_document_text_sql('created_at')})"
    ),
}


def _history_question_list_sort_value(value: Mapping[str, Any]) -> Any:
    question = str(value.get("question") or "")[:HISTORY_QUESTION_SORT_PREFIX_CHARS]
    return japanese_collation_key(question) if question else None


# 同じ並べ替えの memory の store の値。
HISTORY_LIST_SORT_VALUES: dict[str, Callable[[Mapping[str, Any]], Any]] = {
    "question": _history_question_list_sort_value,
    "rating": lambda value: value.get("feedback_rating"),
    "rated_at": lambda value: value.get("feedback_updated_at") or value.get("created_at"),
}


def _state_document_matches_query(
    collection: str,
    value: Mapping[str, Any],
    query_key: str,
) -> bool:
    if not query_key:
        return True
    if collection == "history":
        return contains_match(query_key, *(value.get(field) for field in _HISTORY_QUERY_FIELDS))
    return query_key in match_key(_canonical_json(value))


def _state_document_status_value(
    collection: str,
    payload: Mapping[str, Any],
    fallback: str,
) -> str:
    if collection == "history":
        return str(payload.get("feedback_rating") or "unrated")
    return fallback


def _state_document_claimable(payload: Mapping[str, Any], now: datetime) -> bool:
    status = str(payload.get("status") or "")
    if status == "pending":
        return True
    if status != "running":
        return False
    raw_expires_at = str(payload.get("lease_expires_at") or "")
    if not raw_expires_at:
        return True
    try:
        expires_at = datetime.fromisoformat(raw_expires_at.replace("Z", "+00:00"))
    except ValueError:
        return True
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=UTC)
    return expires_at <= now


def _state_document_matches_fence(
    payload: Mapping[str, Any],
    expected: Mapping[str, Any],
    *,
    require_live_lease: bool,
) -> bool:
    if any(payload.get(key) != value for key, value in expected.items()):
        return False
    if not require_live_lease:
        return True
    if payload.get("status") != "running" or _state_document_claimable(payload, datetime.now(UTC)):
        return False
    deadline = payload.get("deadline_at")
    if deadline:
        try:
            expires = datetime.fromisoformat(str(deadline))
            if expires.tzinfo is None:
                expires = expires.replace(tzinfo=UTC)
            return expires > datetime.now(UTC)
        except ValueError:
            return False
    return True


def _assert_schema_refresh_owner(
    current: SchemaRefreshJob | None, expected: SchemaRefreshJob
) -> None:
    if current is None or not _state_document_matches_fence(
        current.model_dump(mode="json"),
        {"status": "running", "worker_id": expected.worker_id, "attempt": expected.attempt},
        require_live_lease=True,
    ):
        raise SchemaRefreshExecutionLost(expected.job_id)


def _lock_schema_refresh_owner(cursor: Any, expected: SchemaRefreshJob) -> None:
    cursor.execute(
        "SELECT PAYLOAD_JSON FROM NL2SQL_SCHEMA_REFRESH_JOBS WHERE JOB_ID = :job_id FOR UPDATE",
        {"job_id": expected.job_id},
    )
    row = cursor.fetchone()
    current = SchemaRefreshJob.model_validate_json(_read_lob(row[0])) if row else None
    _assert_schema_refresh_owner(current, expected)


def _write_state_document(
    cursor: Any,
    collection: str,
    entity_id: str,
    payload: Mapping[str, Any],
    profile_id: str,
    status: str,
) -> None:
    payload_json = _canonical_json(dict(payload))
    execute_with_clob(
        cursor,
        "MERGE INTO NL2SQL_STATE_DOCUMENTS t USING (SELECT :collection COLLECTION, "
        ":entity_id ENTITY_ID FROM DUAL) s ON (t.COLLECTION = s.COLLECTION AND "
        "t.ENTITY_ID = s.ENTITY_ID) WHEN MATCHED THEN UPDATE SET "
        "t.PROFILE_ID = :profile_id, t.STATUS = :status, t.VERSION_NO = "
        "t.VERSION_NO + 1, t.ETAG = :etag, t.PAYLOAD_JSON = :payload, "
        "t.UPDATED_AT = SYSTIMESTAMP WHEN NOT MATCHED THEN INSERT "
        "(COLLECTION, ENTITY_ID, PROFILE_ID, STATUS, VERSION_NO, ETAG, PAYLOAD_JSON) "
        "VALUES (:collection, :entity_id, :profile_id, :status, 1, :etag, :payload)",
        {
            "collection": collection,
            "entity_id": entity_id,
            "profile_id": profile_id,
            "status": status,
            "etag": hashlib.sha256(payload_json.encode()).hexdigest(),
            "payload": payload_json,
        },
    )

    register_state_document(cursor, collection, entity_id, payload)


def _claimed_state_document(
    payload: Mapping[str, Any],
    *,
    worker_id: str,
    lease_seconds: float,
    now: datetime,
) -> dict[str, Any]:
    started_at = str(payload.get("started_at") or now.isoformat())
    try:
        attempt = int(payload.get("attempt") or 0)
    except (TypeError, ValueError):
        attempt = 0
    lease_expires_at = datetime.fromtimestamp(
        now.timestamp() + max(30.0, lease_seconds), UTC
    ).isoformat()
    return {
        **copy.deepcopy(dict(payload)),
        "status": "running",
        "started_at": started_at,
        "worker_id": worker_id,
        "heartbeat_at": now.isoformat(),
        "lease_expires_at": lease_expires_at,
        "attempt": attempt + 1,
    }


def _state_document_sort_sql(collection: str, sort_key: str = "created_at") -> str:
    updated_at_expr = "TO_CHAR(UPDATED_AT, 'SYYYY-MM-DD\"T\"HH24:MI:SS.FF6TZH:TZM')"
    if collection != "history":
        return updated_at_expr
    if sort_key == "question":
        # 質問の文で並べる（#1764）。長い質問は先頭の
        # HISTORY_QUESTION_SORT_PREFIX_CHARS 文字で比べ、同じ先頭のものは ENTITY_ID で順を決める。
        return (
            "COALESCE(JSON_VALUE(PAYLOAD_JSON, '$.question' "
            f"RETURNING VARCHAR2({HISTORY_QUESTION_SORT_PREFIX_CHARS} CHAR) "
            "TRUNCATE NULL ON ERROR), ' ')"
        )
    return (
        "COALESCE(JSON_VALUE(PAYLOAD_JSON, '$.created_at' "
        "RETURNING VARCHAR2(128) NULL ON ERROR), "
        f"{updated_at_expr})"
    )


def _read_lob(value: Any) -> str:
    read = getattr(value, "read", None)
    raw = read() if callable(read) else value
    if isinstance(raw, (Mapping, list, tuple)):
        # Oracle AI Database may return JSON columns as native Python values instead
        # of LOB locators depending on the column/driver configuration.
        return _canonical_json(raw)
    if isinstance(raw, bytes):
        return raw.decode("utf-8")
    return str(raw or "")


def _payload_filter_predicates(
    payload_filters: Mapping[str, str] | None, binds: dict[str, Any]
) -> list[str]:
    """JSON の payload の値で絞る条件（key は英数字と `_` だけ。値は bind）。

    空の値は条件にしない。
    """
    predicates: list[str] = []
    for index, (key, value) in enumerate((payload_filters or {}).items()):
        if not value:
            continue
        if not key.replace("_", "").isalnum():
            raise ValueError("payload filter key が不正です。")
        bind_name = f"payload_filter_{index}"
        predicates.append(
            "JSON_VALUE(PAYLOAD_JSON, "
            f"'$.{key}' RETURNING VARCHAR2(4000) NULL ON ERROR) = :{bind_name}"
        )
        binds[bind_name] = value
    return predicates


def _payload_value_expr(key: str) -> str:
    if not key.replace("_", "").isalnum():
        raise ValueError("payload filter key が不正です。")
    return f"JSON_VALUE(PAYLOAD_JSON, '$.{key}' RETURNING VARCHAR2(4000) NULL ON ERROR)"


def _payload_any_filter_predicates(
    payload_any_filters: Mapping[str, str] | None, binds: dict[str, Any]
) -> list[str]:
    """いずれかの key が値に等しい条件（OR。#1954）。

    空でない mapping の値がすべて空なら、どれにも一致させない（`1 = 0`）。
    """
    if not payload_any_filters:
        return []
    alternatives: list[str] = []
    for index, (key, value) in enumerate(payload_any_filters.items()):
        if not value:
            continue
        bind_name = f"payload_any_{index}"
        alternatives.append(f"{_payload_value_expr(key)} = :{bind_name}")
        binds[bind_name] = value
    if not alternatives:
        return ["1 = 0"]
    return ["(" + " OR ".join(alternatives) + ")"]


def _payload_exclude_filter_predicates(
    payload_exclude_filters: Mapping[str, str] | None, binds: dict[str, Any]
) -> list[str]:
    """どの key も値に等しくない条件（値の無い文書は一致する。#1954）。"""
    predicates: list[str] = []
    for index, (key, value) in enumerate((payload_exclude_filters or {}).items()):
        if not value:
            continue
        bind_name = f"payload_exclude_{index}"
        expr = _payload_value_expr(key)
        predicates.append(f"({expr} IS NULL OR {expr} <> :{bind_name})")
        binds[bind_name] = value
    return predicates


def _payload_present_filter_predicates(
    payload_present_filters: Mapping[str, bool] | None,
) -> list[str]:
    """key の値が空でない（True）・空か無い（False）の条件（#1955。Oracle の空文字は NULL）。"""
    return [
        f"{_payload_value_expr(key)} IS {'NOT ' if present else ''}NULL"
        for key, present in (payload_present_filters or {}).items()
    ]


def _execute_committing(connection: Any, execute: Callable[[], None]) -> None:
    """最後の文の実行に commit を載せる（commit だけの往復を無くす。#904）。

    python-oracledb は `autocommit` を有効にした接続の execute に commit を同じ往復で載せ、
    それまでの文を含むトランザクション全体を確定する。実行の後は元の値に戻し、pool に返す接続の
    設定を変えない。
    `autocommit` を持たない接続（テストの fake 等）は、今までどおり実行の後に `commit()` を呼ぶ。
    """
    previous = getattr(connection, "autocommit", None)
    if not isinstance(previous, bool):
        execute()
        connection.commit()
        return
    connection.autocommit = True
    try:
        execute()
    finally:
        connection.autocommit = previous


def _etag(payload: Mapping[str, Any], version: int) -> str:
    data = dict(payload)
    data.pop("etag", None)
    data["version"] = version
    return hashlib.sha256(_canonical_json(data).encode("utf-8")).hexdigest()


def object_page_etag(page: SchemaObjectPage | DbAdminObjectPage) -> str:
    """オブジェクトの一覧の ETag。返す中身から作る（#7803）。

    カタログの版だけでは、業務プロファイルの対象や利用者の権限が変わっても同じ値になる。
    """
    return f'"{_etag(page.model_dump(mode="json"), page.catalog_version)}"'


def encode_keyset_cursor(*parts: str) -> str:
    """keyset（並び順のキーの組）のカーソル。共通の codec（`encode_cursor`。#1266）で作る。"""
    return encode_cursor({"after": list(parts)})


def decode_keyset_cursor(cursor: str | None, expected_parts: int) -> tuple[str, ...] | None:
    """`encode_keyset_cursor` の逆。None / 空は None（最初のページ）。

    形が違う（JSON として読めない・キーの数が違う）ときは `InvalidCursorError`（ValueError の派生。
    router は 422 にする）。
    """
    payload = decode_cursor(cursor, required=("after",))
    if payload is None:
        return None
    parts = payload["after"]
    if not isinstance(parts, list) or len(parts) != expected_parts:
        raise InvalidCursorError("cursor が不正です。")
    return tuple(str(value) for value in parts)


def _schema_sort_key(
    owner: str, object_name: str
) -> tuple[tuple[Any, ...], str, tuple[Any, ...], str]:
    """Memory schema search の並び順と cursor 比較のキー。

    owner → オブジェクト名の順に、どちらも数を数値として比べる自然順で並べる（#2765）。
    大文字小文字だけが異なる名前（`MIXED_CASE` と `Mixed_Case`）もカタログ上の名前で一意に並べ、
    keyset cursor で読み飛ばし・重複を起こさない（#563）。
    """

    return natural_name_key(owner)[0], owner, natural_name_key(object_name)[0], object_name


def _row_count_rank(row_count: int | None, direction: str) -> int:
    """行数の並べ替えの値。未取得の行は、どちらの向きでも末尾に置く（#7461・#7816）。"""
    if row_count is not None:
        return row_count
    return -1 if direction == "desc" else 10**18


def _schema_object_order_sql(sort_key: str, direction: str) -> tuple[str, str]:
    """オブジェクトの一覧の `ORDER BY` と、cursor より後ろの行の条件（#7816）。

    `name` は owner → オブジェクト名。`owner` と `row_count` が同じ行は、向きに関わらず名前の昇順。
    行数が未取得の行は、どちらの向きでも末尾。
    """
    descending = direction == "desc"
    reversed_columns = {"owner": 1, "name": 2}.get(sort_key, 0) if descending else 0
    order: list[str] = []
    keyset: list[tuple[str, str]] = []
    for index, (column, bind) in enumerate(
        (("o.OWNER_NAME", ":after_owner"), ("o.OBJECT_NAME", ":after_name"))
    ):
        reverse = index < reversed_columns
        suffix = " DESC" if reverse else ""
        order.append(f"{natural_name_order_sql(column)}{suffix}, {column}{suffix}")
        # 左右を入れ替えると、cursor より前の名前が「後ろ」になる。
        keyset.append((bind, column) if reverse else (column, bind))
    after = names_keyset_after_sql(keyset)
    if sort_key == "row_count":
        count = f"NVL(o.ROW_COUNT, {_row_count_rank(None, direction)})"
        comparison = "<" if descending else ">"
        order.insert(0, f"{count} DESC" if descending else count)
        after = f"({count} {comparison} :after_count OR ({count} = :after_count AND {after}))"
    return ", ".join(order), after


def _decode_schema_object_cursor(
    cursor: str | None, sort_key: str
) -> tuple[int | None, str, str] | None:
    """(行数, owner, オブジェクト名)。行数は `row_count` の並びのときだけ cursor に入る。"""
    parts = decode_keyset_cursor(cursor, 3 if sort_key == "row_count" else 2)
    if parts is None:
        return None
    try:
        return int(parts[0]) if sort_key == "row_count" else None, parts[-2], parts[-1]
    except ValueError as exc:
        raise InvalidCursorError("cursor が不正です。") from exc


def _encode_schema_object_cursor(
    sort_key: str, direction: str, row_count: int | None, owner: str, object_name: str
) -> str:
    if sort_key != "row_count":
        return encode_keyset_cursor(owner, object_name)
    return encode_keyset_cursor(str(_row_count_rank(row_count, direction)), owner, object_name)


def _allowed_schema_object_pairs(allowed_names: Iterable[str]) -> list[tuple[str, str]]:
    """Profile の対象名（`OBJECT` / `OWNER.OBJECT`、各部は引用可）を辞書上の名前の組にする。

    owner を省略した旧形式は owner を空文字にする。引用符の壊れた名前は一致させない。
    """

    pairs: set[tuple[str, str]] = set()
    for value in allowed_names:
        try:
            parts = [normalize_object_part(part) for part in object_name_tokens(value)]
        except ValueError:
            continue
        if len(parts) == 1:
            pairs.add(("", parts[0]))
        elif len(parts) == 2:
            pairs.add((parts[0], parts[1]))
    return sorted(pairs)


PROFILE_SORT_KEYS = ("name", "tables", "views")
PROFILE_SORT_DIRECTIONS = ("asc", "desc")
# 件数 sort でも cursor を文字列 tuple のまま扱えるようゼロ埋めする(辞書順=数値順)。
_PROFILE_COUNT_SORT_WIDTH = 12


def normalize_profile_sort(sort: str | None, direction: str | None) -> tuple[str, str]:
    """一覧 sort 指定を検証して (key, direction) に正規化する。"""

    sort_key = (sort or "name").strip().lower()
    if sort_key not in PROFILE_SORT_KEYS:
        raise ValueError("sort は name / tables / views のいずれかで指定してください。")
    sort_direction = (direction or "asc").strip().lower()
    if sort_direction not in PROFILE_SORT_DIRECTIONS:
        raise ValueError("direction は asc / desc のいずれかで指定してください。")
    return sort_key, sort_direction


def _profile_count_sort_key(count: int) -> str:
    return f"{max(0, int(count)):0{_PROFILE_COUNT_SORT_WIDTH}d}"


def _profile_summary_sort_key(summary: ProfileSummary, sort_key: str) -> str:
    if sort_key == "tables":
        return _profile_count_sort_key(summary.allowed_table_count)
    if sort_key == "views":
        return _profile_count_sort_key(summary.allowed_view_count)
    # 名前は cursor に元の名前を入れ、比べるときに自然順のキーにする（#2765）。
    return summary.name


def profile_sort_key(profile: Nl2SqlProfile, sort_key: str) -> str:
    """cursor と in-memory sort が共有する並び替えキー。"""

    if sort_key == "tables":
        return _profile_count_sort_key(len(profile.allowed_tables))
    if sort_key == "views":
        return _profile_count_sort_key(len(profile.allowed_views))
    return profile.name


def _comparable_profile_sort_key(value: str, sort_key: str) -> tuple[Any, ...]:
    """名前は数を数値として比べる自然順（画面・Oracle と同じ考え方。#2765）。

    件数はゼロ埋めの文字列のまま比べる。
    """
    return natural_name_key(value)[0] if sort_key == "name" else (value,)


def paginate_sorted_profiles(
    profiles: list[Nl2SqlProfile],
    *,
    after: tuple[str, ...] | None,
    limit: int,
    sort_key: str,
    direction: str,
) -> tuple[list[Nl2SqlProfile], str | None]:
    """sort 指定に沿って keyset ページングする(memory / legacy 経路の共通処理)。"""

    descending = direction == "desc"

    def order_key(item: Nl2SqlProfile) -> tuple[tuple[Any, ...], str]:
        return _comparable_profile_sort_key(profile_sort_key(item, sort_key), sort_key), item.id

    profiles.sort(key=order_key, reverse=descending)
    if after:
        after_key = (_comparable_profile_sort_key(after[0], sort_key), after[1])
        profiles = [
            item
            for item in profiles
            if (order_key(item) < after_key if descending else order_key(item) > after_key)
        ]
    selected = profiles[: limit + 1]
    has_more = len(selected) > limit
    selected = selected[:limit]
    next_cursor = None
    if has_more and selected:
        last = selected[-1]
        next_cursor = encode_keyset_cursor(profile_sort_key(last, sort_key), last.id)
    return selected, next_cursor


def _any_column_matches(*expressions: str) -> str:
    """bind `query`（`match_key` を通した語）を、どれかの `VARCHAR2` の式が含む条件。"""
    return "(" + " OR ".join(match_contains_sql(item, "query") for item in expressions) + ")"


def _profile_matches_query(profile: Nl2SqlProfile, query_key: str) -> bool:
    if not query_key:
        return True
    return any(
        query_key in match_key(value)
        for value in (profile.name, profile.category, profile.description)
    )


def _profile_payload(profile: Nl2SqlProfile) -> dict[str, Any]:
    payload = profile.model_dump(mode="json")
    payload.pop("etag", None)
    payload.pop("version", None)
    payload.pop("updated_at", None)
    return payload


def _profile_from_payload(
    payload: Mapping[str, Any],
    *,
    version: int,
    etag: str,
    updated_at: str,
) -> Nl2SqlProfile:
    return Nl2SqlProfile.model_validate(
        {**payload, "version": version, "etag": etag, "updated_at": updated_at}
    )


def _profile_summary(profile: Nl2SqlProfile) -> ProfileSummary:
    return ProfileSummary(
        id=profile.id,
        name=profile.name,
        category=profile.category,
        description=profile.description,
        archived=profile.archived,
        allowed_table_count=len(profile.allowed_tables),
        allowed_view_count=len(profile.allowed_views),
        glossary_count=len(profile.glossary),
        few_shot_count=len(profile.few_shot_examples),
        version=profile.version,
        etag=profile.etag,
        updated_at=profile.updated_at,
    )


class SchemaOwnerCounts(NamedTuple):
    """保存済みの DB 構造の、owner ごとの件数。"""

    owner: str
    table_count: int
    view_count: int
    column_count: int


def _allowed_objects_condition(pairs: Sequence[tuple[str, str]], binds: dict[str, Any]) -> str:
    """`_allowed_schema_object_pairs` の object だけに絞る条件（`o` の別名）。値は binds に足す。"""

    binds["allowed_names_json"] = json.dumps(
        [{"owner": owner_name, "name": name} for owner_name, name in pairs],
        ensure_ascii=False,
    )
    return (
        "EXISTS (SELECT 1 FROM JSON_TABLE(:allowed_names_json, '$[*]' "
        "COLUMNS (ALLOWED_OWNER VARCHAR2(128) PATH '$.owner', "
        "ALLOWED_NAME VARCHAR2(128) PATH '$.name')) allowed "
        "WHERE allowed.ALLOWED_NAME = o.OBJECT_NAME AND "
        "(allowed.ALLOWED_OWNER IS NULL OR allowed.ALLOWED_OWNER = o.OWNER_NAME))"
    )


class IncrementalNl2SqlRepository(Protocol):
    """Service が依存する増分 store contract。"""

    mode: str

    def check(self) -> tuple[bool, str]: ...

    def get_change_token(self, namespace: str) -> int: ...

    def search_profiles(
        self,
        *,
        cursor: str | None,
        limit: int,
        query: str,
        include_archived: bool,
        sort_key: str = "name",
        direction: str = "asc",
    ) -> ProfileSummaryPage: ...

    def get_profile(self, profile_id: str) -> Nl2SqlProfile | None: ...

    def list_profiles(self, *, include_archived: bool) -> list[Nl2SqlProfile]: ...

    def save_profile(
        self,
        profile: Nl2SqlProfile,
        *,
        expected_etag: str | None,
    ) -> Nl2SqlProfile: ...

    def delete_profile(self, profile_id: str, *, expected_etag: str | None) -> None: ...

    def claim_profile_assets(
        self,
        profile_id: str,
        *,
        owner: str,
        operation: ProfileAssetsOperation,
        expected_etag: str | None = None,
    ) -> None: ...

    def get_catalog_head(self) -> SchemaCatalogHead: ...

    def load_catalog(self) -> SchemaCatalog: ...

    def search_schema_objects(
        self,
        *,
        cursor: str | None,
        limit: int,
        query: str,
        owner: str,
        owner_prefix: str = "",
        query_scope: str = "all",
        object_type: str,
        allowed_names: set[str] | None,
        row_state: str = "",
        include_counts: bool = True,
        sort_key: str = "name",
        direction: str = "asc",
    ) -> SchemaObjectPage: ...

    def schema_owner_counts(self, allowed_names: set[str]) -> list[SchemaOwnerCounts]: ...

    def get_schema_object(self, owner: str, object_name: str) -> SchemaObjectDetail | None: ...

    def save_management_samples(
        self, samples: Mapping[str, Mapping[str, Any]], *, expected_version: int
    ) -> bool: ...

    def update_sampling_rule(
        self,
        entity_id: str,
        owner: str,
        object_name: str,
        column_name: str,
        payload: Mapping[str, Any] | None,
    ) -> None: ...

    def schema_manifest(self) -> dict[tuple[str, str], str]: ...

    def apply_schema_refresh(
        self,
        *,
        catalog: SchemaCatalog,
        manifest: Mapping[tuple[str, str], str],
        changed_keys: set[tuple[str, str]],
        deleted_keys: set[tuple[str, str]],
        expected_version: int | None = None,
        execution: SchemaRefreshJob | None = None,
        on_object_failed: SchemaObjectFailure | None = None,
    ) -> SchemaCatalogHead: ...

    def save_refresh_job(
        self, job: SchemaRefreshJob, *, expected_owner: SchemaRefreshJob | None = None
    ) -> SchemaRefreshJob: ...

    def get_refresh_job(self, job_id: str) -> SchemaRefreshJob | None: ...

    def find_active_refresh_job(self) -> SchemaRefreshJob | None: ...

    def submit_refresh_job(
        self, job: SchemaRefreshJob, *, allow_coalesce: bool = True
    ) -> SchemaRefreshJob: ...

    def claim_refresh_job(
        self,
        *,
        worker_id: str,
        lease_seconds: float,
        job_id: str | None = None,
    ) -> SchemaRefreshJob | None: ...

    def claim_document(
        self,
        collection: str,
        *,
        worker_id: str,
        lease_seconds: float,
        entity_id: str | None = None,
        exclusive: bool = False,
    ) -> dict[str, Any] | None: ...

    def patch_document_if_current(
        self,
        collection: str,
        entity_id: str,
        updates: Mapping[str, Any],
        *,
        expected: Mapping[str, Any],
        status: str = "",
        require_live_lease: bool = False,
        upserts: Sequence[tuple[str, str, Mapping[str, Any], str, str]] = (),
        deletes: Sequence[tuple[str, str]] = (),
    ) -> dict[str, Any] | None: ...

    def put_document(
        self,
        collection: str,
        entity_id: str,
        payload: Mapping[str, Any],
        *,
        profile_id: str = "",
        status: str = "",
    ) -> None: ...

    def patch_document(
        self,
        collection: str,
        entity_id: str,
        updates: Mapping[str, Any],
        *,
        profile_id: str = "",
        status: str = "",
    ) -> dict[str, Any] | None: ...

    def update_document(
        self,
        collection: str,
        entity_id: str,
        mutate: Callable[[dict[str, Any]], Mapping[str, Any]],
    ) -> dict[str, Any]: ...

    def get_document(self, collection: str, entity_id: str) -> dict[str, Any] | None: ...

    def get_documents(
        self, keys: Sequence[tuple[str, str]]
    ) -> dict[tuple[str, str], dict[str, Any]]: ...

    def delete_document(self, collection: str, entity_id: str) -> None: ...

    def list_documents(
        self,
        collection: str,
        *,
        limit: int,
        profile_id: str = "",
        status: str = "",
        payload_filters: Mapping[str, str] | None = None,
    ) -> list[dict[str, Any]]: ...

    def list_documents_page(
        self,
        collection: str,
        *,
        cursor: str | None,
        limit: int,
        profile_id: str = "",
        status: str = "",
        query: str = "",
        payload_filters: Mapping[str, str] | None = None,
        payload_any_filters: Mapping[str, str] | None = None,
        payload_exclude_filters: Mapping[str, str] | None = None,
        profile_ids: Iterable[str] | None = None,
        payload_present_filters: Mapping[str, bool] | None = None,
        created_since: str = "",
        sort_key: str = "created_at",
        direction: str = "desc",
        offset: int | None = None,
        list_sort: ListSort | None = None,
    ) -> tuple[list[dict[str, Any]], str | None, int]:
        """文書の 1 ページと、条件に合う全件数。

        `offset` を渡すと `cursor` を使わずに先頭から `offset` 件を飛ばしたページを返し
        （任意のページへ移る一覧。#1891）、`next_cursor` は None。渡さないときは keyset の
        カーソルで続きを返す（全件を順に読む内部の処理）。
        `list_sort` は実行履歴の文書を列見出しで並べ替える（`HISTORY_LIST_SORT_SQL`。`offset` の
        ときだけ。同じ値の行は `sort_key` / `direction` の順。#7461）。
        """
        ...

    def count_documents(
        self,
        collection: str,
        *,
        profile_id: str = "",
        status: str = "",
        query: str = "",
        payload_filters: Mapping[str, str] | None = None,
        payload_any_filters: Mapping[str, str] | None = None,
        payload_exclude_filters: Mapping[str, str] | None = None,
        profile_ids: Iterable[str] | None = None,
        payload_present_filters: Mapping[str, bool] | None = None,
        created_since: str = "",
    ) -> int:
        """`list_documents_page` と同じ条件に合う文書の件数（一覧の「全 M 件」。#1891）。"""
        ...


class VersionedTtlCache:
    """外部 cache を追加せずに使う bounded LRU + TTL cache。"""

    def __init__(
        self,
        *,
        max_entries: int,
        ttl_seconds: float,
        name: str = "generic",
    ) -> None:
        self._max_entries = max(1, max_entries)
        self._ttl_seconds = max(0.001, ttl_seconds)
        self._name = name
        self._items: OrderedDict[str, tuple[float, Any]] = OrderedDict()
        self._lock = threading.RLock()

    def get(self, key: str) -> Any | None:
        with self._lock:
            item = self._items.get(key)
            if item is None:
                record_cache(self._name, "miss")
                return None
            expires_at, value = item
            if expires_at <= time.monotonic():
                self._items.pop(key, None)
                record_cache(self._name, "expired")
                return None
            self._items.move_to_end(key)
            record_cache(self._name, "hit")
            return copy.deepcopy(value)

    def put(self, key: str, value: Any) -> None:
        with self._lock:
            self._items[key] = (time.monotonic() + self._ttl_seconds, copy.deepcopy(value))
            self._items.move_to_end(key)
            while len(self._items) > self._max_entries:
                self._items.popitem(last=False)

    def discard(self, key: str) -> None:
        with self._lock:
            self._items.pop(key, None)

    def clear(self) -> None:
        with self._lock:
            self._items.clear()


class MemoryIncrementalNl2SqlRepository:
    """Oracle 実装と同じ lazy contract を持つ local / unit-test store。"""

    mode = "memory"

    def __init__(self, *, seed_default: bool = True) -> None:
        self._lock = threading.RLock()
        self._profiles: dict[str, Nl2SqlProfile] = {}
        self._catalog = SchemaCatalog(refreshed_at=_utc_now(), tables=[])
        self._catalog_version = 0
        self._tokens = {PROFILE_NAMESPACE: 0, SCHEMA_NAMESPACE: 0, STATE_NAMESPACE: 0}
        self._manifest: dict[tuple[str, str], str] = {}
        self._refresh_jobs: dict[str, SchemaRefreshJob] = {}
        self._documents: dict[tuple[str, str], dict[str, Any]] = {}
        if seed_default:
            self.save_profile(
                Nl2SqlProfile(id="default", name="標準プロファイル"),
                expected_etag=None,
            )

    def check(self) -> tuple[bool, str]:
        return True, "incremental memory store"

    def get_change_token(self, namespace: str) -> int:
        with self._lock:
            return self._tokens.get(namespace, 0)

    def search_profiles(
        self,
        *,
        cursor: str | None,
        limit: int,
        query: str,
        include_archived: bool,
        sort_key: str = "name",
        direction: str = "asc",
    ) -> ProfileSummaryPage:
        after = decode_keyset_cursor(cursor, 2)
        query_key = match_key(query)
        with self._lock:
            profiles = [
                profile
                for profile in self._profiles.values()
                if (include_archived or not profile.archived)
                and _profile_matches_query(profile, query_key)
            ]
            total = len(profiles)
            selected, next_cursor = paginate_sorted_profiles(
                profiles,
                after=after,
                limit=limit,
                sort_key=sort_key,
                direction=direction,
            )
            return ProfileSummaryPage(
                items=[_profile_summary(item) for item in selected],
                next_cursor=next_cursor,
                total=total,
                change_token=self._tokens[PROFILE_NAMESPACE],
            )

    def get_profile(self, profile_id: str) -> Nl2SqlProfile | None:
        with self._lock:
            value = self._profiles.get(profile_id)
            return value.model_copy(deep=True) if value else None

    def list_profiles(self, *, include_archived: bool) -> list[Nl2SqlProfile]:
        with self._lock:
            return [
                item.model_copy(deep=True)
                for item in sorted(
                    self._profiles.values(),
                    key=lambda profile: (natural_name_key(profile.name), profile.id),
                )
                if include_archived or not item.archived
            ]

    def save_profile(
        self,
        profile: Nl2SqlProfile,
        *,
        expected_etag: str | None,
    ) -> Nl2SqlProfile:
        with self._lock:
            current = self._profiles.get(profile.id)
            if current is not None and expected_etag != current.etag:
                raise IncrementalVersionConflict(current.etag)
            if current is None and expected_etag:
                raise IncrementalVersionConflict("")
            assert_profile_not_deleting(
                self.get_document(PROFILE_ASSETS_LOCK_COLLECTION, profile.id)
            )
            version = (current.version + 1) if current else 1
            updated_at = _utc_now()
            payload = _profile_payload(profile)
            stored = _profile_from_payload(
                payload,
                version=version,
                etag=_etag(payload, version),
                updated_at=updated_at,
            )
            self._profiles[stored.id] = stored
            self._tokens[PROFILE_NAMESPACE] += 1
            return stored.model_copy(deep=True)

    def delete_profile(self, profile_id: str, *, expected_etag: str | None) -> None:
        with self._lock:
            current = self._profiles.get(profile_id)
            if current is None:
                raise KeyError(profile_id)
            if expected_etag != current.etag:
                raise IncrementalVersionConflict(current.etag)
            del self._profiles[profile_id]
            self.delete_document(PROFILE_ASSETS_LOCK_COLLECTION, profile_id)
            self._tokens[PROFILE_NAMESPACE] += 1

    def claim_profile_assets(
        self,
        profile_id: str,
        *,
        owner: str,
        operation: ProfileAssetsOperation,
        expected_etag: str | None = None,
    ) -> None:
        with self._lock:
            current = self._profiles.get(profile_id)
            if current is None:
                raise KeyError(profile_id)
            if expected_etag is not None and expected_etag != current.etag:
                raise IncrementalVersionConflict(current.etag)
            self.update_document(
                PROFILE_ASSETS_LOCK_COLLECTION,
                profile_id,
                lambda lock: claimed_profile_assets_lock(lock, owner=owner, operation=operation),
            )

    def get_catalog_head(self) -> SchemaCatalogHead:
        with self._lock:
            visible_catalog = filter_user_visible_catalog(self._catalog)
            etag = self._catalog.schema_fingerprint or f"schema-{self._catalog_version}"
            return SchemaCatalogHead(
                catalog_version=self._catalog_version,
                schema_fingerprint=self._catalog.schema_fingerprint,
                refreshed_at=self._catalog.refreshed_at,
                object_count=len(visible_catalog.tables),
                column_count=sum(len(table.columns) for table in visible_catalog.tables),
                change_token=self._tokens[SCHEMA_NAMESPACE],
                etag=etag,
            )

    def load_catalog(self) -> SchemaCatalog:
        with self._lock:
            return filter_user_visible_catalog(self._catalog).model_copy(deep=True)

    def search_schema_objects(
        self,
        *,
        cursor: str | None,
        limit: int,
        query: str,
        owner: str,
        owner_prefix: str = "",
        query_scope: str = "all",
        object_type: str,
        allowed_names: set[str] | None,
        row_state: str = "",
        include_counts: bool = True,
        sort_key: str = "name",
        direction: str = "asc",
    ) -> SchemaObjectPage:
        after = _decode_schema_object_cursor(cursor, sort_key)
        query_key = match_key(query)
        query_scope_key = query_scope.lower().strip()
        # owner は辞書ビュー上の名前（大文字小文字を保持、#563）。
        owner_key = owner.strip()
        owner_prefix_key = owner_prefix.upper().strip()
        type_key = object_type.upper().strip()
        row_state_key = row_state.lower().strip()
        with self._lock:
            candidates: Iterable[SchemaTable] = self._catalog.tables
            if query_scope_key == "physical":
                candidates = map(physical_catalog_table, candidates)
            tables = [
                table
                for table in candidates
                if is_user_visible_schema_object(table.owner, table.table_name)
                and (not owner_key or table.owner == owner_key)
                and (not owner_prefix_key or table.owner.upper().startswith(owner_prefix_key))
                and (
                    not type_key
                    or table.table_type.upper() == type_key
                    or (type_key == "VIEW" and table.table_type.upper() == "MATERIALIZED VIEW")
                )
                and (
                    not row_state_key
                    or row_state_key == "all"
                    or (row_state_key == "with_rows" and (table.row_count or 0) > 0)
                    or (row_state_key == "empty_rows" and table.row_count == 0)
                    or (row_state_key == "unknown_rows" and table.row_count is None)
                )
                and (
                    allowed_names is None
                    or catalog_match_key(table.table_name) in allowed_names
                    or catalog_match_key(table.owner, table.table_name) in allowed_names
                )
                and (
                    contains_match(
                        query_key,
                        *(
                            [table.table_name, table.comment]
                            if query_scope_key == "name_comment"
                            else [
                                f"{table.owner}.{table.table_name}",
                                table.logical_name,
                                table.comment,
                                *(column.column_name for column in table.columns),
                                *(column.logical_name for column in table.columns),
                            ]
                        ),
                    )
                )
            ]
            total = len(tables) if include_counts else None
            table_count = (
                sum(item.table_type.upper() not in {"VIEW", "MATERIALIZED VIEW"} for item in tables)
                if include_counts
                else 0
            )
            view_count = (total - table_count) if total is not None else 0
            # cursor の位置も 1 行として並べ、その後ろを次のページにする（同じ行より後ろに入る）。
            rows: list[tuple[int | None, str, str, SchemaTable | None]] = [
                (item.row_count, item.owner, item.table_name, item) for item in tables
            ]
            if after:
                rows.append((*after, None))
            descending = direction == "desc"
            rows.sort(
                key=lambda row: _schema_sort_key(row[1], row[2]),
                reverse=descending and sort_key == "name",
            )
            if sort_key == "owner":
                rows.sort(key=lambda row: _schema_sort_key(row[1], "")[:2], reverse=descending)
            elif sort_key == "row_count":
                rows.sort(key=lambda row: _row_count_rank(row[0], direction), reverse=descending)
            start = next((i for i, row in enumerate(rows, start=1) if row[3] is None), 0)
            tables = [row[3] for row in rows[start:] if row[3] is not None]
            selected = tables[: limit + 1]
            has_more = len(selected) > limit
            selected = selected[:limit]
            next_cursor = None
            if has_more and selected:
                last = selected[-1]
                next_cursor = _encode_schema_object_cursor(
                    sort_key, direction, last.row_count, last.owner, last.table_name
                )
            return SchemaObjectPage(
                items=[self._schema_summary(table) for table in selected],
                next_cursor=next_cursor,
                total=total,
                table_count=table_count,
                view_count=view_count,
                counts_included=include_counts,
                refreshed_at=self._catalog.refreshed_at,
                catalog_version=self._catalog_version,
            )

    def schema_owner_counts(self, allowed_names: set[str]) -> list[SchemaOwnerCounts]:
        counts: dict[str, list[int]] = {}
        with self._lock:
            for table in self._catalog.tables:
                if not is_user_visible_schema_object(table.owner, table.table_name) or not (
                    catalog_match_key(table.table_name) in allowed_names
                    or catalog_match_key(table.owner, table.table_name) in allowed_names
                ):
                    continue
                values = counts.setdefault(table.owner, [0, 0, 0])
                values[table.table_type.upper() in {"VIEW", "MATERIALIZED VIEW"}] += 1
                values[2] += len(table.columns)
        return [SchemaOwnerCounts(owner, *values) for owner, values in sorted(counts.items())]

    def get_schema_object(self, owner: str, object_name: str) -> SchemaObjectDetail | None:
        if not is_user_visible_schema_object(owner, object_name):
            return None
        # owner / object_name は辞書ビュー上の名前。大文字小文字を区別して完全一致させる（#563）。
        with self._lock:
            table = next(
                (
                    item
                    for item in self._catalog.tables
                    if item.owner == owner and item.table_name == object_name
                ),
                None,
            )
            if table is None:
                return None
            dependencies = [
                item
                for item in self._catalog.view_dependencies
                if item.owner == owner and item.view_name == object_name
            ]
            return SchemaObjectDetail(
                table=table.model_copy(deep=True),
                dependencies=copy.deepcopy(dependencies),
                catalog_version=self._catalog_version,
                etag=self._catalog.schema_fingerprint or f"schema-{self._catalog_version}",
            )

    def save_management_samples(
        self, samples: Mapping[str, Mapping[str, Any]], *, expected_version: int
    ) -> bool:
        with self._lock:
            if self._catalog_version != expected_version:
                return False
            for entity_id, payload in samples.items():
                self.put_document(MANAGEMENT_SAMPLE_COLLECTION, entity_id, payload)
            return True

    def update_sampling_rule(
        self,
        entity_id: str,
        owner: str,
        object_name: str,
        column_name: str,
        payload: Mapping[str, Any] | None,
    ) -> None:
        with self._lock:
            self.delete_document(
                MANAGEMENT_SAMPLE_COLLECTION, management_sample_id(owner, object_name)
            )
            if payload is None:
                self.delete_document("schema_sampling_rules", entity_id)
            else:
                self.put_document("schema_sampling_rules", entity_id, payload)
            for table in self._catalog.tables:
                if (table.owner, table.table_name) == (owner, object_name):
                    for column in table.columns:
                        if column.column_name == column_name:
                            column.sample_values = []
                            column.profile = None
                    self._manifest[(owner, object_name)] = ""
            self._catalog_version += 1
            self._tokens[SCHEMA_NAMESPACE] += 1

    def schema_manifest(self) -> dict[tuple[str, str], str]:
        with self._lock:
            return dict(self._manifest)

    def apply_schema_refresh(
        self,
        *,
        catalog: SchemaCatalog,
        manifest: Mapping[tuple[str, str], str],
        changed_keys: set[tuple[str, str]],
        deleted_keys: set[tuple[str, str]],
        expected_version: int | None = None,
        execution: SchemaRefreshJob | None = None,
        on_object_failed: SchemaObjectFailure | None = None,
    ) -> SchemaCatalogHead:
        with self._lock:
            if execution is not None:
                _assert_schema_refresh_owner(self._refresh_jobs.get(execution.job_id), execution)
            if expected_version is not None and expected_version != self._catalog_version:
                raise RuntimeError("採取中にカタログが更新されました。再取得してください。")
            for owner, name in changed_keys | deleted_keys:
                self.delete_document(
                    MANAGEMENT_SAMPLE_COLLECTION, management_sample_id(owner, name)
                )
            self._catalog = filter_user_visible_catalog(catalog).model_copy(deep=True)
            self._manifest = {
                key: value
                for key, value in manifest.items()
                if is_user_visible_schema_object(key[0], key[1])
            }
            self._catalog_version += 1
            self._tokens[SCHEMA_NAMESPACE] += 1
            return self.get_catalog_head()

    def save_refresh_job(
        self, job: SchemaRefreshJob, *, expected_owner: SchemaRefreshJob | None = None
    ) -> SchemaRefreshJob:
        with self._lock:
            if expected_owner is not None:
                _assert_schema_refresh_owner(self._refresh_jobs.get(job.job_id), expected_owner)
            self._refresh_jobs[job.job_id] = job.model_copy(deep=True)
            return job.model_copy(deep=True)

    def get_refresh_job(self, job_id: str) -> SchemaRefreshJob | None:
        with self._lock:
            job = self._refresh_jobs.get(job_id)
            return job.model_copy(deep=True) if job else None

    def find_active_refresh_job(self) -> SchemaRefreshJob | None:
        with self._lock:
            active = [
                job
                for job in self._refresh_jobs.values()
                if job.status in {SchemaRefreshJobStatus.PENDING, SchemaRefreshJobStatus.RUNNING}
            ]
            if not active:
                return None
            return min(active, key=lambda item: (item.created_at, item.job_id)).model_copy(
                deep=True
            )

    def submit_refresh_job(
        self, job: SchemaRefreshJob, *, allow_coalesce: bool = True
    ) -> SchemaRefreshJob:
        """process 間の submit 契約と同じく、active job の確認と作成を原子的に行う。"""

        with self._lock:
            active = [
                item
                for item in self._refresh_jobs.values()
                if item.status in {SchemaRefreshJobStatus.PENDING, SchemaRefreshJobStatus.RUNNING}
            ]
            if active:
                if not allow_coalesce:
                    raise SchemaRefreshActiveJobConflict()
                current = min(active, key=lambda item: (item.created_at, item.job_id))
                coalesced = _coalesce_pending_refresh_job(current, job)
                self._refresh_jobs[coalesced.job_id] = coalesced.model_copy(deep=True)
                return coalesced.model_copy(deep=True)
            self._refresh_jobs[job.job_id] = job.model_copy(deep=True)
            return job.model_copy(deep=True)

    def claim_refresh_job(
        self,
        *,
        worker_id: str,
        lease_seconds: float,
        job_id: str | None = None,
    ) -> SchemaRefreshJob | None:
        now = datetime.now(UTC)
        with self._lock:
            candidates = [
                item
                for item in self._refresh_jobs.values()
                if (job_id is None or item.job_id == job_id)
                and (
                    item.status == SchemaRefreshJobStatus.PENDING
                    or (
                        item.status == SchemaRefreshJobStatus.RUNNING
                        and (
                            not item.lease_expires_at
                            or datetime.fromisoformat(item.lease_expires_at) <= now
                        )
                    )
                )
            ]
            if not candidates:
                return None
            current = min(candidates, key=lambda item: (item.created_at, item.job_id))
            claimed = current.model_copy(
                update={
                    "status": SchemaRefreshJobStatus.RUNNING,
                    "started_at": current.started_at or now.isoformat(),
                    "worker_id": worker_id,
                    "heartbeat_at": now.isoformat(),
                    "lease_expires_at": datetime.fromtimestamp(
                        now.timestamp() + max(30.0, lease_seconds), UTC
                    ).isoformat(),
                    "attempt": current.attempt + 1,
                }
            )
            self._refresh_jobs[claimed.job_id] = claimed
            return claimed.model_copy(deep=True)

    def claim_document(
        self,
        collection: str,
        *,
        worker_id: str,
        lease_seconds: float,
        entity_id: str | None = None,
        exclusive: bool = False,
    ) -> dict[str, Any] | None:
        now = datetime.now(UTC)
        with self._lock:
            if exclusive and any(
                key[0] == collection
                and value.get("status") == "running"
                and _state_document_matches_fence(value, {}, require_live_lease=True)
                for key, value in self._documents.items()
            ):
                return None
            candidates: list[tuple[tuple[str, str], dict[str, Any], dict[str, Any]]] = []
            for key, value in self._documents.items():
                item_collection, item_entity_id = key
                if item_collection != collection:
                    continue
                if entity_id is not None and item_entity_id != entity_id:
                    continue
                payload = _memory_document_payload(value)
                if _state_document_claimable(payload, now):
                    candidates.append((key, value, payload))
            if not candidates:
                return None
            key, current, payload = min(
                candidates,
                key=lambda item: (
                    str(item[2].get("created_at") or item[1].get("_updated_at") or ""),
                    item[0][1],
                ),
            )
            claimed = _claimed_state_document(
                payload,
                worker_id=worker_id,
                lease_seconds=lease_seconds,
                now=now,
            )
            self._documents[key] = {
                **claimed,
                "_entity_id": key[1],
                "_profile_id": str(current.get("_profile_id") or ""),
                "_status": "running",
                "_updated_at": now.isoformat(),
            }
            self._tokens[STATE_NAMESPACE] += 1
            return copy.deepcopy(claimed)

    def patch_document_if_current(
        self,
        collection: str,
        entity_id: str,
        updates: Mapping[str, Any],
        *,
        expected: Mapping[str, Any],
        status: str = "",
        require_live_lease: bool = False,
        upserts: Sequence[tuple[str, str, Mapping[str, Any], str, str]] = (),
        deletes: Sequence[tuple[str, str]] = (),
    ) -> dict[str, Any] | None:
        with self._lock:
            current = self.get_document(collection, entity_id)
            if current is None or not _state_document_matches_fence(
                current,
                expected,
                require_live_lease=require_live_lease,
            ):
                return None
            updated = {**current, **copy.deepcopy(dict(updates))}
            snapshot, tokens = copy.deepcopy(self._documents), dict(self._tokens)
            try:
                original = self._documents[(collection, entity_id)]
                self.put_document(
                    collection,
                    entity_id,
                    updated,
                    profile_id=str(original.get("_profile_id") or ""),
                    status=status or str(original.get("_status") or ""),
                )
                for item_collection, item_id in deletes:
                    self.delete_document(item_collection, item_id)
                for item_collection, item_id, payload, profile_id, item_status in upserts:
                    self.put_document(
                        item_collection, item_id, payload, profile_id=profile_id, status=item_status
                    )
            except Exception:
                self._documents, self._tokens = snapshot, tokens
                raise
            return copy.deepcopy(updated)

    def put_document(
        self,
        collection: str,
        entity_id: str,
        payload: Mapping[str, Any],
        *,
        profile_id: str = "",
        status: str = "",
    ) -> None:
        with self._lock:
            self._documents[(collection, entity_id)] = {
                **copy.deepcopy(dict(payload)),
                "_entity_id": entity_id,
                "_profile_id": profile_id,
                "_status": status,
                "_updated_at": _utc_now(),
            }
            self._tokens[STATE_NAMESPACE] += 1

    def patch_document(
        self,
        collection: str,
        entity_id: str,
        updates: Mapping[str, Any],
        *,
        profile_id: str = "",
        status: str = "",
    ) -> dict[str, Any] | None:
        with self._lock:
            key = (collection, entity_id)
            current = self._documents.get(key)
            if current is None:
                return None
            payload = _memory_document_payload(current)
            payload.update(copy.deepcopy(dict(updates)))
            self._documents[key] = {
                **payload,
                "_entity_id": entity_id,
                "_profile_id": profile_id or str(current.get("_profile_id") or ""),
                "_status": status
                or _state_document_status_value(
                    collection,
                    payload,
                    str(current.get("_status") or ""),
                ),
                "_updated_at": _utc_now(),
            }
            self._tokens[STATE_NAMESPACE] += 1
            return copy.deepcopy(payload)

    def update_document(
        self,
        collection: str,
        entity_id: str,
        mutate: Callable[[dict[str, Any]], Mapping[str, Any]],
    ) -> dict[str, Any]:
        with self._lock:
            self.put_document(
                collection, entity_id, mutate(self.get_document(collection, entity_id) or {})
            )
            return self.get_document(collection, entity_id) or {}

    def get_document(self, collection: str, entity_id: str) -> dict[str, Any] | None:
        with self._lock:
            value = self._documents.get((collection, entity_id))
            return _memory_document_payload(value) if value else None

    def get_documents(
        self, keys: Sequence[tuple[str, str]]
    ) -> dict[tuple[str, str], dict[str, Any]]:
        """複数の文書をまとめて読む（無いものは結果に含めない）。"""
        found: dict[tuple[str, str], dict[str, Any]] = {}
        for collection, entity_id in dict.fromkeys(keys):
            payload = self.get_document(collection, entity_id)
            if payload is not None:
                found[(collection, entity_id)] = payload
        return found

    def delete_document(self, collection: str, entity_id: str) -> None:
        with self._lock:
            self._documents.pop((collection, entity_id), None)
            self._tokens[STATE_NAMESPACE] += 1

    def list_documents(
        self,
        collection: str,
        *,
        limit: int,
        profile_id: str = "",
        status: str = "",
        payload_filters: Mapping[str, str] | None = None,
    ) -> list[dict[str, Any]]:
        filters = {key: value for key, value in (payload_filters or {}).items() if value}
        with self._lock:
            values = [
                value
                for (item_collection, _entity_id), value in self._documents.items()
                if item_collection == collection
                and (not profile_id or value.get("_profile_id") == profile_id)
                and (not status or value.get("_status") == status)
                and all(
                    _state_document_filter_value(value.get(key)) == expected
                    for key, expected in filters.items()
                )
            ]
            values.sort(
                key=lambda item: (
                    _state_document_sort_value(collection, item),
                    str(item.get("_entity_id") or ""),
                ),
                reverse=True,
            )
            return [_memory_document_payload(value) for value in values[:limit]]

    def _matching_documents_locked(
        self,
        collection: str,
        *,
        profile_id: str,
        status: str,
        query: str,
        payload_filters: Mapping[str, str] | None,
        profile_ids: Iterable[str] | None,
        payload_any_filters: Mapping[str, str] | None = None,
        payload_exclude_filters: Mapping[str, str] | None = None,
        payload_present_filters: Mapping[str, bool] | None = None,
        created_since: str = "",
    ) -> list[dict[str, Any]]:
        """`list_documents_page` / `count_documents` の条件に合う文書（lock を持って呼ぶ）。"""
        query_key = match_key(query)
        filters = {key: value for key, value in (payload_filters or {}).items() if value}
        scoped_profile_ids = _normalize_profile_id_filter(profile_ids)
        if scoped_profile_ids is not None and not scoped_profile_ids:
            return []
        return [
            value
            for (item_collection, _entity_id), value in self._documents.items()
            if item_collection == collection
            and (not profile_id or value.get("_profile_id") == profile_id)
            and (
                scoped_profile_ids is None
                or str(value.get("_profile_id") or "") in scoped_profile_ids
            )
            and (not status or value.get("_status") == status)
            and _state_document_matches_query(collection, value, query_key)
            and state_document_payload_matches(
                value,
                payload_filters=filters,
                payload_any_filters=payload_any_filters,
                payload_exclude_filters=payload_exclude_filters,
                payload_present_filters=payload_present_filters,
            )
            and _state_document_created_since_matches(collection, value, created_since)
        ]

    def count_documents(
        self,
        collection: str,
        *,
        profile_id: str = "",
        status: str = "",
        query: str = "",
        payload_filters: Mapping[str, str] | None = None,
        payload_any_filters: Mapping[str, str] | None = None,
        payload_exclude_filters: Mapping[str, str] | None = None,
        profile_ids: Iterable[str] | None = None,
        payload_present_filters: Mapping[str, bool] | None = None,
        created_since: str = "",
    ) -> int:
        with self._lock:
            return len(
                self._matching_documents_locked(
                    collection,
                    profile_id=profile_id,
                    status=status,
                    query=query,
                    payload_filters=payload_filters,
                    payload_any_filters=payload_any_filters,
                    payload_exclude_filters=payload_exclude_filters,
                    profile_ids=profile_ids,
                    payload_present_filters=payload_present_filters,
                    created_since=created_since,
                )
            )

    def list_documents_page(
        self,
        collection: str,
        *,
        cursor: str | None,
        limit: int,
        profile_id: str = "",
        status: str = "",
        query: str = "",
        payload_filters: Mapping[str, str] | None = None,
        payload_any_filters: Mapping[str, str] | None = None,
        payload_exclude_filters: Mapping[str, str] | None = None,
        profile_ids: Iterable[str] | None = None,
        payload_present_filters: Mapping[str, bool] | None = None,
        created_since: str = "",
        sort_key: str = "created_at",
        direction: str = "desc",
        offset: int | None = None,
        list_sort: ListSort | None = None,
    ) -> tuple[list[dict[str, Any]], str | None, int]:
        sort_key, direction = normalize_state_document_sort(collection, sort_key, direction)
        descending = direction == "desc"
        # offset を渡したときは任意のページを返し、カーソルは使わない（#1891）。
        decoded = decode_keyset_cursor(cursor, 2) if offset is None else None
        with self._lock:
            values = self._matching_documents_locked(
                collection,
                profile_id=profile_id,
                status=status,
                query=query,
                payload_filters=payload_filters,
                payload_any_filters=payload_any_filters,
                payload_exclude_filters=payload_exclude_filters,
                profile_ids=profile_ids,
                payload_present_filters=payload_present_filters,
                created_since=created_since,
            )

            def order_key(item: Mapping[str, Any]) -> tuple[Any, str]:
                return state_document_order_key(
                    collection,
                    _state_document_sort_value(collection, item, sort_key),
                    str(item.get("_entity_id") or ""),
                    sort_key,
                )

            values.sort(key=order_key, reverse=descending)
            total = len(values)
            if offset is not None:
                values = sort_rows(values, list_sort, HISTORY_LIST_SORT_VALUES)
                selected = values[offset : offset + limit]
                return [_memory_document_payload(value) for value in selected], None, total
            if decoded:
                # カーソルの値も同じ順のキーにして比べる
                # （並べ替えと比較の順がずれると行が抜ける・重なる）。
                after_key = state_document_order_key(collection, decoded[0], decoded[1], sort_key)
                values = [
                    value
                    for value in values
                    if (
                        order_key(value) < after_key if descending else order_key(value) > after_key
                    )
                ]
            page = values[: limit + 1]
            has_more = len(page) > limit
            selected = page[:limit]
        next_cursor = None
        if has_more and selected:
            last = selected[-1]
            next_cursor = encode_keyset_cursor(
                _state_document_sort_value(collection, last, sort_key),
                str(last.get("_entity_id") or ""),
            )
        return [_memory_document_payload(value) for value in selected], next_cursor, total

    def _schema_summary(self, table: SchemaTable) -> SchemaObjectSummary:
        return SchemaObjectSummary(
            owner=table.owner,
            object_name=table.table_name,
            object_type=table.table_type.upper(),
            logical_name=table.logical_name,
            comment=table.comment,
            row_count=table.row_count,
            column_count=len(table.columns),
            last_ddl_at=self._manifest.get((table.owner, table.table_name), ""),
        )


class OracleIncrementalNl2SqlRepository:
    """Oracle AI Database backed incremental repository。DDL は migration の責務。"""

    mode = "oracle"

    def __init__(
        self,
        *,
        connection_factory: Callable[[], AbstractContextManager[Any]],
    ) -> None:
        self._connection_factory = connection_factory

    def check(self) -> tuple[bool, str]:
        try:
            with self._connection_factory() as connection, connection.cursor() as cursor:
                cursor.execute(
                    "SELECT VERSION_NO FROM NL2SQL_SCHEMA_MIGRATIONS WHERE VERSION_NO IN (3, 5, 6)"
                )
                rows = cursor.fetchall()
        except Exception as exc:
            if "ORA-00942" in str(exc).upper():
                return False, "incremental migration is not applied"
            raise
        record_repository("migration_check", rows=len(rows))
        applied = {int(row[0]) for row in rows}
        missing = [version for version in REQUIRED_MIGRATION_VERSIONS if version not in applied]
        if missing:
            return False, f"migration {', '.join(map(str, missing))} is required"
        return True, "incremental migrations 3,5,6"

    def get_change_token(self, namespace: str) -> int:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT CHANGE_SEQ FROM NL2SQL_CHANGE_TOKENS WHERE NAMESPACE = :namespace",
                {"namespace": namespace},
            )
            row = cursor.fetchone()
        record_repository("change_token", rows=1 if row else 0)
        return int(row[0]) if row else 0

    # sort key を文字列式で統一し、cursor(文字列 tuple)を memory 実装と共通化する。
    # NL2SQL_PROFILES は小規模のため LPAD による index 非利用は許容する。
    _PROFILE_SORT_EXPRESSIONS = {
        "name": natural_name_order_sql("NAME"),
        "tables": "LPAD(TO_CHAR(NVL(ALLOWED_TABLE_COUNT, 0)), 12, '0')",
        "views": "LPAD(TO_CHAR(NVL(ALLOWED_VIEW_COUNT, 0)), 12, '0')",
    }

    def search_profiles(
        self,
        *,
        cursor: str | None,
        limit: int,
        query: str,
        include_archived: bool,
        sort_key: str = "name",
        direction: str = "asc",
    ) -> ProfileSummaryPage:
        after = decode_keyset_cursor(cursor, 2)
        sort_key, direction = normalize_profile_sort(sort_key, direction)
        sort_expression = self._PROFILE_SORT_EXPRESSIONS[sort_key]
        # 名前の cursor は元の名前なので、同じ自然順の式に通して比べる（#2765）。
        after_expression = (
            natural_name_order_sql(":after_sort") if sort_key == "name" else ":after_sort"
        )
        descending = direction == "desc"
        order = "DESC" if descending else "ASC"
        comparison = "<" if descending else ">"
        where = ["(:include_archived = 1 OR ARCHIVED = 0)"]
        binds: dict[str, Any] = {
            "include_archived": 1 if include_archived else 0,
            "limit": limit + 1,
        }
        if query_key := match_key(query):
            where.append(_any_column_matches("NAME", "CATEGORY", "DESCRIPTION"))
            binds["query"] = query_key
        if after:
            where.append(
                f"({sort_expression} {comparison} {after_expression} OR "
                f"({sort_expression} = {after_expression} AND PROFILE_ID {comparison} :after_id))"
            )
            binds.update(after_sort=after[0], after_id=after[1])
        sql = (
            "SELECT PROFILE_ID, NAME, CATEGORY, DESCRIPTION, ARCHIVED, "  # nosec B608
            "ALLOWED_TABLE_COUNT, ALLOWED_VIEW_COUNT, GLOSSARY_COUNT, FEW_SHOT_COUNT, "
            "VERSION_NO, ETAG, UPDATED_AT FROM NL2SQL_PROFILES WHERE "
            + " AND ".join(where)
            + f" ORDER BY {sort_expression} {order}, PROFILE_ID {order}"
            + " FETCH FIRST :limit ROWS ONLY"
        )
        with self._connection_factory() as connection, connection.cursor() as db_cursor:
            db_cursor.execute(sql, binds)
            rows = db_cursor.fetchall()
            count_where = ["(:include_archived = 1 OR ARCHIVED = 0)"]
            count_binds: dict[str, Any] = {"include_archived": binds["include_archived"]}
            if query_key:
                count_where.append(_any_column_matches("NAME", "CATEGORY", "DESCRIPTION"))
                count_binds["query"] = query_key
            db_cursor.execute(
                "SELECT COUNT(*) FROM NL2SQL_PROFILES WHERE " + " AND ".join(count_where),  # nosec B608
                count_binds,
            )
            count_row = db_cursor.fetchone()
            token = self._change_token_with_cursor(db_cursor, PROFILE_NAMESPACE)
        record_repository("profile_search", statements=3, rows=len(rows) + 2)
        has_more = len(rows) > limit
        rows = rows[:limit]
        items = [self._summary_from_row(row) for row in rows]
        next_cursor = None
        if has_more and items:
            last = items[-1]
            next_cursor = encode_keyset_cursor(_profile_summary_sort_key(last, sort_key), last.id)
        return ProfileSummaryPage(
            items=items,
            next_cursor=next_cursor,
            total=int(count_row[0]) if count_row else 0,
            change_token=token,
        )

    def get_profile(self, profile_id: str) -> Nl2SqlProfile | None:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT PAYLOAD_JSON, VERSION_NO, ETAG, UPDATED_AT "
                "FROM NL2SQL_PROFILES WHERE PROFILE_ID = :profile_id",
                {"profile_id": profile_id},
            )
            row = cursor.fetchone()
            raw = _read_lob(row[0]) if row else ""
        if not row:
            return None
        record_repository(
            "profile_detail",
            rows=1,
            clob_collection="profiles",
            clob_bytes=len(raw.encode("utf-8")),
        )
        payload = json.loads(raw)
        return _profile_from_payload(
            payload,
            version=int(row[1]),
            etag=str(row[2]),
            updated_at=str(row[3]),
        )

    def list_profiles(self, *, include_archived: bool) -> list[Nl2SqlProfile]:
        where = "" if include_archived else " WHERE ARCHIVED = 0"
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT PAYLOAD_JSON, VERSION_NO, ETAG, UPDATED_AT FROM NL2SQL_PROFILES"  # nosec B608
                + where
                + f" ORDER BY {natural_name_order_sql('NAME')}, PROFILE_ID"
            )
            rows = cursor.fetchall()
            materialized_rows = [(_read_lob(row[0]), *row[1:]) for row in rows]
        return [
            _profile_from_payload(
                json.loads(row[0]),
                version=int(row[1]),
                etag=str(row[2]),
                updated_at=str(row[3]),
            )
            for row in materialized_rows
        ]

    def save_profile(
        self,
        profile: Nl2SqlProfile,
        *,
        expected_etag: str | None,
    ) -> Nl2SqlProfile:
        payload = _profile_payload(profile)
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                cursor.execute(
                    "SELECT VERSION_NO, ETAG FROM NL2SQL_PROFILES "
                    "WHERE PROFILE_ID = :profile_id FOR UPDATE",
                    {"profile_id": profile.id},
                )
                current = cursor.fetchone()
                if current and expected_etag != str(current[1]):
                    raise IncrementalVersionConflict(str(current[1]))
                if not current and expected_etag:
                    raise IncrementalVersionConflict("")
                # 印を書く側も同じ行を lock するので、確認と保存の間に削除は始まらない。
                assert_profile_not_deleting(self._profile_assets_lock(cursor, profile.id))
                version = int(current[0]) + 1 if current else 1
                etag = _etag(payload, version)
                updated_at = _utc_now()
                binds = self._profile_binds(profile, payload, version, etag, updated_at)
                if current:
                    execute_with_clob(cursor, self._profile_update_sql(), binds)
                else:
                    execute_with_clob(cursor, self._profile_insert_sql(), binds)
                self._bump_token(cursor, PROFILE_NAMESPACE)
                connection.commit()
            except Exception:
                rollback = getattr(connection, "rollback", None)
                if callable(rollback):
                    rollback()
                raise
        return _profile_from_payload(
            payload,
            version=version,
            etag=etag,
            updated_at=updated_at,
        )

    def delete_profile(self, profile_id: str, *, expected_etag: str | None) -> None:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                cursor.execute(
                    "SELECT ETAG FROM NL2SQL_PROFILES WHERE PROFILE_ID = :profile_id FOR UPDATE",
                    {"profile_id": profile_id},
                )
                current = cursor.fetchone()
                if not current:
                    raise KeyError(profile_id)
                if expected_etag != str(current[0]):
                    raise IncrementalVersionConflict(str(current[0]))
                # view revision と旧互換 row を parent と同じ transaction で削除する。
                # migration の ON DELETE CASCADE は競合時の最終防壁として残す。
                cursor.execute(
                    "DELETE FROM NL2SQL_ONTOLOGY_PROFILE_VIEW_REVISIONS "
                    "WHERE PROFILE_ID = :profile_id",
                    {"profile_id": profile_id},
                )
                cursor.execute(
                    "DELETE FROM NL2SQL_ONTOLOGY_PROFILE_VIEWS WHERE PROFILE_ID = :profile_id",
                    {"profile_id": profile_id},
                )
                cursor.execute(
                    "DELETE FROM NL2SQL_PROFILES WHERE PROFILE_ID = :profile_id",
                    {"profile_id": profile_id},
                )
                cursor.execute(
                    "DELETE FROM NL2SQL_STATE_DOCUMENTS "
                    "WHERE COLLECTION = :collection AND ENTITY_ID = :entity_id",
                    {"collection": PROFILE_ASSETS_LOCK_COLLECTION, "entity_id": profile_id},
                )
                # オントロジーの構築の checkpoint・下書き・公開前の確認などの成果物と、終わった
                # ジョブの記録を同じ transaction で消す（この業務プロファイルの分と、前に削除した
                # 業務プロファイルの残り。#1743・#1758）。
                purge_orphan_profile_ontology_records(cursor)
                self._bump_token(cursor, PROFILE_NAMESPACE)
                connection.commit()
            except Exception:
                rollback = getattr(connection, "rollback", None)
                if callable(rollback):
                    rollback()
                raise

    def claim_profile_assets(
        self,
        profile_id: str,
        *,
        owner: str,
        operation: ProfileAssetsOperation,
        expected_etag: str | None = None,
    ) -> None:
        """Oracle の資産を書く実行の印を付ける。版と、動いている実行を、行 lock の中で確かめる。"""
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                cursor.execute(
                    "SELECT ETAG FROM NL2SQL_PROFILES WHERE PROFILE_ID = :profile_id FOR UPDATE",
                    {"profile_id": profile_id},
                )
                current = cursor.fetchone()
                if not current:
                    raise KeyError(profile_id)
                if expected_etag is not None and expected_etag != str(current[0]):
                    raise IncrementalVersionConflict(str(current[0]))
                lock = claimed_profile_assets_lock(
                    self._profile_assets_lock(cursor, profile_id), owner=owner, operation=operation
                )
                _write_state_document(
                    cursor, PROFILE_ASSETS_LOCK_COLLECTION, profile_id, lock, profile_id, operation
                )
                self._bump_token_and_commit(connection, cursor, STATE_NAMESPACE)
            except Exception:
                connection.rollback()
                raise

    @staticmethod
    def _profile_assets_lock(cursor: Any, profile_id: str) -> dict[str, Any] | None:
        cursor.execute(
            "SELECT PAYLOAD_JSON FROM NL2SQL_STATE_DOCUMENTS "
            "WHERE COLLECTION = :collection AND ENTITY_ID = :entity_id",
            {"collection": PROFILE_ASSETS_LOCK_COLLECTION, "entity_id": profile_id},
        )
        row = cursor.fetchone()
        return json.loads(_read_lob(row[0])) if row else None

    def get_catalog_head(self) -> SchemaCatalogHead:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT h.CATALOG_VERSION, h.SCHEMA_FINGERPRINT, h.REFRESHED_AT, "
                "h.OBJECT_COUNT, h.COLUMN_COUNT, h.ETAG, t.CHANGE_SEQ "
                "FROM NL2SQL_CHANGE_TOKENS t LEFT JOIN NL2SQL_SCHEMA_CATALOG_HEAD h "
                "ON h.HEAD_KEY = 'active' WHERE t.NAMESPACE = :namespace",
                {"namespace": SCHEMA_NAMESPACE},
            )
            row = cursor.fetchone()
        record_repository("schema_head", rows=1 if row else 0)
        if not row:
            return SchemaCatalogHead()
        return SchemaCatalogHead(
            catalog_version=int(row[0] or 0),
            schema_fingerprint=str(row[1] or ""),
            refreshed_at=str(row[2] or ""),
            object_count=int(row[3] or 0),
            column_count=int(row[4] or 0),
            change_token=int(row[6] or 0),
            etag=str(row[5] or ""),
        )

    def load_catalog(self) -> SchemaCatalog:
        head = self.get_catalog_head()
        with self._connection_factory() as connection, connection.cursor() as cursor:
            configure_clob_fetch_as_text(cursor)
            cursor.execute(
                "SELECT OWNER_NAME, OBJECT_NAME, OBJECT_TYPE, LOGICAL_NAME, COMMENTS, "  # nosec B608
                "ROW_COUNT, DETAIL_JSON FROM NL2SQL_SCHEMA_OBJECTS WHERE "
                + _VISIBLE_SNAPSHOT_OBJECT_SQL
                + " ORDER BY OWNER_NAME, OBJECT_NAME"
            )
            object_rows = [
                (*row[:6], _read_lob(row[6]) if row[6] else "") for row in cursor.fetchall()
            ]
            cursor.execute(
                "SELECT OWNER_NAME, OBJECT_NAME, COLUMN_NAME, LOGICAL_NAME, DATA_TYPE, "
                "NULLABLE, COMMENTS, SAMPLE_VALUES_JSON, DETAIL_JSON FROM NL2SQL_SCHEMA_COLUMNS "
                "ORDER BY OWNER_NAME, OBJECT_NAME, COLUMN_POSITION"
            )
            column_rows = cursor.fetchall()
            cursor.execute(
                "SELECT OWNER_NAME, OBJECT_NAME, CONSTRAINT_TEXT, PAYLOAD_JSON "
                "FROM NL2SQL_SCHEMA_CONSTRAINTS ORDER BY OWNER_NAME, OBJECT_NAME, "
                "CONSTRAINT_NAME"
            )
            constraint_rows = cursor.fetchall()
            cursor.execute(
                "SELECT OWNER_NAME, VIEW_NAME, REFERENCED_OWNER, REFERENCED_NAME, "
                "REFERENCED_TYPE FROM NL2SQL_SCHEMA_DEPENDENCIES "
                "ORDER BY OWNER_NAME, VIEW_NAME, REFERENCED_OWNER, REFERENCED_NAME"
            )
            dependency_rows = cursor.fetchall()
            column_rows = [
                (
                    *row[:7],
                    _read_lob(row[7]) if row[7] else "",
                    _read_lob(row[8]) if row[8] else "",
                )
                for row in column_rows
            ]
            constraint_rows = [
                (*row[:3], _read_lob(row[3]) if row[3] else "") for row in constraint_rows
            ]
        schema_clob_bytes = sum(len(row[7].encode("utf-8")) for row in column_rows if row[7]) + sum(
            len(row[3].encode("utf-8")) for row in constraint_rows if row[3]
        )
        record_repository(
            "schema_catalog_load",
            statements=4,
            rows=(
                len(object_rows) + len(column_rows) + len(constraint_rows) + len(dependency_rows)
            ),
            clob_collection="schema",
            clob_bytes=schema_clob_bytes,
        )
        tables: dict[tuple[str, str], SchemaTable] = {}
        for row in object_rows:
            key = (str(row[0]), str(row[1]))
            tables[key] = SchemaTable(
                owner=key[0],
                table_name=key[1],
                table_type=str(row[2]).lower(),
                logical_name=str(row[3] or key[1]),
                comment=str(row[4] or ""),
                row_count=int(row[5]) if row[5] is not None else None,
                **_schema_detail_fields(row[6]),
            )
        for row in column_rows:
            table = tables.get((str(row[0]), str(row[1])))
            if table is None:
                continue
            samples = json.loads(row[7]) if row[7] else []
            table.columns.append(
                SchemaColumn(
                    column_name=str(row[2]),
                    logical_name=str(row[3] or row[2]),
                    data_type=str(row[4]),
                    nullable=bool(row[5]),
                    comment=str(row[6] or ""),
                    sample_values=samples,
                    **_schema_detail_fields(row[8]),
                )
            )
        for row in constraint_rows:
            table = tables.get((str(row[0]), str(row[1])))
            if table is None:
                continue
            table.constraints.append(str(row[2] or ""))
            table.constraint_details.append(
                SchemaConstraintDetail.model_validate(json.loads(row[3]))
            )
        dependencies = [
            SchemaViewDependency(
                owner=str(row[0]),
                view_name=str(row[1]),
                referenced_owner=str(row[2]),
                referenced_name=str(row[3]),
                referenced_type=str(row[4]),
            )
            for row in dependency_rows
        ]
        return SchemaCatalog(
            refreshed_at=head.refreshed_at,
            schema_fingerprint=head.schema_fingerprint,
            tables=list(tables.values()),
            view_dependencies=dependencies,
        )

    def search_schema_objects(
        self,
        *,
        cursor: str | None,
        limit: int,
        query: str,
        owner: str,
        owner_prefix: str = "",
        query_scope: str = "all",
        object_type: str,
        allowed_names: set[str] | None,
        row_state: str = "",
        include_counts: bool = True,
        sort_key: str = "name",
        direction: str = "asc",
    ) -> SchemaObjectPage:
        after = _decode_schema_object_cursor(cursor, sort_key)
        # システムテーブルと Oracle の内部 object はページ・件数の SQL で最初から除く（#1710）。
        where = list(
            user_visible_object_sql_filters(
                object_column="o.OBJECT_NAME", owner_column="o.OWNER_NAME"
            )
        )
        binds: dict[str, Any] = {"limit": limit + 1}
        if owner.strip():
            where.append("o.OWNER_NAME = :owner")
            binds["owner"] = owner.strip()
        if owner_prefix.strip():
            where.append("SUBSTR(UPPER(o.OWNER_NAME), 1, LENGTH(:owner_prefix)) = :owner_prefix")
            binds["owner_prefix"] = owner_prefix.strip().upper()
        if object_type.strip():
            normalized_type = object_type.strip().upper()
            if normalized_type == "VIEW":
                where.append("o.OBJECT_TYPE IN ('VIEW', 'MATERIALIZED VIEW')")
            else:
                where.append("o.OBJECT_TYPE = :object_type")
                binds["object_type"] = normalized_type
        if query_key := match_key(query):
            columns = ["o.OWNER_NAME || '.' || o.OBJECT_NAME"]
            child_columns = ["c.COLUMN_NAME"]
            if query_scope.lower().strip() == "name_comment":
                columns, child_columns = ["o.OBJECT_NAME", "o.COMMENTS"], []
            elif query_scope != "physical":
                columns += ["o.LOGICAL_NAME", "o.COMMENTS"]
                child_columns.append("c.LOGICAL_NAME")
            matches = _any_column_matches(*columns)
            if child_columns:
                matches = (
                    f"({matches} OR EXISTS (SELECT 1 FROM NL2SQL_SCHEMA_COLUMNS c "  # nosec B608
                    "WHERE c.OWNER_NAME = o.OWNER_NAME AND c.OBJECT_NAME = o.OBJECT_NAME "
                    f"AND {_any_column_matches(*child_columns)}))"
                )
            where.append(matches)
            binds["query"] = query_key
        normalized_row_state = row_state.strip().lower()
        if query_scope == "physical":
            if normalized_row_state in {"with_rows", "empty_rows"}:
                where.append("1 = 0")
        elif normalized_row_state == "with_rows":
            where.append("o.ROW_COUNT > 0")
        elif normalized_row_state == "empty_rows":
            where.append("o.ROW_COUNT = 0")
        elif normalized_row_state == "unknown_rows":
            where.append("o.ROW_COUNT IS NULL")
        order_by, after_clause = _schema_object_order_sql(sort_key, direction)
        if after:
            # owner → オブジェクト名の自然順（同じ自然順なら元の名前）の keyset（#2765）。
            where.append(after_clause)
            binds.update(after_owner=after[1], after_name=after[2])
            if sort_key == "row_count":
                binds["after_count"] = after[0]
        if allowed_names is not None:
            # Profile の対象名は引用規則の token。辞書上の名前（大文字小文字を保持）の組にして
            # 完全一致させる。`UPPER(o.OBJECT_NAME)` で比べると `SALES."Mixed_Case"` の Profile に
            # 大文字の同名表 `SALES.MIXED_CASE` も含まれる（#563）。
            pairs = _allowed_schema_object_pairs(allowed_names)
            if not pairs:
                if include_counts:
                    return SchemaObjectPage(catalog_version=self.get_catalog_head().catalog_version)
                return SchemaObjectPage(total=None, counts_included=False)
            where.append(_allowed_objects_condition(pairs, binds))
        base_where = " AND ".join(where)
        sql = (
            "SELECT o.OWNER_NAME, o.OBJECT_NAME, o.OBJECT_TYPE, o.LOGICAL_NAME, "  # nosec B608
            "o.COMMENTS, o.ROW_COUNT, o.COLUMN_COUNT, o.LAST_DDL_AT "
            "FROM NL2SQL_SCHEMA_OBJECTS o WHERE "
            + base_where
            + f" ORDER BY {order_by}"
            + " FETCH FIRST :limit ROWS ONLY"
        )
        with self._connection_factory() as connection, connection.cursor() as db_cursor:
            execute_with_clob(db_cursor, sql, binds)
            rows = db_cursor.fetchall()
            count_row = None
            if include_counts:
                count_where = [part for part in where if part != after_clause]
                count_binds = {
                    key: value
                    for key, value in binds.items()
                    if key not in {"limit", "after_owner", "after_name", "after_count"}
                }
                # Oracle は aggregate と scalar subquery を同じ SELECT level に混在させると
                # ORA-00937 を返す。件数を一行の derived table に確定してから head を結合する。
                execute_with_clob(
                    db_cursor,
                    "SELECT stats.TOTAL_COUNT, stats.TABLE_COUNT, stats.VIEW_COUNT, "  # nosec B608
                    "h.CATALOG_VERSION, h.REFRESHED_AT "
                    "FROM (SELECT COUNT(*) TOTAL_COUNT, "
                    "SUM(CASE WHEN o.OBJECT_TYPE IN ('VIEW', 'MATERIALIZED VIEW') "
                    "THEN 0 ELSE 1 END) TABLE_COUNT, "
                    "SUM(CASE WHEN o.OBJECT_TYPE IN ('VIEW', 'MATERIALIZED VIEW') "
                    "THEN 1 ELSE 0 END) VIEW_COUNT "
                    "FROM NL2SQL_SCHEMA_OBJECTS o WHERE "
                    + " AND ".join(count_where)
                    + ") stats LEFT JOIN NL2SQL_SCHEMA_CATALOG_HEAD h "
                    "ON h.HEAD_KEY = 'active'",
                    count_binds,
                )
                count_row = db_cursor.fetchone()
        record_repository(
            "schema_search",
            statements=2 if include_counts else 1,
            rows=len(rows) + (1 if include_counts else 0),
        )
        has_more = len(rows) > limit
        rows = rows[:limit]
        items = [
            SchemaObjectSummary(
                owner=str(row[0]),
                object_name=str(row[1]),
                object_type=str(row[2]),
                logical_name=str(row[3] or row[1]),
                comment=str(row[4] or ""),
                row_count=int(row[5]) if row[5] is not None else None,
                column_count=int(row[6] or 0),
                last_ddl_at=str(row[7] or ""),
            )
            for row in rows
        ]
        next_cursor = None
        if has_more and items:
            last = items[-1]
            next_cursor = _encode_schema_object_cursor(
                sort_key, direction, last.row_count, last.owner, last.object_name
            )
        return SchemaObjectPage(
            items=items,
            next_cursor=next_cursor,
            total=int(count_row[0]) if count_row else (0 if include_counts else None),
            table_count=int(count_row[1] or 0) if count_row else 0,
            view_count=int(count_row[2] or 0) if count_row else 0,
            counts_included=include_counts,
            refreshed_at=str(count_row[4] or "") if count_row else "",
            catalog_version=int(count_row[3] or 0) if count_row else 0,
        )

    def schema_owner_counts(self, allowed_names: set[str]) -> list[SchemaOwnerCounts]:
        """`allowed_names` の object だけを数えた、owner ごとの件数（0 件の owner は無い）。"""

        pairs = _allowed_schema_object_pairs(allowed_names)
        if not pairs:
            return []
        binds: dict[str, Any] = {}
        where = [
            *user_visible_object_sql_filters(
                object_column="o.OBJECT_NAME", owner_column="o.OWNER_NAME"
            ),
            _allowed_objects_condition(pairs, binds),
        ]
        with self._connection_factory() as connection, connection.cursor() as cursor:
            execute_with_clob(
                cursor,
                "SELECT o.OWNER_NAME, "  # nosec B608
                "SUM(CASE WHEN o.OBJECT_TYPE IN ('VIEW', 'MATERIALIZED VIEW') "
                "THEN 0 ELSE 1 END) TABLE_COUNT, "
                "SUM(CASE WHEN o.OBJECT_TYPE IN ('VIEW', 'MATERIALIZED VIEW') "
                "THEN 1 ELSE 0 END) VIEW_COUNT, "
                "SUM(NVL(o.COLUMN_COUNT, 0)) COLUMN_COUNT "
                "FROM NL2SQL_SCHEMA_OBJECTS o WHERE "
                + " AND ".join(where)
                + " GROUP BY o.OWNER_NAME ORDER BY o.OWNER_NAME",
                binds,
            )
            rows = cursor.fetchall()
        record_repository("schema_owner_counts", rows=len(rows))
        return [
            SchemaOwnerCounts(str(row[0]), int(row[1]), int(row[2]), int(row[3])) for row in rows
        ]

    def get_schema_object(self, owner: str, object_name: str) -> SchemaObjectDetail | None:
        if not is_user_visible_schema_object(owner, object_name):
            return None
        # owner / object_name は辞書ビュー上の名前。大文字化すると `Mixed_Case` の詳細要求で
        # 大文字の同名表 `MIXED_CASE` の定義を返す（#563）。
        catalog = self._load_catalog_subset(owner, object_name)
        if not catalog.tables:
            return None
        head = self.get_catalog_head()
        return SchemaObjectDetail(
            table=catalog.tables[0],
            dependencies=catalog.view_dependencies,
            catalog_version=head.catalog_version,
            etag=head.etag,
        )

    def save_management_samples(
        self, samples: Mapping[str, Mapping[str, Any]], *, expected_version: int
    ) -> bool:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT CATALOG_VERSION FROM NL2SQL_SCHEMA_CATALOG_HEAD "
                "WHERE HEAD_KEY = 'active' FOR UPDATE"
            )
            current = cursor.fetchone()
            if not current or int(current[0]) != expected_version:
                return False
            for entity_id, payload in samples.items():
                _write_state_document(
                    cursor, MANAGEMENT_SAMPLE_COLLECTION, entity_id, payload, "", ""
                )
            self._bump_token_and_commit(connection, cursor, STATE_NAMESPACE)
            return True

    def update_sampling_rule(
        self,
        entity_id: str,
        owner: str,
        object_name: str,
        column_name: str,
        payload: Mapping[str, Any] | None,
    ) -> None:
        binds = {"owner": owner, "object_name": object_name}
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                cursor.execute(
                    "UPDATE NL2SQL_SCHEMA_CATALOG_HEAD SET CATALOG_VERSION = CATALOG_VERSION + 1, "
                    "ETAG = RAWTOHEX(SYS_GUID()), UPDATED_AT = SYSTIMESTAMP "
                    "WHERE HEAD_KEY = 'active'"
                )
                cursor.execute(
                    "DELETE FROM NL2SQL_STATE_DOCUMENTS WHERE COLLECTION=:collection "
                    "AND ENTITY_ID=:id",
                    {
                        "collection": MANAGEMENT_SAMPLE_COLLECTION,
                        "id": management_sample_id(owner, object_name),
                    },
                )
                cursor.execute(
                    "DELETE FROM NL2SQL_STATE_DOCUMENTS WHERE COLLECTION = 'schema_sampling_rules' "
                    "AND ENTITY_ID = :entity_id",
                    {"entity_id": entity_id},
                )
                if payload is not None:
                    raw = _canonical_json(dict(payload))
                    execute_with_clob(
                        cursor,
                        "INSERT INTO NL2SQL_STATE_DOCUMENTS "
                        "(COLLECTION, ENTITY_ID, VERSION_NO, ETAG, PAYLOAD_JSON) "
                        "VALUES ('schema_sampling_rules', :entity_id, 1, :etag, :payload)",
                        {
                            "entity_id": entity_id,
                            "etag": hashlib.sha256(raw.encode()).hexdigest(),
                            "payload": raw,
                        },
                    )
                cursor.execute(
                    "UPDATE NL2SQL_SCHEMA_COLUMNS SET SAMPLE_VALUES_JSON = '[]', "
                    "DETAIL_JSON = JSON_MERGEPATCH("
                    "DETAIL_JSON, '{\"profile\":null}' RETURNING CLOB) "
                    "WHERE OWNER_NAME = :owner AND OBJECT_NAME = :object_name "
                    "AND COLUMN_NAME = :column_name",
                    {**binds, "column_name": column_name},
                )
                cursor.execute(
                    "UPDATE NL2SQL_SCHEMA_OBJECTS SET LAST_DDL_AT = NULL "
                    "WHERE OWNER_NAME = :owner AND OBJECT_NAME = :object_name",
                    binds,
                )
                self._bump_token(cursor, STATE_NAMESPACE)
                self._bump_token_and_commit(connection, cursor, SCHEMA_NAMESPACE)
            except Exception:
                connection.rollback()
                raise

    def schema_manifest(self) -> dict[tuple[str, str], str]:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT OWNER_NAME, OBJECT_NAME, LAST_DDL_AT "  # nosec B608 - 固定の条件
                "FROM NL2SQL_SCHEMA_OBJECTS WHERE " + _VISIBLE_SNAPSHOT_OBJECT_SQL
            )
            rows = cursor.fetchall()
        record_repository("schema_manifest", rows=len(rows))
        return {(str(row[0]), str(row[1])): str(row[2] or "") for row in rows}

    def apply_schema_refresh(
        self,
        *,
        catalog: SchemaCatalog,
        manifest: Mapping[tuple[str, str], str],
        changed_keys: set[tuple[str, str]],
        deleted_keys: set[tuple[str, str]],
        expected_version: int | None = None,
        execution: SchemaRefreshJob | None = None,
        on_object_failed: SchemaObjectFailure | None = None,
    ) -> SchemaCatalogHead:
        catalog = filter_user_visible_catalog(catalog)
        manifest = {
            key: value
            for key, value in manifest.items()
            if is_user_visible_schema_object(key[0], key[1])
        }
        changed_keys = {
            key for key in changed_keys if is_user_visible_schema_object(key[0], key[1])
        }
        table_by_key = {(table.owner, table.table_name): table for table in catalog.tables}
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                if execution is not None:
                    _lock_schema_refresh_owner(cursor, execution)
                cursor.execute(
                    "SELECT CATALOG_VERSION FROM NL2SQL_SCHEMA_CATALOG_HEAD "
                    "WHERE HEAD_KEY = 'active' FOR UPDATE"
                )
                current = cursor.fetchone()
                current_version = int(current[0]) if current else 0
                if expected_version is not None and expected_version != current_version:
                    raise RuntimeError("採取中にカタログが更新されました。再取得してください。")
                version = current_version + 1
                for key in sorted(changed_keys | deleted_keys):
                    table = table_by_key.get(key) if key in changed_keys else None
                    if on_object_failed is None:
                        self._replace_schema_object(cursor, key, table, manifest.get(key, ""))
                        continue
                    cursor.execute("SAVEPOINT NL2SQL_SCHEMA_OBJECT")
                    try:
                        self._replace_schema_object(cursor, key, table, manifest.get(key, ""))
                    except import_module("oracledb").DatabaseError as exc:
                        if isinstance(exc, import_module("oracledb").OperationalError):
                            raise
                        # この対象だけを前の内容に戻す（接続が切れていれば、ここで全体が失敗する）。
                        cursor.execute("ROLLBACK TO SAVEPOINT NL2SQL_SCHEMA_OBJECT")
                        on_object_failed(key, exc)
                cursor.execute("DELETE FROM NL2SQL_SCHEMA_DEPENDENCIES")
                for dependency in catalog.view_dependencies:
                    cursor.execute(
                        "INSERT INTO NL2SQL_SCHEMA_DEPENDENCIES (OWNER_NAME, VIEW_NAME, "
                        "REFERENCED_OWNER, REFERENCED_NAME, REFERENCED_TYPE) VALUES "
                        "(:owner, :view_name, :referenced_owner, :referenced_name, "
                        ":referenced_type)",
                        dependency.model_dump(mode="json"),
                    )
                # head の件数も一覧と同じ規則で数える（古い snapshot の残りを数えない。#1710）。
                cursor.execute(
                    "SELECT COUNT(*), SUM(COLUMN_COUNT) "  # nosec B608 - 固定の条件
                    "FROM NL2SQL_SCHEMA_OBJECTS WHERE " + _VISIBLE_SNAPSHOT_OBJECT_SQL
                )
                counts = cursor.fetchone() or (0, 0)
                head_etag = hashlib.sha256(
                    f"{version}:{catalog.schema_fingerprint}".encode()
                ).hexdigest()
                head_binds = {
                    "version": version,
                    "fingerprint": catalog.schema_fingerprint,
                    "refreshed_at": catalog.refreshed_at,
                    "object_count": int(counts[0] or 0),
                    "column_count": int(counts[1] or 0),
                    "etag": head_etag,
                }
                if current:
                    cursor.execute(
                        "UPDATE NL2SQL_SCHEMA_CATALOG_HEAD SET CATALOG_VERSION = :version, "
                        "SCHEMA_FINGERPRINT = :fingerprint, REFRESHED_AT = :refreshed_at, "
                        "OBJECT_COUNT = :object_count, COLUMN_COUNT = :column_count, "
                        "ETAG = :etag, UPDATED_AT = SYSTIMESTAMP WHERE HEAD_KEY = 'active'",
                        head_binds,
                    )
                else:
                    cursor.execute(
                        "INSERT INTO NL2SQL_SCHEMA_CATALOG_HEAD (HEAD_KEY, CATALOG_VERSION, "
                        "SCHEMA_FINGERPRINT, REFRESHED_AT, OBJECT_COUNT, COLUMN_COUNT, ETAG) "
                        "VALUES ('active', :version, :fingerprint, :refreshed_at, "
                        ":object_count, :column_count, :etag)",
                        head_binds,
                    )
                self._bump_token(cursor, SCHEMA_NAMESPACE)
                connection.commit()
            except Exception:
                rollback = getattr(connection, "rollback", None)
                if callable(rollback):
                    rollback()
                raise
        return self.get_catalog_head()

    def save_refresh_job(
        self, job: SchemaRefreshJob, *, expected_owner: SchemaRefreshJob | None = None
    ) -> SchemaRefreshJob:
        payload = _canonical_json(job.model_dump(mode="json"))
        heartbeat_at = datetime.fromisoformat(job.heartbeat_at) if job.heartbeat_at else None
        lease_expires_at = (
            datetime.fromisoformat(job.lease_expires_at) if job.lease_expires_at else None
        )
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                if expected_owner is not None:
                    _lock_schema_refresh_owner(cursor, expected_owner)
                execute_with_clob(
                    cursor,
                    "MERGE INTO NL2SQL_SCHEMA_REFRESH_JOBS t USING (SELECT :job_id JOB_ID "
                    "FROM DUAL) s ON (t.JOB_ID = s.JOB_ID) WHEN MATCHED THEN UPDATE SET "
                    "t.STATUS = :status, t.WORKER_ID = :worker_id, "
                    "t.HEARTBEAT_AT = :heartbeat_at, t.LEASE_EXPIRES_AT = :lease_expires_at, "
                    "t.ATTEMPT_NO = :attempt, t.PAYLOAD_JSON = :payload, "
                    "t.UPDATED_AT = SYSTIMESTAMP "
                    "WHEN NOT MATCHED THEN INSERT (JOB_ID, STATUS, PAYLOAD_JSON) "
                    "VALUES (:job_id, :status, :payload)",
                    {
                        "job_id": job.job_id,
                        "status": job.status.value,
                        "worker_id": job.worker_id,
                        "heartbeat_at": heartbeat_at,
                        "lease_expires_at": lease_expires_at,
                        "attempt": job.attempt,
                        "payload": payload,
                    },
                )
                connection.commit()
            except Exception:
                connection.rollback()
                raise
        return job.model_copy(deep=True)

    def get_refresh_job(self, job_id: str) -> SchemaRefreshJob | None:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT PAYLOAD_JSON FROM NL2SQL_SCHEMA_REFRESH_JOBS WHERE JOB_ID = :job_id",
                {"job_id": job_id},
            )
            row = cursor.fetchone()
            raw = _read_lob(row[0]) if row else ""
        return SchemaRefreshJob.model_validate_json(raw) if raw else None

    def find_active_refresh_job(self) -> SchemaRefreshJob | None:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT PAYLOAD_JSON FROM NL2SQL_SCHEMA_REFRESH_JOBS "
                "WHERE STATUS IN ('pending', 'running') "
                "ORDER BY CREATED_AT, JOB_ID FETCH FIRST 1 ROWS ONLY"
            )
            row = cursor.fetchone()
            raw = _read_lob(row[0]) if row else ""
        record_repository("schema_refresh_active", rows=1 if row else 0)
        return SchemaRefreshJob.model_validate_json(raw) if raw else None

    def submit_refresh_job(
        self, job: SchemaRefreshJob, *, allow_coalesce: bool = True
    ) -> SchemaRefreshJob:
        """複数 API process の同時 submit も1件へ合流させる。DDL 追加は不要。"""

        payload = _canonical_json(job.model_dump(mode="json"))
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                cursor.execute("LOCK TABLE NL2SQL_SCHEMA_REFRESH_JOBS IN EXCLUSIVE MODE")
                cursor.execute(
                    "SELECT PAYLOAD_JSON FROM NL2SQL_SCHEMA_REFRESH_JOBS "
                    "WHERE STATUS IN ('pending', 'running') "
                    "ORDER BY CREATED_AT, JOB_ID FETCH FIRST 1 ROWS ONLY"
                )
                row = cursor.fetchone()
                if row is not None:
                    if not allow_coalesce:
                        raise SchemaRefreshActiveJobConflict()
                    active = SchemaRefreshJob.model_validate_json(_read_lob(row[0]))
                    coalesced = _coalesce_pending_refresh_job(active, job)
                    if coalesced != active:
                        execute_with_clob(
                            cursor,
                            "UPDATE NL2SQL_SCHEMA_REFRESH_JOBS SET STATUS = :status, "
                            "PAYLOAD_JSON = :payload, UPDATED_AT = SYSTIMESTAMP "
                            "WHERE JOB_ID = :job_id",
                            {
                                "job_id": coalesced.job_id,
                                "status": coalesced.status.value,
                                "payload": _canonical_json(coalesced.model_dump(mode="json")),
                            },
                        )
                    connection.commit()
                    record_repository("schema_refresh_submit", statements=2, rows=1)
                    return coalesced
                execute_with_clob(
                    cursor,
                    "INSERT INTO NL2SQL_SCHEMA_REFRESH_JOBS "
                    "(JOB_ID, STATUS, PAYLOAD_JSON) VALUES (:job_id, :status, :payload)",
                    {
                        "job_id": job.job_id,
                        "status": job.status.value,
                        "payload": payload,
                    },
                )
                connection.commit()
            except Exception:
                rollback = getattr(connection, "rollback", None)
                if callable(rollback):
                    rollback()
                raise
        record_repository("schema_refresh_submit", statements=3, rows=1)
        return job.model_copy(deep=True)

    def claim_refresh_job(
        self,
        *,
        worker_id: str,
        lease_seconds: float,
        job_id: str | None = None,
    ) -> SchemaRefreshJob | None:
        now = datetime.now(UTC)
        lease_expires_at = datetime.fromtimestamp(now.timestamp() + max(30.0, lease_seconds), UTC)
        predicate = (
            "(STATUS = 'pending' OR (STATUS = 'running' AND "
            "(LEASE_EXPIRES_AT IS NULL OR LEASE_EXPIRES_AT <= SYSTIMESTAMP)))"
        )
        binds: dict[str, Any] = {
            "worker_id": worker_id,
            "heartbeat_at": now,
            "lease_expires_at": lease_expires_at,
        }
        if job_id is not None:
            predicate += " AND JOB_ID = :job_id"
            binds["job_id"] = job_id
        select_sql = (
            "SELECT JOB_ID, PAYLOAD_JSON FROM NL2SQL_SCHEMA_REFRESH_JOBS WHERE "  # nosec B608
            + predicate
            + " ORDER BY CREATED_AT, JOB_ID FOR UPDATE SKIP LOCKED"
        )
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                # Oracle は row_limiting_clause と FOR UPDATE の併用を許可しない。
                # SKIP LOCKED は fetch 時に行を lock するため、driver の内部 fetch も
                # 1 行へ絞り、先頭の claim 対象だけを lock する。
                cursor.prefetchrows = 0
                cursor.arraysize = 1
                select_binds = {"job_id": job_id} if job_id is not None else {}
                cursor.execute(select_sql, select_binds)
                row = cursor.fetchone()
                if row is None:
                    connection.commit()
                    return None
                current = SchemaRefreshJob.model_validate_json(_read_lob(row[1]))
                claimed = current.model_copy(
                    update={
                        "status": SchemaRefreshJobStatus.RUNNING,
                        "started_at": current.started_at or now.isoformat(),
                        "worker_id": worker_id,
                        "heartbeat_at": now.isoformat(),
                        "lease_expires_at": lease_expires_at.isoformat(),
                        "attempt": current.attempt + 1,
                    }
                )
                execute_with_clob(
                    cursor,
                    "UPDATE NL2SQL_SCHEMA_REFRESH_JOBS SET STATUS = 'running', "
                    "WORKER_ID = :worker_id, HEARTBEAT_AT = :heartbeat_at, "
                    "LEASE_EXPIRES_AT = :lease_expires_at, ATTEMPT_NO = ATTEMPT_NO + 1, "
                    "PAYLOAD_JSON = :payload, UPDATED_AT = SYSTIMESTAMP WHERE JOB_ID = :job_id",
                    {
                        **binds,
                        "job_id": str(row[0]),
                        "payload": _canonical_json(claimed.model_dump(mode="json")),
                    },
                )
                connection.commit()
                return claimed
            except Exception:
                connection.rollback()
                raise

    def claim_document(
        self,
        collection: str,
        *,
        worker_id: str,
        lease_seconds: float,
        entity_id: str | None = None,
        exclusive: bool = False,
    ) -> dict[str, Any] | None:
        now = datetime.now(UTC)
        predicate = "COLLECTION = :collection AND STATUS IN ('pending', 'running')"
        select_binds: dict[str, Any] = {"collection": collection}
        if entity_id is not None:
            predicate += " AND ENTITY_ID = :entity_id"
            select_binds["entity_id"] = entity_id
        select_sql = (
            "SELECT ENTITY_ID, PAYLOAD_JSON, PROFILE_ID FROM NL2SQL_STATE_DOCUMENTS "  # nosec B608
            "WHERE " + predicate + " ORDER BY CREATED_AT, ENTITY_ID FOR UPDATE SKIP LOCKED"
        )
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                if exclusive:
                    # 同 collection の別 job も含め短い claim transaction だけ直列化する。
                    # Oracle/SDK 呼び出しはこの lock の外で行う。
                    cursor.execute("LOCK TABLE NL2SQL_STATE_DOCUMENTS IN EXCLUSIVE MODE")
                    cursor.execute(
                        "SELECT PAYLOAD_JSON FROM NL2SQL_STATE_DOCUMENTS "
                        "WHERE COLLECTION = :collection AND STATUS = 'running'",
                        {"collection": collection},
                    )
                    if any(
                        _state_document_matches_fence(
                            json.loads(_read_lob(item[0])), {}, require_live_lease=True
                        )
                        for item in cursor.fetchall()
                    ):
                        connection.rollback()
                        return None
                # Oracle は row_limiting_clause と FOR UPDATE の併用を許可しない。
                # SKIP LOCKED は fetch 時に行を lock するため、driver の内部 fetch も
                # 小さく絞り、claim 候補だけを短時間 lock する。
                cursor.prefetchrows = 0
                cursor.arraysize = 25
                cursor.execute(select_sql, select_binds)
                for row in cursor.fetchmany(25):
                    current = cast(dict[str, Any], json.loads(_read_lob(row[1])))
                    if not _state_document_claimable(current, now):
                        continue
                    claimed = _claimed_state_document(
                        current,
                        worker_id=worker_id,
                        lease_seconds=lease_seconds,
                        now=now,
                    )
                    payload_json = _canonical_json(claimed)
                    etag = hashlib.sha256(payload_json.encode()).hexdigest()
                    execute_with_clob(
                        cursor,
                        "UPDATE NL2SQL_STATE_DOCUMENTS SET PROFILE_ID = :profile_id, "
                        "STATUS = 'running', VERSION_NO = VERSION_NO + 1, ETAG = :etag, "
                        "PAYLOAD_JSON = :payload, UPDATED_AT = SYSTIMESTAMP "
                        "WHERE COLLECTION = :collection AND ENTITY_ID = :entity_id",
                        {
                            "collection": collection,
                            "entity_id": str(row[0]),
                            "profile_id": str(row[2] or ""),
                            "etag": etag,
                            "payload": payload_json,
                        },
                    )
                    self._bump_token_and_commit(connection, cursor, STATE_NAMESPACE)
                    return claimed
                connection.commit()
                return None
            except Exception:
                connection.rollback()
                raise

    def patch_document_if_current(
        self,
        collection: str,
        entity_id: str,
        updates: Mapping[str, Any],
        *,
        expected: Mapping[str, Any],
        status: str = "",
        require_live_lease: bool = False,
        upserts: Sequence[tuple[str, str, Mapping[str, Any], str, str]] = (),
        deletes: Sequence[tuple[str, str]] = (),
    ) -> dict[str, Any] | None:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                cursor.execute(
                    "SELECT PAYLOAD_JSON, PROFILE_ID, STATUS FROM NL2SQL_STATE_DOCUMENTS "
                    "WHERE COLLECTION = :collection AND ENTITY_ID = :entity_id FOR UPDATE",
                    {"collection": collection, "entity_id": entity_id},
                )
                row = cursor.fetchone()
                current = json.loads(_read_lob(row[0])) if row else None
                if current is None or not _state_document_matches_fence(
                    current,
                    expected,
                    require_live_lease=require_live_lease,
                ):
                    connection.rollback()
                    return None
                updated = {**current, **copy.deepcopy(dict(updates))}
                _write_state_document(
                    cursor,
                    collection,
                    entity_id,
                    updated,
                    str(row[1] or ""),
                    status or str(row[2] or ""),
                )
                for item_collection, item_id in deletes:
                    cursor.execute(
                        "DELETE FROM NL2SQL_STATE_DOCUMENTS "
                        "WHERE COLLECTION = :collection AND ENTITY_ID = :entity_id",
                        {"collection": item_collection, "entity_id": item_id},
                    )
                for item_collection, item_id, payload, profile_id, item_status in upserts:
                    _write_state_document(
                        cursor, item_collection, item_id, payload, profile_id, item_status
                    )
                for item_collection, _item_id in deletes:
                    if item_collection in {"jobs", "history"}:
                        release_deleted_bodies(
                            cursor, "jobs" if item_collection == "jobs" else "history"
                        )
                self._bump_token_and_commit(connection, cursor, STATE_NAMESPACE)
                confirm_saved_body(collection, updated)
                for item_collection, _item_id, item, _profile, _status in upserts:
                    confirm_saved_body(item_collection, item)
                return updated
            except Exception:
                connection.rollback()
                raise

    def put_document(
        self,
        collection: str,
        entity_id: str,
        payload: Mapping[str, Any],
        *,
        profile_id: str = "",
        status: str = "",
    ) -> None:
        payload_json = _canonical_json(dict(payload))
        etag = hashlib.sha256(payload_json.encode()).hexdigest()
        with self._connection_factory() as connection, connection.cursor() as cursor:
            execute_with_clob(
                cursor,
                "MERGE INTO NL2SQL_STATE_DOCUMENTS t USING (SELECT :collection COLLECTION, "
                ":entity_id ENTITY_ID FROM DUAL) s ON (t.COLLECTION = s.COLLECTION AND "
                "t.ENTITY_ID = s.ENTITY_ID) WHEN MATCHED THEN UPDATE SET "
                "t.PROFILE_ID = :profile_id, t.STATUS = :status, t.VERSION_NO = "
                "t.VERSION_NO + 1, t.ETAG = :etag, t.PAYLOAD_JSON = :payload, "
                "t.UPDATED_AT = SYSTIMESTAMP WHEN NOT MATCHED THEN INSERT "
                "(COLLECTION, ENTITY_ID, PROFILE_ID, STATUS, VERSION_NO, ETAG, PAYLOAD_JSON) "
                "VALUES (:collection, :entity_id, :profile_id, :status, 1, :etag, :payload)",
                {
                    "collection": collection,
                    "entity_id": entity_id,
                    "profile_id": profile_id,
                    "status": status,
                    "etag": etag,
                    "payload": payload_json,
                },
            )
            register_state_document(cursor, collection, entity_id, payload)
            self._bump_token_and_commit(connection, cursor, STATE_NAMESPACE)
            confirm_saved_body(collection, payload)

    def patch_document(
        self,
        collection: str,
        entity_id: str,
        updates: Mapping[str, Any],
        *,
        profile_id: str = "",
        status: str = "",
    ) -> dict[str, Any] | None:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            try:
                cursor.execute(
                    "SELECT PAYLOAD_JSON, PROFILE_ID, STATUS FROM NL2SQL_STATE_DOCUMENTS "
                    "WHERE COLLECTION = :collection AND ENTITY_ID = :entity_id FOR UPDATE",
                    {"collection": collection, "entity_id": entity_id},
                )
                row = cursor.fetchone()
                if row is None:
                    connection.rollback()
                    return None
                current_payload = cast(dict[str, Any], json.loads(_read_lob(row[0])))
                current_payload.update(copy.deepcopy(dict(updates)))
                payload_json = _canonical_json(current_payload)
                etag = hashlib.sha256(payload_json.encode()).hexdigest()
                execute_with_clob(
                    cursor,
                    "UPDATE NL2SQL_STATE_DOCUMENTS SET PROFILE_ID = :profile_id, "
                    "STATUS = :status, VERSION_NO = VERSION_NO + 1, ETAG = :etag, "
                    "PAYLOAD_JSON = :payload, UPDATED_AT = SYSTIMESTAMP "
                    "WHERE COLLECTION = :collection AND ENTITY_ID = :entity_id",
                    {
                        "collection": collection,
                        "entity_id": entity_id,
                        "profile_id": profile_id or str(row[1] or ""),
                        "status": status
                        or _state_document_status_value(
                            collection,
                            current_payload,
                            str(row[2] or ""),
                        ),
                        "etag": etag,
                        "payload": payload_json,
                    },
                )
                register_state_document(cursor, collection, entity_id, current_payload)
                self._bump_token_and_commit(connection, cursor, STATE_NAMESPACE)
                confirm_saved_body(collection, current_payload)
                return current_payload
            except Exception:
                connection.rollback()
                raise

    def update_document(
        self,
        collection: str,
        entity_id: str,
        mutate: Callable[[dict[str, Any]], Mapping[str, Any]],
    ) -> dict[str, Any]:
        """行を lock して最新の内容を読み、`mutate` の結果を保存する（無ければ空から作る。#7594）。

        1 つの文書に別々の項目を持つとき、読んでから書くまでに別の worker が保存した項目を、
        前の内容で戻さないために使う。
        """
        with self._connection_factory() as connection, connection.cursor() as cursor:
            keys = {"collection": collection, "entity_id": entity_id}
            try:
                # 行が無いと lock できない。先に空の行を作る（同時に作った側は、相手の確定を待って
                # 一意制約の違反になるので、そのまま相手の行を lock する）。
                with suppress(import_module("oracledb").IntegrityError):
                    cursor.execute(
                        "INSERT INTO NL2SQL_STATE_DOCUMENTS "
                        "(COLLECTION, ENTITY_ID, VERSION_NO, ETAG, PAYLOAD_JSON) "
                        "SELECT :collection, :entity_id, 1, '-', '{}' FROM DUAL WHERE NOT EXISTS "
                        "(SELECT 1 FROM NL2SQL_STATE_DOCUMENTS "
                        "WHERE COLLECTION = :collection AND ENTITY_ID = :entity_id)",
                        keys,
                    )
                cursor.execute(
                    "SELECT PAYLOAD_JSON, PROFILE_ID, STATUS FROM NL2SQL_STATE_DOCUMENTS "
                    "WHERE COLLECTION = :collection AND ENTITY_ID = :entity_id FOR UPDATE",
                    keys,
                )
                row = cursor.fetchone()
                updated = dict(mutate(json.loads(_read_lob(row[0]))))
                _write_state_document(
                    cursor, collection, entity_id, updated, str(row[1] or ""), str(row[2] or "")
                )
                self._bump_token_and_commit(connection, cursor, STATE_NAMESPACE)
                confirm_saved_body(collection, updated)
                return updated
            except Exception:
                connection.rollback()
                raise

    def get_document(self, collection: str, entity_id: str) -> dict[str, Any] | None:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT PAYLOAD_JSON FROM NL2SQL_STATE_DOCUMENTS "
                "WHERE COLLECTION = :collection AND ENTITY_ID = :entity_id",
                {"collection": collection, "entity_id": entity_id},
            )
            row = cursor.fetchone()
            raw = _read_lob(row[0]) if row else ""
        record_repository(
            "state_document_detail",
            rows=1 if row else 0,
            clob_collection=collection,
            clob_bytes=len(raw.encode("utf-8")),
        )
        return cast(dict[str, Any], json.loads(raw)) if raw else None

    def get_documents(
        self, keys: Sequence[tuple[str, str]]
    ) -> dict[tuple[str, str], dict[str, Any]]:
        """複数の文書を 1 回の往復で読む（無いものは結果に含めない。#830）。"""
        unique = list(dict.fromkeys(keys))
        if not unique:
            return {}
        binds: dict[str, str] = {}
        conditions: list[str] = []
        for index, (collection, entity_id) in enumerate(unique):
            binds[f"collection_{index}"] = collection
            binds[f"entity_id_{index}"] = entity_id
            conditions.append(
                f"(COLLECTION = :collection_{index} AND ENTITY_ID = :entity_id_{index})"
            )
        raw_by_key: dict[tuple[str, str], str] = {}
        with self._connection_factory() as connection, connection.cursor() as cursor:
            # 条件は固定の fragment と bind だけで組み立てる。
            cursor.execute(
                "SELECT COLLECTION, ENTITY_ID, PAYLOAD_JSON FROM NL2SQL_STATE_DOCUMENTS "  # nosec B608
                "WHERE " + " OR ".join(conditions),
                binds,
            )
            for row in cursor.fetchall():
                raw_by_key[(str(row[0]), str(row[1]))] = _read_lob(row[2])
        record_repository("state_document_batch", rows=len(raw_by_key))
        return {
            key: cast(dict[str, Any], json.loads(raw)) for key, raw in raw_by_key.items() if raw
        }

    def delete_document(self, collection: str, entity_id: str) -> None:
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.execute(
                "DELETE FROM NL2SQL_STATE_DOCUMENTS WHERE COLLECTION = :collection "
                "AND ENTITY_ID = :entity_id",
                {"collection": collection, "entity_id": entity_id},
            )
            if collection in {"jobs", "history"}:
                release_deleted_bodies(cursor, "jobs" if collection == "jobs" else "history")
            self._bump_token_and_commit(connection, cursor, STATE_NAMESPACE)

    def list_documents(
        self,
        collection: str,
        *,
        limit: int,
        profile_id: str = "",
        status: str = "",
        payload_filters: Mapping[str, str] | None = None,
    ) -> list[dict[str, Any]]:
        where = ["COLLECTION = :collection"]
        binds: dict[str, Any] = {"collection": collection, "limit": limit}
        if profile_id:
            where.append("PROFILE_ID = :profile_id")
            binds["profile_id"] = profile_id
        if status:
            where.append("STATUS = :status")
            binds["status"] = status
        where.extend(_payload_filter_predicates(payload_filters, binds))
        sql = (
            "SELECT PAYLOAD_JSON FROM NL2SQL_STATE_DOCUMENTS WHERE "  # nosec B608
            + " AND ".join(where)
            + f" ORDER BY {_state_document_sort_sql(collection)} DESC, "  # nosec B608
            "ENTITY_ID DESC FETCH FIRST :limit ROWS ONLY"
        )
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.execute(sql, binds)
            rows = cursor.fetchall()
            raw_rows = [_read_lob(row[0]) for row in rows]
        record_repository(
            "state_document_list",
            rows=len(rows),
            clob_collection=collection,
            clob_bytes=sum(len(raw.encode("utf-8")) for raw in raw_rows),
        )
        return [cast(dict[str, Any], json.loads(raw)) for raw in raw_rows]

    def _state_document_where(
        self,
        collection: str,
        *,
        profile_id: str,
        status: str,
        query: str,
        payload_filters: Mapping[str, str] | None,
        profile_ids: Iterable[str] | None,
        payload_any_filters: Mapping[str, str] | None = None,
        payload_exclude_filters: Mapping[str, str] | None = None,
        payload_present_filters: Mapping[str, bool] | None = None,
        created_since: str = "",
    ) -> tuple[list[str], dict[str, Any]] | None:
        """`list_documents_page` / `count_documents` の WHERE と bind（対象が空なら None）。"""
        where = ["COLLECTION = :collection"]
        filter_binds: dict[str, Any] = {"collection": collection}
        if profile_id:
            where.append("PROFILE_ID = :profile_id")
            filter_binds["profile_id"] = profile_id
        elif profile_ids is not None:
            scoped_profile_ids = sorted(_normalize_profile_id_filter(profile_ids) or set())
            if not scoped_profile_ids:
                return None
            profile_binds: list[str] = []
            for index, scoped_profile_id in enumerate(scoped_profile_ids):
                bind_name = f"profile_id_{index}"
                profile_binds.append(f":{bind_name}")
                filter_binds[bind_name] = scoped_profile_id
            where.append(f"PROFILE_ID IN ({', '.join(profile_binds)})")  # nosec B608
        if status:
            where.append("STATUS = :status")
            filter_binds["status"] = status
        if query.strip():
            if collection == "history":
                where.append(
                    _any_column_matches(
                        *(
                            f"JSON_VALUE(PAYLOAD_JSON, '$.{field}' "
                            "RETURNING VARCHAR2(4000) NULL ON ERROR)"
                            for field in _HISTORY_QUERY_FIELDS
                        )
                    )
                )
                filter_binds["query"] = match_key(query)
            else:
                where.append("DBMS_LOB.INSTR(LOWER(PAYLOAD_JSON), LOWER(:query)) > 0")
                filter_binds["query"] = query.strip()
        where.extend(_payload_filter_predicates(payload_filters, filter_binds))
        where.extend(_payload_any_filter_predicates(payload_any_filters, filter_binds))
        where.extend(_payload_exclude_filter_predicates(payload_exclude_filters, filter_binds))
        where.extend(_payload_present_filter_predicates(payload_present_filters))
        if created_since:
            # 実行日時（UTC の ISO 8601 の文字列）が期間の開始以後（#1955）。
            # 並べ替えと同じ式で比べる。
            where.append(f"{_state_document_sort_sql(collection)} >= :created_since")  # nosec B608
            filter_binds["created_since"] = created_since
        return where, filter_binds

    def count_documents(
        self,
        collection: str,
        *,
        profile_id: str = "",
        status: str = "",
        query: str = "",
        payload_filters: Mapping[str, str] | None = None,
        payload_any_filters: Mapping[str, str] | None = None,
        payload_exclude_filters: Mapping[str, str] | None = None,
        profile_ids: Iterable[str] | None = None,
        payload_present_filters: Mapping[str, bool] | None = None,
        created_since: str = "",
    ) -> int:
        filtered = self._state_document_where(
            collection,
            profile_id=profile_id,
            status=status,
            query=query,
            payload_filters=payload_filters,
            payload_any_filters=payload_any_filters,
            payload_exclude_filters=payload_exclude_filters,
            profile_ids=profile_ids,
            payload_present_filters=payload_present_filters,
            created_since=created_since,
        )
        if filtered is None:
            return 0
        where, filter_binds = filtered
        count_sql = (
            "SELECT COUNT(*) FROM NL2SQL_STATE_DOCUMENTS WHERE "  # nosec B608
            + " AND ".join(where)
        )
        with self._connection_factory() as connection, connection.cursor() as db_cursor:
            db_cursor.execute(count_sql, filter_binds)
            count_row = db_cursor.fetchone()
        record_repository("state_document_count", rows=1)
        return int(count_row[0] or 0) if count_row else 0

    def list_documents_page(
        self,
        collection: str,
        *,
        cursor: str | None,
        limit: int,
        profile_id: str = "",
        status: str = "",
        query: str = "",
        payload_filters: Mapping[str, str] | None = None,
        payload_any_filters: Mapping[str, str] | None = None,
        payload_exclude_filters: Mapping[str, str] | None = None,
        profile_ids: Iterable[str] | None = None,
        payload_present_filters: Mapping[str, bool] | None = None,
        created_since: str = "",
        sort_key: str = "created_at",
        direction: str = "desc",
        offset: int | None = None,
        list_sort: ListSort | None = None,
    ) -> tuple[list[dict[str, Any]], str | None, int]:
        sort_key, direction = normalize_state_document_sort(collection, sort_key, direction)
        # offset を渡したときは任意のページを返し、カーソルは使わない（#1891）。
        decoded = decode_keyset_cursor(cursor, 2) if offset is None else None
        filtered = self._state_document_where(
            collection,
            profile_id=profile_id,
            status=status,
            query=query,
            payload_filters=payload_filters,
            payload_any_filters=payload_any_filters,
            payload_exclude_filters=payload_exclude_filters,
            profile_ids=profile_ids,
            payload_present_filters=payload_present_filters,
            created_since=created_since,
        )
        if filtered is None:
            return [], None, 0
        where, filter_binds = filtered
        count_predicate = " AND ".join(where)
        count_sql = f"SELECT COUNT(*) FROM NL2SQL_STATE_DOCUMENTS WHERE {count_predicate}"  # nosec B608
        page_binds = dict(filter_binds)
        sort_expr = _state_document_sort_sql(collection, sort_key)
        # 並べ替えと keyset の比較は同じ順序で行う。質問の文は日本語の辞書順（JAPANESE_M）で
        # 並べ、セッションの NLS_SORT / NLS_COMP に左右されないよう、ORDER BY と「次のページ」の
        # 条件の両方を同じ NLSSORT の値（RAW）で比べる
        # （ずれると行が抜けたり重なったりする。#1764・#1777）。
        if sort_key == "question":
            nls_sort = f"'NLS_SORT={HISTORY_QUESTION_NLS_SORT}'"
            order_expr = f"NLSSORT({sort_expr}, {nls_sort})"
            after_expr = f"NLSSORT(:after_sort_key, {nls_sort})"
        else:
            order_expr = sort_expr
            after_expr = ":after_sort_key"
        descending = direction == "desc"
        compare = "<" if descending else ">"
        order = "DESC" if descending else "ASC"
        if decoded:
            where.append(
                f"({order_expr} {compare} {after_expr} OR "  # nosec B608
                f"({order_expr} = {after_expr} AND ENTITY_ID {compare} :after_entity_id))"
            )
            page_binds["after_sort_key"] = decoded[0]
            page_binds["after_entity_id"] = decoded[1]
        page_predicate = " AND ".join(where)
        order_by = f"{order_expr} {order}, ENTITY_ID {order}"
        if offset is not None:
            order_by = sort_order_by_sql(list_sort, HISTORY_LIST_SORT_SQL, default=order_by)
            # 任意のページ: 同じ順（同じ値は ENTITY_ID で順を決める）のまま飛ばして取る。
            fetch_sql = offset_fetch_clause()
            page_binds.update(offset_fetch_binds(offset=offset, limit=limit))
        else:
            # keyset: 1 件多く取って続きの有無を決める。
            fetch_sql = "FETCH FIRST :limit ROWS ONLY"
            page_binds["limit"] = limit + 1
        page_sql = (
            f"SELECT PAYLOAD_JSON, {sort_expr} AS SORT_KEY, ENTITY_ID "  # nosec B608
            "FROM NL2SQL_STATE_DOCUMENTS WHERE "
            + page_predicate
            + f" ORDER BY {order_by} "  # nosec B608
            + fetch_sql
        )
        with self._connection_factory() as connection, connection.cursor() as db_cursor:
            db_cursor.execute(count_sql, filter_binds)
            count_row = db_cursor.fetchone()
            total = int(count_row[0] or 0) if count_row else 0
            db_cursor.execute(page_sql, page_binds)
            rows = db_cursor.fetchall()
            has_more = offset is None and len(rows) > limit
            rows = rows[:limit]
            raw_rows = [_read_lob(row[0]) for row in rows]
        items = [cast(dict[str, Any], json.loads(raw)) for raw in raw_rows]
        record_repository(
            "state_document_page",
            statements=2,
            rows=len(rows) + 1,
            clob_collection=collection,
            clob_bytes=sum(len(raw.encode("utf-8")) for raw in raw_rows),
        )
        next_cursor = None
        if has_more and rows:
            next_cursor = encode_keyset_cursor(str(rows[-1][1]), str(rows[-1][2]))
        return items, next_cursor, total

    def _load_catalog_subset(self, owner: str, object_name: str) -> SchemaCatalog:
        binds = {"owner": owner, "object_name": object_name}
        with self._connection_factory() as connection, connection.cursor() as cursor:
            configure_clob_fetch_as_text(cursor)
            cursor.execute(
                "SELECT OWNER_NAME, OBJECT_NAME, OBJECT_TYPE, LOGICAL_NAME, COMMENTS, "
                "ROW_COUNT, DETAIL_JSON FROM NL2SQL_SCHEMA_OBJECTS WHERE OWNER_NAME = :owner "
                "AND OBJECT_NAME = :object_name",
                binds,
            )
            object_row = cursor.fetchone()
            if object_row is None:
                return SchemaCatalog(refreshed_at="", tables=[])
            object_row = (*object_row[:6], _read_lob(object_row[6]) if object_row[6] else "")
            cursor.execute(
                "SELECT COLUMN_NAME, LOGICAL_NAME, DATA_TYPE, NULLABLE, COMMENTS, "
                "SAMPLE_VALUES_JSON, DETAIL_JSON FROM NL2SQL_SCHEMA_COLUMNS "
                "WHERE OWNER_NAME = :owner "
                "AND OBJECT_NAME = :object_name ORDER BY COLUMN_POSITION",
                binds,
            )
            column_rows = cursor.fetchall()
            cursor.execute(
                "SELECT CONSTRAINT_TEXT, PAYLOAD_JSON FROM NL2SQL_SCHEMA_CONSTRAINTS "
                "WHERE OWNER_NAME = :owner AND OBJECT_NAME = :object_name "
                "ORDER BY CONSTRAINT_NAME",
                binds,
            )
            constraint_rows = cursor.fetchall()
            cursor.execute(
                "SELECT OWNER_NAME, VIEW_NAME, REFERENCED_OWNER, REFERENCED_NAME, "
                "REFERENCED_TYPE FROM NL2SQL_SCHEMA_DEPENDENCIES WHERE OWNER_NAME = :owner "
                "AND VIEW_NAME = :object_name ORDER BY REFERENCED_OWNER, REFERENCED_NAME",
                binds,
            )
            dependency_rows = cursor.fetchall()
            column_rows = [
                (
                    *row[:5],
                    _read_lob(row[5]) if row[5] else "",
                    _read_lob(row[6]) if row[6] else "",
                )
                for row in column_rows
            ]
            constraint_rows = [
                (row[0], _read_lob(row[1]) if row[1] else "") for row in constraint_rows
            ]
        detail_clob_bytes = sum(len(row[5].encode("utf-8")) for row in column_rows if row[5]) + sum(
            len(row[1].encode("utf-8")) for row in constraint_rows if row[1]
        )
        record_repository(
            "schema_detail",
            statements=4,
            rows=1 + len(column_rows) + len(constraint_rows) + len(dependency_rows),
            clob_collection="schema",
            clob_bytes=detail_clob_bytes,
        )
        table = SchemaTable(
            owner=str(object_row[0]),
            table_name=str(object_row[1]),
            table_type=str(object_row[2]).lower(),
            logical_name=str(object_row[3] or object_row[1]),
            comment=str(object_row[4] or ""),
            row_count=int(object_row[5]) if object_row[5] is not None else None,
            columns=[
                SchemaColumn(
                    column_name=str(row[0]),
                    logical_name=str(row[1] or row[0]),
                    data_type=str(row[2]),
                    nullable=bool(row[3]),
                    comment=str(row[4] or ""),
                    sample_values=json.loads(row[5]) if row[5] else [],
                    **_schema_detail_fields(row[6]),
                )
                for row in column_rows
            ],
            **_schema_detail_fields(object_row[6]),
            constraints=[str(row[0] or "") for row in constraint_rows],
            constraint_details=[
                SchemaConstraintDetail.model_validate(json.loads(row[1])) for row in constraint_rows
            ],
        )
        dependencies = [
            SchemaViewDependency(
                owner=str(row[0]),
                view_name=str(row[1]),
                referenced_owner=str(row[2]),
                referenced_name=str(row[3]),
                referenced_type=str(row[4]),
            )
            for row in dependency_rows
        ]
        return SchemaCatalog(refreshed_at="", tables=[table], view_dependencies=dependencies)

    def _replace_schema_object(
        self, cursor: Any, key: tuple[str, str], table: SchemaTable | None, last_ddl_at: str
    ) -> None:
        """1 つの対象の保存済みの内容を消し、`table` があれば入れ直す。"""
        cursor.execute(
            "DELETE FROM NL2SQL_STATE_DOCUMENTS WHERE COLLECTION=:collection AND ENTITY_ID=:id",
            {"collection": MANAGEMENT_SAMPLE_COLLECTION, "id": management_sample_id(*key)},
        )
        binds = {"owner": key[0], "object_name": key[1]}
        cursor.execute(
            "DELETE FROM NL2SQL_SCHEMA_COLUMNS WHERE OWNER_NAME = :owner "
            "AND OBJECT_NAME = :object_name",
            binds,
        )
        cursor.execute(
            "DELETE FROM NL2SQL_SCHEMA_CONSTRAINTS WHERE OWNER_NAME = :owner "
            "AND OBJECT_NAME = :object_name",
            binds,
        )
        cursor.execute(
            "DELETE FROM NL2SQL_SCHEMA_OBJECTS WHERE OWNER_NAME = :owner "
            "AND OBJECT_NAME = :object_name",
            binds,
        )
        if table is not None:
            self._insert_schema_table(cursor, table, last_ddl_at)

    def _insert_schema_table(self, cursor: Any, table: SchemaTable, last_ddl_at: str) -> None:
        execute_with_clob(
            cursor,
            "INSERT INTO NL2SQL_SCHEMA_OBJECTS (OWNER_NAME, OBJECT_NAME, OBJECT_TYPE, "
            "LOGICAL_NAME, COMMENTS, ROW_COUNT, COLUMN_COUNT, LAST_DDL_AT, DETAIL_JSON) VALUES "
            "(:owner, :object_name, :object_type, :logical_name, :comments, :row_count, "
            ":column_count, :last_ddl_at, :detail)",
            {
                "owner": table.owner,
                "object_name": table.table_name,
                "object_type": table.table_type.upper(),
                "logical_name": table.logical_name,
                "comments": table.comment,
                "row_count": table.row_count,
                "column_count": len(table.columns),
                "last_ddl_at": last_ddl_at,
                "detail": _schema_object_detail_json(table),
            },
        )
        for position, column in enumerate(table.columns, start=1):
            execute_with_clob(
                cursor,
                "INSERT INTO NL2SQL_SCHEMA_COLUMNS (OWNER_NAME, OBJECT_NAME, COLUMN_NAME, "
                "COLUMN_POSITION, LOGICAL_NAME, DATA_TYPE, NULLABLE, COMMENTS, "
                "SAMPLE_VALUES_JSON, DETAIL_JSON) VALUES (:owner, :object_name, :column_name, "
                ":position, :logical_name, :data_type, :nullable, :comments, :samples, :detail)",
                {
                    "owner": table.owner,
                    "object_name": table.table_name,
                    "column_name": column.column_name,
                    "position": position,
                    "logical_name": column.logical_name,
                    "data_type": column.data_type,
                    "nullable": 1 if column.nullable else 0,
                    "comments": column.comment,
                    "samples": _canonical_json(column.sample_values),
                    "detail": _schema_column_detail_json(column),
                },
            )
        for detail_index, detail in enumerate(table.constraint_details):
            constraint_text = (
                table.constraints[detail_index]
                if detail_index < len(table.constraints)
                else detail.constraint_name
            )
            execute_with_clob(
                cursor,
                "INSERT INTO NL2SQL_SCHEMA_CONSTRAINTS (OWNER_NAME, OBJECT_NAME, "
                "CONSTRAINT_NAME, CONSTRAINT_TEXT, PAYLOAD_JSON) VALUES "
                "(:owner, :object_name, :constraint_name, :constraint_text, :payload)",
                {
                    "owner": table.owner,
                    "object_name": table.table_name,
                    "constraint_name": detail.constraint_name,
                    "constraint_text": constraint_text,
                    "payload": _canonical_json(detail.model_dump(mode="json")),
                },
            )

    @staticmethod
    def _summary_from_row(row: Sequence[Any]) -> ProfileSummary:
        return ProfileSummary(
            id=str(row[0]),
            name=str(row[1]),
            category=str(row[2] or ""),
            description=str(row[3] or ""),
            archived=bool(row[4]),
            allowed_table_count=int(row[5] or 0),
            allowed_view_count=int(row[6] or 0),
            glossary_count=int(row[7] or 0),
            few_shot_count=int(row[8] or 0),
            version=int(row[9]),
            etag=str(row[10]),
            updated_at=str(row[11]),
        )

    @staticmethod
    def _profile_binds(
        profile: Nl2SqlProfile,
        payload: Mapping[str, Any],
        version: int,
        etag: str,
        updated_at: str,
    ) -> dict[str, Any]:
        return {
            "profile_id": profile.id,
            "name": profile.name,
            "category": profile.category,
            "description": profile.description,
            "archived": 1 if profile.archived else 0,
            "allowed_table_count": len(profile.allowed_tables),
            "allowed_view_count": len(profile.allowed_views),
            "glossary_count": len(profile.glossary),
            "few_shot_count": len(profile.few_shot_examples),
            "version": version,
            "etag": etag,
            "payload": _canonical_json(payload),
            # Bind a native datetime so TIMESTAMP WITH TIME ZONE writes never
            # depend on the Oracle session's NLS timestamp format.
            "updated_at": datetime.fromisoformat(updated_at),
        }

    @staticmethod
    def _profile_insert_sql() -> str:
        return (
            "INSERT INTO NL2SQL_PROFILES (PROFILE_ID, NAME, CATEGORY, DESCRIPTION, ARCHIVED, "
            "ALLOWED_TABLE_COUNT, ALLOWED_VIEW_COUNT, GLOSSARY_COUNT, FEW_SHOT_COUNT, "
            "VERSION_NO, ETAG, PAYLOAD_JSON, UPDATED_AT) VALUES (:profile_id, :name, "
            ":category, :description, :archived, :allowed_table_count, :allowed_view_count, "
            ":glossary_count, :few_shot_count, :version, :etag, :payload, :updated_at)"
        )

    @staticmethod
    def _profile_update_sql() -> str:
        return (
            "UPDATE NL2SQL_PROFILES SET NAME = :name, CATEGORY = :category, "
            "DESCRIPTION = :description, ARCHIVED = :archived, "
            "ALLOWED_TABLE_COUNT = :allowed_table_count, "
            "ALLOWED_VIEW_COUNT = :allowed_view_count, GLOSSARY_COUNT = :glossary_count, "
            "FEW_SHOT_COUNT = :few_shot_count, VERSION_NO = :version, ETAG = :etag, "
            "PAYLOAD_JSON = :payload, UPDATED_AT = :updated_at WHERE PROFILE_ID = :profile_id"
        )

    @classmethod
    def _bump_token_and_commit(cls, connection: Any, cursor: Any, namespace: str) -> None:
        """change token を進め、同じ往復でトランザクションを確定する（#904）。"""
        _execute_committing(connection, lambda: cls._bump_token(cursor, namespace))

    @staticmethod
    def _bump_token(cursor: Any, namespace: str) -> None:
        cursor.execute(
            "MERGE INTO NL2SQL_CHANGE_TOKENS t USING (SELECT :namespace NAMESPACE FROM DUAL) s "
            "ON (t.NAMESPACE = s.NAMESPACE) WHEN MATCHED THEN UPDATE SET "
            "t.CHANGE_SEQ = t.CHANGE_SEQ + 1, t.UPDATED_AT = SYSTIMESTAMP "
            "WHEN NOT MATCHED THEN INSERT (NAMESPACE, CHANGE_SEQ) VALUES (:namespace, 1)",
            {"namespace": namespace},
        )

    @staticmethod
    def _change_token_with_cursor(cursor: Any, namespace: str) -> int:
        cursor.execute(
            "SELECT CHANGE_SEQ FROM NL2SQL_CHANGE_TOKENS WHERE NAMESPACE = :namespace",
            {"namespace": namespace},
        )
        row = cursor.fetchone()
        return int(row[0]) if row else 0


__all__ = [
    "IncrementalNl2SqlRepository",
    "IncrementalStoreError",
    "IncrementalStoreNotMigrated",
    "IncrementalVersionConflict",
    "MemoryIncrementalNl2SqlRepository",
    "OracleIncrementalNl2SqlRepository",
    "PROFILE_NAMESPACE",
    "SCHEMA_NAMESPACE",
    "STATE_NAMESPACE",
    "VersionedTtlCache",
]
