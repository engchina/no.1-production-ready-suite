#!/usr/bin/env python3
"""製品の package-lock.json が書き写している、platform の package の依存が今の
package.json と合っているかを確かめる（#6231）。

製品の frontend は `platform/packages/*` を `file:` で入れる。npm
はその package の `package.json` の依存の範囲を、
製品の lock（`packages` の `../../platform/packages/<名前>` の項目）
に書き写す。platform の `package.json` だけを
変えると写しが古いまま残り、`npm ci` は通るのに、次の `npm install` で lock に差分が出る。

使い方: scripts/check-frontend-lock-sync.py [<repo の直下>]
ずれがあれば一覧を出して終了コード 1。直し方: その製品の frontend で
`npm install --package-lock-only --ignore-scripts`。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

# lock が package.json から書き写す項目。
FIELDS = (
    "version",
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "peerDependenciesMeta",
    "optionalDependencies",
)


def mismatches(root: Path) -> list[str]:
    """ずれている「lock の path: package の path の 項目」を返す。"""
    found: list[str] = []
    for lock_path in sorted(root.glob("*/frontend/package-lock.json")):
        packages = json.loads(lock_path.read_text(encoding="utf-8")).get("packages", {})
        for key, entry in sorted(packages.items()):
            # `file:` で入れる package の実体の項目だけを見る（root
            # の "" と node_modules の下は見ない）。
            if not key or "node_modules/" in key:
                continue
            manifest_path = (lock_path.parent / key / "package.json").resolve()
            if not manifest_path.is_file():
                found.append(f"{lock_path.relative_to(root)}: {key} の package.json が無い")
                continue
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            for field in FIELDS:
                if entry.get(field) != manifest.get(field):
                    found.append(f"{lock_path.relative_to(root)}: {key} の {field}")
    return found


def main(argv: list[str]) -> int:
    root = Path(argv[1]).resolve() if len(argv) > 1 else Path(__file__).resolve().parent.parent
    found = mismatches(root)
    if not found:
        print("check-frontend-lock-sync: ずれ 0 件")
        return 0
    print(
        "製品の package-lock.json の、platform の package "
        "の依存の写しが package.json と合っていません:",
        file=sys.stderr,
    )
    for line in found:
        print(f"  - {line}", file=sys.stderr)
    print(
        "直し方: 上の製品の frontend で `npm install --package-lock-only "
        "--ignore-scripts` を実行し、lock を同じ PR に入れる。",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
