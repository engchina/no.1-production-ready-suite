"""stack が作る ADB の whitelisted_ips を、アクセス・タイプごとに確かめる（#6488）。"""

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


def _local(source: str, name: str) -> str:
    # 次の空行までを、その local の定義として取り出す。
    match = re.search(rf"(?ms)^  {name} = .*?(?=^\s*$)", source)
    if match is None:
        raise AssertionError(f"adb.tf に local.{name} がない")
    return match.group(0)


class AdbWhitelistedIpsTests(unittest.TestCase):
    cwd: ClassVar[Path]
    directory: ClassVar[tempfile.TemporaryDirectory[str]]
    terraform: ClassVar[str]

    @classmethod
    def setUpClass(cls) -> None:
        scratch = ROOT / "tmp"
        scratch.mkdir(exist_ok=True)
        cls.directory = tempfile.TemporaryDirectory(prefix="adb-acl-", dir=scratch)
        cls.addClassCleanup(cls.directory.cleanup)
        cls.cwd = Path(cls.directory.name)
        source = (ROOT / "terraform/stack/adb.tf").read_text()
        if (
            "whitelisted_ips                                = local.adb_whitelisted_ips"
            not in source
        ):
            raise AssertionError(
                "ADB の whitelisted_ips が local.adb_whitelisted_ips を使っていない"
            )
        # 実際の 2 つの local を、アクセス・タイプを変数にした合成の設定へ移し、
        # OCI に接続せず評価する。
        (cls.cwd / "main.tf").write_text(
            'variable "secure_acl" { type = bool }\n'
            'variable "private_endpoint" { type = bool }\n'
            'variable "acl_cidrs" { type = list(string) }\n'
            'variable "adb_private_endpoint_public_access_cidr_blocks" { type = string }\n'
            "locals {\n"
            "  adb_secure_acl_enabled       = var.secure_acl\n"
            "  adb_private_endpoint_enabled = var.private_endpoint\n"
            "  adb_acl_vcn_entries          = []\n"
            "  adb_acl_cidr_entries         = var.acl_cidrs\n\n"
            + _local(source, "adb_private_endpoint_public_access_entries")
            + "\n"
            + _local(source, "adb_whitelisted_ips")
            + "\n}\n"
            'output "ips" { value = local.adb_whitelisted_ips }\n'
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

    def ips(
        self,
        *,
        secure_acl: bool = False,
        private_endpoint: bool = False,
        acl_cidrs: list[str] | None = None,
        public_access: str = "",
    ) -> list[str] | None:
        (self.cwd / "inputs.tfvars.json").write_text(
            json.dumps(
                {
                    "secure_acl": secure_acl,
                    "private_endpoint": private_endpoint,
                    "acl_cidrs": acl_cidrs or [],
                    "adb_private_endpoint_public_access_cidr_blocks": public_access,
                }
            )
        )
        # terraform 1.5（CI）の console は標準入力を渡すと止まるため、plan の出力の値を読む。
        result = self.cli(
            "plan", "-input=false", "-no-color", "-var-file=inputs.tfvars.json", "-out=plan.bin"
        )
        self.assertEqual(result.returncode, 0, result.stdout)
        shown = self.cli("show", "-json", "plan.bin")
        self.assertEqual(shown.returncode, 0, shown.stdout)
        value: object = json.loads(shown.stdout)["planned_values"]["outputs"]["ips"].get("value")
        if value is None:
            return None
        if not isinstance(value, list) or not all(isinstance(ip, str) for ip in value):
            self.fail("ips は文字列の配列か null を返してください")
        return value

    def test_private_endpoint_without_public_access_is_null(self) -> None:
        self.assertIsNone(self.ips(private_endpoint=True))
        self.assertIsNone(self.ips(private_endpoint=True, public_access=" , "))

    def test_private_endpoint_public_access_list(self) -> None:
        self.assertEqual(
            self.ips(private_endpoint=True, public_access="192.0.2.1, ,198.51.100.0/24"),
            ["192.0.2.1", "198.51.100.0/24"],
        )

    def test_secure_acl_is_unchanged(self) -> None:
        # 「許可されたIP…」は今までどおり ACL の値。公開アクセスの変数は使わない。
        self.assertEqual(
            self.ips(secure_acl=True, acl_cidrs=["203.0.113.5"], public_access="192.0.2.1"),
            ["203.0.113.5"],
        )

    def test_public_everywhere_ignores_private_endpoint_list(self) -> None:
        self.assertIsNone(self.ips(public_access="192.0.2.1"))


if __name__ == "__main__":
    unittest.main()
