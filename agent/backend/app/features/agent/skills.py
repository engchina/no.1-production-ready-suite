"""Agent Runtime の Skill registry。

Skill は Agent に割り当てる業務手順（instructions）と、使ってよい MCP ツールの許可リスト
（mcp_requirements）を持つ。組み込み Runtime が instructions を Agent の指示へ合成し、
許可リストのツールだけを LLM へ渡す。

`AGENT_SKILLS_DIR` の SKILL.md と同じディレクトリの `references/` は、スキルの参照文書
（`references`）として持つ（Agent Skills の progressive disclosure の第 3 段。#1803）。
本文は指示へ詰めず、パスの索引だけを渡し、必要なときに `skill_reference_read` で読ませる。

業務 Agent の公開の版は、使うスキルの中身（`PinnedSkill`）を固定する（#1855）。公開中の版の Run は
固定した中身で動き（`use_pinned_skills`・`resolve_skill`）、下書きの Run は今のスキルで動く。
"""

from __future__ import annotations

import hashlib
import json
import unicodedata
from collections.abc import Callable, Sequence
from contextvars import ContextVar, Token
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock
from typing import Any

from pr_backend_core.api.edit_version import edit_etag, ensure_edit_version
from pydantic import BaseModel, Field, computed_field, model_validator

from app.features.agent.profile_name_migration import migrate_tool_name

JsonObject = dict[str, Any]


def _now() -> datetime:
    return datetime.now(UTC)


# RAG の MCP から消したツール（#5342）。保存済みのスキル・公開の版に固定したスキルの宣言は、
# 読み込みで置き換える（`rag_retrieve_evidence` は基本の検索 `rag_search`。業務ガイドの照会は
# 消す）。指示の文は書き換えない（再公開を画面で案内する）。
RETIRED_RAG_TOOL_NAMES: dict[str, str | None] = {
    "rag_retrieve_evidence": "rag_search",
    "rag_lookup_guides": None,
}


def _migrated_tool_names(names: list[object]) -> list[object]:
    migrated: list[object] = []
    for item in names:
        if isinstance(item, str):
            item = migrate_tool_name(item)
            if item in RETIRED_RAG_TOOL_NAMES:
                item = RETIRED_RAG_TOOL_NAMES[item]
                if item is None:
                    continue
        if item not in migrated:
            migrated.append(item)
    # 空の許可リストは「接続のすべてのツール」なので、消したツールだけの宣言は広げずにそのまま残す
    # （呼び先に無い名前はモデルに渡らない）。
    return migrated if migrated or not names else list(names)


class SkillMcpRequirement(BaseModel):
    """Skill が使う MCP 接続とツールの許可リスト（#757）。

    `server_id` は MCP 接続の ID（`rag` / `nl2sql` / 登録した接続）。`control-plane` は
    Control Plane のツール（`tool_registry`）。`tool_names` が空なら接続のすべてのツールを使う。
    `tool_names` は MCP のツールの素の名前（`rag_search`）。Skill の指示も素の名前で書いてよく、
    組み込み Runtime が Run のときにモデルへ渡す名前（`rag__rag_search`）へ書き直す（#1303）。
    """

    server_id: str
    tool_names: list[str] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def migrate_saved_names(cls, value: object) -> object:
        if isinstance(value, dict) and isinstance(value.get("tool_names"), list):
            return {**value, "tool_names": _migrated_tool_names(value["tool_names"])}
        return value


class SkillReference(BaseModel):
    """スキルの参照文書（SKILL.md と同じディレクトリの `references/` の 1 ファイル）。

    `path` はスキルのディレクトリからの相対パス（`references/guide.md`）。本文（`content`）は
    API の応答・保存に出さず（`exclude`）、`skill_reference_read` だけが読む。
    """

    path: str
    characters: int = 0
    content: str = Field(default="", exclude=True)


def _declares(requirements: Sequence[SkillMcpRequirement], server_id: str, tool: str) -> bool:
    return any(
        item.server_id == server_id and (not item.tool_names or tool in item.tool_names)
        for item in requirements
    )


class FinalAnswerTool(BaseModel):
    """結果の回答をそのまま Run の最終の回答にするツール（#5342。RAG の回答のツールを宣言する）。

    SKILL.md の metadata `production-ready-final-answer-tools`（`<接続>:<ツール>` を空白で区切る）。
    スキルの `mcp_requirements` で宣言したツールだけ。
    """

    server_id: str
    tool_name: str


class AgentSkillDefinition(BaseModel):
    id: str
    name: str
    description: str = ""
    instructions: str = ""
    mcp_requirements: list[SkillMcpRequirement] = Field(default_factory=list)
    # 回答をそのまま Run の最終の回答にするツール（#5342）。
    final_answer_tools: list[FinalAnswerTool] = Field(default_factory=list)
    # 参照文書（`AGENT_SKILLS_DIR` のスキルだけが持つ。画面・API・env の宣言では付けない）。
    references: list[SkillReference] = Field(default_factory=list)
    enabled: bool = True
    tags: list[str] = Field(default_factory=list)
    # 由来層: builtin(code) / project(SKILL.md) / env(JSON 宣言) / runtime(UI/API)。
    # builtin は予約 id として保護し、宣言・runtime からの上書き/削除を拒否する。
    source: str = "runtime"
    created_at: datetime = Field(default_factory=_now)
    updated_at: datetime = Field(default_factory=_now)

    @model_validator(mode="after")
    def _final_answer_tools_are_declared(self) -> AgentSkillDefinition:
        undeclared = [
            f"{item.server_id}:{item.tool_name}"
            for item in self.final_answer_tools
            if not _declares(self.mcp_requirements, item.server_id, item.tool_name)
        ]
        if undeclared:
            raise ValueError(
                "回答をそのまま返すツールは、使う MCP のツールにも宣言してください: "
                + "、".join(undeclared)
            )
        return self


class PinnedSkillReference(BaseModel):
    """固定したスキルの参照文書の索引（本文は持たず、本文の hash で変わったかが分かる）"""

    path: str
    characters: int = 0
    sha256: str = ""


class PinnedSkill(BaseModel):
    """業務 Agent の公開の版に固定したスキルの中身（#1855）。

    公開中の版の Run は、今のスキルではなくこの中身（指示・説明・MCP のツール）で動く。
    `content_hash` はスキルの中身（参照文書の本文の hash を含む）の hash で、今のスキルと比べて
    「スキルが更新されています」を出す。参照文書の本文は固定しない（読むのは今の本文。
    `skill_reference_read` は索引にある参照文書だけを読ませる）。
    """

    id: str
    name: str
    description: str = ""
    instructions: str = ""
    mcp_requirements: list[SkillMcpRequirement] = Field(default_factory=list)
    final_answer_tools: list[FinalAnswerTool] = Field(default_factory=list)
    references: list[PinnedSkillReference] = Field(default_factory=list)
    enabled: bool = True
    # 公開のときの由来層（builtin / project / env / runtime）。
    source: str = "runtime"
    content_hash: str = ""
    # 公開のときのスキルの更新日時（表示用）。
    skill_updated_at: datetime | None = None

    def definition(self) -> AgentSkillDefinition:
        """Run が使うスキルの定義（参照文書は索引だけ。本文は今のスキルから読む）。"""
        return AgentSkillDefinition(
            id=self.id,
            name=self.name,
            description=self.description,
            instructions=self.instructions,
            mcp_requirements=[item.model_copy(deep=True) for item in self.mcp_requirements],
            final_answer_tools=[item.model_copy() for item in self.final_answer_tools],
            references=[
                SkillReference(path=item.path, characters=item.characters)
                for item in self.references
            ],
            enabled=self.enabled,
            source=self.source,
        )


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def skill_content_hash(skill: AgentSkillDefinition) -> str:
    """スキルの中身の hash（名前・説明・指示・MCP のツール・有効・参照文書の本文。#1855）。

    SKILL.md のスキルは SKILL.md の内容（frontmatter と本文）と `references/` の本文から決まる値で、
    画面・API のスキルも同じ項目で比べる。更新日時・由来層は含めない（中身が同じなら同じ hash）。
    """
    payload = {
        "name": skill.name,
        "description": skill.description,
        "instructions": skill.instructions,
        "mcp_requirements": [
            {"server_id": item.server_id, "tool_names": list(item.tool_names)}
            for item in skill.mcp_requirements
        ],
        "enabled": skill.enabled,
        "references": [
            {"path": item.path, "sha256": _sha256(item.content)} for item in skill.references
        ],
    }
    if skill.final_answer_tools:
        # 宣言の無いスキルの hash は変えない（公開済みの版が「更新あり」にならない）。
        payload["final_answer_tools"] = [
            f"{item.server_id}:{item.tool_name}" for item in skill.final_answer_tools
        ]
    return _sha256(json.dumps(payload, ensure_ascii=False, sort_keys=True))


def pin_skill(skill: AgentSkillDefinition) -> PinnedSkill:
    """今のスキルの中身を固定する（業務 Agent の公開のとき。#1855）。"""
    return PinnedSkill(
        id=skill.id,
        name=skill.name,
        description=skill.description,
        instructions=skill.instructions,
        mcp_requirements=[item.model_copy(deep=True) for item in skill.mcp_requirements],
        final_answer_tools=[item.model_copy() for item in skill.final_answer_tools],
        references=[
            PinnedSkillReference(
                path=item.path, characters=item.characters, sha256=_sha256(item.content)
            )
            for item in skill.references
        ],
        enabled=skill.enabled,
        source=skill.source,
        content_hash=skill_content_hash(skill),
        skill_updated_at=skill.updated_at,
    )


# 「スキル」の編集画面で変えられる項目（編集の版の対象。#7588）。
_SKILL_EDITABLE_FIELDS = {
    "name",
    "description",
    "instructions",
    "mcp_requirements",
    "enabled",
    "tags",
}


def skill_etag(skill: AgentSkillDefinition) -> str:
    """スキルの編集の版（#7588）。"""
    return edit_etag(skill.model_dump(mode="json", include=_SKILL_EDITABLE_FIELDS))


class AgentSkillView(AgentSkillDefinition):
    """画面・API に返すスキル（保存する定義に、編集の版を足す）。"""

    @computed_field
    def etag(self) -> str:
        return skill_etag(self)


class AgentSkillListItem(AgentSkillView):
    """スキルの一覧の 1 件（業務 Agent の編集が使う判定を足す）。

    `grounding` は、根拠・データのツール（RAG・NL2SQL・登録した MCP 接続のツール。一覧・推薦を
    除く）を宣言したスキルか（`builtin_runtime.declares_grounding_tools`）。業務 Agent の編集は、
    これを選んだときだけ「資料・データで確かめていない回答」の設定を出す（#5859）。
    `model_writes_answer` は、このスキルを選ぶと RAG の回答をそのまま返さずにモデルが回答を書くか
    （`builtin_runtime.model_writes_answer`。#5867）。業務 Agent の編集は、RAG の回答をそのまま返す
    案内を出すかに使う。
    """

    grounding: bool = False
    model_writes_answer: bool = False


class AgentSkillListOutput(BaseModel):
    skills: list[AgentSkillListItem]
    metadata: JsonObject = Field(default_factory=dict)


# 組み込みの Skill の ID（初期の業務 Agent・業種テンプレートが使う）。Agent Skills の `name`
# （小文字・数字・ハイフン。フォルダ名と同じ）で、定義は repo 直下の
# `skills/<name>/SKILL.md`（#1816）。
# この tuple の順が、スキルの一覧・業務 Agent の編集で組み込みのスキルを先頭に並べる順（#1866）。
# ID の文字の順ではなく、RAG チャット → RAG 検索 → RAG チャット＋データ → RAG 検索＋データ → 構造化
# データ照会（#5342。業務 RAG 調査・資料とデータの横断調査・条の目録から根拠を探すは消した）→
# Excel 作成 → Word 作成 → PowerPoint 作成（#5837。Control Plane のツール `xlsx_create`・
# `docx_create`・`pptx_create` を宣言する）→ Markdown 作成（#5867。`markdown_create`）→
# PDF 作成（#7197。`docx_create`・`pptx_create`・`pdf_create`）→ PDF 編集（#7198。`pdf_edit`）→
# コマンドの実行（#5128。`sandbox_run`。Sandbox を使えない間はツールを渡さない）。
RAG_CHAT_SKILL_ID = "rag-chat"
RAG_SEARCH_SKILL_ID = "rag-search"
RAG_CHAT_AND_DATA_SKILL_ID = "rag-chat-and-data"
RAG_SEARCH_AND_DATA_SKILL_ID = "rag-search-and-data"
STRUCTURED_DATA_QUERY_SKILL_ID = "structured-data-query"
XLSX_CREATE_SKILL_ID = "xlsx-create"
DOCX_CREATE_SKILL_ID = "docx-create"
PPTX_CREATE_SKILL_ID = "pptx-create"
MARKDOWN_CREATE_SKILL_ID = "markdown-create"
PDF_CREATE_SKILL_ID = "pdf-create"
PDF_EDIT_SKILL_ID = "pdf-edit"
COMMAND_RUN_SKILL_ID = "command-run"
# 深い調査（問いを分けて RAG で繰り返し調べる）と資料レビュー（会話の添付を読む）。#7265。
# データ分析（添付の Excel・CSV を Sandbox で集計する）。#7267。
DEEP_RESEARCH_SKILL_ID = "deep-research"
DOCUMENT_REVIEW_SKILL_ID = "document-review"
DATA_ANALYSIS_SKILL_ID = "data-analysis"
# RAG に登録済みの資料を名前で探して、読む・Sandbox に渡す（#7268）。RAG の接続が無くても
# 添付の依頼が動くように、資料レビュー・データ分析とは分ける。
REGISTERED_FILES_SKILL_ID = "registered-files"
BUILTIN_SKILL_IDS: tuple[str, ...] = (
    RAG_CHAT_SKILL_ID,
    RAG_SEARCH_SKILL_ID,
    RAG_CHAT_AND_DATA_SKILL_ID,
    RAG_SEARCH_AND_DATA_SKILL_ID,
    STRUCTURED_DATA_QUERY_SKILL_ID,
    XLSX_CREATE_SKILL_ID,
    DOCX_CREATE_SKILL_ID,
    PPTX_CREATE_SKILL_ID,
    MARKDOWN_CREATE_SKILL_ID,
    PDF_CREATE_SKILL_ID,
    PDF_EDIT_SKILL_ID,
    COMMAND_RUN_SKILL_ID,
    DEEP_RESEARCH_SKILL_ID,
    DOCUMENT_REVIEW_SKILL_ID,
    DATA_ANALYSIS_SKILL_ID,
    REGISTERED_FILES_SKILL_ID,
)
# AIDP を配備した構成（`PLATFORM_AIDP_OCID` がある）にだけ出す組み込みのスキル（#5932）。組み込みの
# 接続 `aidp`（AI Data Platform の Agent）のツールを宣言する。業務 Agent には自動で付けない
# （組み込みの業務 Agent・業種テンプレートは使わない）ので、`BUILTIN_SKILL_IDS` には入れない。
AIDP_AGENT_SKILL_ID = "aidp-agent"
AIDP_BUILTIN_SKILL_IDS: tuple[str, ...] = (AIDP_AGENT_SKILL_ID,)


def _kana_folded(text: str) -> str:
    """表示名を日本語の順で比べる key（#1866）。

    Python の標準には ICU の照合が無いため、全角・半角（NFKC）と大文字・小文字（casefold）を
    そろえ、カタカナをひらがなに寄せて五十音の順に近づける（漢字は符号の順）。
    """
    normalized = unicodedata.normalize("NFKC", text).casefold()
    return "".join(
        chr(ord(char) - 0x60) if "\u30a1" <= char <= "\u30f6" else char for char in normalized
    )


def skill_display_sort_key(
    skill: AgentSkillDefinition, builtin_rank: dict[str, int]
) -> tuple[int, int, str, str]:
    """スキルを並べる key（#1866）。

    組み込みのスキルを登録の順（`BUILTIN_SKILL_IDS` の順）で先頭に固定し、その後に組み込みで
    ないスキル（ファイル・環境変数・実行時）を表示名の順（同じ名前は ID の順）で並べる。
    """
    rank = builtin_rank.get(skill.id)
    if rank is not None:
        return (0, rank, "", skill.id)
    return (1, 0, _kana_folded(skill.name or skill.id), skill.id)


class SkillRegistry:
    def __init__(self) -> None:
        self._lock = Lock()
        self._skills: dict[str, AgentSkillDefinition] = {}
        self._builtin_ids: set[str] = set()
        # 組み込みのスキルの並びの順（登録の順。#1866）。
        self._builtin_rank: dict[str, int] = {}
        self._hashes: dict[str, tuple[AgentSkillDefinition, str]] = {}

    def register(self, skill: AgentSkillDefinition) -> None:
        """組込み(builtin)skill を登録する。id は予約され保護される。"""
        with self._lock:
            stamped = skill.model_copy(deep=True, update={"source": "builtin"})
            self._skills[stamped.id] = stamped
            self._builtin_ids.add(stamped.id)
            self._builtin_rank.setdefault(stamped.id, len(self._builtin_rank))

    def set_declared(self, source: str, skills: list[AgentSkillDefinition]) -> None:
        """宣言層(project / env)を source 単位で置換する。builtin id は無視。"""
        with self._lock:
            for skill_id in [
                sid
                for sid, skill in self._skills.items()
                if skill.source == source and sid not in self._builtin_ids
            ]:
                del self._skills[skill_id]
            for skill in skills:
                if skill.id in self._builtin_ids:
                    continue
                self._skills[skill.id] = skill.model_copy(deep=True, update={"source": source})

    def upsert_custom(
        self,
        skill: AgentSkillDefinition,
        *,
        expected_etag: str | None = None,
        persist: Callable[[AgentSkillDefinition], None] | None = None,
    ) -> AgentSkillDefinition:
        """runtime(UI/API)層へ追加・更新する。builtin id は拒否。

        `expected_etag` が今の版と違えば保存せずに `EditConflictError`（#7588）。`persist` は
        保存先への書き込みで、失敗したら今のスキルを変えない。
        """
        with self._lock:
            if skill.id in self._builtin_ids:
                raise ValueError("組み込みのスキルと同じ ID は使えません。")
            current = self._skills.get(skill.id)
            ensure_edit_version(expected_etag, skill_etag(current) if current else "")
            candidate = skill.model_copy(deep=True, update={"source": "runtime"})
            if current is not None:
                candidate.created_at = current.created_at
                candidate.updated_at = current.updated_at
                # modelの比較はdumpで非公開になる参照本文も含む。
                if candidate == current:
                    return current.model_copy(deep=True)
            candidate.updated_at = _now()
            if persist is not None:
                persist(candidate)
            self._skills[candidate.id] = candidate
            return candidate.model_copy(deep=True)

    def restore_custom(self, skill: AgentSkillDefinition) -> AgentSkillDefinition:
        """保存定義を復元する。読み取りで作成・更新日時を変更しない。"""
        with self._lock:
            if skill.id in self._builtin_ids:
                raise ValueError("組み込みのスキルと同じ ID は使えません。")
            stored = skill.model_copy(deep=True, update={"source": "runtime"})
            self._skills[stored.id] = stored
            return stored.model_copy(deep=True)

    def replace_runtime(self, skills: list[AgentSkillDefinition]) -> list[str]:
        """runtime(UI/API)層を保存先の定義で置き換える（migration の後の読み直し。#1844）。

        builtin id の定義は登録せず（起動時の復元と同じ）、その id を返す。
        """
        skipped: list[str] = []
        with self._lock:
            for skill_id in [sid for sid, item in self._skills.items() if item.source == "runtime"]:
                del self._skills[skill_id]
            for skill in skills:
                if skill.id in self._builtin_ids:
                    skipped.append(skill.id)
                    continue
                self._skills[skill.id] = skill.model_copy(deep=True, update={"source": "runtime"})
        return skipped

    def remove(self, skill_id: str) -> None:
        """runtime 層の skill のみ削除する。builtin / 宣言層は拒否。"""
        with self._lock:
            skill = self._skills.get(skill_id)
            if skill is None:
                raise KeyError(skill_id)
            if skill.source != "runtime":
                raise ValueError("組み込み・ファイル・環境変数のスキルは画面から削除できません。")
            del self._skills[skill_id]

    def _ordered(self) -> list[AgentSkillDefinition]:
        """一覧の順（組み込みを決まった順で先頭、その後に表示名の順。#1866）。lock の中で呼ぶ。"""
        return sorted(
            self._skills.values(),
            key=lambda item: skill_display_sort_key(item, self._builtin_rank),
        )

    def export(self, source: str | None = None) -> list[AgentSkillDefinition]:
        with self._lock:
            return [
                skill.model_copy(deep=True)
                for skill in self._ordered()
                if source is None or skill.source == source
            ]

    def list(self) -> list[AgentSkillDefinition]:
        """`GET /api/skills` などが返す順。画面はこの順を保つ（並べ替えない。#1866）。"""
        with self._lock:
            return [skill.model_copy(deep=True) for skill in self._ordered()]

    def get(self, skill_id: str) -> AgentSkillDefinition | None:
        with self._lock:
            skill = self._skills.get(skill_id)
            return skill.model_copy(deep=True) if skill is not None else None

    def content_hash(self, skill_id: str) -> str | None:
        """今のスキルの中身の hash（無ければ None。#1855）。

        業務 Agent の一覧・保存のたびに「スキルが更新されています」を比べるため、定義の object
        ごとに覚える（定義を変えると object が置き換わるので、古い hash は使わない）。
        """
        with self._lock:
            skill = self._skills.get(skill_id)
            if skill is None:
                return None
            cached = self._hashes.get(skill_id)
            if cached is not None and cached[0] is skill:
                return cached[1]
            value = skill_content_hash(skill)
            self._hashes[skill_id] = (skill, value)
            return value


skill_registry = SkillRegistry()

# 組み込みのスキルの置き場所（repo 直下の `skills/`。3 製品のどれにも属さず、Claude Code・
# Codex などの外部の Agent にも同じフォルダを入れる。#1816）。
# `agent/backend/app/features/agent/skills.py` から 5 段上。
BUILTIN_SKILLS_DIR = Path(__file__).resolve().parents[5] / "skills"


def builtin_skills(directory: Path = BUILTIN_SKILLS_DIR) -> list[AgentSkillDefinition]:
    """`skills/<name>/SKILL.md` の組み込みのスキル（登録する順）。

    指示・説明・使うツールはコードに持たず、SKILL.md を正本にする。

    組み込みの Agent・業種テンプレートが使う `BUILTIN_SKILL_IDS` が欠けたら起動を止める（配備で
    `skills/` が読めないまま、スキルの無い業務 Agent を動かさない）。AIDP のスキル
    （`AIDP_BUILTIN_SKILL_IDS`）は、AIDP を配備した構成にだけ出す（#5932）。
    """
    from app.features.agent.config import aidp_deployed
    from app.features.agent.skills_loader import load_skills_from_dir

    skills = load_skills_from_dir(str(directory), source="builtin")
    if not aidp_deployed():
        skills = [skill for skill in skills if skill.id not in AIDP_BUILTIN_SKILL_IDS]
    missing = sorted(set(BUILTIN_SKILL_IDS) - {skill.id for skill in skills})
    if missing:
        raise RuntimeError(
            f"組み込みのスキル（{', '.join(missing)}）が {directory} にありません。"
            "repo 直下の skills/<name>/SKILL.md を配備してください。"
        )
    # 並びの順は `BUILTIN_SKILL_IDS` の順（ID の文字の順に頼らない。#1866）。`skills/` に足した
    # ほかの組み込みのスキルは、その後に表示名の順で並べる。
    rank = {skill_id: index for index, skill_id in enumerate(BUILTIN_SKILL_IDS)}
    return sorted(
        skills,
        key=lambda skill: (
            rank.get(skill.id, len(rank)),
            _kana_folded(skill.name or skill.id),
            skill.id,
        ),
    )


def register_builtin_skills(directory: Path = BUILTIN_SKILLS_DIR) -> list[str]:
    """組み込みのスキル（`builtin_skills`）を登録する。"""
    ordered = builtin_skills(directory)
    for skill in ordered:
        skill_registry.register(skill)
    return [skill.id for skill in ordered]


register_builtin_skills()


def reload_declared_skills() -> dict[str, int]:
    """設定の中立ディレクトリ / JSON 宣言を読み込み、project / env 層を更新する。

    Claude/Codex に倣い宣言(ファイル/env)を永続層、runtime(API/UI)を
    セッション層とする。env を後勝ちにするため project → env の順で適用する。
    """
    from app.features.agent.skills_loader import (
        load_skills_from_dir,
        load_skills_from_json,
    )
    from app.settings import get_settings

    settings = get_settings()
    project = load_skills_from_dir(settings.agent_skills_dir)
    env = load_skills_from_json(settings.agent_skills_definitions_json)
    skill_registry.set_declared("project", project)
    skill_registry.set_declared("env", env)
    return {"project": len(project), "env": len(env)}


# 起動時に宣言層を読み込む(未設定なら何もしない)。
reload_declared_skills()


# この実行（async の task / thread）が使う、公開の版に固定したスキル（#1855）。None は今のスキル。
_pinned_skills: ContextVar[dict[str, AgentSkillDefinition] | None] = ContextVar(
    "agent_pinned_skills", default=None
)


def use_pinned_skills(
    pins: Sequence[PinnedSkill] | None,
) -> Token[dict[str, AgentSkillDefinition] | None]:
    """この実行のスキルを、公開の版に固定した中身にする（None は今のスキル）。

    戻り値の token を `reset_pinned_skills` に渡して戻す。`asyncio.to_thread` と task は
    context を写すため、ツールの呼び出し・指示の組み立ても同じ固定を使う。
    """
    value = None if pins is None else {item.id: item.definition() for item in pins}
    return _pinned_skills.set(value)


def reset_pinned_skills(token: Token[dict[str, AgentSkillDefinition] | None]) -> None:
    _pinned_skills.reset(token)


def resolve_skill(skill_id: str) -> AgentSkillDefinition | None:
    """実行が使うスキル（公開の版に固定した中身があればそれ、無ければ今のスキル。#1855）。

    固定した版に無いスキル（固定の後に足したもの）は使わない（None）。
    """
    pinned = _pinned_skills.get()
    if pinned is not None:
        found = pinned.get(skill_id)
        return found.model_copy(deep=True) if found is not None else None
    return skill_registry.get(skill_id)
