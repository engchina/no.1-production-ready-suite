"""Select AI は専用の永続一時表へ書く。確認後の INSERT と run 更新は同一 transaction。"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any

from fastapi import HTTPException

from .object_identity import OracleObjectIdentity, parse_object_identity
from .oracle_adapter import OracleNl2SqlAdapter, _coerce_result_value
from .oracle_lob import time_zone_as_iso_sql
from .synthetic_models import SyntheticRun
from .synthetic_oracle import session_ended

INTERRUPTED_MESSAGE = "Oracle の処理が途中で切れたため、生成を完了できませんでした。"


def quote(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


def qualified(value: str) -> str:
    identity = parse_object_identity(value)
    return f"{quote(identity.owner)}.{quote(identity.object_name)}"


def metadata(cur: Any, name: str) -> dict[str, Any]:
    identity = parse_object_identity(name)
    binds = {"owner": identity.owner, "name": identity.object_name}
    cur.execute(
        "SELECT COLUMN_NAME, DATA_TYPE, DATA_LENGTH, DATA_PRECISION, DATA_SCALE, "
        "NULLABLE, VIRTUAL_COLUMN, IDENTITY_COLUMN, DATA_DEFAULT "
        "FROM ALL_TAB_COLS WHERE OWNER=:owner AND TABLE_NAME=:name "
        "AND HIDDEN_COLUMN='NO' ORDER BY COLUMN_ID",
        binds,
    )
    columns = [list(row) for row in cur.fetchall()]
    if not columns or any(row[6] == "YES" or row[7] == "YES" for row in columns):
        raise HTTPException(409, f"{name}: 仮想列・IDENTITY 列を含む表の事前確認は未対応です。")
    cur.execute(
        "SELECT COUNT(*) FROM ALL_TRIGGERS WHERE TABLE_OWNER=:owner "
        "AND TABLE_NAME=:name AND STATUS='ENABLED'",
        binds,
    )
    if cur.fetchone()[0]:
        raise HTTPException(
            409, f"{name}: 有効なトリガーがあるため、確認内容と適用内容を保証できません。"
        )
    cur.execute(
        "SELECT CONSTRAINT_NAME, CONSTRAINT_TYPE, R_OWNER, R_CONSTRAINT_NAME, "
        "SEARCH_CONDITION FROM ALL_CONSTRAINTS "
        "WHERE OWNER=:owner AND TABLE_NAME=:name AND STATUS='ENABLED' "
        "AND CONSTRAINT_TYPE IN ('P','U','R','C') ORDER BY CONSTRAINT_NAME",
        binds,
    )
    constraints = []
    for cname, kind, ref_owner, ref_constraint, condition in cur.fetchall():
        cur.execute(
            "SELECT COLUMN_NAME FROM ALL_CONS_COLUMNS WHERE OWNER=:owner "
            "AND CONSTRAINT_NAME=:name ORDER BY POSITION",
            {"owner": identity.owner, "name": cname},
        )
        item = {
            "name": cname,
            "kind": kind,
            "columns": [r[0] for r in cur.fetchall()],
            "condition": condition,
        }
        if kind == "R":
            cur.execute(
                "SELECT TABLE_NAME, COLUMN_NAME FROM ALL_CONS_COLUMNS WHERE OWNER=:owner "
                "AND CONSTRAINT_NAME=:name ORDER BY POSITION",
                {"owner": ref_owner, "name": ref_constraint},
            )
            refs = cur.fetchall()
            if not refs:
                raise HTTPException(409, f"{name}: 外部キーの参照先を確認できません。")
            item.update(
                reference=OracleObjectIdentity(ref_owner, refs[0][0]).qualified_name,
                ref_columns=[r[1] for r in refs],
            )
        constraints.append(item)
    return {"columns": columns, "constraints": constraints}


def _date_column_type(data_type: str) -> str:
    """日付・日時の列の型（秒の桁数を除く。`ResultColumnMetadata.data_type`）。ほかの型は空。"""
    name = re.sub(r"\(\d+\)", "", data_type)
    return name if name.startswith(("DATE", "TIMESTAMP")) else ""


def character_length_columns(cur: Any, name: str) -> dict[str, int]:
    """長さを文字数で指定した CHAR 列（`CHAR(n CHAR)`）と、その文字数。

    Select AI の INSERT は、多バイトの文字集合ではこの列に 1 行も入らず、モデルを呼び直し続ける
    （`CHAR(n BYTE)`・`NCHAR`・`VARCHAR2` は入る。開発の ADB で確認。#7405）。
    """
    identity = parse_object_identity(name)
    cur.execute(
        "SELECT COLUMN_NAME, CHAR_LENGTH FROM ALL_TAB_COLS WHERE OWNER=:owner "
        "AND TABLE_NAME=:name AND HIDDEN_COLUMN='NO' AND DATA_TYPE='CHAR' "
        "AND CHAR_USED='C' AND DATA_LENGTH>CHAR_LENGTH ORDER BY COLUMN_ID",
        {"owner": identity.owner, "name": identity.object_name},
    )
    return {str(column): int(length) for column, length in cur.fetchall()}


def primary_key_seed(name: str, meta: dict[str, Any], rows: int) -> tuple[list[str], str]:
    """主キーの列と、番号の続きを決める行を先頭にする WHERE / ORDER BY。

    桁の上限に近い番号（99 など）の続きは列に入らず、モデルを呼び直し続ける。桁の決まった数値
    1 列の主キーでは、続きに生成する件数だけ空きのある番号のうち、最大のものから始める。
    """
    key: list[str] = next((c["columns"] for c in meta["constraints"] if c["kind"] == "P"), [])
    if not key:
        return [], ""
    where = ""
    column = next(c for c in meta["columns"] if c[0] == key[0])
    if len(key) == 1 and column[1] == "NUMBER" and column[3] is not None:
        limit = 10 ** (int(column[3]) - int(column[4] or 0)) - 1 - rows
        pk, table = quote(key[0]), qualified(name)
        where = (
            f" WHERE {pk}<=NVL((SELECT MAX(a.{pk}) FROM {table} a WHERE a.{pk}<={limit} "  # nosec B608
            f"AND NOT EXISTS (SELECT 1 FROM {table} b WHERE b.{pk}>a.{pk} "
            f"AND b.{pk}<=a.{pk}+{rows})),{limit})"
        )
    return key, where + " ORDER BY " + ",".join(f"{quote(c)} DESC" for c in key)


def reject_mismatched_char_references(staging: dict[str, dict[str, Any]]) -> None:
    """外部キーの片方だけ一時表で型が変わると、外部キーを作れない（ORA-02267）。生成の前に断る。"""
    for name, stage in staging.items():
        for c in stage["metadata"]["constraints"]:
            if c["kind"] != "R":
                continue
            parent = staging.get(c["reference"])
            parent_chars = parent["char_columns"] if parent else {}
            columns = [
                column
                for column, ref in zip(c["columns"], c["ref_columns"], strict=True)
                if (column in stage["char_columns"]) != (ref in parent_chars)
            ]
            if not columns:
                continue
            target = f"{name}: CHAR 列（{', '.join(columns)}）が参照する {c['reference']}"
            raise HTTPException(
                409,
                f"{target} と、長さの単位（CHAR / BYTE）が異なるため生成できません。"
                if parent
                else f"{target} も生成の対象に含めてください。",
            )


def ordered_tables(staging: dict[str, dict[str, Any]]) -> list[str]:
    remaining = set(staging)
    ordered: list[str] = []
    while remaining:
        ready = sorted(
            name
            for name in remaining
            if not any(
                c.get("reference") in remaining
                for c in staging[name]["metadata"]["constraints"]
                if c["kind"] == "R"
            )
        )
        if not ready:
            raise HTTPException(409, "循環・自己参照の外部キーを持つ表の事前確認は未対応です。")
        ordered.extend(ready)
        remaining.difference_update(ready)
    return ordered


class SyntheticPreview:
    def __init__(self, adapter: OracleNl2SqlAdapter):
        self.adapter = adapter

    def plan(self, run: SyntheticRun) -> dict[str, dict[str, Any]]:
        prefix = f"{self.adapter.settings.oracle_user.upper()}.NL2SQL_SP_"
        prefix += run.run_id.replace("-", "").upper()
        with self.adapter.connection() as conn, conn.cursor() as cur:
            plan = {
                target.table_name: {
                    "name": f"{prefix}_{i}",
                    "metadata": metadata(cur, target.table_name),
                    "char_columns": character_length_columns(cur, target.table_name),
                    "seeds": [],
                }
                for i, target in enumerate(run.targets)
            }
            ordered_tables(plan)
            reject_mismatched_char_references(plan)
            return plan

    def prepare(self, run: SyntheticRun, persist: Any) -> None:
        requested = {target.table_name: target.requested_rows for target in run.targets}
        # Persist names before DDL (implicit commit), so cleanup can find every table.
        with self.adapter.connection() as conn, conn.cursor() as cur:
            for name, stage in run.staging.items():
                table = qualified(stage["name"])
                cur.execute(
                    f"CREATE TABLE {table} AS SELECT * FROM {qualified(name)} WHERE 1=0"  # nosec B608
                )  # nosec B608
                identity = parse_object_identity(stage["name"])
                cur.execute(
                    "SELECT OBJECT_ID FROM ALL_OBJECTS WHERE OWNER=:owner "
                    "AND OBJECT_NAME=:name AND OBJECT_TYPE='TABLE'",
                    {"owner": identity.owner, "name": identity.object_name},
                )
                stage["object_id"] = int(cur.fetchone()[0])
                persist(run.staging)
                # 適用のときは元の CHAR 列へ INSERT するので、空白は Oracle が埋め直す。
                chars = stage["char_columns"]
                for column, length in chars.items():
                    cur.execute(
                        f"ALTER TABLE {table} MODIFY ({quote(column)} VARCHAR2({length} CHAR))"
                    )
                # Select AI は一時表の最大の主キーの続きから番号を付ける。空の一時表では 1 から
                # 始まり、適用で既存の行と重なるので、参考行が 0 件の指定でも 1 行入れる（#7405）。
                key, seed_order = primary_key_seed(name, stage["metadata"], requested.get(name, 0))
                samples = int(run.request.get("sample_rows", 0)) or min(len(key), 1)
                if samples:
                    names = [c[0] for c in stage["metadata"]["columns"]]
                    values = ",".join(
                        # 空白だけの値は RTRIM で NULL になるので、空白 1 文字を残す。
                        f"NVL2({quote(col)},NVL(RTRIM({quote(col)}),' '),NULL)"
                        if col in chars
                        else quote(col)
                        for col in names
                    )
                    cur.execute(
                        f"INSERT INTO {table} ({','.join(map(quote, names))}) "  # nosec B608
                        f"SELECT {values} FROM {qualified(name)}{seed_order} "
                        "FETCH FIRST :n ROWS ONLY",
                        {"n": samples},
                    )  # nosec B608
                    cur.execute(f"SELECT ROWIDTOCHAR(ROWID) FROM {table}")  # nosec B608
                    stage["seeds"] = [r[0] for r in cur.fetchall()]
                # Preserve comments and the logical target name for Select AI.
                source = parse_object_identity(name)
                cur.execute(
                    "SELECT COMMENTS FROM ALL_TAB_COMMENTS WHERE OWNER=:owner AND TABLE_NAME=:name",
                    {"owner": source.owner, "name": source.object_name},
                )
                comment_row = cur.fetchone()
                comment = f"{name}: {comment_row[0] or ''}" if comment_row else name
                cur.execute(f"COMMENT ON TABLE {table} IS '" + comment.replace("'", "''") + "'")  # nosec B608
                cur.execute(
                    "SELECT COLUMN_NAME, COMMENTS FROM ALL_COL_COMMENTS WHERE OWNER=:owner "
                    "AND TABLE_NAME=:name AND COMMENTS IS NOT NULL",
                    {"owner": source.owner, "name": source.object_name},
                )
                for column, comment in cur.fetchall():
                    cur.execute(
                        f"COMMENT ON COLUMN {table}.{quote(column)} IS '"
                        + comment.replace("'", "''")
                        + "'"
                    )  # nosec B608
                conn.commit()
                persist(run.staging)
            # NOVALIDATE allows existing seed rows whose parents are outside the sample.
            for kind in ("P", "U", "C", "R"):
                for name in ordered_tables(run.staging):
                    stage = run.staging[name]
                    for c in stage["metadata"]["constraints"]:
                        if c["kind"] != kind:
                            continue
                        cols = ",".join(quote(col) for col in c["columns"])
                        if kind in ("P", "U"):
                            clause = f"{'PRIMARY KEY' if kind == 'P' else 'UNIQUE'} ({cols})"
                        elif kind == "C":
                            clause = f"CHECK ({c['condition']})"
                        else:
                            ref = run.staging.get(c["reference"], {}).get("name", c["reference"])
                            ref_cols = ",".join(quote(col) for col in c["ref_columns"])
                            clause = (
                                f"FOREIGN KEY ({cols}) REFERENCES {qualified(ref)} ({ref_cols})"
                            )
                        cur.execute(
                            f"ALTER TABLE {qualified(stage['name'])} ADD {clause} ENABLE NOVALIDATE"
                        )  # nosec B608

    @staticmethod
    def select_sql(
        stage: dict[str, Any], *, time_zone_as_text: bool = False
    ) -> tuple[str, dict[str, str]]:
        # Seed rows guide the LLM but never appear in preview or get copied to the target.
        binds = {f"s{i}": value for i, value in enumerate(stage["seeds"])}
        where = (
            " WHERE ROWIDTOCHAR(ROWID) NOT IN (" + ",".join(":" + k for k in binds) + ")"
            if binds
            else ""
        )
        columns = ",".join(
            time_zone_as_iso_sql(quote(c[0]))
            if time_zone_as_text and _date_column_type(c[1]) == "TIMESTAMP WITH TIME ZONE"
            else quote(c[0])
            for c in stage["metadata"]["columns"]
        )
        return f"SELECT {columns} FROM {qualified(stage['name'])}{where}", binds  # nosec B608

    @staticmethod
    def check_identity(cur: Any, name: str, object_id: int) -> None:
        identity = parse_object_identity(name)
        cur.execute(
            "SELECT OBJECT_ID FROM ALL_OBJECTS WHERE OWNER=:owner "
            "AND OBJECT_NAME=:name AND OBJECT_TYPE='TABLE'",
            {"owner": identity.owner, "name": identity.object_name},
        )
        row = cur.fetchone()
        if not row or int(row[0]) != object_id:
            raise HTTPException(
                409, "対象表または確認用データが削除・再作成されています。生成し直してください。"
            )

    def snapshot(
        self, cur: Any, stage: dict[str, Any], limit: int = 0
    ) -> tuple[str, int, list[Any]]:
        self.check_identity(cur, stage["name"], stage["object_id"])
        sql, binds = self.select_sql(stage, time_zone_as_text=True)
        cur.execute(sql + " ORDER BY ROWID", binds)
        checksum = hashlib.sha256()
        count = 0
        preview: list[Any] = []
        while rows := cur.fetchmany(500):
            for row in rows:
                checksum.update(json.dumps(list(row), ensure_ascii=False, default=str).encode())
                checksum.update(b"\n")
                count += 1
                if len(preview) < limit:
                    preview.append([_coerce_result_value(value) for value in row])
        return checksum.hexdigest(), count, preview

    def seal(self, run: SyntheticRun) -> None:
        with self.adapter.connection() as conn, conn.cursor() as cur:
            for target in run.targets:
                stage = run.staging[target.table_name]
                checksum, count, _ = self.snapshot(cur, stage)
                if count != target.loaded_rows:
                    raise HTTPException(409, "生成記録と確認用データの件数が一致しません。")
                stage["checksum"], stage["count"] = checksum, count
        run.review_status = "ready"

    def results(self, run: SyntheticRun, name: str, limit: int) -> dict[str, Any]:
        if run.review_status not in {"ready", "applied"} or name not in run.staging:
            raise HTTPException(409, "確認用データの準備が完了していないか、既に破棄されています。")
        stage = run.staging[name]
        with self.adapter.connection() as conn, conn.cursor() as cur:
            checksum, count, rows = self.snapshot(cur, stage, limit)
        if checksum != stage["checksum"] or count != stage["count"]:
            raise HTTPException(409, "確認用データが変更されています。生成し直してください。")
        columns = [c[0] for c in stage["metadata"]["columns"]]
        return {
            "table_name": name,
            "run_id": run.run_id,
            "runtime": "oracle",
            "preview_digest": checksum,
            "results": {
                "column_metadata": [
                    {"name": c[0], "data_type": _date_column_type(c[1])}
                    for c in stage["metadata"]["columns"]
                ],
                "columns": columns,
                "rows": [dict(zip(columns, row, strict=True)) for row in rows],
                "total": count,
                "returned_count": len(rows),
                "has_more": count > len(rows),
            },
            "warnings": [],
            "generated_at": run.finished_at,
        }

    def apply(self, conn: Any, run: SyntheticRun) -> None:
        with conn.cursor() as cur:
            # Lock all targets and stages in a stable order before checking or inserting anything.
            for name in sorted(run.staging):
                cur.execute(f"LOCK TABLE {qualified(name)} IN SHARE ROW EXCLUSIVE MODE NOWAIT")  # nosec B608
                stage = run.staging[name]
                cur.execute(f"LOCK TABLE {qualified(stage['name'])} IN SHARE MODE NOWAIT")  # nosec B608
                self.check_identity(cur, name, run.request["_object_ids"][name])
                if metadata(cur, name) != stage["metadata"]:
                    raise HTTPException(
                        409, f"{name}: 表定義が変更されています。生成し直してください。"
                    )
                checksum, count, _ = self.snapshot(cur, stage)
                if checksum != stage["checksum"] or count != stage["count"]:
                    raise HTTPException(
                        409, "確認用データが変更されています。生成し直してください。"
                    )
            for name in ordered_tables(run.staging):
                stage = run.staging[name]
                sql, binds = self.select_sql(stage)
                columns = ",".join(quote(c[0]) for c in stage["metadata"]["columns"])
                cur.execute(f"INSERT INTO {qualified(name)} ({columns}) {sql}", binds)  # nosec B608
                if cur.rowcount != stage["count"]:
                    raise HTTPException(409, "適用件数を確認できません。変更を取り消します。")

    def cleanup(self, run: SyntheticRun) -> None:
        prefix = f"{self.adapter.settings.oracle_user.upper()}.NL2SQL_SP_"
        prefix += run.run_id.replace("-", "").upper()
        allowed = {f"{prefix}_{i}" for i in range(len(run.targets))}
        with self.adapter.connection() as conn, conn.cursor() as cur:
            for stage in run.staging.values():
                if stage["name"] not in allowed:
                    raise HTTPException(409, "確認用データの所有関係を確認できません。")
                identity = parse_object_identity(stage["name"])
                cur.execute(
                    "SELECT OBJECT_ID FROM ALL_OBJECTS WHERE OWNER=:owner "
                    "AND OBJECT_NAME=:name AND OBJECT_TYPE='TABLE'",
                    {"owner": identity.owner, "name": identity.object_name},
                )
                row = cur.fetchone()
                if not row:
                    continue
                if not stage.get("object_id") or int(row[0]) != stage["object_id"]:
                    raise HTTPException(
                        409, "確認用テーブルの識別情報が変わっているため削除できません。"
                    )
                try:
                    # Table names are reserved, random and persisted before creation; no user names.
                    cur.execute(f"DROP TABLE {qualified(stage['name'])} CASCADE CONSTRAINTS PURGE")  # nosec B608
                except Exception as exc:
                    if "ORA-00942" not in str(exc):
                        raise

    def execution_stopped(self, run: SyntheticRun) -> bool:
        """Recover a lost worker only after Oracle confirms the original session is gone."""
        if not run.session:
            return False
        with self.adapter.pooled_connection() as conn, conn.cursor() as cur:
            return session_ended(cur, run.session)

    def settle_interrupted(self, run: SyntheticRun) -> None:
        """途中で切れた生成を、一時表の実際の行数で確定する（要求件数から推定しない）。

        全件が入っていても Oracle の完了の記録が無いので `completed` にはしない（適用できない）。
        """
        with self.adapter.connection() as conn, conn.cursor() as cur:
            for target in run.targets:
                _, target.loaded_rows, _ = self.snapshot(cur, run.staging[target.table_name])
                if target.status != "completed":
                    target.status = "failed"
                    target.error = target.error or INTERRUPTED_MESSAGE
        run.status = "partial" if any(t.loaded_rows for t in run.targets) else "failed"
        # 呼び出しのエラー以外（照合の途中の「確認を続けています」など）は、終わった理由にしない。
        if not run.execution_returned or not run.message:
            run.message = INTERRUPTED_MESSAGE
