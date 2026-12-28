"""「AI 活用」の権限の共通のカタログ（3 製品で 1 つ。D-7348・#7350）。

付与は共通の表（`PLATFORM_ROLE_AI_USE_PERMISSIONS`）に 1 つだけ持ち、どの製品の「権限管理」で
付けても、ほかの製品に効く。表の読み書きは `store` の `OracleAuthStore`。

- 製品は `ai_use_catalog` を自分のカタログの先頭に置き、共通の権限が自分の製品で何を許すかだけを
  `product_implies` で足す（例: NL2SQL の「SQL 生成」は SQL の生成と実行を含む）。
- **製品だけの権限から、共通の権限を含めない**（`implies` に書かない）。含めると、その製品の権限を
  持つ人が、自分がほかの製品で持たない「AI 活用」の権限を、ロールに付けられてしまう。
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, replace

AI_USE_GROUP = "AI 活用"

MENU_CHAT = "menu.chat"
MENU_SEARCH = "menu.search"
MENU_WIKI_SEARCH = "menu.wiki_search"
MENU_GRAPH_SEARCH = "menu.graph_search"
MENU_PERSONAL_DOCUMENTS = "menu.personal_documents"
MENU_QUERY = "menu.query"
MENU_DIRECT_SQL = "menu.direct_sql"
MENU_SQL_TO_QUESTION = "menu.sql_to_question"
MENU_QUESTION_TEMPLATES = "menu.question_templates"
MENU_HISTORY = "menu.history"
# 自分の会話の共有（既定はどのロールにも付けない。D-7303）。
CHAT_SHARE = "ai_use.chat.share"
# 共通の質問テンプレートの作成・変更・削除（#7273）。
QUESTION_TEMPLATES_MANAGE = "ai_use.question_templates.manage"


@dataclass(frozen=True, slots=True)
class PermissionDefinition:
    """権限カタログの 1 件（3 製品で同じ形）。"""

    code: str
    group: str
    label: str
    description: str
    implies: tuple[str, ...] = ()


def _screen(
    code: str, label: str, detail: str, implies: tuple[str, ...] = ()
) -> PermissionDefinition:
    return PermissionDefinition(
        code, AI_USE_GROUP, label, f"「{label}」の画面を表示し、{detail}", implies
    )


_CATALOG: tuple[PermissionDefinition, ...] = (
    _screen(
        MENU_CHAT,
        "チャット",
        "利用できる対象に質問できます（SQL の実行は含みません）。",
        (MENU_QUESTION_TEMPLATES,),
    ),
    _screen(MENU_SEARCH, "RAG 検索", "文書を検索して回答を作れます。"),
    _screen(MENU_WIKI_SEARCH, "Wiki 検索", "関連操作を利用できます。"),
    _screen(MENU_GRAPH_SEARCH, "Graph 検索", "関連操作を利用できます。"),
    _screen(
        MENU_PERSONAL_DOCUMENTS,
        "個人用の資料",
        "自分だけの資料の登録・表示・削除ができます。登録した資料は、"
        "自分のチャットと RAG 検索で使えます（共通の資料は変えられません。他の利用者の資料は"
        "見られず、すべての利用者の分の表示と削除ができるのは SYSTEM_ADMIN だけ）。",
    ),
    _screen(
        MENU_QUERY,
        "SQL 生成",
        "質問から SQL を作り、SELECT 文を実行できます。",
        (MENU_QUESTION_TEMPLATES,),
    ),
    _screen(MENU_DIRECT_SQL, "SELECT SQL を実行", "入力した SELECT 文を実行できます。"),
    _screen(MENU_SQL_TO_QUESTION, "SQL から質問を生成", "関連操作を利用できます。"),
    _screen(MENU_QUESTION_TEMPLATES, "質問テンプレート", "関連操作を利用できます。"),
    _screen(
        MENU_HISTORY,
        "実行履歴",
        "自分の実行の一覧と詳細を見られます"
        "（すべての利用者の実行を見られるのは SYSTEM_ADMIN だけ）。",
    ),
    PermissionDefinition(
        CHAT_SHARE,
        AI_USE_GROUP,
        "チャットの共有",
        "自分の会話を、選んだ人にだけ閲覧専用で見せられます。",
        (MENU_CHAT,),
    ),
    PermissionDefinition(
        QUESTION_TEMPLATES_MANAGE,
        AI_USE_GROUP,
        "共通の質問テンプレートの管理",
        "「共通」の質問テンプレートを作成・変更・削除できます"
        "（個人用のテンプレートは、この権限が無くても作れます）。",
        (MENU_QUESTION_TEMPLATES,),
    ),
)

AI_USE_PERMISSION_CODES = frozenset(item.code for item in _CATALOG)

# 共通の表に移す前の、製品ごとの表のコード（#7350）。残っている行は読まない（引き継がない）。
FORMER_AI_USE_PERMISSION_CODES = AI_USE_PERMISSION_CODES | {
    "menu.runs",
    *(
        f"{product}.{action}"
        for product in ("rag", "nl2sql", "agent")
        for action in ("chat.share", "question_templates.manage")
    ),
}


def ai_use_catalog(
    product_implies: Mapping[str, tuple[str, ...]] | None = None,
) -> tuple[PermissionDefinition, ...]:
    """「AI 活用」の権限。`product_implies` は、その製品で足す暗黙の権限（製品だけのコード）。"""
    extra = dict(product_implies or {})
    unknown = set(extra) - AI_USE_PERMISSION_CODES
    if unknown:
        raise ValueError(f"「AI 活用」に無い権限コードです: {', '.join(sorted(unknown))}")
    return tuple(
        replace(item, implies=(*item.implies, *extra.get(item.code, ()))) for item in _CATALOG
    )
