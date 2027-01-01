#!/usr/bin/env python3
"""製品の backend の API の権限の一覧を JSON で出す（#7652）。

画面の e2e の合成の API が、実際の backend と同じ API を 403 にするために使う
（`platform/packages/ui/e2e/backend-permissions.ts`）。一覧を写さないよう、
`<製品>/backend/app/security/permissions.py` をそのまま import し、`permission_for_route`
（許可する権限）と `expand_permissions`（暗黙に含む権限）の結果を出す。

backend の依存を入れていない環境（e2e の CI の job）でも動くよう、`permissions.py` が直接
import する module のうち、依存が足りずに読めないものは mock に差し替える。権限の一覧は文字列
だけなので、mock が混ざると JSON にできずに失敗する。一覧に無い API は拒否になる（backend と
同じ）ので、読み落としは e2e の失敗で分かる。

Python 3.12 以上（backend と同じ）で動かす。
実行: python3 platform/scripts/route_permissions.py rag（または nl2sql / agent）
"""

from __future__ import annotations

import ast
import importlib
import json
import sys
from pathlib import Path
from unittest.mock import MagicMock

ROOT = Path(__file__).resolve().parents[2]
SHARED_SOURCE = ROOT / "platform/packages/system_settings_backend/src"
MODULE = "app.security.permissions"
PRODUCTS = ("rag", "nl2sql", "agent")


def _replace_unavailable_imports(source: Path) -> None:
    for node in ast.parse(source.read_text(encoding="utf-8")).body:
        if not isinstance(node, ast.ImportFrom) or not node.module:
            continue
        try:
            importlib.import_module(node.module)
        except ModuleNotFoundError:
            sys.modules[node.module] = MagicMock()


def load(product: str) -> dict[str, object]:
    backend = ROOT / product / "backend"
    sys.path[:0] = [str(backend), str(SHARED_SOURCE)]
    _replace_unavailable_imports(backend / "app/security/permissions.py")
    permissions = importlib.import_module(MODULE)
    routes = []
    for method, path in sorted({*permissions.OPEN_API_OPERATIONS, *permissions.ROUTE_PERMISSIONS}):
        allowed = permissions.permission_for_route(method, path)
        routes.append(
            {
                "method": method,
                "path": path,
                "permissions": None if allowed is None else sorted(allowed),
            }
        )
    return {
        "routes": routes,
        "granted": {
            code: sorted(permissions.expand_permissions({code}))
            for code in sorted(permissions.PERMISSION_BY_CODE)
        },
    }


def main(argv: list[str]) -> int:
    if len(argv) != 1 or argv[0] not in PRODUCTS:
        print(f"使い方: route_permissions.py <{' | '.join(PRODUCTS)}>", file=sys.stderr)
        return 2
    json.dump(load(argv[0]), sys.stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
