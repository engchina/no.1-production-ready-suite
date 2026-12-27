"""Word の出力の共通の土台（質問テンプレート・会話。3 製品共通）。"""

from __future__ import annotations

from docx import Document
from docx.document import Document as DocxDocument
from docx.enum.style import WD_STYLE_TYPE
from docx.oxml.ns import qn
from docx.styles.style import ParagraphStyle

DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
FONT_NAME = "游ゴシック"


def new_document(title: str) -> DocxDocument:
    """日本語の字体の空の文書（先頭に題名）。作った人・説明の既定の値は残さない。"""
    document = Document()
    for style in document.styles:
        if isinstance(style, ParagraphStyle) and style.type == WD_STYLE_TYPE.PARAGRAPH:
            style.font.name = FONT_NAME
            # 日本語の字は eastAsia の字体で描く（テーマの指定が残ると、そちらが優先される）。
            fonts = style.element.get_or_add_rPr().get_or_add_rFonts()
            for theme in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):
                fonts.attrib.pop(qn(f"w:{theme}"), None)
            fonts.set(qn("w:eastAsia"), FONT_NAME)
    # 文書の情報の題名は 255 文字まで（python-docx が超えると例外にする）。
    document.core_properties.title = title[:255]
    document.core_properties.author = ""
    document.core_properties.comments = ""
    document.add_heading(title, level=0)
    return document
