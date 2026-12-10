"""backend の文の和欧の空きの検査（#6323）と、platform の共通の API が返す文。

規則の正本は platform/docs/ux-contracts/messaging.md §4。判定は
`@production-ready/ui` の copy-rules と同じ。MCP のツールの説明（platform/contracts/mcp）は、
契約を書き直す製品の job が動くよう、各製品の `tests/test_copy_rules.py` が自分の契約で確かめる。
"""

from __future__ import annotations

from pathlib import Path

from pr_backend_core.copy_rules import (
    NO_SPACE_BETWEEN_SCRIPTS,
    call_string_literals,
    find_missing_script_spaces,
    mapping_entries,
)

PLATFORM = Path(__file__).resolve().parents[3]
# CI の `platform_backend` の filter（.github/workflows/ci.yml）が見る package だけを読む。
# 採点の部品（evaluation_scoring）は HTTP の応答を返さない。
BACKEND_PACKAGES = (
    "backend_core",
    "system_settings_backend",
    "enterprise_ai",
    "anthropic_messages",
)


def test_detects_missing_spaces_between_scripts() -> None:
    for text in ("登録済みQ&Aの一覧", "最大3件です", "SQL生成評価", "nullです"):
        assert NO_SPACE_BETWEEN_SCRIPTS.search(text), text
    for text in (
        "登録済み Q&A の一覧",
        "最大 3 件です",
        "1〜10 で",
        "API エラー (502)",
        "{count} 件",
    ):
        assert not NO_SPACE_BETWEEN_SCRIPTS.search(text), text


def test_quotations_and_placeholders_are_not_checked() -> None:
    # 「」の中は利用者の文書・画面の名前の写し。f-string の差し込みは `{}` にして隣の字と分ける。
    entries = mapping_entries(
        {"quote": "本文の参照の表記（例: 「第3章」「別紙1」）。", "bad": "表示件数（上位N件）"}
    )
    assert find_missing_script_spaces(entries) == ["bad = 表示件数（上位N件）"]


def test_call_string_literals_reads_keywords_and_http_error_messages(tmp_path: Path) -> None:
    source = tmp_path / "routes.py"
    source.write_text(
        "raise HTTPException(status_code=409, detail='このIDは使えません。')\n"
        "raise HTTPException(\n"
        "    status_code=404, detail=f'{name}が見つかりません。' if x else '見つかりません。'\n"
        ")\n"
        "raise HTTPException(403, '権限がありません。')\n"
        "raise errors.SecurityApiError(409, '最大3件まで', code='X')\n"
        "class Denied(SecurityApiError):\n"
        "    def __init__(self) -> None:\n"
        "        super().__init__(401, 'IDを確認してください。')\n"
        "Field(description='対象外のID')\n"
        "log(403, '対象外のID')\n",
        encoding="utf-8",
    )
    entries = call_string_literals([source])
    assert sorted(value for _, value in entries) == sorted(
        [
            "このIDは使えません。",
            "{}が見つかりません。",
            "見つかりません。",
            "権限がありません。",
            "最大3件まで",
            "IDを確認してください。",
        ]
    )
    assert find_missing_script_spaces(entries) == [
        f"{source}:1 = このIDは使えません。",
        f"{source}:6 = 最大3件まで",
        f"{source}:9 = IDを確認してください。",
    ]


def test_platform_http_error_details_put_spaces_between_scripts() -> None:
    """共通の API（認証・ユーザー管理・システム設定）が HTTP の例外で返す文。"""

    entries = call_string_literals(
        path
        for package in BACKEND_PACKAGES
        for path in (PLATFORM / "packages" / package / "src").rglob("*.py")
    )
    assert len(entries) > 20
    assert find_missing_script_spaces(entries) == []
