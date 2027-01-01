"""`.env` の排他付き部分更新。

NL2SQL の app/env_file.py と settings router から移設した（#97）。
"""

from __future__ import annotations

import fcntl
import re
import stat
import threading
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager, suppress
from pathlib import Path
from typing import Any
from uuid import uuid4

from pr_backend_core.api.edit_version import ensure_edit_version

DEFAULT_ENV_FILE_MODE = 0o600
ENV_ASSIGNMENT_RE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=")
# 見本（`.env.example`）の変数の行（コメントアウトした既定も含む）と、種類ごとの区分の見出し。
_EXAMPLE_KEY_RE = re.compile(r"^(?:#\s?)?([A-Z][A-Z0-9_]*)=")
_SECTION_RE = re.compile(r"^# =====.*=====\s*$")

_LOCKS_GUARD = threading.Lock()
_PROCESS_LOCKS: dict[Path, threading.RLock] = {}
# いま lock を持っている `.env`（`_PROCESS_LOCKS` の lock の中だけで読み書きする）。
_HELD_PATHS: set[Path] = set()


def _canonical_path(path: Path) -> Path:
    return path.expanduser().resolve(strict=False)


def _process_lock_for(path: Path) -> threading.RLock:
    with _LOCKS_GUARD:
        return _PROCESS_LOCKS.setdefault(path, threading.RLock())


@contextmanager
def locked_env_file(path: Path) -> Iterator[Path]:
    """同一 `.env` の read-modify-replace 全体を process/thread 間で直列化する。

    同じ thread は入れ子にできる（内側は外側の lock をそのまま使う）。
    """
    env_path = _canonical_path(path)
    process_lock = _process_lock_for(env_path)
    with process_lock:
        if env_path in _HELD_PATHS:
            # flock は開き直した fd では同じ process でも待ち続けるので、取り直さない。
            yield env_path
            return
        env_path.parent.mkdir(parents=True, exist_ok=True)
        lock_path = env_path.with_name(f".{env_path.name}.lock")
        with lock_path.open("a+", encoding="utf-8") as lock_file:
            with suppress(OSError):
                lock_path.chmod(DEFAULT_ENV_FILE_MODE)
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
            _HELD_PATHS.add(env_path)
            try:
                yield env_path
            finally:
                _HELD_PATHS.discard(env_path)
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


@contextmanager
def versioned_env_update(
    path: Path,
    *,
    get_settings: Callable[[], Any],
    version_of: Callable[[Any], str],
    expected: str | None,
) -> Iterator[Any]:
    """`.env` の lock の中で今の設定を読み直し、編集の版が合うときだけ保存させる（D-7584・#7588）。

    違えば `EditConflictError`（保存しない）。呼び出し側は、この中で `.env` へ書いてから、渡された
    Settings に反映する（書けなければ Settings も版も変わらない）。
    """
    with locked_env_file(path):
        settings = get_settings()
        ensure_edit_version(expected, version_of(settings))
        yield settings


def replace_env_file(
    path: Path,
    content: str,
    *,
    default_mode: int = DEFAULT_ENV_FILE_MODE,
) -> None:
    """同一ディレクトリの一時ファイルから `.env` を atomic replace する（既存の権限を保つ）。"""
    env_path = _canonical_path(path)
    env_path.parent.mkdir(parents=True, exist_ok=True)
    mode = stat.S_IMODE(env_path.stat().st_mode) if env_path.exists() else default_mode
    tmp_path = env_path.with_name(f".{env_path.name}.tmp-{uuid4().hex}")
    try:
        tmp_path.write_text(content, encoding="utf-8")
        tmp_path.chmod(mode)
        tmp_path.replace(env_path)
        env_path.chmod(mode)
    finally:
        with suppress(OSError):
            tmp_path.unlink()


def env_assignment_key(line: str) -> str | None:
    """通常の .env 代入行から key を取り出す。コメント行は対象外。"""
    if line.lstrip().startswith("#"):
        return None
    match = ENV_ASSIGNMENT_RE.match(line)
    return match.group(1) if match else None


# python-dotenv（pydantic-settings の `env_file` も同じ）は引用符の種類によらず `${NAME}` /
# `${NAME:-既定値}` を展開し、`$` のエスケープを持たない。名前が空の `${:-$}` は
# （名前が空の変数は無いので）常に既定値の `$` に展開されるため、値の `${` を `${:-$}{` と
# 書けば、読み戻すと `${` に戻る（#1112）。
_DOLLAR_BRACE = "${"
_LITERAL_DOLLAR_BRACE = "${:-$}{"
# 二重引用符の中で python-dotenv が元に戻すエスケープ（`\\` `\"` `\n` `\r`）。
_DOUBLE_QUOTE_ESCAPES = str.maketrans({"\\": "\\\\", '"': '\\"', "\n": "\\n", "\r": "\\r"})


def format_env_value(value: str) -> str:
    """値を変えずに `.env` の 1 行へ書ける形にする（python-dotenv で読み戻すと同じ値になる）。

    secret（パスワード・API キー）の前後の空白も値として残す。前後の空白を除くべき項目は、
    呼び出し側（API の入力の検証）で除く。
    """
    if not value:
        return ""
    escaped = value.replace(_DOLLAR_BRACE, _LITERAL_DOLLAR_BRACE)
    if re.search(r"[\s#\"'\\]", value):
        return '"' + escaped.translate(_DOUBLE_QUOTE_ESCAPES) + '"'
    return escaped


def _example_layout(env_path: Path) -> list[tuple[str, list[str]]]:
    """同じディレクトリの見本の（区分の見出し, 変数）の並び。見本が無ければ空。"""
    try:
        lines = env_path.with_name(".env.example").read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    layout: list[tuple[str, list[str]]] = []
    for line in lines:
        if _SECTION_RE.match(line):
            layout.append((line, []))
        elif layout and (match := _EXAMPLE_KEY_RE.match(line)):
            layout[-1][1].append(match.group(1))
    return layout


def _is_note(line: str) -> bool:
    """変数の説明のコメント（区分の見出しは含まない）。"""
    return line.startswith("#") and not _SECTION_RE.match(line)


def _insert_like_example(
    lines: list[str], key: str, assignment: str, layout: list[tuple[str, list[str]]]
) -> bool:
    """`assignment` を見本と同じ区分・順の位置に入れる（#7214）。見本に無い変数なら False。"""
    section = next((i for i, (_, keys) in enumerate(layout) if key in keys), None)
    if section is None:
        return False
    positions = {
        name: index for index, line in enumerate(lines) if (name := env_assignment_key(line))
    }
    title, keys = layout[section]
    order = keys.index(key)
    # 同じ区分で前にある変数の後ろ。無ければ、後にある変数の前（その説明のコメントより前）。
    for name in reversed(keys[:order]):
        if name in positions:
            lines.insert(positions[name] + 1, assignment)
            return True
    for name in keys[order + 1 :]:
        if name in positions:
            index = positions[name]
            while index and _is_note(lines[index - 1]):
                index -= 1
            lines.insert(index, assignment)
            return True
    # 区分の変数がまだ無い。見出しだけあればその下、無ければ前の区分の後ろに見出しごと足す。
    if title in lines:
        lines.insert(lines.index(title) + 1, assignment)
        return True
    earlier = [positions[n] for _, names in layout[:section] for n in names if n in positions]
    later = [positions[n] for _, names in layout[section + 1 :] for n in names if n in positions]
    if earlier:
        index = max(earlier) + 1
        lines[index:index] = ["", title, assignment]
    elif later:
        index = min(later)
        while index and lines[index - 1].startswith("#"):
            index -= 1
        lines[index:index] = [title, assignment, ""]
    else:
        lines.extend([*([""] if lines and lines[-1].strip() else []), title, assignment])
    return True


def write_env_values(
    path: Path,
    values: Mapping[str, str | None],
    *,
    section_comment: str,
) -> None:
    """既存 .env のコメントや無関係な値を保ったまま、指定 key だけ更新する。

    value が None の key は削除する。新しい key は、同じディレクトリの
    見本（`.env.example`）と同じ区分・順の位置に入れる（#7214）。見本に無い key は
    `section_comment` の下に追記する。
    書込みに失敗した場合は OSError をそのまま送出する（呼出側で API エラーへ変換する）。
    """
    with locked_env_file(path) as env_path:
        write_env_values_locked(env_path, values, section_comment=section_comment)


def write_env_values_locked(
    env_path: Path,
    values: Mapping[str, str | None],
    *,
    section_comment: str,
) -> None:
    """`write_env_values` と同じ書き込みを、`locked_env_file` の lock を持っている側が行う。

    DB の変更と失敗時の復元を、同じ lock の中で行うときに使う。
    """
    lines = env_path.read_text(encoding="utf-8").splitlines() if env_path.exists() else []
    next_lines: list[str] = []
    written: set[str] = set()
    for line in lines:
        key = env_assignment_key(line)
        if key is None or key not in values:
            next_lines.append(line)
            continue
        if key in written:
            continue
        value = values[key]
        written.add(key)
        if value is None:
            continue
        next_lines.append(f"{key}={format_env_value(value)}")

    layout = _example_layout(env_path)
    missing = [
        key
        for key, value in values.items()
        if key not in written
        and value is not None
        and not _insert_like_example(next_lines, key, f"{key}={format_env_value(value)}", layout)
    ]
    if missing:
        if next_lines and next_lines[-1].strip():
            next_lines.append("")
        next_lines.append(section_comment)
        for key in missing:
            value = values[key]
            if value is not None:
                next_lines.append(f"{key}={format_env_value(value)}")

    content = "\n".join(next_lines).rstrip() + "\n"
    replace_env_file(env_path, content)
