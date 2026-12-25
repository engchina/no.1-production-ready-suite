"""PDF のファイル（.pdf）を作る Control Plane のツール `pdf_create`（#7197）。

- 渡し方: スキルが `control-plane:pdf_create` を宣言した業務 Agent の Run にだけ渡る（業務 Agent・
  Run に暗黙に足さない。不変条件 1）。LibreOffice か字体が無い環境では渡さない
  （`pdf_convert.unavailable_reason`。判定は組み込み Runtime）。実行は `tool_registry.invoke`
  （ツール権限・監査）を通る。Run の中の成果物だけを変えるので、既定では承認が要らない。
- 引数: 同じ Run で `docx_create`・`pptx_create` が作ったファイルの ID と、元のファイルを残すか。
  内容はここでは受け取らない（表の参照・グラフ・上限の検査は、元のファイルを作るツールが持つ）。
- 変換してよいのは、その 2 つのツールの結果にあるファイルだけ（Run の step で確かめる）。Sandbox が
  作った .docx などは、外から来た内容を含みうるので、Agent のサーバーの LibreOffice で開かない。
- PDF だけを渡すときは、PDF を保存してから元のファイルを成果物から外す（変換・保存に失敗したら
  元のファイルは残る）。1 つの Run のファイルの数は、外す元のファイルを除いて数える。
- 結果・イベント・ログにファイルの中身を載せない（参照とページの数だけを返す）。

ツールの層（`tools.py`）からは import しない（Run の module を読むため）。`tool_registry` への登録は
組み込み Runtime（`builtin_runtime`）がする。
"""

from __future__ import annotations

from typing import Any

from app.features.agent.artifact_file_store import (
    FILE_ARTIFACT_EXTENSIONS,
    FILE_ARTIFACT_KIND,
    PDF_MIME_TYPE,
)
from app.features.agent.docx_tool import DOCX_CREATE_TOOL
from app.features.agent.file_tool_support import (
    FILE_OUTPUT_SCHEMA,
    MAX_FILES_PER_RUN,
    check_file_count,
    invalid_content,
    running_run,
    save_run_file,
)
from app.features.agent.pdf_convert import (
    CONVERT_TIMEOUT_SECONDS,
    QUEUE_TIMEOUT_SECONDS,
    convert_to_pdf,
)
from app.features.agent.pptx_tool import PPTX_CREATE_TOOL
from app.features.agent.table_columns import SpecIssue
from app.features.agent.tools import ToolDefinition, ToolHandler, ToolInvocationContext

PDF_CREATE_TOOL = "pdf_create"
# 変換してよいファイルを作るツール。
SOURCE_TOOLS = (DOCX_CREATE_TOOL, PPTX_CREATE_TOOL)

PDF_CREATE_INPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "artifact_id": {
            "type": "string",
            "minLength": 1,
            "description": (
                f"PDF にするファイルの ID。この実行の {' か '.join(SOURCE_TOOLS)} の結果の "
                "file.artifact_id"
            ),
        },
        "keep_source": {
            "type": "boolean",
            "description": (
                "元の Word・PowerPoint のファイルも利用者に渡すか。利用者が両方の形式を求めたとき"
                "だけ true。PDF だけを求めたときは false（元のファイルは渡されなくなる）"
            ),
        },
    },
    "required": ["artifact_id", "keep_source"],
    "additionalProperties": False,
}
PDF_CREATE_OUTPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "file": FILE_OUTPUT_SCHEMA,
        "page_count": {"type": "integer", "description": "PDF のページの数"},
        "source_kept": {
            "type": "boolean",
            "description": "元のファイルも利用者に渡されるか",
        },
    },
}

PDF_CREATE_DEFINITION = ToolDefinition(
    name=PDF_CREATE_TOOL,
    title="PDF のファイルの作成",
    description=(
        f"{'・'.join(SOURCE_TOOLS)} で作ったファイルから、PDF のファイル（.pdf）を作る。利用者が "
        "PDF での出力を求めたときに使う。\n\n"
        "## Step 1: 元のファイルを指定する\n"
        "この実行で作った Word か PowerPoint のファイルを渡す。内容と体裁は元のファイルと同じに"
        "なる（字体だけは PDF 用のものになり、発表者ノートは入らない）。添付されたファイル・ほかの"
        "ツールで作ったファイルの変換、既存の PDF の編集・結合・分割、パスワード・透かし・電子署名"
        "はできない。\n\n"
        "## Step 2: 結果を確かめる\n"
        "作ったファイルは利用者の画面に表示され、利用者がダウンロードできる。結果の file.file_name "
        f"がファイル名。1 回の実行で作れるファイルは {MAX_FILES_PER_RUN} 個まで。"
    ),
    input_schema=PDF_CREATE_INPUT_SCHEMA,
    output_schema=PDF_CREATE_OUTPUT_SCHEMA,
    # Run の成果物を変えるだけで、外部へ書かない（`xlsx_create` と同じ宣言。既定は承認なし）。
    side_effects=False,
    timeout_seconds=QUEUE_TIMEOUT_SECONDS + CONVERT_TIMEOUT_SECONDS,
    audit_tags=["output", "file"],
)


def _source_artifact(run: Any, artifact_id: str) -> Any:
    """PDF にする成果物（この Run の `SOURCE_TOOLS` が作り、まだ残っているもの）。"""
    created: set[str] = set()
    for step in run.steps:
        call, result = step.tool_call, step.tool_result
        if call is None or call.name not in SOURCE_TOOLS or result is None or not result.success:
            continue
        file = (result.output or {}).get("file")
        if isinstance(file, dict):
            created.add(str(file.get("artifact_id")))
    for artifact in run.artifacts:
        if (
            artifact.id == artifact_id
            and artifact.id in created
            and artifact.kind == FILE_ARTIFACT_KIND
        ):
            return artifact
    raise invalid_content(
        [
            SpecIssue(
                "artifact_id",
                "unknown_file",
                f"この実行の {' か '.join(SOURCE_TOOLS)} で作ったファイルの ID ではありません。"
                "先にそのツールでファイルを作り、結果の file.artifact_id を渡してください。",
            )
        ]
    )


def _create_pdf(arguments: dict[str, Any], context: ToolInvocationContext) -> dict[str, Any]:
    from app.features.agent.runtime import runtime_repository

    run = running_run(context.run_id)
    source = _source_artifact(run, str(arguments.get("artifact_id") or ""))
    keep_source = bool(arguments.get("keep_source"))
    # 元のファイルを外すときは、保存した後に 1 つ減る（上限の数のままで置き換えられる）。
    limit = MAX_FILES_PER_RUN + (0 if keep_source else 1)
    check_file_count(run, limit)
    file = runtime_repository.read_artifact_file(run.id, source.id)
    converted = convert_to_pdf(file.data, FILE_ARTIFACT_EXTENSIONS[file.mime_type])
    reference = save_run_file(
        run.id, limit, file_name=file.file_name, mime_type=PDF_MIME_TYPE, data=converted.data
    )
    if not keep_source:
        runtime_repository.discard_file_artifact(run.id, source.id)
    return {
        "file": reference,
        "page_count": converted.page_count,
        "source_kept": keep_source,
    }


def pdf_create_tool() -> tuple[ToolDefinition, ToolHandler]:
    """`tool_registry` に登録する `pdf_create`（定義と handler）。"""
    return PDF_CREATE_DEFINITION, _create_pdf


__all__ = [
    "PDF_CREATE_DEFINITION",
    "PDF_CREATE_INPUT_SCHEMA",
    "PDF_CREATE_TOOL",
    "SOURCE_TOOLS",
    "pdf_create_tool",
]
