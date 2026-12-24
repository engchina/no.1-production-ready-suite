"""レシピの索引の版（chunk_set）の一覧と、人の操作による切替の Oracle の読み書き（#4170）。

- 確認待ち: 索引まで終えた候補を切り替えずに残す（``hold_candidate``）。印は候補の
  ``rag_chunk_sets.metrics_json`` に書き、レシピごとに 1 件だけ。期限は無い。
- 切替: 確認待ちの候補の適用と、保持している版へ戻す操作（``activate_version``）。
- 破棄: 確認待ちの候補を消す（``discard_candidate``）。

人の操作の切替は job の切替と同じ ``_switch_active_chunk_set`` を、レシピの行を lock した
transaction の中で使う。戻せる版は、同じ文書・同じレシピで検索に出したことがあり、保持を超えて
いない版だけ。保持の判定は清掃（``chunk_set_retention_store``）と同じ条件で、行が残っていても期限の
後は戻さない。
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from typing import Literal, TypedDict, cast

from app.clients.chunk_set_retention_store import _DUE_SQL
from app.clients.oracle import (
    _NOT_DOCUMENT_SUMMARY_CHUNK_SQL,
    ACTIVATION_HOLD_KEY,
    DISCARDED_HOLD_KEY,
    IngestionJobFence,
    OracleClient,
    OracleConnectionProtocol,
    RecipeActivationConflictError,
    _delete_chunk_set_outputs,
    _delete_unpublished_chunk_sets,
    _discarded_candidate_sql,
    _document_recipe_row,
    _execute,
    _fetch_one,
    _held_candidate_sql,
    _int_value,
    _json_bind,
    _json_input_sizes,
    _json_loads,
    _lock_recipe_at_base,
    _optional_datetime,
    _optional_int,
    _optional_str,
    _output_config,
    _select_document_recipe_for_update,
    _switch_active_chunk_set,
)
from app.clients.recipe_version_log import RecipeVersionOperation
from app.schemas.document import (
    ActivationMode,
    DocumentPreprocessArtifact,
    FileStatus,
    RecipeVersionQuality,
    RecipeVersionSummary,
    VersionIssue,
)

SwitchBlockedReason = Literal["processing", "awaiting_review"]

# 作成中の結果を人が確認している状態。戻すと未公開の結果を捨てるので、先に確認を終えてもらう。
_AWAITING_REVIEW_STATUSES = frozenset(
    {FileStatus.PREPROCESSED.value, FileStatus.REVIEW.value, FileStatus.CHUNKED.value}
)
_ACTIVE_JOB_SQL = """
SELECT job_id FROM rag_ingestion_jobs
WHERE recipe_id = :recipe_id AND status IN ('QUEUED', 'RUNNING')
FETCH FIRST 1 ROWS ONLY
"""


class VersionSwitchBlockedError(RuntimeError):
    """取込中か、確認を待っている結果があるので、版を切り替えなかった。"""

    def __init__(self, reason: SwitchBlockedReason | Literal["candidate"]) -> None:
        super().__init__(reason)
        self.reason = reason


class VersionExpiredError(RuntimeError):
    """保持を超えた版なので、戻さなかった。"""


class ChunkSetVersionStore:
    """索引の版の読み書き（OracleClient の接続と transaction を使う）。"""

    def __init__(self, oracle: OracleClient) -> None:
        self._oracle = oracle

    async def switch_blocked_reason(
        self, recipe_id: str, recipe_status: str
    ) -> SwitchBlockedReason | None:
        """今は版を切り替えられない理由（切り替えられれば None）。"""
        job = await self._oracle._fetch_one(_ACTIVE_JOB_SQL, {"recipe_id": recipe_id})
        return _blocked_reason(recipe_status, job_active=job is not None)

    async def list_versions(
        self,
        document_id: str,
        recipe_id: str,
        *,
        retention_days: int,
        retained_versions: int,
        candidate_chunk_set_id: str | None = None,
    ) -> list[dict[str, object]]:
        """検索に出している版・退役した版・確認待ちの候補を、件数・本文の量・品質と返す。

        行が残っている版だけ。件数と本文の量は、切替の後に足す文書全体の要約の chunk を除く
        （版の間で比べるため）。``candidate_chunk_set_id`` は、まだ印の無い候補も足す（検査）。
        """
        return await self._oracle._fetch_all(
            f"""
            SELECT v.chunk_set_id, v.is_active, v.retired_at, v.created_at, v.metrics_json,
                v.retired_at + NUMTODSINTERVAL(:retention_days, 'DAY') AS restorable_until,
                CASE WHEN v.is_active = 0 AND {_DUE_SQL} THEN 1 ELSE 0 END AS expired,
                NVL(stats.chunk_count, 0) AS chunk_count,
                NVL(stats.text_chars, 0) AS text_chars,
                JSON_VALUE(e.extraction_json, '$.quality_report.risk_level') AS risk_level,
                JSON_VALUE(e.extraction_json, '$.quality_report.page_count'
                    RETURNING NUMBER) AS page_count,
                JSON_VALUE(e.extraction_json, '$.quality_report.failed_segment_count'
                    RETURNING NUMBER) AS failed_segment_count,
                JSON_VALUE(e.extraction_json, '$.quality_report.low_confidence_count'
                    RETURNING NUMBER) AS low_confidence_count
            FROM (
                SELECT cs.chunk_set_id, cs.document_id, cs.extraction_recipe_id, cs.is_active,
                    cs.retired_at, cs.created_at, cs.metrics_json,
                    ROW_NUMBER() OVER (
                        ORDER BY cs.retired_at DESC NULLS LAST, cs.chunk_set_id
                    ) AS retired_rank
                FROM rag_chunk_sets cs
                WHERE cs.document_id = :document_id AND cs.recipe_id = :recipe_id
                  AND (cs.is_active = 1 OR cs.retired_at IS NOT NULL
                       OR {_held_candidate_sql("cs.")}
                       OR cs.chunk_set_id = :candidate_chunk_set_id)
            ) v
            LEFT JOIN (
                SELECT c.chunk_set_id, COUNT(*) AS chunk_count,
                    SUM(DBMS_LOB.GETLENGTH(c.chunk_text)) AS text_chars
                FROM rag_chunks c
                WHERE c.document_id = :document_id AND {_NOT_DOCUMENT_SUMMARY_CHUNK_SQL}
                GROUP BY c.chunk_set_id
            ) stats ON stats.chunk_set_id = v.chunk_set_id
            LEFT JOIN rag_document_extractions e
              ON e.document_id = v.document_id
             AND e.extraction_recipe_id = v.extraction_recipe_id
            """,  # nosec B608 - 値はすべて bind。組み立てるのは固定の条件だけ。
            {
                "document_id": document_id,
                "recipe_id": recipe_id,
                "retention_days": int(retention_days),
                "retained_versions": int(retained_versions),
                "candidate_chunk_set_id": candidate_chunk_set_id,
            },
        )

    async def inspect_candidate(
        self,
        document_id: str,
        recipe_id: str,
        chunk_set_id: str,
        *,
        base_chunk_set_id: str,
        min_text_ratio: float,
    ) -> list[VersionIssue]:
        """索引まで終えた候補を、検索に出している版と比べて問題を挙げる（切替の前の検査）。"""
        rows = {
            str(row["chunk_set_id"]): row
            for row in await self.list_versions(
                document_id,
                recipe_id,
                retention_days=0,
                retained_versions=0,
                candidate_chunk_set_id=chunk_set_id,
            )
        }
        return version_issues(
            rows[chunk_set_id], rows.get(base_chunk_set_id), min_text_ratio=min_text_ratio
        )

    async def hold_candidate(
        self,
        recipe_id: str,
        chunk_set_id: str,
        *,
        base_chunk_set_id: str,
        job_fence: IngestionJobFence,
        recipe_revision: int | None,
        chunk_set_input_id: str,
        issues: Sequence[VersionIssue],
        serving_artifact: DocumentPreprocessArtifact | None,
    ) -> None:
        """索引まで終えた候補を切り替えずに残し、確認待ちにする。前の候補は置き換える。

        確認と競合の扱いは job の切替と同じ（``RecipeActivationFencedError`` /
        ``RecipeActivationConflictError``。どちらも何も変えない）。レシピの行の抽出とファイル
        （``serving_artifact``）は検索に出している版にそろえ、文書の画面が、切り替えていない版を
        今の版として扱わないようにする。続きの工程が候補から作れるように、候補の抽出とファイルは
        印に残す（``resume_from_candidate``）。
        """

        def operation(connection: OracleConnectionProtocol) -> None:
            document_id = _lock_recipe_at_base(
                connection,
                recipe_id=recipe_id,
                expected_base_chunk_set_id=base_chunk_set_id,
                job_fence=job_fence,
            )
            built = (
                _fetch_one(
                    connection,
                    """
                    SELECT r.preprocess_artifact, cs.extraction_recipe_id
                    FROM rag_document_recipes r
                    JOIN rag_chunk_sets cs ON cs.recipe_id = r.recipe_id
                    WHERE r.recipe_id = :recipe_id AND cs.chunk_set_id = :chunk_set_id
                    """,
                    {"recipe_id": recipe_id, "chunk_set_id": chunk_set_id},
                )
                or {}
            )
            serving_file = serving_artifact.model_dump(mode="json") if serving_artifact else None
            _execute(
                connection,
                """
                UPDATE rag_chunk_sets
                SET metrics_json = :metrics_json, updated_at = SYSTIMESTAMP
                WHERE chunk_set_id = :chunk_set_id AND recipe_id = :recipe_id
                  AND status = 'INDEXED' AND is_active = 0 AND retired_at IS NULL
                """,
                {
                    "recipe_id": recipe_id,
                    "chunk_set_id": chunk_set_id,
                    "metrics_json": _json_bind(
                        {
                            ACTIVATION_HOLD_KEY: {
                                "chunk_set_id": chunk_set_id,
                                "base_chunk_set_id": base_chunk_set_id,
                                "recipe_revision": recipe_revision,
                                "chunk_set_input_id": chunk_set_input_id,
                                "job_id": job_fence.job_id,
                                "issues": list(issues),
                                "extraction_recipe_id": built.get("extraction_recipe_id"),
                                "preprocess_artifact": _json_loads(built.get("preprocess_artifact"))
                                or None,
                                "serving_preprocess_artifact": serving_file,
                            }
                        }
                    ),
                },
                input_sizes=_json_input_sizes("metrics_json"),
            )
            _execute(
                connection,
                """
                UPDATE rag_document_recipes r
                SET status = 'INDEXED',
                    failed_phase = NULL,
                    error_message = NULL,
                    active_extraction_recipe_id = COALESCE(
                        (
                            SELECT cs.extraction_recipe_id FROM rag_chunk_sets cs
                            WHERE cs.recipe_id = r.recipe_id AND cs.is_active = 1
                        ),
                        active_extraction_recipe_id
                    ),
                    preprocess_artifact = COALESCE(JSON(:preprocess_artifact), preprocess_artifact),
                    finished_at = SYSTIMESTAMP,
                    updated_at = SYSTIMESTAMP
                WHERE recipe_id = :recipe_id
                """,
                {
                    "recipe_id": recipe_id,
                    "preprocess_artifact": _json_bind(serving_file),
                },
                input_sizes=_json_input_sizes("preprocess_artifact"),
            )
            _delete_unpublished_chunk_sets(
                connection,
                document_id=document_id,
                recipe_id=recipe_id,
                keep_chunk_set_id=chunk_set_id,
            )

        await self._oracle._run_transaction(operation, retry_deadlocks=True)

    async def resume_from_candidate(self, document_id: str, recipe_id: str) -> None:
        """待ちの間の job の始めに、レシピの行の抽出とファイルを候補の側へ向ける。

        自動で切り替えたときと同じく、途中の工程が直近に作った版から続くようにする。候補ごとに 1 回
        だけ行い、その後の job が作った新しい抽出とファイルは置き換えない。
        """

        def operation(connection: OracleConnectionProtocol) -> None:
            if _select_document_recipe_for_update(connection, document_id, recipe_id) is None:
                return
            candidate = _held_candidate(connection, document_id, recipe_id)
            hold = _hold_of(candidate) if candidate is not None else None
            if candidate is None or hold is None or hold.get("resumed"):
                return
            _write_metrics(
                connection,
                str(candidate["chunk_set_id"]),
                {ACTIVATION_HOLD_KEY: {**hold, "resumed": True}},
            )
            _point_recipe_at(
                connection,
                recipe_id,
                extraction_recipe_id=_optional_str(hold.get("extraction_recipe_id")),
                preprocess_artifact=hold.get("preprocess_artifact"),
            )

        await self._oracle._run_transaction(operation, retry_deadlocks=True)

    async def discard_candidate(self, document_id: str, recipe_id: str, chunk_set_id: str) -> None:
        """確認待ちの候補を消す。確認待ちでない版は消さない（``KeyError``）。

        取込中・失敗の後でも消せる。実行中の job は候補の抽出を読んでいるので、取込中は確認待ちから
        外すだけにし、job の後で消す（``remove_discarded``）。
        """

        def operation(connection: OracleConnectionProtocol) -> None:
            locked = _select_document_recipe_for_update(connection, document_id, recipe_id)
            if locked is None:
                raise KeyError("レシピが見つかりません。")
            candidate = _held_candidate(connection, document_id, recipe_id)
            if candidate is None or candidate["chunk_set_id"] != chunk_set_id:
                raise KeyError("指定の版が見つかりません。")
            hold = _hold_of(candidate) or {}
            if _fetch_one(connection, _ACTIVE_JOB_SQL, {"recipe_id": recipe_id}) is None:
                _remove_candidate(connection, _document_recipe_row(locked), candidate, hold)
            else:
                _write_metrics(connection, chunk_set_id, {DISCARDED_HOLD_KEY: dict(hold)})

        await self._oracle._run_transaction(operation, retry_deadlocks=True)

    async def remove_discarded(
        self, document_id: str, recipe_id: str, *, starting_job_id: str | None = None
    ) -> None:
        """取込中に破棄した候補を、job の終わりか次の job の始めに消す。

        候補の抽出を読み得る job（始めようとしている job を除く）があれば、その job に任せる。
        """

        def operation(connection: OracleConnectionProtocol) -> None:
            locked = _select_document_recipe_for_update(connection, document_id, recipe_id)
            if locked is None:
                return
            job = _fetch_one(connection, _ACTIVE_JOB_SQL, {"recipe_id": recipe_id})
            if job is not None and job["job_id"] != starting_job_id:
                return
            discarded = _fetch_one(
                connection,
                f"""
                SELECT chunk_set_id, extraction_recipe_id, metrics_json FROM rag_chunk_sets
                WHERE recipe_id = :recipe_id AND is_active = 0 AND retired_at IS NULL
                  AND {_discarded_candidate_sql()}
                """,  # nosec B608 - 値はすべて bind。組み立てるのは固定の条件だけ。
                {"recipe_id": recipe_id},
            )
            if discarded is not None:
                hold = _json_loads(discarded.get("metrics_json")).get(DISCARDED_HOLD_KEY)
                _remove_candidate(
                    connection,
                    _document_recipe_row(locked),
                    discarded,
                    hold if isinstance(hold, Mapping) else {},
                )

        await self._oracle._run_transaction(operation, retry_deadlocks=True)

    async def activate_version(
        self,
        document_id: str,
        recipe_id: str,
        chunk_set_id: str,
        *,
        expected_active_chunk_set_id: str,
        prepared_artifact: DocumentPreprocessArtifact | None,
        retention_days: int,
        retained_versions: int,
    ) -> None:
        """確認待ちの候補を適用するか、保持している版へ戻し、今の版を退役させる。

        確認待ちの候補がある間は、前の版へ戻さない（切替が候補を消すため）。
        ``prepared_artifact`` は切り替える版が解析したファイル。レシピの行のファイルもこの版に
        そろえ、確認の画面が別の版のファイルに要素の位置を重ねないようにする（分からなければ変えない）。
        """

        def operation(connection: OracleConnectionProtocol) -> None:
            locked = _select_document_recipe_for_update(connection, document_id, recipe_id)
            if locked is None:
                raise KeyError("レシピが見つかりません。")
            recipe = _document_recipe_row(locked)
            # job の投入も同じ行を lock して確かめるので、この確認と切替の間に入らない。
            job = _fetch_one(connection, _ACTIVE_JOB_SQL, {"recipe_id": recipe_id})
            blocked = _blocked_reason(str(recipe["status"]), job_active=job is not None)
            if blocked is not None:
                raise VersionSwitchBlockedError(blocked)
            active = _fetch_one(
                connection,
                """
                SELECT chunk_set_id FROM rag_chunk_sets
                WHERE recipe_id = :recipe_id AND is_active = 1
                """,
                {"recipe_id": recipe_id},
            )
            current = _optional_str(active["chunk_set_id"]) if active else None
            if current != expected_active_chunk_set_id or current == chunk_set_id:
                raise RecipeActivationConflictError(
                    expected=expected_active_chunk_set_id, current=current
                )
            candidate = _held_candidate(connection, document_id, recipe_id)
            if candidate is not None and candidate["chunk_set_id"] == chunk_set_id:
                switch = _apply_switch(candidate, current=current)
                # 待ちが終わる。印を残すと、切り替えた版を候補として数える。
                _execute(
                    connection,
                    "UPDATE rag_chunk_sets SET metrics_json = NULL WHERE chunk_set_id = :id",
                    {"id": chunk_set_id},
                )
            elif candidate is not None:
                raise VersionSwitchBlockedError("candidate")
            else:
                switch = _restore_switch(
                    connection,
                    recipe,
                    chunk_set_id,
                    retention_days=retention_days,
                    retained_versions=retained_versions,
                )
            _switch_active_chunk_set(
                connection,
                document_id=document_id,
                recipe_id=recipe_id,
                chunk_set_id=chunk_set_id,
                current_chunk_set_id=current,
                **switch,
            )
            if prepared_artifact is not None:
                _execute(
                    connection,
                    """
                    UPDATE rag_document_recipes SET preprocess_artifact = :preprocess_artifact
                    WHERE recipe_id = :recipe_id
                    """,
                    {
                        "recipe_id": recipe_id,
                        "preprocess_artifact": _json_bind(
                            prepared_artifact.model_dump(mode="json")
                        ),
                    },
                    input_sizes=_json_input_sizes("preprocess_artifact"),
                )

        await self._oracle._run_transaction(operation, retry_deadlocks=True)


class _Switch(TypedDict):
    """切替の履歴とレシピの行に書く、切り替える版の値。"""

    operation: RecipeVersionOperation
    extraction_recipe_id: str | None
    materialized_revision: int | None
    chunk_set_input_id: str | None
    job_id: str | None


def _held_candidate(
    connection: OracleConnectionProtocol, document_id: str, recipe_id: str
) -> dict[str, object] | None:
    """レシピの確認待ちの候補。行の lock を取った transaction の中で読む。"""
    row = _fetch_one(
        connection,
        f"""
        SELECT chunk_set_id, extraction_recipe_id, metrics_json FROM rag_chunk_sets
        WHERE document_id = :document_id AND recipe_id = :recipe_id
          AND status = 'INDEXED' AND is_active = 0 AND retired_at IS NULL
          AND {_held_candidate_sql()}
        """,  # nosec B608 - 値はすべて bind。組み立てるのは固定の条件だけ。
        {"document_id": document_id, "recipe_id": recipe_id},
    )
    return dict(row) if row is not None else None


def _hold_of(row: Mapping[str, object]) -> Mapping[str, object] | None:
    hold = _json_loads(row.get("metrics_json")).get(ACTIVATION_HOLD_KEY)
    return hold if isinstance(hold, Mapping) else None


def _write_metrics(
    connection: OracleConnectionProtocol, chunk_set_id: str, metrics: Mapping[str, object]
) -> None:
    _execute(
        connection,
        "UPDATE rag_chunk_sets SET metrics_json = :metrics_json WHERE chunk_set_id = :id",
        {"id": chunk_set_id, "metrics_json": _json_bind(metrics)},
        input_sizes=_json_input_sizes("metrics_json"),
    )


def _remove_candidate(
    connection: OracleConnectionProtocol,
    recipe: Mapping[str, object],
    candidate: Mapping[str, object],
    hold: Mapping[str, object],
) -> None:
    """破棄した候補を消し、続きの工程が破棄した版から作らないようにする。

    レシピの行が候補の抽出・ファイルを指していれば、検索に出している版へ戻す。候補より新しい作業中の
    結果（別の抽出・ファイルと、候補の抽出から作った索引の前の分割結果）があれば変えない。
    """
    recipe_id = str(recipe["recipe_id"])
    extraction_id = candidate["extraction_recipe_id"]
    chunked = _fetch_one(
        connection,
        """
        SELECT chunk_set_id FROM rag_chunk_sets
        WHERE recipe_id = :recipe_id AND extraction_recipe_id = :extraction_recipe_id
          AND status = 'CHUNKED' AND is_active = 0
        FETCH FIRST 1 ROWS ONLY
        """,
        {"recipe_id": recipe_id, "extraction_recipe_id": extraction_id},
    )
    if chunked is None:
        serving = _fetch_one(
            connection,
            """
            SELECT extraction_recipe_id FROM rag_chunk_sets
            WHERE recipe_id = :recipe_id AND is_active = 1
            """,
            {"recipe_id": recipe_id},
        )
        reads_candidate = recipe["active_extraction_recipe_id"] == extraction_id
        same_file = recipe["preprocess_artifact"] == hold.get("preprocess_artifact")
        _point_recipe_at(
            connection,
            recipe_id,
            extraction_recipe_id=(
                _optional_str((serving or {}).get("extraction_recipe_id"))
                if reads_candidate
                else None
            ),
            preprocess_artifact=hold.get("serving_preprocess_artifact") if same_file else None,
        )
    _delete_chunk_set_outputs(
        connection, document_id=str(recipe["document_id"]), chunk_sets=[candidate]
    )


def _point_recipe_at(
    connection: OracleConnectionProtocol,
    recipe_id: str,
    *,
    extraction_recipe_id: str | None,
    preprocess_artifact: object,
) -> None:
    """レシピの行の、続きの工程が読む抽出とファイルを替える（None の項目は変えない）。"""
    _execute(
        connection,
        """
        UPDATE rag_document_recipes
        SET active_extraction_recipe_id = COALESCE(
                :extraction_recipe_id, active_extraction_recipe_id
            ),
            preprocess_artifact = COALESCE(JSON(:preprocess_artifact), preprocess_artifact)
        WHERE recipe_id = :recipe_id
        """,
        {
            "recipe_id": recipe_id,
            "extraction_recipe_id": extraction_recipe_id,
            "preprocess_artifact": _json_bind(preprocess_artifact),
        },
        input_sizes=_json_input_sizes("preprocess_artifact"),
    )


def _apply_switch(candidate: Mapping[str, object], *, current: str | None) -> _Switch:
    """確認待ちの候補の適用。候補を作った job の値を使う。

    候補の後で設定を変えていれば、適用の後も「再処理が必要」に残る。
    """
    hold = _hold_of(candidate) or {}
    base = _optional_str(hold.get("base_chunk_set_id"))
    if base != current:
        # 比べた版が変わっている。検査の結果も比較もこの切替に合わない。
        raise RecipeActivationConflictError(expected=base, current=current)
    return _Switch(
        operation=RecipeVersionOperation.REPROCESS,
        extraction_recipe_id=_optional_str(candidate.get("extraction_recipe_id")),
        materialized_revision=_optional_int(hold.get("recipe_revision")),
        chunk_set_input_id=_optional_str(hold.get("chunk_set_input_id")),
        job_id=_optional_str(hold.get("job_id")),
    )


def _restore_switch(
    connection: OracleConnectionProtocol,
    recipe: Mapping[str, object],
    chunk_set_id: str,
    *,
    retention_days: int,
    retained_versions: int,
) -> _Switch:
    """保持している版へ戻す。別の文書・レシピの版と、保持を超えた版は断る。"""
    recipe_id = str(recipe["recipe_id"])
    target = _fetch_one(
        connection,
        f"""
        SELECT chunk_set_id, extraction_recipe_id, recipe_subset,
            CASE WHEN {_DUE_SQL} THEN 1 ELSE 0 END AS expired
        FROM (
            SELECT cs.chunk_set_id, cs.extraction_recipe_id, cs.recipe_subset,
                cs.retired_at,
                ROW_NUMBER() OVER (
                    ORDER BY cs.retired_at DESC, cs.chunk_set_id
                ) AS retired_rank
            FROM rag_chunk_sets cs
            WHERE cs.document_id = :document_id AND cs.recipe_id = :recipe_id
              AND cs.status = 'INDEXED' AND cs.is_active = 0
              AND cs.retired_at IS NOT NULL
        )
        WHERE chunk_set_id = :chunk_set_id
        """,  # nosec B608 - 値はすべて bind。
        {
            "document_id": str(recipe["document_id"]),
            "recipe_id": recipe_id,
            "chunk_set_id": chunk_set_id,
            "retention_days": int(retention_days),
            "retained_versions": int(retained_versions),
        },
    )
    if target is None:
        raise KeyError("指定の版が見つかりません。")
    if _int_value(target["expired"]):
        raise VersionExpiredError
    logged = _fetch_one(
        connection,
        """
        SELECT recipe_revision, chunk_set_input_id FROM rag_recipe_version_log
        WHERE recipe_id = :recipe_id AND chunk_set_id = :chunk_set_id
        ORDER BY activated_at DESC, log_id DESC
        FETCH FIRST 1 ROWS ONLY
        """,
        {"recipe_id": recipe_id, "chunk_set_id": chunk_set_id},
    )
    return _Switch(
        operation=RecipeVersionOperation.ROLLBACK,
        extraction_recipe_id=_optional_str(target.get("extraction_recipe_id")),
        materialized_revision=_restored_revision(recipe, target, logged),
        chunk_set_input_id=_optional_str((logged or {}).get("chunk_set_input_id")),
        job_id=None,
    )


def holds_for_confirmation(mode: ActivationMode, issues: Sequence[VersionIssue]) -> bool:
    """検索に出している版があるときに、切り替えずに確認を待つか。"""
    return mode == "confirm" or (mode == "confirm_on_issue" and bool(issues))


def version_issues(
    candidate: Mapping[str, object], base: Mapping[str, object] | None, *, min_text_ratio: float
) -> list[VersionIssue]:
    """切替の前の検査。候補の件数・抽出の品質・本文の量の減り方から、確かめるべき点を挙げる。"""
    if not _int_value(candidate["chunk_count"]):
        # 本文の量も 0 なので、減ったことは重ねて挙げない。
        issues: list[VersionIssue] = ["no_chunks"]
    elif base is not None and _int_value(candidate["text_chars"]) < min_text_ratio * _int_value(
        base["text_chars"]
    ):
        issues = ["text_decreased"]
    else:
        issues = []
    if _int_value(candidate.get("failed_segment_count")):
        issues.append("failed_segments")
    if candidate.get("risk_level") == "high":
        issues.append("high_risk")
    return issues


def _blocked_reason(recipe_status: str, *, job_active: bool) -> SwitchBlockedReason | None:
    if job_active:
        return "processing"
    return "awaiting_review" if recipe_status in _AWAITING_REVIEW_STATUSES else None


def discards_unpublished_result(
    recipe: Mapping[str, object], served_extraction_ids: Collection[str]
) -> bool:
    """今戻すと、検索に出していない結果か抽出の修正を使わなくなるか。

    修正の承認の後の job が失敗・取消になると、レシピは確認待ちでなくなり戻せるが、作業中の抽出は
    未公開のまま。戻すとレシピは戻した版の抽出を指し、未公開の分割の候補は消える。確認待ちの候補の
    抽出は、適用しても失わないので数えない。
    """
    working = _optional_str(recipe.get("active_extraction_recipe_id"))
    hold = recipe.get("activation_hold")
    if isinstance(hold, Mapping) and working == hold.get("extraction_recipe_id"):
        working = None
    return bool(recipe.get("pending_chunk_set_id")) or bool(
        working and served_extraction_ids and working not in served_extraction_ids
    )


def _restored_revision(
    recipe: Mapping[str, object],
    target: Mapping[str, object],
    logged: Mapping[str, object] | None,
) -> int:
    """戻す版を作った設定の版。今の設定の版にすると「再処理が必要」が誤って消える。

    履歴（#4167）より前に作った版には記録が無い。設定の値が今と同じなら今の版、違えば 1 つ前の版に
    する（正確な番号は分からないが、設定が違うことは残る）。
    """
    if logged is not None and (revision := _optional_int(logged.get("recipe_revision"))):
        return revision
    config_revision = _int_value(recipe["config_revision"])
    subset = _json_loads(target.get("recipe_subset"))
    saved = subset.get("processing_config")
    current = recipe["processing_config"]
    if isinstance(saved, Mapping) and _output_config(saved) == _output_config(current):
        return config_revision
    return max(1, config_revision - 1)


def recipe_version_summaries(
    rows: Sequence[Mapping[str, object]], log: Sequence[Mapping[str, object]]
) -> list[RecipeVersionSummary]:
    """残っている版の行（``list_versions``）と切替の履歴（新しい順）から、新しい版から順の一覧を作る。

    番号は、履歴を古い順に見て親の版 → 切り替えた版の順で初めて出た順に付ける。履歴（#4167）より前の
    版は次の切替の親として番号を持つので、後から番号が変わらない。確認待ちの候補は次の番号で、適用
    しても変わらない。
    """
    holds = {str(row["chunk_set_id"]): hold for row in rows if (hold := _hold_of(row))}
    kept = {str(row["chunk_set_id"]): row for row in rows}
    logged = dict.fromkeys(
        str(value)
        for entry in reversed(log)
        for value in (entry.get("parent_chunk_set_id"), entry["chunk_set_id"])
        if value
    )
    # 履歴にまだ出ない版は、履歴を取り始める前からある。
    order = [
        *(value for value in kept if value not in logged and value not in holds),
        *logged,
        *holds,
    ]
    latest: dict[str, Mapping[str, object]] = {}
    first: dict[str, Mapping[str, object]] = {}
    for entry in log:
        latest.setdefault(str(entry["chunk_set_id"]), entry)
        first[str(entry["chunk_set_id"])] = entry
    summaries = []
    for number, chunk_set_id in enumerate(order, 1):
        row = kept.get(chunk_set_id)
        switched = latest.get(chunk_set_id)
        state: Literal["candidate", "serving", "retained", "expired"] = "expired"
        if chunk_set_id in holds:
            state = "candidate"
        elif row is not None and _int_value(row["is_active"]):
            state = "serving"
        elif row is not None and not _int_value(row["expired"]):
            state = "retained"
        summaries.append(
            RecipeVersionSummary(
                version_no=number,
                chunk_set_id=chunk_set_id,
                state=state,
                issues=cast("list[VersionIssue]", holds.get(chunk_set_id, {}).get("issues", [])),
                operation=(
                    RecipeVersionOperation(str(switched["operation"])).value if switched else None
                ),
                activated_at=_optional_datetime(switched["activated_at"]) if switched else None,
                restorable_until=(
                    _optional_datetime(row["restorable_until"])
                    if row is not None and state == "retained"
                    else None
                ),
                # 後の切替の記録は、文書全体の要約の chunk を数に含む。最初の記録は含まない。
                chunk_count=_optional_int(
                    (row or first.get(chunk_set_id) or {}).get("chunk_count")
                ),
                text_chars=_int_value(row["text_chars"]) if row is not None else None,
                quality=(
                    RecipeVersionQuality(
                        risk_level=str(row["risk_level"]),
                        page_count=_int_value(row["page_count"]),
                        failed_segment_count=_int_value(row["failed_segment_count"]),
                        low_confidence_count=_int_value(row["low_confidence_count"]),
                    )
                    if row is not None and row.get("risk_level")
                    else None
                ),
            )
        )
    return summaries[::-1]
