"""各 Compute で旧メタデータエンドポイントを許可しない。"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from verify_stack_contract import _verify_imdsv2


class InstanceMetadataTests(unittest.TestCase):
    def test_each_instance_requires_active_option(self) -> None:
        option = "  instance_options {\n    are_legacy_imds_endpoints_disabled = true\n  }"
        first = 'resource "oci_core_instance" "first" {\n' + option + "\n}\n"
        _verify_imdsv2(first)
        for body in ("", option.replace("true", "false"), f"/*\n{option}\n*/"):
            with self.subTest(body=body), self.assertRaisesRegex(AssertionError, "second"):
                _verify_imdsv2(first + 'resource "oci_core_instance" "second" {\n' + body + "\n}")
