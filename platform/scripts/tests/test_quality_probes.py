"""検査コマンドが実行できないときや、別の理由で失敗したときは合格にしない。"""

import sys
import unittest
from importlib import import_module
from pathlib import Path
from subprocess import CompletedProcess
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
probes = import_module("quality_probes")


class ProbeTests(unittest.TestCase):
    def test_requires_exit_status_and_diagnostic(self) -> None:
        command = ["lint"]
        for code, output in [(0, "F821"), (1, "設定エラー"), (2, "F821")]:
            with (
                self.subTest(code=code, output=output),
                patch(
                    "subprocess.run", return_value=CompletedProcess(command, code, stdout=output)
                ),
                self.assertRaises(RuntimeError),
            ):
                probes.check("違反例", probes.ROOT, command, "F821")

    def test_missing_executable(self) -> None:
        with (
            patch("subprocess.run", side_effect=FileNotFoundError),
            self.assertRaises(FileNotFoundError),
        ):
            probes.check("正例", probes.ROOT, ["lint"])

    def test_error_removes_only_probe_directory(self) -> None:
        (probes.ROOT / "tmp").mkdir(exist_ok=True)
        with probes.TemporaryDirectory(dir=probes.ROOT / "tmp") as folder:
            project = Path(folder)
            (project / "src").mkdir()
            existing = project / "src/example.ts"
            existing.write_text("export const original = 1;")
            with patch.object(probes, "check", side_effect=RuntimeError):
                for run in (probes.frontend, probes.backend):
                    with self.assertRaises(RuntimeError):
                        run(project, pre_commit=False)
            self.assertEqual(list(project.rglob("quality_probe_*")), [])
            self.assertEqual(existing.read_text(), "export const original = 1;")
