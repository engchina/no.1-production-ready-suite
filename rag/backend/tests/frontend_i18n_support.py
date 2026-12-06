"""frontend の文言の定義（i18n）を、backend のテストから文字列として読む（#6140）。

文言は ``frontend/src/lib/i18n.ts``（``ja`` の組み立て）と、名前空間ごとの module
（``frontend/src/lib/i18n/*.ts``）に分かれている。キー・文言があることを確かめるテストは、1 つの
ファイルを直接読まずにここを使う（module を増やしても、テストを直さずに済む）。

CI の ``rag_backend_frontend`` の filter（``.github/workflows/ci.yml``）には、``i18n.ts`` と
``i18n/**`` の両方を入れてある（``platform/scripts/ci_frontend_paths.py`` は、ディレクトリごと読む
ものを検出しない）。
"""

from __future__ import annotations

from pathlib import Path

_LIB = Path(__file__).resolve().parents[2] / "frontend" / "src" / "lib"
I18N_ENTRY = _LIB / "i18n.ts"
I18N_MODULES = _LIB / "i18n"


def frontend_i18n_files() -> list[Path]:
    """文言の定義のファイル（組み立てのファイル、module は名前の順）。"""
    modules = sorted(I18N_MODULES.glob("*.ts"))
    assert modules, f"{I18N_MODULES} に文言の module が無い(検査が壊れている)"
    return [I18N_ENTRY, *modules]


def frontend_i18n_text() -> str:
    """文言の定義のファイルをつないだ文字列。"""
    return "\n".join(path.read_text(encoding="utf-8") for path in frontend_i18n_files())
