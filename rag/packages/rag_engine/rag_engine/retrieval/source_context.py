"""根拠ごとの完全な出典。本文・引用照合とは分離して扱う。"""

from __future__ import annotations

import json
from typing import Any

from rag_parser_core.extraction import DOCUMENT_SUMMARY_CONTENT_KIND
from rag_parser_core.xml_tree_json import paragraph_location_alias


def source_context(record: Any) -> dict[str, Any]:
    metadata = getattr(record, "metadata", {}) or {}
    path = metadata.get("section_path")
    if isinstance(path, str):
        path = [part.strip() for part in path.split(" > ") if part.strip()]
    context: dict[str, Any] = {"document_name": str(getattr(record, "source", "") or "")}
    # 解析器で照合した同じ位置の別表記。本文や引用の表示には足さない。
    position = metadata.get("xml_tree_position")
    if isinstance(position, dict) and (alias := paragraph_location_alias(metadata.get("location_label"), position)):
        context["paragraph_location_alias"] = alias
    # 目録の文書の版の属性（Wiki の経路。#5044）。解析器が抽出に残した値の写しで、引用の対象にしない。
    identities = metadata.get("source_identities")
    if isinstance(identities, list) and identities and all(isinstance(identity, dict) for identity in identities):
        context["source_identities"] = [dict(identity) for identity in identities]
    if isinstance(path, (list, tuple)):
        context["section_path"] = [str(part) for part in path]
    # Wiki の辿りで見た、この原文と別の原文の関係（#5500）。案内の写しで、引用の対象にしない。
    relations = metadata.get("wiki_relations")
    if isinstance(relations, list) and relations and all(isinstance(relation, dict) for relation in relations):
        context["wiki_relations"] = [dict(relation) for relation in relations]
    # Graph の検索で見つけた、この原文から抽出した関係の説明（#7171）。引用の対象にしない。
    statements = metadata.get("graph_relations")
    if isinstance(statements, list) and statements and all(isinstance(text, str) for text in statements):
        context["graph_relations"] = list(statements)
    header = metadata.get("context_header")
    if isinstance(header, str) and header.strip():
        context["search_context_header"] = header
    enabled = metadata.get("context_header_enabled")
    if isinstance(enabled, bool):
        context["search_context_header_enabled"] = enabled
    caption = metadata.get("table_caption")
    if isinstance(caption, str) and caption.strip():
        context["table_caption"] = caption
    if metadata.get("content_kind") == DOCUMENT_SUMMARY_CONTENT_KIND:
        # 文書全体の要約（取込のときに作った説明）。原文の抜粋ではないことをモデルと保存の両方に示す（#4793）。
        context["evidence_kind"] = DOCUMENT_SUMMARY_CONTENT_KIND
    role = metadata.get("html_region_role")
    if isinstance(role, str) and role in {"header", "footer", "caption"}:
        context["html_region"] = {"role": role, "text": str(getattr(record, "text", "") or "")}
    return context


def source_context_text(context: dict[str, Any]) -> str:
    return "出典情報: " + json.dumps(context, ensure_ascii=False)


def _derived_header(context: dict[str, Any]) -> str:
    """取込が索引用に作るヘッダ（``文書名 > section_path``）と同じ形。"""
    path = " > ".join(str(part) for part in context.get("section_path") or ())
    return " > ".join(part for part in (str(context.get("document_name") or "").strip(), path) if part)


def _shown_fields(context: dict[str, Any], *, document_name: str, section_path: Any) -> dict[str, Any]:
    shown: dict[str, Any] = {}
    for key, value in context.items():
        if key in {"source_id", "search_context_header_enabled", "children"}:
            continue  # chunk の uid と索引の設定は、モデルが引用・判断に使えない。
        if key == "document_name" and str(value or "") == document_name:
            continue
        if key == "section_path" and section_path is not None and list(value or ()) == list(section_path):
            continue
        if key == "search_context_header" and str(value or "").strip() == _derived_header(context):
            continue
        shown[key] = value
    return shown


def prompt_source_context(context: dict[str, Any], *, document_name: str = "") -> dict[str, Any]:
    """モデルへ示す出典情報。保存・照合用の完全な出典（``source_context``）から、繰り返しだけを除く（#3831）。

    document_name は根拠の機能の見出し（文書名 / 版 / 機能見出し）に出る文書名で、同じなら各根拠では省く。
    索引用のヘッダは文書名と章節から決まる形なら省き、子は chunk の uid を出さずブロックと違う値だけを残す。
    各根拠の完全な ``section_path`` は省かない（#3615）。保存する ``source_context`` は変えない。
    """
    shown = _shown_fields(context, document_name=document_name, section_path=None)
    children = []
    for child in context.get("children") or ():
        if not isinstance(child, dict):
            continue
        # 子の文書名は親と同じなら省く。子の章節はブロックの章節と同じなら省く。ほかの値も親と同じなら繰り返さない。
        own = {
            key: value
            for key, value in _shown_fields(
                child, document_name=str(context.get("document_name") or ""), section_path=context.get("section_path")
            ).items()
            if key not in shown or shown[key] != value
        }
        if own and own not in children:
            children.append(own)
    if children:
        shown["children"] = children
    return shown


def prompt_source_context_text(context: dict[str, Any], *, document_name: str = "") -> str:
    """``prompt_source_context`` の描画。示す値が無ければ空。予算の計算と生成の入力で同じ文字列を使う。"""
    shown = prompt_source_context(context, document_name=document_name)
    return source_context_text(shown) if shown else ""
