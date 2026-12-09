"""保存済み抽出の閲覧範囲。原本と完全エクスポートは変更しない。"""

from __future__ import annotations

import hashlib
from collections.abc import Mapping
from typing import Any

from app.rag.heading_levels import HEADING_LEVEL_ARTIFACT

TEXT_WINDOW = 8192
ELEMENT_WINDOW = 25


def text_window(text: str, offset: int, limit: int, focus: str | None = None) -> dict[str, Any]:
    if focus and (position := text.find(focus)) >= 0:
        offset = max(0, position - limit // 4)
    offset = min(offset, max(0, len(text) - 1))
    return {
        "text": text[offset : offset + limit],
        "offset": offset,
        "total": len(text),
        "limit": limit,
    }


def extraction_window(
    payload: Mapping[str, Any],
    *,
    mode: str,
    offset: int,
    limit: int,
    page: int | None = None,
    element_id: str | None = None,
    text_offset: int = 0,
    cell_offset: int = 0,
    scope_element_ids: set[str] | None = None,
    scope_fragments: Mapping[str, Mapping[str, Any]] | None = None,
) -> dict[str, Any]:
    """サーバーで絞り、表示対象外の本文・要素・重複metadataを返さない。"""
    # 左の表示範囲（ページ・文字範囲）を指定したときは、その範囲の全部を返す（#4094）。
    complete = page is not None or scope_element_ids is not None
    if mode == "navigation":
        nodes = list(payload.get("navigation") or [])
        return {
            "payload": {"navigation": nodes[offset : offset + limit]},
            "offset": offset,
            "total": len(nodes),
            "limit": limit,
        }
    elements = list(payload.get("elements") or [])
    pages = list(payload.get("pages") or [])
    if scope_element_ids is not None:
        elements = [row for row in elements if row.get("element_id") in scope_element_ids]
    fragments = scope_fragments or {}
    if fragments:
        elements = [
            _fragment_element(row, fragments.get(row.get("element_id"))) for row in elements
        ]
    if page is not None:
        ids = {
            value
            for row in pages
            if row.get("page_number") == page
            for value in row.get("element_ids", [])
        }
        elements = [
            row
            for row in elements
            if row.get("page_number") == page
            or (row.get("page_number") is None and row.get("element_id") in ids)
        ]
    if element_id:
        index = ((payload.get("parser_artifacts") or {}).get("inspection_index") or {}).get(
            "elements"
        ) or {}
        position = index.get(element_id) if page is None else None
        if isinstance(position, int) and (
            position >= len(elements) or elements[position].get("element_id") != element_id
        ):
            position = None
        position = (
            position
            if isinstance(position, int)
            else next(
                (i for i, row in enumerate(elements) if row.get("element_id") == element_id), None
            )
        )
        if position is not None:
            offset = position // limit * limit
    total = len(elements)
    if complete:
        offset, text_offset, cell_offset = 0, 0, 0
        limit = max(len(elements), limit)
    selected = elements[offset : offset + limit] if mode == "structure" else []
    raw = str(payload.get("display_text") or payload.get("raw_text") or "")
    if page is not None or scope_element_ids is not None:
        raw = "\n\n".join(str(row.get("text") or "") for row in elements)
    window: dict[str, Any] = (
        {"text": raw, "offset": 0, "total": len(raw)}
        if complete
        else text_window(raw, offset if mode == "text" else 0, TEXT_WINDOW)
    )
    view = {
        key: payload[key] for key in ("document_type", "confidence", "warnings") if key in payload
    }
    text_total = max((len(str(row.get("text") or "")) for row in selected), default=0)
    truncated = False
    bounded = []
    for element in selected:
        element = dict(element)
        text = str(element.get("text") or "")
        if len(text) > TEXT_WINDOW and not complete:
            element["text"] = text[text_offset : text_offset + TEXT_WINDOW]
            element["metadata"] = {
                **(element.get("metadata") or {}),
                "preview_text_offset": text_offset,
                "preview_text_sha256": hashlib.sha256(text.encode()).hexdigest(),
            }
            truncated = True
        bounded.append(element)
    selected = bounded
    view["preview_truncated"] = truncated
    view.update(
        raw_text=window["text"] if mode == "text" else "",
        display_text=window["text"] if mode == "text" else "",
        elements=selected,
        pages=[row for row in pages if page is None or row.get("page_number") == page][:limit],
    )
    # 原文の重複を含む parser artifact は概要から必要なスカラーだけを返す。
    artifacts = payload.get("parser_artifacts") or {}
    view["parser_artifacts"] = {
        key: value
        for key, value in artifacts.items()
        if isinstance(value, (str, int, float, bool, type(None))) and len(str(value)) < TEXT_WINDOW
    }
    lineage = artifacts.get("source_derivation")
    if isinstance(lineage, Mapping):
        view["parser_artifacts"]["source_derivation"] = dict(lineage)
    # 見出しの階層の推定の記録（状態・理由・見出しの数。heading_levels.py）は、
    # 章節ナビゲーションの上に出す（#6276）。
    heading_levels = artifacts.get(HEADING_LEVEL_ARTIFACT)
    if isinstance(heading_levels, Mapping):
        view["parser_artifacts"][HEADING_LEVEL_ARTIFACT] = {
            key: value
            for key, value in heading_levels.items()
            if isinstance(value, (str, int, float, bool, type(None)))
        }
    tables = list(payload.get("tables") or []) if mode == "structure" else []
    if page is not None or scope_element_ids is not None:
        tables = [
            row
            for row in tables
            if (page is not None and row.get("page_number") == page)
            or row.get("element_id") in {e.get("element_id") for e in elements}
        ]
    cell_total = sum(len(row.get("cells") or []) for row in tables)
    visible_tables = []
    ordinal = 0
    for table in tables:
        cells = list(table.get("cells") or [])
        cells = _fragment_cells(cells, fragments.get(table.get("element_id")))
        selected_cells = (
            cells
            if complete
            else cells[max(0, cell_offset - ordinal) : max(0, cell_offset + limit - ordinal)]
        )
        ordinal += len(cells)
        if selected_cells:
            visible_tables.append({**table, "cells": selected_cells})
    view["tables"] = visible_tables
    counts = [total, len(tables)]
    for key in ("assets", "fields", "navigation"):
        values = list(payload.get(key) or []) if mode == "structure" else []
        if page is not None or scope_element_ids is not None:
            values = [
                row
                for row in values
                if (page is not None and row.get("page_number") == page)
                or row.get("element_id") in {e.get("element_id") for e in elements}
            ]
        view[key] = values if complete else values[offset : offset + limit]
        counts.append(len(values))
    total_count = window["total"] if mode == "text" else max(counts)
    return {
        "payload": view,
        "offset": window["offset"] if mode == "text" else offset,
        "total": total_count,
        "limit": max(total_count, 1) if complete else TEXT_WINDOW if mode == "text" else limit,
        "complete": complete,
        "text_offset": text_offset,
        "text_total": text_total,
        "cell_offset": cell_offset,
        "cell_total": cell_total,
    }


def _fragment_element(row: dict[str, Any], fragment: Mapping[str, Any] | None) -> dict[str, Any]:
    """要素の本文を、この表示範囲で始まる単位だけにする。表は表頭の行を付ける（#4100）。"""
    if fragment is None:
        return row
    text = str(row.get("text") or "")
    parts = [text[start:end] for start, end in fragment["ranges"]]
    rows = fragment.get("rows")
    if rows and rows[0] > 1:
        parts.insert(0, text.split("\n", 1)[0])
    return {**row, "text": "\n".join(parts)}


def _fragment_cells(
    cells: list[dict[str, Any]], fragment: Mapping[str, Any] | None
) -> list[dict[str, Any]]:
    """表頭のセルと、この表示範囲の行のセルだけにする（``rows`` は記録の番号。1 始まり）。"""
    rows = fragment.get("rows") if fragment is not None else None
    if not rows:
        return cells
    return [
        cell
        for cell in cells
        if cell.get("row") == 0 or rows[0] <= cell.get("row", -1) + 1 <= rows[1]
    ]


def with_inspection_index(payload: Mapping[str, Any]) -> dict[str, Any]:
    positions = {
        str(row["element_id"]): i
        for i, row in enumerate(payload.get("elements") or [])
        if row.get("element_id")
    }
    if not positions:
        return dict(payload)
    artifacts = dict(payload.get("parser_artifacts") or {})
    artifacts["inspection_index"] = {"version": 1, "elements": positions}
    return {**payload, "parser_artifacts": artifacts}
