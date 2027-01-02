"""言語資源の下書きと不変の公開版を Oracle transaction で保存する。"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from pr_backend_core.api import DEFAULT_PAGE_LIMIT
from pr_backend_core.oracle_errors import oracle_error_codes
from rag_parser_core.language import (
    LanguagePack,
    build_pack,
)

from app.clients.oracle_read_stats import read_lobs_as_values
from app.rag.language_pack_contract import (
    LanguagePackNotInitializedError,
    LanguagePackSnapshotError,
    stored_pack,
)
from app.schemas.language_pack_release import (
    LanguagePackRelease,
    LanguagePackReleaseList,
    LanguagePackReleaseState,
    LanguagePackReleaseSummary,
)

if TYPE_CHECKING:
    from app.clients.oracle import OracleClient, OracleConnectionProtocol

STATE_TABLE = "rag_language_pack_state"
RELEASE_TABLE = "rag_language_pack_releases"


class LanguagePackReleaseConflict(ValueError):
    """読み込み後に下書きまたは公開版が変更された。"""


def language_pack_release_statements() -> str:
    """公開の監査履歴を残し、下書きと公開ポインタを別に持つ。

    変更説明（2,000 字まで）は ``change_note_text``。日本語では VARCHAR2 の上限の 4,000 バイトを
    超えるので CLOB にする。``change_note`` は #7795 より前の列で、読み書きしない（列を消す
    migration は承認が要る。D-619）。SQL を 1 行にして流す経路があるので、``--`` は書かない。
    """
    return f"""
CREATE TABLE {RELEASE_TABLE} (
    release_id VARCHAR2(64) PRIMARY KEY,
    version NUMBER(19) NOT NULL UNIQUE,
    effective_json JSON NOT NULL,
    content_hash VARCHAR2(64) NOT NULL,
    ingest_hash VARCHAR2(64) NOT NULL,
    published_at TIMESTAMP WITH TIME ZONE NOT NULL,
    published_by VARCHAR2(256),
    previous_id VARCHAR2(64),
    restored_from VARCHAR2(64),
    change_note VARCHAR2(2000),
    change_note_text CLOB,
    CONSTRAINT rag_lang_release_version_ck CHECK (version >= 1),
    CONSTRAINT rag_lang_release_previous_fk FOREIGN KEY (previous_id)
        REFERENCES {RELEASE_TABLE} (release_id),
    CONSTRAINT rag_lang_release_restore_fk FOREIGN KEY (restored_from)
        REFERENCES {RELEASE_TABLE} (release_id)
);
CREATE TABLE {STATE_TABLE} (
    singleton_id NUMBER(1) PRIMARY KEY,
    draft_revision NUMBER(19) NOT NULL,
    draft_effective_json JSON NOT NULL,
    current_release_id VARCHAR2(64),
    CONSTRAINT rag_lang_state_singleton_ck CHECK (singleton_id = 1),
    CONSTRAINT rag_lang_state_revision_ck CHECK (draft_revision >= 1),
    CONSTRAINT rag_lang_state_current_fk FOREIGN KEY (current_release_id)
        REFERENCES {RELEASE_TABLE} (release_id)
);
CREATE INDEX rag_lang_release_previous_idx ON {RELEASE_TABLE} (previous_id);
CREATE INDEX rag_lang_release_restore_idx ON {RELEASE_TABLE} (restored_from);
CREATE INDEX rag_lang_state_current_idx ON {STATE_TABLE} (current_release_id);
""".strip()


def _validated(effective: dict[str, Any]) -> LanguagePack:
    try:
        pack = build_pack(effective)
    except ValueError as exc:
        raise LanguagePackSnapshotError("保存済み言語資源の項目が現在の契約に合いません。") from exc
    if pack.to_dict() != effective:
        raise LanguagePackSnapshotError("言語資源は全項目を含む完全な設定で保存してください。")
    return pack


def _release_summary(row: dict[str, object]) -> LanguagePackReleaseSummary:
    return LanguagePackReleaseSummary.model_validate(
        {
            "id": row["release_id"],
            "version": row["version"],
            "hash": row["content_hash"],
            "ingest_hash": row["ingest_hash"],
            "published_at": row["published_at"],
            "published_by": row.get("published_by"),
            "previous_id": row.get("previous_id"),
            "restored_from": row.get("restored_from"),
            "change_note": row.get("change_note_text") or "",
        }
    )


def _release(row: dict[str, object]) -> LanguagePackRelease:
    from app.clients.oracle import _json_loads

    release = LanguagePackRelease.model_validate(
        {
            "id": row["release_id"],
            "version": row["version"],
            "effective": _json_loads(row["effective_json"]),
            "hash": row["content_hash"],
            "ingest_hash": row["ingest_hash"],
            "published_at": row["published_at"],
            "published_by": row.get("published_by"),
            "previous_id": row.get("previous_id"),
            "restored_from": row.get("restored_from"),
            "change_note": row.get("change_note_text") or "",
        }
    )
    pack = stored_pack(release.effective)
    mismatched = [
        column
        for column, computed, recorded in (
            ("content_hash", pack.hash, release.hash),
            ("ingest_hash", pack.ingest_hash, release.ingest_hash),
        )
        if computed != recorded
    ]
    if mismatched:
        raise LanguagePackSnapshotError(
            f"言語資源の保存内容と公開版の照合に失敗しました（{', '.join(mismatched)}）。"
        )
    return release


# 最後に照合した公開版。公開版の行は書き換えず、変更は新しい ID で足すので、ID が同じ間は使い回す。
_verified_current: LanguagePackRelease | None = None


def _state_row(
    connection: OracleConnectionProtocol, *, columns: str = "*", lock: bool = False
) -> dict[str, object]:
    """現在版ポインタのある状態の行を読む。未初期化と、壊れたポインタを区別する。"""
    from app.clients.oracle import _fetch_one

    statement = f"SELECT {columns} FROM {STATE_TABLE} WHERE singleton_id=1" + (
        " FOR UPDATE" if lock else ""
    )
    row = _fetch_one(connection, statement, {})
    if row is None:
        historical = _fetch_one(
            connection, f"SELECT release_id FROM {RELEASE_TABLE} FETCH FIRST 1 ROWS ONLY", {}
        )
        if historical is None:
            raise LanguagePackNotInitializedError("言語資源は未初期化です。")
        # 別transactionの初期化が2つのSELECTの間に完了した場合だけ、確定した状態を読み直す。
        row = _fetch_one(connection, statement, {})
        if row is None:
            raise LanguagePackSnapshotError("公開履歴に対応する言語資源の状態行がありません。")
    if not row.get("current_release_id"):
        raise LanguagePackSnapshotError("言語資源の現在版ポインタがありません。")
    return row


def _current_release(
    connection: OracleConnectionProtocol, row: dict[str, object]
) -> LanguagePackRelease:
    try:
        current = _get(connection, str(row["current_release_id"]))
    except LanguagePackSnapshotError as exc:
        raise LanguagePackSnapshotError(f"現在の公開版: {exc}") from exc
    if current is None:
        raise LanguagePackSnapshotError("言語資源の現在の公開版が見つかりません。")
    return current


def _current(connection: OracleConnectionProtocol) -> LanguagePackRelease:
    """今の公開版。要求ごとに読むので、ポインタだけを読み、下書きは読まない（#7583）。"""
    global _verified_current
    row = _state_row(connection, columns="current_release_id")
    verified = _verified_current
    if verified is None or verified.id != row["current_release_id"]:
        verified = _verified_current = _current_release(connection, row)
    return verified


def _state(connection: OracleConnectionProtocol, *, lock: bool = False) -> LanguagePackReleaseState:
    from app.clients.oracle import _json_loads

    row = _state_row(connection, lock=lock)
    current = _current_release(connection, row)
    try:
        validated_draft = stored_pack(_json_loads(row["draft_effective_json"])).to_dict()
    except LanguagePackSnapshotError as exc:
        raise LanguagePackSnapshotError(f"下書き: {exc}") from exc
    return LanguagePackReleaseState(
        draft_revision=int(str(row["draft_revision"])),
        draft_effective=validated_draft,
        current=current,
    )


def _get(connection: OracleConnectionProtocol, release_id: str) -> LanguagePackRelease | None:
    from app.clients.oracle import _fetch_one

    row = _fetch_one(
        connection, f"SELECT * FROM {RELEASE_TABLE} WHERE release_id=:id", {"id": release_id}
    )
    return _release(row) if row else None


def _insert(connection: OracleConnectionProtocol, release: LanguagePackRelease) -> None:
    from app.clients.oracle import _execute, _json_bind, _json_input_sizes

    _execute(
        connection,
        f"""INSERT INTO {RELEASE_TABLE}
        (release_id,version,effective_json,content_hash,ingest_hash,published_at,published_by,
         previous_id,restored_from,change_note_text)
        VALUES (:id,:version,:effective,:hash,:ingest_hash,:published_at,:published_by,
                :previous_id,:restored_from,:change_note)""",
        {**release.model_dump(exclude={"effective"}), "effective": _json_bind(release.effective)},
        input_sizes=_json_input_sizes("effective"),
    )


class LanguagePackReleaseStore:
    """公開版の変更は常に新しい版の追加と現在ポインタの変更で行う。"""

    def __init__(self, oracle: OracleClient) -> None:
        self._oracle = oracle

    async def ensure_initialized(
        self, initial_effective: dict[str, Any], *, published_by: str | None = None
    ) -> LanguagePackReleaseState:
        pack = _validated(initial_effective)

        def operation(connection: OracleConnectionProtocol) -> LanguagePackReleaseState:
            from app.clients.oracle import _execute, _fetch_one, _json_bind, _json_input_sizes

            try:
                return _state(connection, lock=True)
            except LanguagePackNotInitializedError:
                pass

            # 一意な行の作成とロックを同一 transaction にし、同時 bootstrap も一度だけにする。
            _execute(
                connection,
                f"""MERGE INTO {STATE_TABLE} target USING (SELECT 1 id FROM dual) source
                ON (target.singleton_id=source.id)
                WHEN NOT MATCHED THEN INSERT (singleton_id,draft_revision,draft_effective_json)
                VALUES (1,1,:effective)""",
                {"effective": _json_bind(initial_effective)},
                input_sizes=_json_input_sizes("effective"),
            )
            row = _fetch_one(
                connection,
                f"SELECT current_release_id FROM {STATE_TABLE} WHERE singleton_id=1 FOR UPDATE",
                {},
            )
            if row and row.get("current_release_id"):
                return _state(connection)
            release = LanguagePackRelease(
                id=uuid4().hex,
                version=1,
                effective=pack.to_dict(),
                hash=pack.hash,
                ingest_hash=pack.ingest_hash,
                published_at=datetime.now(UTC),
                published_by=published_by,
            )
            _insert(connection, release)
            _execute(
                connection,
                f"UPDATE {STATE_TABLE} SET current_release_id=:id WHERE singleton_id=1",
                {"id": release.id},
            )
            return _state(connection)

        try:
            return await self._oracle._run_transaction(operation)
        except Exception as exc:
            # 同時 MERGE が未確定の行を見た場合、敗者の transaction 全体を rollback 後に読む。
            if "ORA-00001" not in oracle_error_codes(exc):
                raise
            return await self.state()

    async def state(self) -> LanguagePackReleaseState:
        return await self._oracle._run_transaction(_state)

    async def current(self) -> LanguagePackRelease:
        return await self._oracle._run_transaction(_current)

    async def get(self, release_id: str) -> LanguagePackRelease | None:
        return await self._oracle._run_transaction(lambda connection: _get(connection, release_id))

    async def list(
        self, *, limit: int = DEFAULT_PAGE_LIMIT, offset: int = 0
    ) -> LanguagePackReleaseList:
        if limit < 1 or limit > 100 or offset < 0:
            raise ValueError("公開版の表示件数または開始位置が範囲外です。")

        def operation(connection: OracleConnectionProtocol) -> LanguagePackReleaseList:
            from app.clients.oracle import _fetch_all, _fetch_one

            row = _fetch_one(connection, f"SELECT COUNT(*) total FROM {RELEASE_TABLE}", {})
            # 変更説明(CLOB)を、行ごとに往復せずに受け取る。
            with read_lobs_as_values():
                rows = _fetch_all(
                    connection,
                    f"SELECT release_id, version, content_hash, ingest_hash, published_at, "
                    f"published_by, previous_id, restored_from, change_note_text "
                    f"FROM {RELEASE_TABLE} ORDER BY version DESC "
                    "OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY",
                    {"offset": offset, "limit": limit},
                )
            return LanguagePackReleaseList(
                releases=[_release_summary(item) for item in rows],
                total=int(str(row["total"])) if row else 0,
            )

        return await self._oracle._run_transaction(operation)

    async def save_draft(
        self, effective: dict[str, Any], *, expected_revision: int
    ) -> LanguagePackReleaseState:
        pack = _validated(effective)

        def operation(connection: OracleConnectionProtocol) -> LanguagePackReleaseState:
            from app.clients.oracle import _execute, _json_bind, _json_input_sizes

            state = _state(connection, lock=True)
            self._check(state, expected_revision)
            _execute(
                connection,
                f"UPDATE {STATE_TABLE} SET draft_effective_json=:effective, "
                "draft_revision=draft_revision+1 WHERE singleton_id=1",
                {"effective": _json_bind(pack.to_dict())},
                input_sizes=_json_input_sizes("effective"),
            )
            return _state(connection)

        return await self._oracle._run_transaction(operation)

    @staticmethod
    def _check(
        state: LanguagePackReleaseState,
        expected_revision: int,
        expected_current_id: str | None = None,
    ) -> None:
        if state.draft_revision != expected_revision or (
            expected_current_id is not None and state.current.id != expected_current_id
        ):
            raise LanguagePackReleaseConflict(
                "言語資源が変更されています。最新の内容を読み直してください。"
            )

    async def publish(
        self,
        *,
        expected_revision: int,
        expected_current_id: str,
        change_note: str = "",
        published_by: str | None = None,
    ) -> LanguagePackReleaseState:
        return await self._publish(
            expected_revision=expected_revision,
            expected_current_id=expected_current_id,
            change_note=change_note,
            published_by=published_by,
        )

    async def restore(
        self,
        release_id: str,
        *,
        expected_revision: int,
        expected_current_id: str,
        change_note: str = "",
        published_by: str | None = None,
    ) -> LanguagePackReleaseState:
        return await self._publish(
            expected_revision=expected_revision,
            expected_current_id=expected_current_id,
            change_note=change_note,
            published_by=published_by,
            restored_from=release_id,
        )

    async def _publish(
        self,
        *,
        expected_revision: int,
        expected_current_id: str,
        change_note: str,
        published_by: str | None,
        restored_from: str | None = None,
    ) -> LanguagePackReleaseState:
        def operation(connection: OracleConnectionProtocol) -> LanguagePackReleaseState:
            from app.clients.oracle import _execute, _json_bind, _json_input_sizes

            state = _state(connection, lock=True)
            self._check(state, expected_revision, expected_current_id)
            source = _get(connection, restored_from) if restored_from else None
            if restored_from and source is None:
                raise LookupError("復元する言語資源の公開版が見つかりません。")
            effective = source.effective if source else state.draft_effective
            pack = _validated(effective)
            release = LanguagePackRelease(
                id=uuid4().hex,
                version=state.current.version + 1,
                effective=effective,
                hash=pack.hash,
                ingest_hash=pack.ingest_hash,
                published_at=datetime.now(UTC),
                published_by=published_by,
                previous_id=state.current.id,
                restored_from=restored_from,
                change_note=change_note,
            )
            _insert(connection, release)
            _execute(
                connection,
                f"UPDATE {STATE_TABLE} SET current_release_id=:id, "
                "draft_revision=draft_revision+1, draft_effective_json=:effective "
                "WHERE singleton_id=1",
                {"id": release.id, "effective": _json_bind(effective)},
                input_sizes=_json_input_sizes("effective"),
            )
            return _state(connection)

        return await self._oracle._run_transaction(operation)
