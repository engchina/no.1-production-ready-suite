"""会話のうち、1 つの分岐の質問と回答だけを読む（#7236・D-7236）。

質問をやり直した会話は木になる。履歴・確認への答え・添付・外した資料は、選んだ分岐の祖先の質問から
だけ集める（ほかの分岐の内容を混ぜない）。木の読み方は 3 製品共通の `ChatBranches`。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from pr_backend_core.chat_branches import CHAT_BRANCH_ROOT, ChatBranches

from app.clients.oracle import StoredMessage


@dataclass(frozen=True, slots=True)
class ConversationBranch:
    """会話の 1 つの分岐。``leaf`` は末端の質問の id（最初の質問をやり直すときは None）。"""

    tree: ChatBranches
    leaf: str | None
    messages: list[StoredMessage]

    @property
    def parent_message_id(self) -> str:
        """この分岐の後に付ける質問の、親として保存する値。"""
        return self.leaf or CHAT_BRANCH_ROOT

    def excluded_documents(self, conversation_value: Mapping[str, str]) -> dict[str, str]:
        """この分岐で外している資料。``conversation_value`` は値を持たない前の質問に使う。"""
        if self.leaf is None:
            return {}
        saved = next(item for item in self.messages if item.id == self.leaf).excluded_documents
        return dict(conversation_value if saved is None else saved)

    def attachment_ids(self) -> set[str]:
        """この分岐の質問に付けた添付。"""
        return {
            str(item["attachment_id"])
            for message in self.messages
            for item in message.attachments or []
            if item.get("attachment_id")
        }


def conversation_branch(messages: Sequence[StoredMessage], leaf: str | None) -> ConversationBranch:
    """``leaf`` までの分岐。回答は、答えた質問が分岐にあるものだけを入れる。"""
    tree = question_tree(messages)
    path = set(tree.path(leaf))
    question: str | None = None
    selected: list[StoredMessage] = []
    for message in messages:
        if message.role == "USER":
            question = message.id
        # reply_to の無い回答は、並びの直前の質問への回答とみなす。前に質問が無い回答は、分かれる
        # 前のものなので、どの分岐にも入れる。
        owner = message.reply_to_message_id or question
        if owner is None or owner in path:
            selected.append(message)
    return ConversationBranch(tree=tree, leaf=leaf, messages=selected)


def question_tree(messages: Sequence[StoredMessage]) -> ChatBranches:
    """質問の木。"""
    return ChatBranches(
        (message.id, message.parent_message_id) for message in messages if message.role == "USER"
    )


def branch_question_id(messages: Sequence[StoredMessage], message_id: str) -> str | None:
    """質問か回答の id から、その質問の id（会話に無ければ None）。"""
    for message in messages:
        if message.id == message_id:
            return message.id if message.role == "USER" else message.reply_to_message_id
    return None
