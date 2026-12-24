"""レシピの索引の版（chunk_set）の一覧と、保持している版へ戻す切替の Oracle の読み書き（#4170）。

戻す操作は job の切替と同じ ``_switch_active_chunk_set`` を、レシピの行を lock した transaction の
中で使う。戻せる版は、同じ文書・同じレシピで検索に出したことがあり、保持を超えていない版だけ。
保持の判定は清掃（``chunk_set_retention_store``）と同じ条件で、行が残っていても期限の後は戻さない。
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from typing import Literal

from app.clients.chunk_set_retention_store import _DUE_SQL
from app.clients.oracle import (
    _NOT_DOCUMENT_SUMMARY_CHUNK_SQL,
    OracleClient,
    OracleConnectionProtocol,
    RecipeActivationConflictError,
    _document_recipe_row,
    _execute,
    _fetch_one,
    _int_value,
    _json_bind,
    _json_input_sizes,
    _json_loads,
    _optional_datetime,
    _optional_int,
    _optional_str,
    _select_document_recipe_for_update,
    _switch_active_chunk_set,
)
from app.clients.recipe_version_log import RecipeVersionOperation
from app.schemas.document import (
    DocumentPreprocessArtifact,
    DocumentProcessingConfig,
    FileStatus,
    RecipeVersionQuality,
    RecipeVersionSummary,
)

SwitchBlockedReason = Literal["processing", "awaiting_review"]

# 作成中の結果を人が確認している状態。戻すと未公開の結果を捨てるので、先に確認を終えてもらう。
_AWAITING_REVIEW_STATUSES = frozenset(
    {FileStatus.PREPROCESSED.value, FileStatus.REVIEW.value, FileStatus.CHUNKED.value}
)
_ACTIVE_JOB_SQL = """
SELECT 1 AS running FROM rag_ingestion_jobs
WHERE recipe_id = :recipe_id AND status IN ('QUEUED', 'RUNNING')
FETCH FIRST 1 ROWS ONLY
"""


class VersionSwitchBlockedError(RuntimeError):
    """取込中か確認待ちなので、版を切り替えなかった。"""

    def __init__(self, reason: SwitchBlockedReason) -> None:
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
        self, document_id: str, recipe_id: str, *, retention_days: int, retained_versions: int
    ) -> list[dict[str, object]]:
        """検索に出している版と退役した版（行が残っているもの）を、件数・本文の量・品質と返す。

        件数と本文の量は、切替の後に足す文書全体の要約の chunk を除く（版の間で比べるため）。
        """
        return await self._oracle._fetch_all(
            f"""
            SELECT v.chunk_set_id, v.is_active, v.retired_at, v.created_at,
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
                    cs.retired_at, cs.created_at,
                    ROW_NUMBER() OVER (
                        PARTITION BY cs.is_active ORDER BY cs.retired_at DESC, cs.chunk_set_id
                    ) AS retired_rank
                FROM rag_chunk_sets cs
                WHERE cs.document_id = :document_id AND cs.recipe_id = :recipe_id
                  AND (cs.is_active = 1 OR cs.retired_at IS NOT NULL)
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
            },
        )

    async def restore_version(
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
        """保持している版を検索に出す版へ戻し、今の版を退役させる。

        ``prepared_artifact`` は戻す版が解析したファイル。レシピの行のファイルもこの版にそろえ、
        確認の画面が別の版のファイルに要素の位置を重ねないようにする（分からなければ変えない）。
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
                    "document_id": document_id,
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
            _switch_active_chunk_set(
                connection,
                document_id=document_id,
                recipe_id=recipe_id,
                chunk_set_id=chunk_set_id,
                current_chunk_set_id=current,
                operation=RecipeVersionOperation.ROLLBACK,
                extraction_recipe_id=_optional_str(target.get("extraction_recipe_id")),
                materialized_revision=_restored_revision(recipe, target, logged),
                chunk_set_input_id=_optional_str((logged or {}).get("chunk_set_input_id")),
                job_id=None,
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


def _blocked_reason(recipe_status: str, *, job_active: bool) -> SwitchBlockedReason | None:
    if job_active:
        return "processing"
    return "awaiting_review" if recipe_status in _AWAITING_REVIEW_STATUSES else None


def discards_unpublished_result(
    recipe: Mapping[str, object], served_extraction_ids: Collection[str]
) -> bool:
    """今戻すと、検索に出していない結果か抽出の修正を使わなくなるか。

    修正の承認の後の job が失敗・取消になると、レシピは確認待ちでなくなり戻せるが、作業中の抽出は
    未公開のまま。戻すとレシピは戻した版の抽出を指し、未公開の分割の候補は消える。
    """
    working = _optional_str(recipe.get("active_extraction_recipe_id"))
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
    if (
        isinstance(saved, Mapping)
        and isinstance(current, Mapping)
        and all(saved.get(key) == current.get(key) for key in DocumentProcessingConfig.model_fields)
    ):
        return config_revision
    return max(1, config_revision - 1)


def recipe_version_summaries(
    rows: Sequence[Mapping[str, object]], log: Sequence[Mapping[str, object]]
) -> list[RecipeVersionSummary]:
    """残っている版の行（``list_versions``）と切替の履歴（新しい順）から、新しい版から順の一覧を作る。

    番号は、履歴を古い順に見て親の版 → 切り替えた版の順で初めて出た順に付ける。履歴（#4167）より前の
    版は次の切替の親として番号を持つので、後から番号が変わらない。
    """
    kept = {str(row["chunk_set_id"]): row for row in rows}
    logged = dict.fromkeys(
        str(value)
        for entry in reversed(log)
        for value in (entry.get("parent_chunk_set_id"), entry["chunk_set_id"])
        if value
    )
    # 履歴にまだ出ない版は、履歴を取り始める前からある。
    order = [*(value for value in kept if value not in logged), *logged]
    latest: dict[str, Mapping[str, object]] = {}
    first: dict[str, Mapping[str, object]] = {}
    for entry in log:
        latest.setdefault(str(entry["chunk_set_id"]), entry)
        first[str(entry["chunk_set_id"])] = entry
    summaries = []
    for number, chunk_set_id in enumerate(order, 1):
        row = kept.get(chunk_set_id)
        switched = latest.get(chunk_set_id)
        state: Literal["serving", "retained", "expired"] = "expired"
        if row is not None and _int_value(row["is_active"]):
            state = "serving"
        elif row is not None and not _int_value(row["expired"]):
            state = "retained"
        summaries.append(
            RecipeVersionSummary(
                version_no=number,
                chunk_set_id=chunk_set_id,
                state=state,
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
