"""CI の標準設定で製品の実 API に接続するかを定義単位で分類する。"""

from __future__ import annotations

import re

# 各 frontend/playwright.config.ts の testDir。未モックの API も 404 で終端する。
_HERMETIC_DIRS = (
    "agent/frontend/e2e/",
    "nl2sql/frontend/tests/e2e/",
    "rag/frontend/e2e/",
)
# scripts/browser_integration/browser.mjs は各製品のこのファイルから check を呼ぶ。
_REAL_SUITES = {
    f"{product}/frontend/e2e/oracle.browser.mjs" for product in ("agent", "nl2sql", "rag")
}
_CHECK = re.compile(r"^[ \t]*export\s+(?:async\s+)?function\s+check\s*\(", re.MULTILINE)


def classify(path: str, text: str) -> str | None:
    """実行実績や個々の API 呼び出しは推測せず、ランナーの接続先で分ける。"""
    if path.endswith((".spec.ts", ".spec.tsx")):
        return "browser_mock" if path.startswith(_HERMETIC_DIRS) else "browser_unknown"
    if path.endswith(".browser.mjs") and _CHECK.search(text):
        return "browser_real" if path in _REAL_SUITES else "browser_unknown"
    return None
