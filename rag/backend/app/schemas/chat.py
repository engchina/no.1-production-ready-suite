"""チャット(会話 / マルチモデル比較)関連スキーマ。

会話は検索・回答プロファイル(Search Answer Profile)配下に置く。検索・回答は既存 RAG パイプラインを
再利用し、ASSISTANT メッセージは生成モデル・引用・trace を保持する。
"""

from enum import StrEnum
from typing import Literal

from pr_backend_core.chat_history_search import ChatHistoryMatch
from pr_backend_core.timezones import UtcDatetime
from pr_system_settings.chat_attachments import AttachmentNotice, ChatAttachmentReference
from pydantic import BaseModel, Field, field_validator, model_validator

from app.schemas.common import ChatBranchRequest
from app.schemas.search import SEARCH_TOP_K_MAX, CategoryFilters, RetrievedChunk
from app.schemas.search_answer_profile_knowledge import GuideConditionAnswer
from app.search_defaults import search_top_k_default, search_top_k_schema


class ConversationStatus(StrEnum):
    """会話の状態。"""

    ACTIVE = "ACTIVE"
    ARCHIVED = "ARCHIVED"


class MessageRole(StrEnum):
    """メッセージの役割。"""

    USER = "USER"
    ASSISTANT = "ASSISTANT"
    SYSTEM = "SYSTEM"


class MessageStatus(StrEnum):
    """メッセージの確定状態。

    回答は作成を始めた時点で ``STREAMING`` で保存し、終わったら ``COMPLETE``・``ERROR``（失敗・
    中断）・``CANCELLED``（利用者の停止）にする（#1175）。
    """

    STREAMING = "STREAMING"
    COMPLETE = "COMPLETE"
    ERROR = "ERROR"
    CANCELLED = "CANCELLED"


class ChatClarificationRecordEntry(BaseModel):
    """回答前の確認の 1 件の確認事項と、利用者の答え（#1839）。"""

    prompt: str
    # 選んだ選択肢の名前（答えた時点の名前。ルール・業務ガイドが後で変わっても
    # 会話の記録は変えない）。
    selected: list[str] = Field(default_factory=list)
    other_text: str = ""
    # 選択肢の無い（自由入力だけで答える）確認事項。画面は自由入力の答えに「その他: 」を
    # 付けない（答えた時点の写し。#3410）。
    free_text_only: bool = False


class ChatClarificationRecord(BaseModel):
    """回答前に確認した内容（#1839）。USER のメッセージに付け、会話の利用者の側に出す。"""

    # answered = 答えた / skipped = 「確認せずに回答」で飛ばした（前提を示して回答した）。
    outcome: Literal["answered", "skipped"]
    entries: list[ChatClarificationRecordEntry] = Field(default_factory=list)


class ChatFileScopeDocument(BaseModel):
    """検索の範囲に出てくる資料（文書 ID と、画面に出すファイル名。#6053）。"""

    document_id: str = Field(min_length=1, max_length=128)
    file_name: str = Field(default="", max_length=1000)


class ChatFileScope(BaseModel):
    """選んだファイル（#7188）と、資料を選んで送り直す質問（#6053）の検索の範囲。

    処理は通常の送信と同じで、範囲だけが変わる。
    """

    # only = 選んだ資料の中だけを探す / mix = 選んだ資料は必ず使い、外していない残りからも探す。
    method: Literal["only", "mix"]
    # 数の上限は設定（`RAG_FILE_REVIEW_MAX_FILES`）で、route が検証する。
    selected: list[ChatFileScopeDocument] = Field(default_factory=list, max_length=50)
    # 一覧に出ていて選ばなかった資料。会話で外している資料に足す（明示的に戻すまで使わない）。
    excluded: list[ChatFileScopeDocument] = Field(default_factory=list, max_length=10000)
    # 資料を選んだ元の回答の trace_id（#6058）。送り直しの回答の記録を、元の質問の回答へ結び付ける。
    source_trace_id: str | None = Field(default=None, min_length=1, max_length=64)

    @model_validator(mode="after")
    def check_selection(self) -> "ChatFileScope":
        if self.method == "only" and not self.selected:
            raise ValueError("回答に使う資料を選んでください。")
        if {item.document_id for item in self.selected} & {
            item.document_id for item in self.excluded
        }:
            raise ValueError("選んだ資料と外す資料が重なっています。")
        return self


class ChatFileScopeRecord(BaseModel):
    """送り直した質問に付ける検索の範囲の印（USER のメッセージだけ。送った時点の写し。#6053）。"""

    method: Literal["only", "mix"]
    # 選んだ資料のファイル名。
    selected: list[str] = Field(default_factory=list)
    # この送り直しで新しく外した資料の数。
    excluded_count: int = 0
    # 選んだ資料のうち、見る人が今見られるもの（応答だけ。質問をやり直すときに選び直す。#7236）。
    selected_documents: list[ChatFileScopeDocument] = Field(default_factory=list)


class ChatMessage(BaseModel):
    """会話中の 1 メッセージ。ASSISTANT は引用・モデル・trace を含む。"""

    message_id: str
    conversation_id: str
    role: MessageRole
    content: str
    model: str | None = None
    citations: list[RetrievedChunk] = Field(default_factory=list)
    # 保存した引用のうち、見る人が今の権限で見られない根拠の数（抜粋・文書は返さない。#3252）。
    withheld_evidence_count: int = 0
    guardrail_warnings: list[str] = Field(default_factory=list)
    trace_id: str | None = None
    status: MessageStatus = MessageStatus.COMPLETE
    reply_to_message_id: str | None = None
    created_at: UtcDatetime
    # 回答に付けた注意書き（ASSISTANT の回答だけ。#2405）。確認の質問・失敗・停止・この機能より前の
    # 回答は None。会話の履歴としてモデルに渡す本文（content）には含めない。
    notice: str | None = None
    # 資料を選んで送り直した質問の検索の範囲（USER のメッセージだけ。通常の質問は None。#6053）。
    file_scope: ChatFileScopeRecord | None = None
    # 質問の検索を絞った文書の分類（USER のメッセージだけ。#7271）。
    filters: dict[str, str] = Field(default_factory=dict)
    # 本人の個人用の資料も検索した質問か（USER のメッセージだけ。#7274）。
    personal_documents: bool = False
    # 回答前に確認した内容（USER のメッセージだけ。確認しなかった質問は None。#1839）。
    clarification: ChatClarificationRecord | None = None
    # 会話の持ち主が送った質問か。#3244 より前に system_admin が他の利用者の会話で送った質問は
    # false（今は持ち主しか送れない）。
    sent_by_owner: bool = True
    # 持ち主以外が送った質問の、送った人の表示名（#1928・#1696。引けない利用者は空）。
    sender_display_name: str = ""
    # 質問に添付したファイル（#2517。名前・種類・大きさ）。添付の無い質問・回答は空。
    attachments: list[ChatAttachmentReference] = Field(default_factory=list)
    # 使わなかった・一部だけ使った添付（ASSISTANT の終わった回答だけ。#7123）。
    attachment_notices: list[AttachmentNotice] = Field(default_factory=list)
    # 生成時の表示形式。古い回答・未完了の回答では None。
    answer_format: dict[str, str] | None = None
    # 回答のモデル（``model``）へ添付した根拠の画像の件数（ASSISTANT の終わった回答だけ。回答の
    # 記録の診断の ``models.attached_images``。#3444）。1 件以上なら回答の見出しに「画像も参照」を
    # 出す。
    # 画像を添付しなかった回答・記録の無い回答は 0。
    answer_attached_images: int = 0
    # 要求したモデルと違う、provider が応答で返したモデル（ASSISTANT の終わった回答だけ。
    # 回答の記録の診断の ``models.llm``。#5699）。あれば回答の見出しに添える。同じ・記録の無い
    # 回答は空。
    answer_other_response_models: list[str] = Field(default_factory=list)
    # 利用者が選んだ登録済みQ&Aの回答をそのまま返した回答か（ASSISTANT の終わった回答だけ。
    # #5107）。true なら、回答の見出しと案内に、検索と回答の生成をしていないことを出す。
    approved_faq_answer: bool = False
    # 資料で答えた本文に引用を対応付けられなかった回答か（ASSISTANT の終わった回答だけ。回答の記録の
    # 診断の ``citation_missing``。#5391）。true なら、回答の下に根拠の一覧で確かめる案内を出す。
    answer_citation_missing: bool = False
    # 同じ所から分かれた前と後の質問の id（USER のメッセージだけ。分岐が無ければ None。#7236）。
    previous_branch_id: str | None = None
    next_branch_id: str | None = None


class ChatAnswerCancelResult(BaseModel):
    """回答の作成の取消の結果(#1175)。作成中の回答を止めた・止める予定なら True。"""

    cancelled: bool


class ConversationSummary(BaseModel):
    """会話一覧用の要約。"""

    id: str
    search_answer_profile_id: str
    title: str | None = None
    status: ConversationStatus = ConversationStatus.ACTIVE
    message_count: int = 0
    created_at: UtcDatetime
    updated_at: UtcDatetime
    # 見ている利用者の会話か。system_admin が他の利用者の会話を見るときは false（画面は会話の
    # 履歴に利用者の表示名を添え、入力欄・名前の変更・評価を出さない。閲覧・停止・削除だけ。
    # #1889・#3244）。
    owned: bool = True
    # system_admin の一覧・詳細だけに付く利用者の表示名（#1889・#1696。引けない利用者は空）。
    actor_display_name: str = ""
    # 会話の検索の結果だけに付く、語の一致した所（#7301）。
    match: ChatHistoryMatch | None = None


class ConversationDetail(ConversationSummary):
    """会話詳細。メッセージ列を同梱する。

    分岐のある会話は、選んでいる分岐のメッセージだけを返す（#7236）。
    """

    messages: list[ChatMessage] = Field(default_factory=list)
    # この会話で検索から外している資料（#6053）。送り直しにも新しい質問にも使わない。
    excluded_documents: list[ChatFileScopeDocument] = Field(default_factory=list)


class ConversationCreateRequest(BaseModel):
    """会話作成リクエスト。"""

    search_answer_profile_id: str = Field(..., min_length=1, max_length=128)
    title: str | None = Field(default=None, max_length=400)

    @field_validator("search_answer_profile_id")
    @classmethod
    def strip_search_answer_profile_id(cls, value: str) -> str:
        """検索・回答プロファイル ID の前後空白を除去する。"""
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("検索・回答プロファイルを指定してください。")
        return cleaned

    @field_validator("title")
    @classmethod
    def strip_title(cls, value: str | None) -> str | None:
        """空文字のタイトルは未指定として扱う。"""
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class ConversationUpdateRequest(BaseModel):
    """会話タイトル更新リクエスト。"""

    title: str = Field(..., min_length=1, max_length=80)

    @field_validator("title", mode="before")
    @classmethod
    def strip_title(cls, value: object) -> object:
        """空白だけのタイトルを拒否し、前後空白を除去する。"""
        if not isinstance(value, str):
            return value
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("会話名を入力してください。")
        return cleaned


class ExcludedDocumentsRestoreRequest(BaseModel):
    """会話で外している資料を戻す要求（#6053）。``document_ids`` が無ければすべて戻す。"""

    document_ids: list[str] | None = Field(default=None, max_length=10000)
    # 画面に出している分岐の末端の質問（無ければ会話で最後に使った分岐。#7236）。
    message_id: str | None = Field(default=None, min_length=1, max_length=64)


class ConversationBranchRequest(BaseModel):
    """表示する分岐を選ぶ要求（#7236）。``message_id`` は分かれた所の質問の id。"""

    message_id: str = Field(min_length=1, max_length=64)


class ChatMessageRequest(ChatBranchRequest):
    """会話へのメッセージ送信リクエスト。"""

    content: str = Field(..., min_length=1, max_length=8000)
    # 選んだファイルか、資料を選んで送り直すときの検索の範囲（#7188・#6053）。無ければ全体を探す。
    file_scope: ChatFileScope | None = None
    # 検索を絞る文書の分類（RAG 検索の ``filters`` と同じ形。#7271）。
    filters: CategoryFilters = Field(default_factory=dict)
    # 本人の個人用の資料も検索するか（#7274。個人用の資料が無ければ何も変わらない）。
    include_personal_documents: bool = True
    question_context_token: str | None = Field(default=None, min_length=1, max_length=300000)
    # 利用者がチャットで選んだモデル(画面は 1 つだけ送る)。空ならプロファイルか既定のモデル。
    # 「チャットで選べる」がオフのモデルがあれば 422(落として既定のモデルで答えない。#7234)。
    model_ids: list[str] = Field(default_factory=list, max_length=5)
    # 旧 standard の検索モード(``mode``)は #595 で削除した。送られても読み捨てる。
    # 検索する件数。チャットの画面は送らず、RAG 検索の既定と同じ値を使う(#3512)。
    top_k: int = Field(
        default_factory=search_top_k_default,
        ge=1,
        le=SEARCH_TOP_K_MAX,
        json_schema_extra=search_top_k_schema,
    )
    # 利用者が回答の前の候補から選んだ登録済みQ&Aの id(#5107)。backend が検索・回答プロファイルの
    # FAQ から引き直し、検索・回答の生成をせずに FAQ の回答をそのまま返す。
    approved_faq_id: str | None = Field(default=None, min_length=1, max_length=200)
    # 利用者が業務ガイドの条件の確認に答えた内容。
    clarification: GuideConditionAnswer | None = None
    # 確認を飛ばした条件の id。会話に確認せずに回答したことを残すため、業務ガイドから引き直す。
    skipped_guide_condition_id: str | None = Field(default=None, min_length=1, max_length=200)
    # 画面が決めた質問（USER のメッセージ）の id（#1175）。送信の直後（`start` の前）の停止でも、
    # この id で回答の作成を取り消せる（NL2SQL の `client_job_id`（#900）と同じ考え方）。
    client_message_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")
    # 質問に添付するファイル（#2517。`POST /api/chat-attachments` の `attachment_id`）。送信で会話に
    # 結び付け、会話の続きの質問も根拠に使う。件数の上限は共通の設定（API が確かめる）。
    attachment_ids: list[str] = Field(default_factory=list, max_length=50)

    @field_validator("content")
    @classmethod
    def strip_content(cls, value: str) -> str:
        """本文の前後空白を除去し、空入力を拒否する。"""
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("メッセージを入力してください。")
        return cleaned

    @field_validator("model_ids")
    @classmethod
    def dedupe_model_ids(cls, values: list[str]) -> list[str]:
        """モデル ID の前後空白と重複を取り除く。"""
        seen: set[str] = set()
        normalized: list[str] = []
        for value in values:
            cleaned = value.strip()
            if not cleaned or cleaned in seen:
                continue
            seen.add(cleaned)
            normalized.append(cleaned)
        return normalized
