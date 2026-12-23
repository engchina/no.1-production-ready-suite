"""全文検索の語の上限で優先して残す語（質問に一致した用語・同義語）を、検索文から取り出す。"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Sequence
from typing import Any

MAX_PRIORITY_TERM_LENGTH = 120


def extract_priority_terms(text: str, terms: Sequence[str]) -> list[str]:
    """本文に含まれる語を長い順に返す。先に選んだ語に含まれる短い語は除く。"""
    normalized_text = _term_key(text)
    if not normalized_text:
        return []
    by_key: dict[str, str] = {}
    for raw in terms:
        term = _normalize(raw)
        if key := _term_key(term):
            by_key.setdefault(key, term)
    matches: list[str] = []
    matched_keys: list[str] = []
    for key in sorted(by_key, key=lambda value: (-len(value), value)):
        if any(key in matched for matched in matched_keys) or not _term_matches(normalized_text, key):
            continue
        matches.append(by_key[key])
        matched_keys.append(key)
    return matches


def _normalize(value: Any) -> str:
    normalized = unicodedata.normalize("NFKC", str(value or ""))
    normalized = re.sub(r"[\x00-\x1f\x7f]+", " ", normalized)
    return re.sub(r"\s+", " ", normalized).strip()[:MAX_PRIORITY_TERM_LENGTH].rstrip()


def _term_matches(normalized_text: str, normalized_term: str) -> bool:
    if re.fullmatch(r"[0-9a-z_]+", normalized_term):
        pattern = rf"(?<![0-9a-z_]){re.escape(normalized_term)}(?![0-9a-z_])"
        return re.search(pattern, normalized_text) is not None
    return normalized_term in normalized_text


def _term_key(value: Any) -> str:
    normalized = unicodedata.normalize("NFKC", str(value or "")).casefold()
    normalized = re.sub(r"[\x00-\x1f\x7f]+", " ", normalized)
    return re.sub(r"\s+", " ", normalized).strip()
