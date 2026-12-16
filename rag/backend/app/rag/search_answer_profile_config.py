"""検索・回答プロファイル(Search Answer Profile)の設定解決。

検索・回答プロファイルは「利用者(回答する側)視点」のエンティティで、**複数の KB を束ねた
参照集合**と、**1 つの一貫した回答の設定**を持つ。KB(加工する側視点)とは関心事が
異なるため別レイヤーとして扱う。

設計:

* 参照 KB は多対多。1 つの KB を複数の検索・回答プロファイルから共有できる。逆も可。
* query 上書きは :class:`KnowledgeBaseQueryConfig`(適用する欄だけ。#4784)。検索時はこの
  **検索・回答プロファイル 1 枚から**解決する。KB は query の値を持たない。
* persona(system prompt / 既定言語)は旧 standard の回答エンジンだけが使っていたため #595 で
  削除した。保存済みの値は ``extra=ignore`` で読み込み時に捨て、次回保存で消える。
* 取込系(Preprocess / Parser / Chunking / Vector Index build)は KB の物理索引方法なので
  検索・回答プロファイルでは触らない。
* 永続化は ``rag_search_answer_profiles.profile_config`` JSON カラムに一括格納する(DDL 最小)。
* 解決順は 検索・回答プロファイル > グローバル既定。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from typing import Literal

from pr_system_settings.answer_notice import (
    ANSWER_NOTICE_CONTACT_MAX_CHARS,
    normalize_notice_contact,
)
from pydantic import BaseModel, ConfigDict, Field, field_validator
from rag_engine.generation.answer_models import QUESTION_METADATA_SEPARATORS
from rag_parser_core.language import FIELD_SPECS, LanguagePackError, builtin_pack, resolve

from app.config import Settings, enterprise_ai_model_catalog
from app.rag.kb_adapter_config import (
    KnowledgeBaseQueryConfig,
    compose_query_settings,
)

logger = logging.getLogger(__name__)

SEARCH_ANSWER_PROFILE_CONFIG_VERSION = 1
MAX_SEARCH_ANSWER_PROFILE_KNOWLEDGE_BASES = 200
# 窓口の上書きの長さの上限（システム設定の窓口と同じ。#2400）。
CONTACT_OVERRIDE_MAX_CHARS = ANSWER_NOTICE_CONTACT_MAX_CHARS
# 追加の指示の長さの上限（#5848）。画面の入力の上限（frontend の同名の定数）と同じ値にする。
QUESTION_SUFFIX_MAX_CHARS = 500
ANSWER_INSTRUCTION_MAX_CHARS = 2000


# プロファイルで上書きできる言語資源の節(#4784)。検索と回答の要求(検索・チャット・MCP)の間に
# 読まれる節だけ。取込・業務ガイドの取込の節は全体の言語資源だけで決める。
PROFILE_LANGUAGE_PACK_SECTIONS = frozenset(
    (
        "search_terms",
        "question_cues",
        "evidence_cues",
        "answer_labels",
        "answer_check_cues",
        "grounding_cues",
    )
)

# 根拠がないときの固定返信(#5463)。全体の言語資源では設定せず、プロファイルの上書きか組み込みの
# 値だけを使う。
PROFILE_ONLY_LANGUAGE_PACK_FIELDS = frozenset(
    (
        ("answer_labels", "insufficient_evidence_summary"),
        ("answer_labels", "empty_search_guidance"),
    )
)


class ProfileAnswerModelUnavailableError(ValueError):
    """回答設定が指すモデルが現在の登録にない。"""


class SearchAnswerProfileConfig(BaseModel):
    """検索・回答プロファイルの設定一式(参照 KB + query 上書き)。"""

    model_config = ConfigDict(extra="ignore")

    version: int = SEARCH_ANSWER_PROFILE_CONFIG_VERSION
    answer_model_id: str | None = Field(
        default=None,
        max_length=256,
        description="回答に使う登録済みモデル。null は全体の既定を継承する。",
    )

    @field_validator("answer_model_id")
    @classmethod
    def _normalize_answer_model(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None

    knowledge_base_ids: list[str] = Field(
        default_factory=list,
        max_length=MAX_SEARCH_ANSWER_PROFILE_KNOWLEDGE_BASES,
        description="束ねる参照 KB の ID 群(多対多)。検索時にこの集合を検索対象へ展開する。",
    )
    query: KnowledgeBaseQueryConfig = Field(default_factory=KnowledgeBaseQueryConfig)

    # 回答前の確認（#1839）の方針。confirm = 曖昧な質問を確認してから回答する（ルールごとの確認・
    # 業務ガイドの条件の確認を出す）/ assume = 確認せずに前提を示して回答する
    # （チャットに確認を出さない）。
    # 1 つの質問で聞き返すのは 1 回だけ（#717）なので、確認の上限（往復）は持たない。
    clarification_policy: Literal["confirm", "assume"] = "confirm"
    # 言語資源の上書き（#2181。全体の言語資源に重ねる「節 → 項目 → 値」）。検索と回答で読む節
    # （PROFILE_LANGUAGE_PACK_SECTIONS）の、検索・回答の項目（ingest=False）だけを持てる。
    language_pack: dict[str, dict[str, object]] = Field(default_factory=dict)
    # 回答の注意書きの窓口の上書き（#2400。業務ごとに窓口が違うとき。窓口の名前・連絡の方法の
    # 1 行）。空ならシステム設定の窓口。業務ガイドの人への引き継ぎの窓口（handoff.contact）が優先。
    contact_override: str = Field(default="", max_length=CONTACT_OVERRIDE_MAX_CHARS * 2)

    @field_validator("contact_override")
    @classmethod
    def _validate_contact_override(cls, value: str) -> str:
        normalized = normalize_notice_contact(value or "")
        if len(normalized) > CONTACT_OVERRIDE_MAX_CHARS:
            raise ValueError(f"窓口は {CONTACT_OVERRIDE_MAX_CHARS} 字以内で入力してください。")
        return normalized

    # 追加の指示（#5848）。どちらも空なら何も足さない。
    # 質問に足す文: 用語・同義語の照合の後に、質問の末尾へ改行 1 つを挟んで足す（その後の検索と
    # 回答の生成に使う。入力の安全チェック・履歴による補完・雑談の判定・業務ガイドと登録済みQ&Aの
    # 照合・用語と同義語の照合は利用者の質問のまま）。
    question_suffix: str = Field(default="", max_length=QUESTION_SUFFIX_MAX_CHARS * 2)
    # 回答の指示に足す文: 回答の生成の system の役割の文の後・固定の部分の前に足す（検索には
    # 使わない）。
    answer_instruction: str = Field(default="", max_length=ANSWER_INSTRUCTION_MAX_CHARS * 2)

    @field_validator("question_suffix")
    @classmethod
    def _validate_question_suffix(cls, value: str) -> str:
        normalized = _normalized_instruction(value)
        if len(normalized) > QUESTION_SUFFIX_MAX_CHARS:
            raise ValueError(
                f"質問に足す文は {QUESTION_SUFFIX_MAX_CHARS} 文字以内で入力してください。"
            )
        # 回答の処理が質問の文から元の質問を切り出す区切り（``extract_original_question``）と同じ
        # 文字列は、質問として渡す文に書かせない（切り出しを通る経路で、区切りから後ろが質問から
        # 落ちる）。一覧は rag_engine の定義を使う。
        for separator in QUESTION_METADATA_SEPARATORS:
            if separator in normalized:
                raise ValueError(
                    f"質問に足す文に「{separator}」は使えません。この文字列を除いてください。"
                )
        return normalized

    @field_validator("answer_instruction")
    @classmethod
    def _validate_answer_instruction(cls, value: str) -> str:
        normalized = _normalized_instruction(value)
        if len(normalized) > ANSWER_INSTRUCTION_MAX_CHARS:
            limit = f"{ANSWER_INSTRUCTION_MAX_CHARS:,}"
            raise ValueError(f"回答の指示に足す文は {limit} 文字以内で入力してください。")
        return normalized

    @field_validator("language_pack")
    @classmethod
    def _validate_language_pack(
        cls, value: dict[str, dict[str, object]]
    ) -> dict[str, dict[str, object]]:
        specs = {(spec.section, spec.key): spec for spec in FIELD_SPECS}
        cleaned: dict[str, dict[str, object]] = {}
        for section, fields in (value or {}).items():
            for key, item in (fields or {}).items():
                spec = specs.get((section, key))
                if spec is None:
                    raise ValueError(f"{section}.{key}: 知らない項目です。")
                if spec.ingest:
                    raise ValueError(
                        f"{section}.{key}: 取込の項目はプロファイルで上書きできません。"
                    )
                if section not in PROFILE_LANGUAGE_PACK_SECTIONS:
                    raise ValueError(
                        f"{section}.{key}: 検索と回答で使わない項目はプロファイルで上書き"
                        "できません。"
                    )
                cleaned.setdefault(section, {})[key] = item
        if cleaned:
            try:
                resolve(builtin_pack(), cleaned)
            except LanguagePackError as exc:
                raise ValueError(str(exc)) from exc
        return cleaned

    def normalized_knowledge_base_ids(self) -> list[str]:
        """参照 KB ID の前後空白・重複を取り除く。"""
        return _unique_clean_ids(self.knowledge_base_ids)


def parse_search_answer_profile_config(
    raw: Mapping[str, object] | None,
) -> SearchAnswerProfileConfig:
    """``profile_config`` JSON から検索・回答プロファイル設定を寛容に復元する。"""
    if not raw:
        return SearchAnswerProfileConfig()
    try:
        return SearchAnswerProfileConfig.model_validate(dict(raw))
    except Exception:  # noqa: BLE001 - 壊れた永続値は空設定へ縮退して検索を止めない
        logger.warning(
            "検索・回答プロファイル設定の復元に失敗したため空へ縮退します。", exc_info=True
        )
        return SearchAnswerProfileConfig()


def dump_search_answer_profile_config(config: SearchAnswerProfileConfig) -> dict[str, object]:
    """検索・回答プロファイル設定を ``profile_config`` カラムへ保存する dict へ変換する。"""
    return config.model_dump(mode="json")


def validate_profile_answer_model(settings: Settings, config: SearchAnswerProfileConfig) -> None:
    """登録済みのモデルだけを参照し、登録削除後の別モデルへの切り替えを防ぐ。"""
    registered = {model.model_id for model in enterprise_ai_model_catalog(settings)}
    if config.answer_model_id and config.answer_model_id not in registered:
        raise ProfileAnswerModelUnavailableError(
            "回答設定で選んだモデルが登録されていません。検索・回答プロファイルの回答モデルを選び直すか、全体の既定を継承してください。"
        )


def resolve_search_answer_profile_settings(
    global_settings: Settings,
    config: SearchAnswerProfileConfig,
    *,
    apply_answer_model: bool = True,
) -> tuple[Settings, bool]:
    """グローバルへ検索・回答プロファイルの query 上書きを重ねた Settings。

    戻り値 2 番目は上書きが実際に効いたかどうか。
    """
    if apply_answer_model:
        validate_profile_answer_model(global_settings, config)
    settings, applied = compose_query_settings(global_settings, [config.query])
    # 使用の意思を持たない既存プロファイルは、全体の値にかかわらず OFF。
    guide_enabled = config.query.support_guide_enabled is True
    if settings.rag_support_guide_enabled != guide_enabled:
        settings = settings.model_copy(update={"rag_support_guide_enabled": guide_enabled})
        applied = True
    wiki_enabled = config.query.wiki_search_enabled is True
    if settings.rag_wiki_search_enabled != wiki_enabled:
        settings = settings.model_copy(update={"rag_wiki_search_enabled": wiki_enabled})
        applied = True
    graph_enabled = config.query.graph_search_enabled is True
    if settings.rag_graph_search_enabled != graph_enabled:
        settings = settings.model_copy(update={"rag_graph_search_enabled": graph_enabled})
        applied = True
    if apply_answer_model and config.answer_model_id:
        settings = settings.model_copy(
            update={"oci_enterprise_ai_default_text_model": config.answer_model_id}
        )
        applied = True
    if settings.rag_language_pack_overrides != config.language_pack:
        settings = settings.model_copy(update={"rag_language_pack_overrides": config.language_pack})
    if config.language_pack:
        applied = True
    if config.contact_override:
        # 回答の注意書きの窓口（#2400）。検索・回答の挙動は変えないので applied にしない。
        settings = settings.model_copy(
            update={
                "rag_answer_contact_override": config.contact_override,
            }
        )
    if config.question_suffix or config.answer_instruction:
        # 追加の指示（#5848）。回答エンジンが用語・同義語の照合の後に質問へ足し、回答の生成の
        # system に足す。
        settings = settings.model_copy(
            update={
                "rag_question_suffix": config.question_suffix,
                "rag_answer_instruction": config.answer_instruction,
            }
        )
        applied = True
    return settings, applied


def _normalized_instruction(value: str) -> str:
    """追加の指示の保存の形（改行を ``\n`` にそろえ、前後の空白を落とす）。"""
    return (value or "").replace("\r\n", "\n").replace("\r", "\n").strip()


def _unique_clean_ids(values: Sequence[str]) -> list[str]:
    seen: set[str] = set()
    cleaned: list[str] = []
    for value in values:
        item = value.strip()
        if not item or item in seen:
            continue
        seen.add(item)
        cleaned.append(item)
    return cleaned
