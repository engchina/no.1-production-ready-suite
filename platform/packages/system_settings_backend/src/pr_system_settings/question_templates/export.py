"""質問テンプレートの CSV と Word の出力（#7273）。"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from io import BytesIO

from ..csv_export import CSV_BOM, csv_lines
from ..docx_document import new_document
from .records import QuestionTemplate, QuestionTemplateKind, QuestionTemplateProduct

CSV_MEDIA_TYPE = "text/csv; charset=utf-8"
KIND_NAMES: dict[QuestionTemplateKind, str] = {"shared": "共通", "personal": "個人"}
PRODUCT_NAMES: dict[QuestionTemplateProduct, str] = {
    "agent": "Agent",
    "rag": "RAG",
    "nl2sql": "NL2SQL",
}


@dataclass(frozen=True, slots=True)
class ExportRow:
    template: QuestionTemplate
    # システムの時間帯の日時。
    updated_at: datetime | None
    # system_admin にだけ出す持ち主の名前（None は列・行ごと出さない）。
    owner_name: str | None = None

    def details(self) -> list[tuple[str, str]]:
        template = self.template
        owner = [] if self.owner_name is None else [("利用者", self.owner_name)]
        return [
            ("種類", KIND_NAMES[template.kind]),
            ("使う製品", "、".join(PRODUCT_NAMES[product] for product in template.products)),
            *owner,
            ("更新日時", f"{self.updated_at:%Y-%m-%d %H:%M:%S}" if self.updated_at else ""),
        ]


def templates_csv(rows: Sequence[ExportRow], *, with_owner: bool) -> bytes:
    header = ["名前", "説明", "本文", "種類", "使う製品", *(["利用者"] if with_owner else [])]
    return (
        CSV_BOM
        + csv_lines(
            [
                [*header, "更新日時"],
                *(
                    [
                        row.template.name,
                        row.template.description,
                        row.template.body,
                        *(value for _, value in row.details()),
                    ]
                    for row in rows
                ),
            ]
        )
    ).encode("utf-8")


def templates_docx(rows: Sequence[ExportRow]) -> bytes:
    """1 件ごとに、名前（見出し）・説明・種類など・本文の枠を並べる。"""
    document = new_document("質問テンプレート")
    if not rows:
        document.add_paragraph("該当するテンプレートはありません。")
    for row in rows:
        document.add_heading(row.template.name, level=1)
        if row.template.description:
            document.add_paragraph(row.template.description)
        # 共通のテンプレートの「利用者」のように、値の無い項目は書かない。
        document.add_paragraph(
            "　".join(f"{label}: {value}" for label, value in row.details() if value)
        )
        # 改行は行の区切り（w:br）、タブは w:tab になり、字句はそのまま残る。
        document.add_table(rows=1, cols=1, style="Table Grid").cell(0, 0).text = row.template.body
    buffer = BytesIO()
    document.save(buffer)
    return buffer.getvalue()
