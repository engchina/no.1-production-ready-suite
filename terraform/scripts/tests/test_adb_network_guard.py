"""stack が作った ADB の公開 ↔ プライベートの切り替えを plan で止める（#6439）。"""

from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from typing import ClassVar

ROOT = Path(__file__).resolve().parents[3]


class AdbNetworkGuardPlanTests(unittest.TestCase):
    cwd: ClassVar[Path]
    directory: ClassVar[tempfile.TemporaryDirectory[str]]
    terraform: ClassVar[str]

    @classmethod
    def setUpClass(cls) -> None:
        scratch = ROOT / "tmp"
        scratch.mkdir(exist_ok=True)
        cls.directory = tempfile.TemporaryDirectory(prefix="adb-network-", dir=scratch)
        cls.addClassCleanup(cls.directory.cleanup)
        cls.cwd = Path(cls.directory.name)
        source = (ROOT / "terraform/stack/adb.tf").read_text()
        block = re.search(
            r'(?ms)^data "oci_database_autonomous_databases" "stack_adb_network" \{.*?^\}', source
        )
        if block is None:
            raise AssertionError("ADB のネットワークの食い違いを止める data source がない")
        lifecycle = re.search(r"(?ms)^  lifecycle \{.*?^  \}", block.group(0))
        if lifecycle is None:
            raise AssertionError("postcondition がない")
        # 実際の postcondition を組み込み resource に移し、OCI に接続せず plan する。
        checks = (
            lifecycle.group(0)
            .replace("self.autonomous_databases", "self.input")
            .replace("local.adb_private_endpoint_enabled", "var.private_endpoint")
        )
        (cls.cwd / "main.tf").write_text(
            'variable "adb_name" { default = "SYNTHADB" }\n'
            'variable "private_endpoint" { type = bool }\n'
            'variable "databases" {\n'
            " type = list(object({db_name=string, state=string, subnet_id=string}))\n}\n"
            'resource "terraform_data" "adb" {\n input = var.databases\n' + checks + "\n}\n"
        )
        cls.terraform = os.environ.get("TERRAFORM_BIN", "terraform")
        result = cls.cli("init", "-backend=false", "-input=false", "-no-color")
        if result.returncode:
            raise AssertionError(result.stdout)

    @classmethod
    def cli(cls, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [cls.terraform, *args],
            cwd=cls.cwd,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=30,
            check=False,
        )

    def plan(
        self, *, private_endpoint: bool, databases: list[dict[str, object]]
    ) -> subprocess.CompletedProcess[str]:
        (self.cwd / "inputs.tfvars.json").write_text(
            json.dumps({"private_endpoint": private_endpoint, "databases": databases})
        )
        return self.cli("plan", "-input=false", "-no-color", "-var-file=inputs.tfvars.json")

    @staticmethod
    def adb(
        subnet_id: str | None, *, name: str = "synthadb", state: str = "AVAILABLE"
    ) -> dict[str, object]:
        return {"db_name": name, "state": state, "subnet_id": subnet_id}

    def assert_blocked(self, result: subprocess.CompletedProcess[str]) -> None:
        self.assertNotEqual(result.returncode, 0, result.stdout)
        # Terraform は理由の文を折り返すため、空白を除いて比べる。
        self.assertIn("stackの更新ではできません", re.sub(r"\s+", "", result.stdout))

    def test_public_to_private_is_blocked(self) -> None:
        self.assert_blocked(self.plan(private_endpoint=True, databases=[self.adb(None)]))

    def test_private_to_public_is_blocked(self) -> None:
        self.assert_blocked(
            self.plan(private_endpoint=False, databases=[self.adb("synthetic-subnet")])
        )

    def test_matching_network_passes(self) -> None:
        for private_endpoint, subnet in ((True, "synthetic-subnet"), (False, None), (False, "")):
            with self.subTest(private_endpoint=private_endpoint, subnet=subnet):
                result = self.plan(private_endpoint=private_endpoint, databases=[self.adb(subnet)])
                self.assertEqual(result.returncode, 0, result.stdout)

    def test_new_adb_and_unrelated_databases_pass(self) -> None:
        # 作る前（一覧に無い）・別の名前・削除済みの ADB は止めない。
        for databases in (
            [],
            [self.adb(None, name="OTHERDB")],
            [self.adb(None, state="TERMINATED")],
        ):
            with self.subTest(databases=databases):
                result = self.plan(private_endpoint=True, databases=databases)
                self.assertEqual(result.returncode, 0, result.stdout)


if __name__ == "__main__":
    unittest.main()
