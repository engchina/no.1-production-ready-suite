"""資料を選んで送り直す質問の、資料の範囲（#6057。RAG のチャットの #6053 と同じ動き）。

利用者は回答で AI に渡した資料から使う資料を選び、同じ質問を新しい実行として送り直す。処理は通常の
実行と同じで、違いは RAG の資料の範囲だけ:

- 会話で外した資料は、明示的に戻すまで、その会話のどの実行でも使わない。
- 送り直した実行は、その 1 回だけ「選んだ資料の中だけを探す」（only）か「選んだ資料を必ず根拠に
  渡す」（mix）を掛ける。
- チャットの「選んだファイル」（Wiki 検索・Graph 検索と共有。D-7188・#7352）は、元の回答の無い
  only。選んだ画面の検索・回答プロファイルも一緒に渡し、その実行の RAG はそのプロファイルだけを使う
  （業務 Agent のデータの範囲を狭めるだけ。`data_scope.narrowed_to_profile`）。

範囲はモデルに任せず、実行を作るときに Run の metadata へ写し（送った時点の範囲。承認の後の再開・
再起動の後も同じ）、RAG の接続のツールの呼び出しすべてにコードで掛ける。RAG へは公開の契約
（`file_selection`・`document_id`・`document_ids`）だけを使う。
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, Field, ValidationError, model_validator

# Run の metadata: その実行に掛ける資料の範囲（`RunFileScopeRecord`）。サーバーだけが書く。
FILE_SCOPE_METADATA_KEY = "file_scope"
# 会話の最初の Run の metadata: 会話で外している資料（会話の名前と同じ置き場所）。
THREAD_EXCLUDED_DOCUMENTS_METADATA_KEY = "thread_excluded_documents"
# 会話の続きの Run に置く、その Run の後に外している資料（分岐ごとの状態。#7236）。無い Run は、この
# 機能より前の Run で、会話の最初の Run の値（上の項目）を使う。
BRANCH_EXCLUDED_DOCUMENTS_METADATA_KEY = "branch_excluded_documents"
# 外した資料・範囲の外の資料を指した呼び出し（呼び先へ送らない）。
FILE_SCOPE_BLOCKED_CODE = "document_out_of_file_scope"
FILE_SCOPE_BLOCKED_MESSAGE = (
    "利用者がこの質問の検索の範囲から外した資料です。この資料は読まず、範囲の中の資料だけで"
    "答えてください。"
)
# RAG の契約の引数（`platform/contracts/mcp/rag-tools.json`）。
FILE_SELECTION_ARGUMENT = "file_selection"
DOCUMENT_ARGUMENT = "document_id"
DOCUMENTS_ARGUMENT = "document_ids"
# `rag_find_documents` の結果の、本文を読む文書の ID。
READ_DOCUMENT_FIELD = "read_document_id"
# 登録済みQ&Aを選んだ呼び出しは、資料の検索ではなく選んだ Q&A で答える（RAG は `file_selection` が
# あると Q&A の選択を外すので、付けない）。
_APPROVED_FAQ_ARGUMENT = "approved_faq_id"


class ScopedDocument(BaseModel):
    """資料の範囲に出てくる資料（文書 ID と、画面に出すファイル名）。"""

    document_id: str = Field(min_length=1, max_length=128)
    file_name: str = Field(default="", max_length=1000)


class RunFileScope(BaseModel):
    """資料を選んで送り直す質問の範囲（`RunCreateRequest.file_scope`）。"""

    # only = 選んだ資料の中だけを探す / mix = 選んだ資料は必ず使い、外していない残りからも探す。
    method: Literal["only", "mix"]
    # 数の上限は RAG の設定で、API が RAG から読んで確かめる。
    selected: list[ScopedDocument] = Field(default_factory=list, max_length=50)
    # 一覧に出ていて選ばなかった資料。会話で外している資料に足す（明示的に戻すまで使わない）。
    excluded: list[ScopedDocument] = Field(default_factory=list, max_length=10000)
    # 資料を選んだ元の回答の実行（同じ会話の実行）。「選んだファイル」の質問は None（#7352）。
    source_run_id: str | None = Field(default=None, min_length=1, max_length=128)
    # ファイルを選んだ画面の検索・回答プロファイル（「選んだファイル」の質問だけ。#7352）。
    search_answer_profile_id: str | None = Field(default=None, min_length=1, max_length=128)

    @model_validator(mode="after")
    def check_selection(self) -> RunFileScope:
        if self.method == "only" and not self.selected:
            raise ValueError("回答に使う資料を選んでください。")
        if {item.document_id for item in self.selected} & {
            item.document_id for item in self.excluded
        }:
            raise ValueError("選んだ資料と外す資料が重なっています。")
        if self.source_run_id is None:
            if self.method != "only" or self.excluded:
                raise ValueError("資料を選んだ回答を指定してください。")
        elif self.search_answer_profile_id is not None:
            raise ValueError("検索・回答プロファイルは、選んだファイルの質問だけに指定できます。")
        return self


class RunFileScopeRecord(BaseModel):
    """その実行に掛けた資料の範囲（Run の metadata。送った時点の写し）。"""

    # 送り直した実行だけ（通常の質問は None で、外した資料だけを除く）。
    method: Literal["only", "mix"] | None = None
    selected: list[ScopedDocument] = Field(default_factory=list)
    # 送った時点で会話が外している資料のすべて。
    excluded: list[ScopedDocument] = Field(default_factory=list)
    # この送り直しで新しく外した資料の数（質問に付ける印に出す）。
    excluded_count: int = 0
    source_run_id: str | None = None
    search_answer_profile_id: str | None = None
    # 送り直しの元の質問の、最初の実行（フィードバックの集計を質問ごとにまとめる）。
    root_run_id: str | None = None


def run_file_scope(metadata: Mapping[str, Any]) -> RunFileScopeRecord | None:
    """Run の metadata の資料の範囲。無い・読めないときは None（範囲を掛けない）。"""
    raw = metadata.get(FILE_SCOPE_METADATA_KEY)
    if not isinstance(raw, dict):
        return None
    try:
        return RunFileScopeRecord.model_validate(raw)
    except ValidationError:
        return None


def selected_files(metadata: Mapping[str, Any]) -> RunFileScope | None:
    """「選んだファイル」の質問の範囲（続きの Run・再実行に引き継ぐ形。#7352）。無ければ None。"""
    record = run_file_scope(metadata)
    if record is None or record.method != "only" or record.source_run_id is not None:
        return None
    return RunFileScope(
        method="only",
        selected=record.selected,
        search_answer_profile_id=record.search_answer_profile_id,
    )


def excluded_documents_after(
    run_metadata: Mapping[str, Any], first_run_metadata: Mapping[str, Any]
) -> dict[str, str]:
    """Run の後に会話で外している資料（文書 ID → ファイル名。外した順）。"""
    raw = run_metadata.get(
        BRANCH_EXCLUDED_DOCUMENTS_METADATA_KEY,
        first_run_metadata.get(THREAD_EXCLUDED_DOCUMENTS_METADATA_KEY),
    )
    documents: dict[str, str] = {}
    for item in raw if isinstance(raw, list) else []:
        if isinstance(item, dict) and isinstance(item.get("document_id"), str):
            name = item.get("file_name")
            documents[item["document_id"]] = (
                name if isinstance(name, str) and name else item["document_id"]
            )
    return documents


def documents(values: Mapping[str, str]) -> list[dict[str, str]]:
    """metadata に置く形（JSON）。"""
    return [{"document_id": key, "file_name": name} for key, name in values.items()]


@dataclass(frozen=True)
class DocumentScope:
    """RAG のツールの呼び出しに掛ける資料の範囲。"""

    excluded: frozenset[str]
    # 選んだ資料の中だけを探す（空なら絞らない）。
    only: frozenset[str]
    # 範囲は絞らずに、必ず根拠に渡す資料（選んだ順）。
    required: tuple[str, ...]

    @classmethod
    def of(cls, record: RunFileScopeRecord | None) -> DocumentScope | None:
        if record is None:
            return None
        excluded = frozenset(item.document_id for item in record.excluded)
        chosen = tuple(
            item.document_id for item in record.selected if item.document_id not in excluded
        )
        scope = cls(
            excluded=excluded,
            only=frozenset(chosen) if record.method == "only" else frozenset(),
            required=chosen if record.method == "mix" else (),
        )
        return scope if scope.excluded or scope.only or scope.required else None

    def blocked(self, document_id: object) -> bool:
        return document_id in self.excluded or bool(self.only and document_id not in self.only)

    def blocked_item(self, item: Mapping[str, Any]) -> bool:
        """結果の項目の文書が範囲の外か。

        名前で探した文書（#7268）は、本文を持つ正本の ID（`read_document_id`）も見る。本文を
        正本から使う重複は、回答の資料では正本の ID で外す・選ぶので、別の登録として通さない。
        """
        ids = {item.get(DOCUMENT_ARGUMENT), item.get(READ_DOCUMENT_FIELD)} - {None}
        return bool(ids & self.excluded) or bool(self.only and not ids & self.only)

    def note(self) -> dict[str, Any]:
        """step・監査に残す、掛けた範囲。"""
        return {
            "excluded": len(self.excluded),
            "only": len(self.only),
            "required": len(self.required),
        }


def _properties(schema: Mapping[str, Any] | None) -> Mapping[str, Any]:
    properties = schema.get("properties") if isinstance(schema, Mapping) else None
    return properties if isinstance(properties, Mapping) else {}


def visible_schema(schema: dict[str, Any]) -> dict[str, Any]:
    """モデルに見せる schema から、資料の範囲の引数を外す（範囲は実行環境が付ける）。"""
    if FILE_SELECTION_ARGUMENT not in _properties(schema):
        return schema
    updated = {**schema, "properties": dict(schema["properties"])}
    updated["properties"].pop(FILE_SELECTION_ARGUMENT)
    return updated


def scoped_arguments(
    schema: Mapping[str, Any] | None, arguments: dict[str, Any], scope: DocumentScope | None
) -> tuple[dict[str, Any], bool]:
    """RAG のツールの引数に資料の範囲を掛ける。返すのは（送る引数, 範囲の外で送らないか）。

    - 検索のツール（`file_selection` を受ける）: 外す資料・絞る資料・必ず渡す資料を付ける。
      モデルが渡した `file_selection` は使わない。
    - 文書を指すツール（`document_id` / `document_ids`）: 範囲の外の文書を指した呼び出しは
      送らない。文書を省略できる呼び出しは、選んだ資料の中だけなら選んだ資料を渡す。
    """
    properties = _properties(schema)
    updated = dict(arguments)
    if FILE_SELECTION_ARGUMENT in properties:
        updated.pop(FILE_SELECTION_ARGUMENT, None)
        if scope is not None and not updated.get(_APPROVED_FAQ_ARGUMENT):
            updated[FILE_SELECTION_ARGUMENT] = {
                "include": sorted(scope.only),
                "exclude": sorted(scope.excluded),
                "required": list(scope.required),
            }
    if scope is None:
        return updated, False
    if DOCUMENT_ARGUMENT in properties and scope.blocked(updated.get(DOCUMENT_ARGUMENT)):
        return updated, True
    if DOCUMENTS_ARGUMENT in properties:
        requested = updated.get(DOCUMENTS_ARGUMENT)
        if isinstance(requested, list) and requested:
            kept = [item for item in requested if not scope.blocked(item)]
            if not kept:
                return updated, True
            updated[DOCUMENTS_ARGUMENT] = kept
        elif scope.only:
            updated[DOCUMENTS_ARGUMENT] = sorted(scope.only)
    return updated, False


def scoped_output(
    schema: Mapping[str, Any] | None, output: dict[str, Any], scope: DocumentScope
) -> tuple[dict[str, Any], int]:
    """結果の一覧から、範囲の外の文書の項目を外す（外した件数つき）。

    文書を指定しない呼び出し（見られる文書の全部から探すツール）は、引数では範囲を掛けられない。
    検索のツール（`file_selection` を受ける）は RAG が範囲を掛けて返すので、結果は変えない。
    """
    if FILE_SELECTION_ARGUMENT in _properties(schema):
        return output, 0
    removed = 0
    updated = output
    for key, value in output.items():
        if not isinstance(value, list):
            continue
        kept = [
            item
            for item in value
            if not (
                isinstance(item, dict) and DOCUMENT_ARGUMENT in item and scope.blocked_item(item)
            )
        ]
        if len(kept) != len(value):
            if updated is output:
                updated = dict(output)
            updated[key] = kept
            removed += len(value) - len(kept)
    return updated, removed
