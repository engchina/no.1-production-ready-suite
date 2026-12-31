"""frontend の文言の定義（i18n）を、backend のテストから文字列として読む（#6140）。

文言は ``frontend/src/lib/i18n.ts``（``ja`` の組み立て）と、名前空間ごとの module
（``frontend/src/lib/i18n/*.ts``）に分かれている。「AI 活用」の RAG の画面の文言は、
Agent でも開くので platform の ``rag-screens/lib/i18n/*.ts`` にある（#7518）。
キー・文言があることを確かめるテストは、1 つの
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
SHARED_I18N_MODULES = (
    Path(__file__).resolve().parents[3]
    / "platform/packages/system-settings/src/rag-screens/lib/i18n"
)


def frontend_i18n_files() -> list[Path]:
    """文言の定義のファイル（組み立てのファイル、module は名前の順）。"""
    files = [I18N_ENTRY]
    for directory in (I18N_MODULES, SHARED_I18N_MODULES):
        modules = sorted(directory.glob("*.ts"))
        assert modules, f"{directory} に文言の module が無い(検査が壊れている)"
        files += modules
    return files


def shared_screens_i18n_text() -> str:
    """platform の共通の画面の文言だけをつないだ文字列。画面はこの中のキーだけを引く。"""
    modules = sorted(SHARED_I18N_MODULES.glob("*.ts"))
    return "\n".join(path.read_text(encoding="utf-8") for path in modules)


def frontend_i18n_text() -> str:
    """文言の定義のファイルをつないだ文字列。"""
    return "\n".join(path.read_text(encoding="utf-8") for path in frontend_i18n_files())
