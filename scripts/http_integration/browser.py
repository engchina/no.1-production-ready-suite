"""隔離済み Oracle Free と、実際の製品の HTTP サーバーを使う。"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from .servers import ROOT, running_servers


def main(product: str, database: Path, output: Path) -> None:
    settings = dict(line.split("=", 1) for line in database.read_text().splitlines() if line)
    if not __debug__:
        raise RuntimeError("検査では Python の最適化を無効にしてください")
    if (
        product not in {"agent", "rag", "nl2sql"}
        or not re.fullmatch(r"localhost:[0-9]+/FREEPDB1", settings["PLATFORM_ORACLE_DSN"])
        or not settings.get("PLATFORM_ORACLE_PASSWORD")
        or settings["PLATFORM_ORACLE_USER"] != "APP"
        or any(
            not key.startswith("PLATFORM_ORACLE_") and key != "BOUNDARY_READER_PASSWORD"
            for key in settings
        )
    ):
        raise ValueError("検査専用の Oracle Free 設定が必要です")
    output.mkdir(parents=True, exist_ok=True)
    with (
        TemporaryDirectory(dir=output) as directory,
        running_servers(Path(directory).resolve(), product, settings) as client,
    ):
        subprocess.run(
            ["node", str(ROOT / "scripts/browser_integration/browser.mjs")],
            cwd=ROOT / product / "frontend",
            env={
                **os.environ,
                "BACKEND_URL": client.url(product),
                "BROWSER_OUTPUT": str(output.resolve()),
            },
            check=True,
            timeout=480,
        )


if __name__ == "__main__":
    main(sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3]))
