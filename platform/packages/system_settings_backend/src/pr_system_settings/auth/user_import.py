"""全員分の CSV から、ユーザーの登録・更新・無効化・再有効化を決める（3 製品共通。#7233）。

ここは DB に触れない。CSV の読み取り（`parse_user_csv`）と、今のユーザーとの差の計算
（`plan_user_import`）だけを行い、反映は store の `apply_user_import` が 1 つの transaction で行う。

- CSV は 1 人 1 行で、毎回全員分。CSV に無い「CSV で登録したユーザー」は無効にする。
- 手動で登録したユーザーは変えない。ログインユーザー ID が重なる行は誤りにする。
- 誤りが 1 行でもあれば、何も反映しない。
"""

from __future__ import annotations

import csv
import hashlib
import json
import unicodedata
from collections.abc import Callable, Iterable, Sequence
from dataclasses import astuple, dataclass
from io import StringIO
from typing import Annotated, Final, Literal

from pydantic import AfterValidator

from ..users_roles import LOGIN_USER_ID_RULE, is_valid_login_user_id
from .domain import FIXED_ADMIN_LOGIN_USER_ID, REGISTRATION_SOURCE_CSV, UserRecord

# CSV で無効にしてから、自動で削除するまでの日数。
USER_IMPORT_DELETE_AFTER_DAYS: Final = 30
# CSV で登録した有効なユーザーのうち、この割合（%）を超えて無効にするときは確認の語を求める。
USER_IMPORT_DISABLE_CONFIRM_PERCENT: Final = 10
USER_IMPORT_CONFIRMATION: Final = "ADMIN_EXECUTE"
USER_IMPORT_MAX_BYTES: Final = 5 * 1024 * 1024

# 列名の並びは、ログインユーザー ID・表示名・所属部門・所属グループ。
DEFAULT_USER_IMPORT_COLUMNS: Final = "職員番号,氏名,所属部門,所属グループ"
# DB の列の幅（bytes）。日本語は 1 文字 3 bytes。
_MAX_BYTES: Final = (64, 256, 512, 512)

type UserImportKind = Literal["add", "update", "disable", "enable"]


def user_import_columns(value: str) -> tuple[str, str, str, str]:
    """設定 `PLATFORM_USER_IMPORT_COLUMNS` の 4 つの列名（カンマ区切り）。"""
    names = [name.strip() for name in value.split(",")]
    if len(names) != 4 or not all(names) or len(set(names)) != 4:
        raise ValueError(
            "PLATFORM_USER_IMPORT_COLUMNS には、ログインユーザー ID・表示名・所属部門・"
            "所属グループの 4 つの異なる列名をカンマ区切りで指定してください。"
        )
    return names[0], names[1], names[2], names[3]


def _checked_columns(value: str) -> str:
    user_import_columns(value)
    return value


UserImportColumns = Annotated[str, AfterValidator(_checked_columns)]


@dataclass(frozen=True, slots=True)
class UserImportRow:
    line: int
    login_user_id: str
    display_name: str
    department: str
    group_name: str


@dataclass(frozen=True, slots=True)
class UserImportProblem:
    """直す所。`line` はファイルの行の番号（1 から）で、ファイル全体の誤りは None。"""

    line: int | None
    column: str
    message: str


@dataclass(frozen=True, slots=True)
class UserImportChange:
    kind: UserImportKind
    login_user_id: str
    display_name: str
    department: str
    group_name: str
    # 追加では空と 0。
    user_uuid: str = ""
    version: int = 0
    previous_display_name: str = ""
    previous_department: str = ""
    previous_group_name: str = ""


@dataclass(frozen=True, slots=True)
class UserImportPlan:
    changes: tuple[UserImportChange, ...]
    unchanged: int
    # CSV で登録した、今有効なユーザーの数（無効にする割合の分母）。
    active_imported: int

    def count(self, kind: UserImportKind) -> int:
        return sum(change.kind == kind for change in self.changes)

    @property
    def confirmation_required(self) -> bool:
        disabled = self.count("disable")
        return disabled * 100 > self.active_imported * USER_IMPORT_DISABLE_CONFIRM_PERCENT

    def digest(self, role_id: str) -> str:
        """確認した内容の印。反映のときに計算し直し、変わっていれば反映しない。"""
        content = json.dumps(
            [role_id, [astuple(change) for change in self.changes]], ensure_ascii=False
        )
        return hashlib.sha256(content.encode("utf-8")).hexdigest()


class UserImportRejected(Exception):
    """直す所があるので反映できない。"""

    def __init__(self, problems: Sequence[UserImportProblem]) -> None:
        super().__init__("CSV に直す所があります。")
        self.problems = tuple(problems)


def _decode(content: bytes) -> str:
    for encoding in ("utf-8-sig", "cp932"):
        try:
            return content.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise UserImportRejected(
        [UserImportProblem(None, "", "文字コードを UTF-8 か Shift_JIS（CP932）にしてください。")]
    )


def _numbered_rows(text: str) -> Iterable[tuple[int, list[str]]]:
    # strict: 閉じていない引用符で残りの行が 1 つの値になり、その人たちが無効になるのを防ぐ。
    reader = csv.reader(StringIO(text, newline=""), strict=True)
    line = 1
    try:
        for cells in reader:
            values = [cell.strip() for cell in cells]
            if any(values):
                yield line, values
            line = reader.line_num + 1
    except csv.Error as exc:
        raise UserImportRejected(
            [
                UserImportProblem(
                    line, "", 'CSV として読めません。引用符（"）が閉じているか確かめてください。'
                )
            ]
        ) from exc


def _value_problem(index: int, value: str) -> str:
    """1 つの値の誤りの文（無ければ空）。所属は空でもよい。"""
    if not value:
        return "値がありません。" if index < 2 else ""
    if any(unicodedata.category(char).startswith("C") for char in value):
        return "改行などの使えない文字が含まれています。"
    if index == 0:
        if value.casefold() == FIXED_ADMIN_LOGIN_USER_ID:
            return "system_admin は構成管理者専用のログインユーザー ID です。"
        return "" if is_valid_login_user_id(value) else LOGIN_USER_ID_RULE
    if len(value.encode("utf-8")) > _MAX_BYTES[index]:
        return f"長すぎます。日本語で {_MAX_BYTES[index] // 3} 文字以内にしてください。"
    return ""


def parse_user_csv(content: bytes, columns: tuple[str, str, str, str]) -> list[UserImportRow]:
    """CSV の行を読む。誤りがあれば、すべての誤りを `UserImportRejected` で返す。"""
    rows = iter(_numbered_rows(_decode(content)))
    header_line, header = next(rows, (1, []))
    header_problems = [
        UserImportProblem(
            header_line,
            name,
            "列がありません。" if name not in header else "同じ名前の列が 2 つ以上あります。",
        )
        for name in columns
        if header.count(name) != 1
    ]
    if header_problems:
        raise UserImportRejected(header_problems)
    positions = [header.index(name) for name in columns]
    parsed: list[UserImportRow] = []
    problems: list[UserImportProblem] = []
    first_lines: dict[str, int] = {}
    for line, cells in rows:
        if len(cells) != len(header):
            problems.append(
                UserImportProblem(
                    line,
                    "",
                    f"列の数が見出しと違います（見出し {len(header)}、この行 {len(cells)}）。",
                )
            )
            continue
        values = [cells[position] for position in positions]
        found = [
            UserImportProblem(line, columns[index], message)
            for index, value in enumerate(values)
            if (message := _value_problem(index, value))
        ]
        key = values[0].casefold()
        if key and key in first_lines:
            found.append(
                UserImportProblem(line, columns[0], f"{first_lines[key]} 行目と同じ値です。")
            )
        first_lines.setdefault(key, line)
        problems.extend(found)
        if not found:
            parsed.append(UserImportRow(line, *values))
    if not problems and not parsed:
        # 見出しだけのファイルで、全員を無効にしない。
        problems.append(UserImportProblem(None, "", "ユーザーの行がありません。"))
    if problems:
        raise UserImportRejected(problems)
    return parsed


def plan_user_import(
    rows: Sequence[UserImportRow],
    users: Sequence[UserRecord],
    *,
    login_column: str,
    actor_uuid: str,
    can_manage: Callable[[UserRecord], bool],
) -> UserImportPlan:
    """今のユーザーとの差。手動のユーザーとの重なりなどの誤りは `UserImportRejected`。"""
    existing = {user.login_user_id.casefold(): user for user in users}
    changes: list[UserImportChange] = []
    problems: list[UserImportProblem] = []
    unchanged = 0
    seen: set[str] = set()

    def change(kind: UserImportKind, user: UserRecord, row: UserImportRow | None) -> None:
        source = row or user
        if not can_manage(user):
            problems.append(
                UserImportProblem(
                    row.line if row else None,
                    login_column,
                    f"{user.login_user_id} を管理する権限がありません。",
                )
            )
        changes.append(
            UserImportChange(
                kind,
                user.login_user_id,
                source.display_name,
                source.department,
                source.group_name,
                user.user_uuid,
                user.version,
                user.display_name,
                user.department,
                user.group_name,
            )
        )

    for row in rows:
        user = existing.get(row.login_user_id.casefold())
        if user is None:
            changes.append(
                UserImportChange(
                    "add", row.login_user_id, row.display_name, row.department, row.group_name
                )
            )
            continue
        seen.add(user.user_uuid)
        if user.registration_source != REGISTRATION_SOURCE_CSV:
            problems.append(
                UserImportProblem(
                    row.line,
                    login_column,
                    f"{user.login_user_id} は手動で登録したユーザーです。",
                )
            )
        elif user.status == "DISABLED" and user.import_disabled_at is not None:
            change("enable", user, row)
        elif (user.display_name, user.department, user.group_name) != (
            row.display_name,
            row.department,
            row.group_name,
        ):
            change("update", user, row)
        else:
            unchanged += 1

    active_imported = 0
    for user in users:
        if user.registration_source != REGISTRATION_SOURCE_CSV or user.status != "ACTIVE":
            continue
        active_imported += 1
        if user.user_uuid in seen:
            continue
        if user.user_uuid == actor_uuid:
            problems.append(
                UserImportProblem(
                    None,
                    login_column,
                    f"操作しているあなた（{user.login_user_id}）の行がありません。",
                )
            )
        change("disable", user, None)
    if problems:
        raise UserImportRejected(problems)
    return UserImportPlan(tuple(changes), unchanged, active_imported)


def import_summary(plan: UserImportPlan) -> str:
    """監査ログの対象に残す件数の文。"""
    return (
        f"追加 {plan.count('add')}・更新 {plan.count('update')}・"
        f"無効化 {plan.count('disable')}・再有効化 {plan.count('enable')}"
    )
