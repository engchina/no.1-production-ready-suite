"""既存の PDF を加工する Control Plane のツール `pdf_edit`（#7198。D-7198）。

- 渡し方: スキルが `control-plane:pdf_edit` を宣言した業務 Agent の Run にだけ渡る（不変条件 1）。
  実行は `tool_registry.invoke`（ツール権限・監査）を通る。Run の成果物だけを変えるので、既定では
  承認が要らない。
- 使える PDF: その会話で利用者が送った、期限内の添付と、同じ会話で業務 Agent が作った PDF（この Run
  と、完了して利用者に渡した前の Run の成果物）。ほかの会話・取り下げた Run のファイルは使えない。
  前の Run の分は、モデルが ID を知らないので索引を指示に足す（`created_pdf_instructions`）。
- 引数: できあがりのファイルごとに、どの PDF のどのページをどの順で並べるか。結合・抜き出し・削除・
  並べ替え・回転はすべてこの並べ方で表す。`split_every` はできた PDF を決まったページ数で分ける。
- 個数が上限に収まらなければ、ZIP 1 つにまとめる。保存の前に全部を検査し、断るときはファイルを
  残さない。
- この Run で作った PDF を材料にしたときは、利用者がそれも求めたときだけ残す
  （`pdf_create` と同じ）。
- 加工の本体は `pdf_edit`（外から来た PDF は、この process で開かない）。

ツールの層（`tools.py`）からは import しない。`tool_registry` への登録は組み込み Runtime がする。
"""

from __future__ import annotations

import io
import unicodedata
import zipfile
from collections.abc import Collection, Iterator, Sequence
from typing import Any, NoReturn

from pr_system_settings.chat_attachments import ChatAttachmentToolError

from app.features.agent import pdf_convert
from app.features.agent.artifact_file_store import (
    FILE_ARTIFACT_KIND,
    FILE_TOO_LARGE,
    PDF_MIME_TYPE,
    ZIP_MIME_TYPE,
    ArtifactFileError,
    checked_file,
    safe_file_name,
)
from app.features.agent.chat_attachments import thread_attachment_toolset
from app.features.agent.file_tool_support import (
    FILE_OUTPUT_SCHEMA,
    MAX_FILES_PER_RUN,
    check_file_count,
    file_count,
    invalid_content,
    running_run,
    save_run_files,
)
from app.features.agent.pdf_edit import (
    EDIT_TIMEOUT_SECONDS,
    MAX_PAGES,
    EditedPdf,
    PdfEditError,
    edit_pdf,
)
from app.features.agent.support_task import PDF_EDIT
from app.features.agent.table_columns import SpecIssue
from app.features.agent.tools import (
    ExternalToolError,
    ToolDefinition,
    ToolHandler,
    ToolInvocationContext,
)
from app.settings import get_settings

PDF_EDIT_TOOL = PDF_EDIT
MAX_SOURCES = 20
MAX_OUTPUT_SPECS = 100
TITLE_MAX_CHARS = 80
WATERMARK_MAX_CHARS = 40
# 指示に足す索引に載せる、前の Run で作った PDF の数（新しいものから）。
MAX_LISTED_PDFS = 30
SIGNATURE_NOTICE = "電子署名のある PDF を加工しました。できたファイルでは、その署名は無効です。"

PDF_EDIT_UNREADABLE = "pdf_edit.unreadable"
PDF_EDIT_PROTECTED = "pdf_edit.protected"
PDF_EDIT_TIMEOUT = "pdf_edit.timeout"
PDF_EDIT_FAILED = "pdf_edit.failed"


def _ranges_schema(description: str) -> dict[str, Any]:
    return {
        "type": ["array", "null"],
        "minItems": 1,
        "maxItems": MAX_PAGES,
        "description": description,
        "items": {
            "type": "object",
            "properties": {
                "first": {"type": "integer", "minimum": 1, "description": "最初のページ"},
                "last": {
                    "type": ["integer", "null"],
                    "minimum": 1,
                    "description": "最後のページ（この番号も含む）。null は末尾まで",
                },
            },
            "required": ["first", "last"],
            "additionalProperties": False,
        },
    }


PDF_EDIT_INPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "title": {
            "type": "string",
            "minLength": 1,
            "maxLength": TITLE_MAX_CHARS,
            "description": "できあがり全体の短い題。ZIP にまとめたときのファイル名になる",
        },
        "files": {
            "type": "array",
            "minItems": 1,
            "maxItems": MAX_OUTPUT_SPECS,
            "description": "作る PDF（1 つの項目が 1 つの PDF）",
            "items": {
                "type": "object",
                "properties": {
                    "title": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": TITLE_MAX_CHARS,
                        "description": "ファイル名（拡張子なし）",
                    },
                    "parts": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": MAX_PAGES,
                        "description": "この PDF に入れるページ。書いた順に並ぶ",
                        "items": {
                            "type": "object",
                            "properties": {
                                "source_id": {
                                    "type": "string",
                                    "minLength": 1,
                                    "description": (
                                        "元の PDF の ID。添付の attachment_id か、この会話で"
                                        "作った PDF の artifact_id"
                                    ),
                                },
                                "pages": _ranges_schema(
                                    "使うページ。先頭のページを 1 と数えた番号で、書いた順に並ぶ"
                                    "（紙面に印刷された番号ではない）。null は全部のページ"
                                ),
                                "rotate": {
                                    "type": "integer",
                                    "enum": [0, 90, 180, 270],
                                    "description": "今見えている向きから時計回りに回す角度",
                                },
                            },
                            "required": ["source_id", "pages", "rotate"],
                            "additionalProperties": False,
                        },
                    },
                    "split_every": {
                        "type": ["integer", "null"],
                        "minimum": 1,
                        "maximum": MAX_PAGES,
                        "description": (
                            "この PDF を、先頭から何ページごとに別のファイルに分けるか"
                            "（1 は 1 ページずつ。名前の後ろに番号が付く）。null は分けない"
                        ),
                    },
                },
                "required": ["title", "parts", "split_every"],
                "additionalProperties": False,
            },
        },
        "watermark": {
            "type": ["object", "null"],
            "description": "透かし。入れないときは null",
            "properties": {
                "text": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": WATERMARK_MAX_CHARS,
                    "description": "透かしの文字（1 行）",
                },
                "pages": _ranges_schema(
                    "入れるページ。並べ終えた後の PDF の番号（分ける前）。null は全部のページ"
                ),
            },
            "required": ["text", "pages"],
            "additionalProperties": False,
        },
        "keep_sources": {
            "type": "boolean",
            "description": (
                "この実行で作った PDF を材料にしたとき、それも別のファイルとして利用者に渡すか。"
                "利用者がそれも求めたときだけ true。添付と、前に渡したファイルは変わらない"
            ),
        },
    },
    "required": ["title", "files", "watermark", "keep_sources"],
    "additionalProperties": False,
}
PDF_EDIT_OUTPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "files": {"type": "array", "items": FILE_OUTPUT_SCHEMA},
        "pdf_count": {"type": "integer", "description": "できた PDF の数"},
        "page_counts": {
            "type": "array",
            "items": {"type": "integer"},
            "description": "できた PDF のページの数（できた順）",
        },
        "zipped": {
            "type": "boolean",
            "description": "個数が上限に収まらず、できた PDF を ZIP 1 つにまとめたか",
        },
        "notice": {"type": "string", "description": "利用者に必ず伝えること"},
    },
}

PDF_EDIT_DEFINITION = ToolDefinition(
    name=PDF_EDIT_TOOL,
    title="PDF の加工",
    description=(
        "既存の PDF から、結合・分割・ページの抜き出し・削除・並べ替え・回転・文字の透かしをした"
        "新しい PDF を作る。元の PDF は変わらない。\n\n"
        "## Step 1: 元の PDF を選ぶ\n"
        "使えるのは、この会話で利用者が添付した PDF と、この会話で作った PDF だけ。"
        "壊れた PDF、パスワードか操作の制限が付いた PDF は使えない。\n\n"
        "## Step 2: できあがりを指定する\n"
        "files の 1 項目が 1 つの PDF になる。入れるページを parts に、出る順に書く。残さない"
        "ページは書かない。ページごとに回す向きが違うときは、parts を分ける。透かしは、斜め・"
        "薄い灰色でページの中央に入る（位置・色・大きさは選べない）。文字の書き換え、画像の透かし、"
        "電子署名、パスワードの設定と解除、文字や表の抽出はできない。\n\n"
        "## Step 3: 結果を確かめる\n"
        "作ったファイルは利用者の画面に表示され、利用者がダウンロードできる。1 回の実行で渡せる"
        f"ファイルは {MAX_FILES_PER_RUN} 個までで、収まらないときは ZIP 1 つにまとまる。"
        "notice があれば、その内容を利用者に伝える。"
    ),
    input_schema=PDF_EDIT_INPUT_SCHEMA,
    output_schema=PDF_EDIT_OUTPUT_SCHEMA,
    # Run の成果物を変えるだけで、外部へ書かない（`pdf_create` と同じ宣言。既定は承認なし）。
    side_effects=False,
    # 透かしの文字の変換と、加工。どちらも空きを待つことがある。
    timeout_seconds=(
        pdf_convert.QUEUE_TIMEOUT_SECONDS * 2
        + pdf_convert.CONVERT_TIMEOUT_SECONDS
        + EDIT_TIMEOUT_SECONDS
    ),
    audit_tags=["output", "file"],
)


def _created_pdfs(run_id: str, *, previous_only: bool = False) -> dict[str, tuple[str, Any]]:
    """この会話で作った PDF（成果物の ID → Run の ID と成果物。古い順）。"""
    from app.features.agent.runtime import is_withdrawn_run, runtime_repository

    runs = [
        run for run in runtime_repository.thread_previous_runs(run_id) if not is_withdrawn_run(run)
    ]
    if not previous_only:
        runs.append(runtime_repository.get_run(run_id))
    return {
        artifact.id: (run.id, artifact)
        for run in runs
        for artifact in run.artifacts
        if artifact.kind == FILE_ARTIFACT_KIND
        and artifact.content.get("mime_type") == PDF_MIME_TYPE
    }


def created_pdf_instructions(run_id: str) -> str:
    """指示に足す、同じ会話の前の Run で作った PDF の索引（無ければ空）。"""
    created = [artifact for _, artifact in _created_pdfs(run_id, previous_only=True).values()]
    if not created:
        return ""
    return "\n".join(
        [
            "# この会話で前に作った PDF",
            f"{PDF_EDIT_TOOL} の source_id に、artifact_id を指定して使えます（新しい順）。",
            *(
                f"- {artifact.content['file_name']}（artifact_id={artifact.id}）"
                for artifact in reversed(created[-MAX_LISTED_PDFS:])
            ),
        ]
    )


def _load_sources(run: Any, ids: Sequence[str]) -> tuple[list[str], list[bytes], list[str]]:
    """元の PDF の名前・中身と、この Run で作ったものの ID。使えない ID は引数の誤り。"""
    from app.features.agent.runtime import runtime_repository

    created = _created_pdfs(run.id)
    toolset = thread_attachment_toolset(
        run.thread_id, only=runtime_repository.thread_attachment_ids(run.id)
    )
    names: list[str] = []
    data: list[bytes] = []
    own: list[str] = []
    for source_id in ids:
        if source_id in created:
            owner, artifact = created[source_id]
            try:
                file = runtime_repository.read_artifact_file(owner, artifact.id)
            except KeyError:
                _unknown_source(source_id, ids)
            names.append(file.file_name)
            data.append(file.data)
            if owner == run.id:
                own.append(source_id)
            continue
        if toolset is None:
            _unknown_source(source_id, ids)
        try:
            record, content = toolset.original(source_id)
        except ChatAttachmentToolError:
            _unknown_source(source_id, ids)
        if record.kind != "pdf":
            raise _argument_error(
                "files", "not_a_pdf", f"「{record.file_name}」は PDF ではないので使えません。"
            )
        names.append(record.file_name)
        data.append(content)
    return names, data, own


def _argument_error(argument: str, code: str, message: str) -> ExternalToolError:
    return invalid_content([SpecIssue(argument, code, message)])


def _unknown_source(source_id: str, ids: Sequence[str]) -> NoReturn:
    raise _argument_error(
        "files",
        "unknown_source",
        f"source_id の {ids.index(source_id) + 1} 種類目は、この会話の PDF ではないか、期限が"
        "切れています。添付の attachment_id か、この会話で作った PDF の artifact_id を"
        "指定してください。",
    )


def _ranges(value: list[dict[str, Any]] | None) -> list[list[int | None]] | None:
    return None if value is None else [[item["first"], item["last"]] for item in value]


def _edit_error(error: PdfEditError, names: Sequence[str]) -> ExternalToolError:
    """加工できない理由を、モデルが利用者に伝えるか直せる文にする。"""
    detail = error.detail
    count = detail.get("page_count")
    name = f"「{names[detail['source']]}」" if "source" in detail else ""
    match error.code:
        case "page_out_of_range":
            at = f"files[{detail['file']}].parts[{detail['part']}].pages"
            return _argument_error(
                at,
                "out_of_range",
                f"この PDF は {count} ページです。1〜{count} の番号で、first を last 以下に"
                "してください。",
            )
        case "watermark_out_of_range":
            return _argument_error(
                "watermark.pages",
                "out_of_range",
                f"files[{detail['file']}] は、並べ終えると {count} ページです。"
                f"1〜{count} の番号で、first を last 以下にしてください。",
            )
        case "too_many_pages":
            return _argument_error(
                "files",
                "too_many_pages",
                f"1 回に扱えるのは、合わせて {MAX_PAGES} ページまでです。回を分けてください。",
            )
        case "watermark_empty":
            return _argument_error(
                "watermark.text", "unsupported", "透かしにできる文字がありません。"
            )
        case "encrypted":
            return ExternalToolError(
                PDF_EDIT_PROTECTED,
                f"{name}には、パスワードか操作の制限が付いているため、加工できません。"
                "制限の無い PDF が要ることを利用者に伝えてください。",
            )
        case "unreadable":
            return ExternalToolError(
                PDF_EDIT_UNREADABLE, f"{name}は壊れているか、PDF として読めないため加工できません。"
            )
        case "too_large":
            return ExternalToolError(
                FILE_TOO_LARGE,
                "できあがりが大きすぎるため、作っていません。ページを減らすか、"
                "ファイルを分けてください。",
            )
        case "timeout":
            return ExternalToolError(
                PDF_EDIT_TIMEOUT,
                f"加工が {EDIT_TIMEOUT_SECONDS:g} 秒以内に終わりませんでした。"
                "ページを減らして試してください。",
            )
    return ExternalToolError(PDF_EDIT_FAILED, "PDF を加工できませんでした。")


def _unique(names: Sequence[str]) -> Iterator[str]:
    """同じ名前には、後ろに番号を付ける（ZIP の中で上書きしない）。"""
    used: set[str] = set()
    for stem in names:
        name, number = stem, 2
        while name in used:
            name, number = f"{stem} ({number})", number + 1
        used.add(name)
        yield f"{name}.pdf"


def _stem(title: str) -> str:
    return safe_file_name(title, PDF_MIME_TYPE).removesuffix(".pdf")


def _file_names(files: Sequence[dict[str, Any]], edited: EditedPdf) -> list[str]:
    """できた PDF の名前（分けたものは、題の後ろに番号を付ける）。"""
    totals = [0] * len(files)
    for item in edited.files:
        totals[item.number] += 1
    seen = [0] * len(files)
    stems: list[str] = []
    for item in edited.files:
        seen[item.number] += 1
        stem = _stem(files[item.number]["title"])
        total = totals[item.number]
        stems.append(
            stem if total == 1 else f"{stem}_{seen[item.number]:0{max(2, len(str(total)))}d}"
        )
    return list(_unique(stems))


def _zip(names: Sequence[str], edited: EditedPdf) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, item in zip(names, edited.files, strict=True):
            archive.writestr(name, item.data)
    return buffer.getvalue()


def _watermark(value: dict[str, Any] | None) -> dict[str, Any] | None:
    if value is None:
        return None
    # 改行・制御文字は 1 行の文字にできない。
    text = "".join(
        " " if char.isspace() else char
        for char in unicodedata.normalize("NFC", str(value["text"]))
        if char.isspace() or not unicodedata.category(char).startswith("C")
    )
    text = " ".join(text.split())
    if not text:
        raise _edit_error(PdfEditError("watermark_empty"), [])
    if reason := pdf_convert.unavailable_reason():
        raise ExternalToolError(
            pdf_convert.PDF_UNAVAILABLE,
            f"透かしを入れられません。{reason}watermark を null にすれば、ほかの加工はできます。",
        )
    return {"text": text, "pages": _ranges(value["pages"])}


def _edit(arguments: dict[str, Any], context: ToolInvocationContext) -> dict[str, Any]:
    run = running_run(context.run_id)
    files: list[dict[str, Any]] = arguments["files"]
    ids = list(dict.fromkeys(part["source_id"] for item in files for part in item["parts"]))
    if len(ids) > MAX_SOURCES:
        raise _argument_error(
            "files", "too_many_sources", f"1 回に使える元の PDF は {MAX_SOURCES} 個までです。"
        )
    watermark = _watermark(arguments["watermark"])
    names, sources, own = _load_sources(run, ids)
    replaces: Collection[str] = () if arguments["keep_sources"] else own
    check_file_count(run, MAX_FILES_PER_RUN, replaces=replaces)
    limit = get_settings().agent_artifact_file_max_bytes
    try:
        edited = edit_pdf(
            sources,
            [
                {
                    "parts": [
                        {
                            "source": ids.index(part["source_id"]),
                            "pages": _ranges(part["pages"]),
                            "rotate": part["rotate"],
                        }
                        for part in item["parts"]
                    ],
                    "split_every": item["split_every"],
                }
                for item in files
            ],
            watermark,
            max_file_bytes=limit,
            max_total_bytes=limit * MAX_FILES_PER_RUN,
        )
    except PdfEditError as exc:
        raise _edit_error(exc, names) from exc
    file_names = _file_names(files, edited)
    zipped = len(edited.files) > MAX_FILES_PER_RUN - file_count(run, replaces=replaces)
    outputs = (
        [(f"{_stem(arguments['title'])}.zip", ZIP_MIME_TYPE, _zip(file_names, edited))]
        if zipped
        else [
            (name, PDF_MIME_TYPE, item.data)
            for name, item in zip(file_names, edited.files, strict=True)
        ]
    )
    try:
        for name, mime_type, data in outputs:
            checked_file(name, mime_type, data, max_bytes=limit)
    except ArtifactFileError as exc:
        raise _edit_error(PdfEditError("too_large"), names) from exc
    saved = save_run_files(run.id, MAX_FILES_PER_RUN, outputs, replaces=replaces)
    return {
        "files": saved,
        "pdf_count": len(edited.files),
        "page_counts": [item.page_count for item in edited.files],
        "zipped": zipped,
        **({"notice": SIGNATURE_NOTICE} if edited.signed else {}),
    }


def pdf_edit_tool() -> tuple[ToolDefinition, ToolHandler]:
    """`tool_registry` に登録する `pdf_edit`（定義と handler）。"""
    return PDF_EDIT_DEFINITION, _edit


__all__ = [
    "PDF_EDIT_DEFINITION",
    "PDF_EDIT_INPUT_SCHEMA",
    "PDF_EDIT_TOOL",
    "SIGNATURE_NOTICE",
    "created_pdf_instructions",
    "pdf_edit_tool",
]
