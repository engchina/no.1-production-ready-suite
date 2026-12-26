"""`sandbox_run` のファイルの受け渡し（#5130・#7268。D-7268）。

- 入力: その会話で利用者が送った添付と、RAG に登録済みの Excel・CSV（`registered_files.py`）だけを
  `/workspace/input/` に置く。承認する人が見た名前と違うファイルを渡さないように、呼び出しの名前と
  添付の名前が同じことを確かめる。
- 出力: `/workspace/output/` の、呼び出しで名前を決めたファイルだけを Run の成果物にする（形式・
  大きさ・個数の上限は、ほかのファイルを作るツールと同じ）。`..` や symlink で外を読む要求は OCI が
  断る。
- 集計結果の表（#7267）: 受け取る CSV のうち `answer_tables` に名前を書いたものは、行と列に読んで
  結果の `tables` に入れる。回答の表・グラフ・Excel は、この値を参照する（`answer_data`）。
  値は CSV の文字のまま持つ。
- Excel の library（openpyxl。純粋な Python）を zip で置く。標準のイメージには無く、外部通信を
  拒否した Project では入れられない。
"""

from __future__ import annotations

import csv
import io
import logging
import unicodedata
import zipfile
from collections.abc import Callable
from functools import cache
from importlib import import_module
from pathlib import Path
from typing import Any

from pr_backend_core.logging import safe_exception_fields
from pr_system_settings.chat_attachments import ChatAttachmentToolError, is_safety_notice

from app.features.agent.artifact_file_store import (
    FILE_ARTIFACT_EXTENSIONS,
    PDF_MIME_TYPE,
    ZIP_MIME_TYPE,
    safe_file_name,
)
from app.features.agent.call_abort import TOOL_CALL_ABORTED_CODE
from app.features.agent.chat_attachments import thread_attachment_toolset
from app.features.agent.file_tool_support import MAX_FILES_PER_RUN, check_file_count, save_run_file
from app.features.agent.tools import ExternalToolError
from app.settings import get_settings

logger = logging.getLogger(__name__)

INPUT_DIR = "/workspace/input"
OUTPUT_DIR = "/workspace/output"
# 回答から値を参照する表の数と大きさの上限（表の全体と参照をモデルに渡す）。
MAX_ANSWER_TABLES = 5
MAX_TABLE_ROWS = 100
MAX_TABLE_COLUMNS = 12
MAX_TABLE_CELL_CHARS = 200
LIBRARY_PATH = "/workspace/.agent-python.zip"
# PDF・ZIP は Sandbox から受け取らない（D-7268 の形式だけ。PDF は `pdf_create`・`pdf_edit` が作る。
# #7197・#7198）。
_OUTPUT_MIME_TYPES = {
    extension: mime
    for mime, extension in FILE_ARTIFACT_EXTENSIONS.items()
    if mime not in {PDF_MIME_TYPE, ZIP_MIME_TYPE}
}
OUTPUT_EXTENSIONS = tuple(_OUTPUT_MIME_TYPES)


class SandboxFileTooLarge(Exception):
    """上限を超えたので、読むのをやめた。"""


def _name(value: Any) -> str:
    # macOS で付けた名前は濁点が分かれている（NFD）。モデルが書く名前と同じ形にそろえる。
    return unicodedata.normalize("NFC", str(value or ""))


def input_files(arguments: dict[str, Any], run: Any) -> list[tuple[str, bytes]]:
    """渡す添付の、名前と中身（この会話に無い・名前が違うものは `ExternalToolError`）。

    この Run で安全チェックにより外した添付は、ファイルのままでも渡さない（#7123）。
    """
    requested = arguments.get("input_files") or []
    if not requested:
        return []
    from app.features.agent.runtime import runtime_repository

    toolset = thread_attachment_toolset(
        run.thread_id, only=runtime_repository.thread_attachment_ids(run.id)
    )
    blocked = {item.attachment_id for item in run.attachment_notices if is_safety_notice(item)}
    if toolset is None:
        raise ExternalToolError("sandbox.input_file", "この会話には、渡せる添付がありません。")
    files: dict[str, bytes] = {}
    for item in requested:
        if item["attachment_id"] in blocked:
            raise ExternalToolError(
                "sandbox.input_file", "安全チェックを通っていない添付は渡せません。"
            )
        try:
            record, data = toolset.original(str(item["attachment_id"]))
        except ChatAttachmentToolError as exc:
            raise ExternalToolError("sandbox.input_file", str(exc)) from exc
        name = _name(record.file_name)
        if name != _name(item["file_name"]):
            raise ExternalToolError(
                "sandbox.input_file",
                "file_name が添付の名前と違います。添付の索引の attachment_id と名前を、"
                "そのまま指定してください。",
            )
        if name in files:
            raise ExternalToolError(
                "sandbox.input_file",
                "同じ名前の添付は 1 回に 1 つだけ渡せます。コマンドを分けてください。",
            )
        files[name] = data
    return list(files.items())


def output_names(arguments: dict[str, Any], run: Any) -> list[str]:
    """受け取るファイルの名前（使えない名前・上限まで作った後の呼び出しは、実行の前に断る）。

    名前の形は引数の schema の `pattern` にしない。出力の形を強制するモデルが、正規表現に合うだけの
    でたらめな名前を作る（grok-4.7 で確認）。
    """
    names = [str(name) for name in arguments.get("output_files") or []]
    for name in names:
        mime_type = _OUTPUT_MIME_TYPES.get(Path(name).suffix)
        # 保存の名前（パス区切り・制御文字などを直したもの）と同じ名前だけを受け取る。
        if mime_type is None or safe_file_name(name, mime_type) != _name(name):
            raise ExternalToolError(
                "sandbox.output_file",
                f"output_files には、{OUTPUT_DIR} の中のファイルの名前だけを書いてください"
                f'（フォルダー・記号 \\ / : * ? " < > | は使えません。形式は '
                f"{' / '.join(OUTPUT_EXTENSIONS)}）。",
            )
    if names:
        check_file_count(run, MAX_FILES_PER_RUN)
    return names


def table_names(arguments: dict[str, Any], outputs: list[str]) -> list[str]:
    """回答から値を参照する CSV の名前。

    受け取るファイルに無い・CSV でないものは、実行の前に断る。
    """
    names = [str(name) for name in arguments.get("answer_tables") or []]
    if any(name not in outputs or Path(name).suffix != ".csv" for name in names):
        raise ExternalToolError(
            "sandbox.answer_table",
            "answer_tables には、output_files に書いた .csv の名前だけを書いてください。",
        )
    return names


def read_table(name: str, data: bytes) -> dict[str, Any]:
    """集計結果の CSV（1 行目が列の名前）を、値を参照できる表にする。直し方は `ValueError`。"""
    try:
        lines = [row for row in csv.reader(io.StringIO(data.decode("utf-8-sig"))) if row]
    except (UnicodeDecodeError, csv.Error) as exc:
        raise ValueError("UTF-8 の CSV として読めません。") from exc
    columns = [cell.strip() for cell in lines[0]] if lines else []
    rows = [[cell.strip() for cell in row] for row in lines[1:]]
    if not all(columns) or len(set(columns)) != len(columns) or not columns:
        raise ValueError("1 行目に、空でなく重複しない列の名前を書いてください。")
    if any(len(row) != len(columns) for row in rows):
        raise ValueError("各行の列の数を、1 行目とそろえてください。")
    if len(rows) > MAX_TABLE_ROWS or len(columns) > MAX_TABLE_COLUMNS:
        raise ValueError(
            f"表は {MAX_TABLE_ROWS} 行・{MAX_TABLE_COLUMNS} 列までです。集計した結果だけの CSV に"
            "してください。"
        )
    if any(len(cell) > MAX_TABLE_CELL_CHARS for row in [columns, *rows] for cell in row):
        raise ValueError(f"1 つの値は {MAX_TABLE_CELL_CHARS} 文字までにしてください。")
    return {
        "file_name": name,
        "status": "done",
        "columns": columns,
        "rows": [dict(zip(columns, row, strict=True)) for row in rows],
    }


def save_outputs(
    run_id: str, names: list[str], read: Callable[[str, int], bytes]
) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    """作られたファイルを Run の成果物にする（成果物の参照と、受け取れなかった理由）。"""
    limit = get_settings().agent_artifact_file_max_bytes
    saved: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    for name in names:
        try:
            data = read(f"{OUTPUT_DIR}/{name}", limit)
            saved.append(
                save_run_file(
                    run_id,
                    MAX_FILES_PER_RUN,
                    file_name=name,
                    mime_type=_OUTPUT_MIME_TYPES[Path(name).suffix],
                    data=data,
                )
            )
        except SandboxFileTooLarge:
            errors.append(
                {"file_name": name, "message": f"大きすぎます（上限は {limit} バイト）。"}
            )
        except ExternalToolError as exc:
            if exc.code == TOOL_CALL_ABORTED_CODE:
                raise
            errors.append({"file_name": name, "message": exc.message})
        except Exception as exc:  # コマンドは終わっているので、結果は捨てずに理由だけを返す
            missing = getattr(exc, "status", None) in {400, 404}
            if not missing:
                logger.warning("agent_sandbox_read_failed", extra=safe_exception_fields(exc))
            message = f"{OUTPUT_DIR} に、このファイルがありません。"
            errors.append(
                {"file_name": name, "message": message if missing else "読み取れませんでした。"}
            )
    return saved, errors


@cache
def python_library() -> bytes:
    """Sandbox に置く Python の library（openpyxl と、その依存の et_xmlfile）。"""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for package in ("openpyxl", "et_xmlfile"):
            root = Path(str(import_module(package).__file__)).parent
            for path in sorted(root.rglob("*.py")):
                archive.write(path, f"{package}/{path.relative_to(root)}")
    return buffer.getvalue()
