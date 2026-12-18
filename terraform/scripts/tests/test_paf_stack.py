"""PAF の任意配備、共有 ADB と配備ごとの削除範囲を OCI に接続せず検証する。"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from collections.abc import Callable
from pathlib import Path
from types import ModuleType
from typing import ClassVar
from unittest.mock import MagicMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from verify_stack_contract import (
    ORACLE_LINUX_IMAGES,
    _schema_groups,
    _schema_variable,
    _terraform_variable,
)

ROOT = Path(__file__).resolve().parents[3]
STACK = ROOT / "terraform" / "stack"


class PafFormTests(unittest.TestCase):
    def test_shape_defaults_visibility_and_group_order(self) -> None:
        variables = (STACK / "variables.tf").read_text()
        for name, expected in {
            "deploy_paf": "false",
            "paf_shape": '"VM.Standard.E5.Flex"',
            "paf_ocpus": "4",
            "paf_memory_in_gbs": "32",
            "paf_boot_volume_size_in_gbs": "200",
        }.items():
            with self.subTest(name=name):
                self.assertRegex(
                    _terraform_variable(variables, name),
                    rf"(?m)^\s*default\s*=\s*{re.escape(expected)}\s*$",
                )
        schema = (STACK / "schema.yaml").read_text()
        groups = list(_schema_groups(schema).values())
        switch = next(i for i, (_, names) in enumerate(groups) if "deploy_paf" in names)
        oac = next(i for i, (_, names) in enumerate(groups) if "deploy_oac" in names)
        self.assertLess(switch, oac)
        paf_inputs = set(re.findall(r'(?m)^variable "(paf_\w+)"', variables))
        shown = set()
        for visible, names in groups[switch:oac]:
            for name in names:
                if name == "deploy_paf":
                    continue
                if "deploy_paf" not in visible:
                    self.assertIn("deploy_paf", _schema_variable(schema, name))
                shown.add(name)
        self.assertEqual(shown, paf_inputs)
        self.assertIn(
            "visible: false",
            _schema_variable(schema, "adb_is_mtls_connection_required"),
        )

    def test_regional_images_and_independent_network_selector(self) -> None:
        schema = (STACK / "schema.yaml").read_text()
        images = _schema_variable(schema, "paf_image_id")
        self.assertEqual(
            set(re.findall(r'ocid1\.image\.[^"]+', images)),
            set(ORACLE_LINUX_IMAGES.values()),
        )
        subnet = _schema_variable(schema, "paf_subnet_id")
        self.assertIn("type: oci:core:subnet:id", subnet)
        self.assertIn("vcnId: ${paf_vcn_id}", subnet)
        self.assertIn(
            "type: oci:core:ssh:publickey",
            _schema_variable(schema, "paf_ssh_public_key"),
        )

    def test_image_users_and_passwords_inputs(self) -> None:
        """#6379・D-6379: イメージは一覧と手入力、利用者とパスワードはフォームで入力する。
        D-6371: RM private endpoint は使わない。
        """
        schema = (STACK / "schema.yaml").read_text()
        variables = (STACK / "variables.tf").read_text()
        ocr = "container-registry.oracle.com/database/applied-ai:26.10.1.0.0"
        image = _schema_variable(schema, "paf_container_image")
        self.assertIn(f'default: "{ocr}"', image)
        self.assertEqual(re.findall(r'(?m)^      - "(.+)"$', image), [ocr, "手入力"])
        self.assertIn(
            "https://container-registry.oracle.com/ords/ocr/ba/database/applied-ai", image
        )
        self.assertIn("手入力", _schema_variable(schema, "paf_container_image_custom"))
        for name, value in {
            "paf_container_image": f'"{ocr}"',
            "paf_admin_username": '"system_admin@example.com"',
            "paf_db_username": '"AGENT_FACTORY_APP_USER"',
            "paf_boot_volume_vpus": "10",
        }.items():
            with self.subTest(name=name):
                self.assertRegex(
                    _terraform_variable(variables, name),
                    rf"(?m)^\s*default\s*=\s*{re.escape(value)}\s*$",
                )
        for name in ("paf_registry_username", "paf_registry_token"):
            self.assertIn("required: false", _schema_variable(schema, name))
        self.assertIn(
            "default: availability_domain", _schema_variable(schema, "paf_availability_domain")
        )
        for name in ("paf_registry_token", "paf_admin_password", "paf_db_password"):
            with self.subTest(name=name):
                self.assertIn("type: password", _schema_variable(schema, name))
                self.assertIn("sensitive   = true", _terraform_variable(variables, name))
        self.assertNotIn("oci:kms:", schema)
        self.assertIn("deploy_paf", _schema_variable(schema, "existing_adb_admin_password"))
        self.assertNotIn("privateendpoint", schema)

    def test_no_iam_resources_like_main_compute(self) -> None:
        """#6403: 主 Compute と同じく、Wallet は Terraform が渡し、
        IAM の資源（dynamic group・policy）を作らない。
        """
        source = (STACK / "paf.tf").read_text()
        self.assertNotIn("oci_identity_", source)
        self.assertIn('resource "oci_database_autonomous_database_wallet" "paf"', source)
        self.assertNotIn("oci.home", (STACK / "provider.tf").read_text())
        host = (STACK / "paf/host.py").read_text()
        self.assertNotIn("import oci", host)

    def test_systemd_scripts_run_unconfined_under_selinux(self) -> None:
        """#6409: systemd が実行するスクリプトは bin_t にする（lib_t
        のままだと init_t で nginx の設定を書けない）。
        """
        cloud_init = (STACK / "paf/cloud-init.yaml").read_text()
        chcon = cloud_init.index(
            "[chcon, -t, bin_t, /usr/local/lib/paf/install.sh, /usr/local/lib/paf/host.py]"
        )
        self.assertLess(chcon, cloud_init.index("paf-install.service]"))

    def test_form_explains_irreversible_changes_and_network_paths(self) -> None:
        schema = (STACK / "schema.yaml").read_text()
        for name in ("deploy_paf", "paf_subnet_id", "paf_image_id"):
            with self.subTest(name=name):
                field = _schema_variable(schema, name)
                self.assertIn("PAF", field)
                self.assertRegex(field, "消去|削除|失われ")
                self.assertRegex(field, "適用|Apply|apply")
        groups = _schema_groups(schema)
        fields = [
            _schema_variable(schema, name)
            for _, names in groups.values()
            for name in names
            if name == "deploy_paf" or name.startswith("paf_")
        ]
        hints = "\n".join(fields)
        for term in ("443", "22", "Wallet"):
            self.assertIn(term, hints)


class PafPreflightTests(unittest.TestCase):
    """本体の precondition を Terraform 1.5 の組み込み resource で検査する。"""

    work: ClassVar[Path]
    executable: ClassVar[str]
    valid: ClassVar[dict[str, object]]

    @classmethod
    def setUpClass(cls) -> None:
        scratch = ROOT / "tmp"
        scratch.mkdir(exist_ok=True)
        tmp = tempfile.TemporaryDirectory(prefix="paf-preflight-", dir=scratch)
        cls.addClassCleanup(tmp.cleanup)
        cls.work = Path(tmp.name)
        cls.executable = os.environ.get("TERRAFORM_BIN", "terraform")
        source = (STACK / "paf.tf").read_text()
        resource = re.search(r'(?ms)^resource "terraform_data" "paf_preflight" \{(.*?)^\}', source)
        assert resource
        lifecycle = re.search(r"(?ms)^  lifecycle \{.*?^  \}", resource[1])
        assert lifecycle
        # OCI の応答はサブネットの所属 VCN だけを合成の値に差し替える。
        checks = (
            lifecycle[0]
            .replace("data.oci_core_subnet.paf[0].vcn_id", '"test-vcn"')
            .replace("local.effective_adb_admin_password", "var.adb_admin_password")
            .replace("local.paf_availability_domain", "var.paf_availability_domain")
        )
        count = re.search(r"(?m)^  count\s*=.*$", resource[1])
        assert count
        cls.valid = {
            "paf_vcn_id": "test-vcn",
            "paf_subnet_id": "test-subnet",
            "paf_ssh_public_key": "test-public-key",
            "paf_image_id": "test-image",
            "paf_container_image": "container-registry.oracle.com/database/applied-ai:26.10.1.0.0",
            "paf_registry_username": "synthetic-user",
            "paf_registry_token": "synthetic-token",
            "paf_registry_terms_accepted": True,
            "paf_admin_password": "-".join(("Synthetic", "admin1")),
            "paf_db_password": "".join(("Synthetic", "Db12345")),
        }
        variables = (STACK / "variables.tf").read_text()
        inputs = "\n".join(
            _terraform_variable(variables, key)
            for key in ["deploy_paf", "paf_container_image_custom", *cls.valid]
        )
        image = re.search(r"(?m)^  paf_container_image\s*=.*$", source)
        assert image
        inputs += "\nlocals {\n" + image[0] + "\n}\n"
        inputs += '\nvariable "adb_admin_password" {\n  type    = string\n  default = ""\n}\n'
        inputs += (
            '\nvariable "paf_availability_domain" {\n  type    = string\n  default = "test-ad"\n}\n'
        )
        (cls.work / "main.tf").write_text(
            inputs
            + '\nresource "terraform_data" "preflight" {\n'
            + count[0]
            + "\n"
            + checks
            + "\n}\n"
        )
        cls.run_cli("init", "-backend=false").check_returncode()

    @classmethod
    def run_cli(cls, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [cls.executable, *args, "-no-color", "-input=false"],
            cwd=cls.work,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=60,
        )

    def test_credentials_and_network_are_checked_only_when_enabling_paf(self) -> None:
        admin = {"adb_admin_password": "synthetic-admin"}
        cases = [({}, True), ({"deploy_paf": True, **self.valid, **admin}, True)]
        for key in self.valid:
            if key in ("paf_subnet_id", "paf_registry_terms_accepted"):
                continue
            cases.append(({"deploy_paf": True, **self.valid, **admin, key: ""}, False))
        cases.extend(
            [
                ({"deploy_paf": True, **self.valid}, False),
                ({"deploy_paf": True, **self.valid, **admin, "paf_vcn_id": "other-vcn"}, False),
                ({"deploy_paf": True, **self.valid, **admin, "paf_registry_username": "  "}, False),
                (
                    {
                        "deploy_paf": True,
                        **self.valid,
                        **admin,
                        "paf_registry_token": "",
                        "paf_registry_username": "",
                    },
                    False,
                ),
                # #6409: OCR のイメージは使用許諾の受諾の確認が要る。公開リポジトリでは要らない。
                (
                    {
                        "deploy_paf": True,
                        **self.valid,
                        **admin,
                        "paf_registry_terms_accepted": False,
                    },
                    False,
                ),
            ]
        )
        public = "iad.ocir.io/example/paf:26.10.1.0.0"
        manual = {"paf_container_image": "手入力"}
        no_login = {"paf_registry_username": "", "paf_registry_token": ""}
        cases.extend(
            [
                (
                    {
                        "deploy_paf": True,
                        **self.valid,
                        **admin,
                        "paf_container_image": public,
                        **no_login,
                    },
                    True,
                ),
                (
                    {
                        "deploy_paf": True,
                        **self.valid,
                        **admin,
                        "paf_container_image": public,
                        **no_login,
                        "paf_registry_terms_accepted": False,
                    },
                    True,
                ),
                (
                    {
                        "deploy_paf": True,
                        **self.valid,
                        **admin,
                        "paf_container_image": public,
                        "paf_registry_token": "",
                    },
                    False,
                ),
                (
                    {
                        "deploy_paf": True,
                        **self.valid,
                        **admin,
                        **manual,
                        "paf_container_image_custom": (
                            "container-registry.oracle.com/database/applied-ai:26.7.0.0.0"
                        ),
                        **no_login,
                    },
                    False,
                ),
                (
                    {
                        "deploy_paf": True,
                        **self.valid,
                        **admin,
                        **manual,
                        "paf_container_image_custom": public,
                        **no_login,
                    },
                    True,
                ),
                ({"deploy_paf": True, **self.valid, **admin, **manual}, False),
                (
                    {
                        "deploy_paf": True,
                        **self.valid,
                        **admin,
                        **manual,
                        "paf_container_image_custom": "iad.ocir.io/example/paf:latest",
                    },
                    False,
                ),
                (
                    {
                        "deploy_paf": True,
                        **self.valid,
                        **admin,
                        **manual,
                        "paf_container_image_custom": "iad.ocir.io/example/paf",
                    },
                    False,
                ),
            ]
        )
        for values, accepted in cases:
            with self.subTest(values=values):
                (self.work / "terraform.tfvars.json").write_text(json.dumps(values))
                plan = self.run_cli("plan", "-refresh=false")
                if accepted:
                    self.assertEqual(plan.returncode, 0, plan.stdout)
                else:
                    self.assertNotEqual(plan.returncode, 0, plan.stdout)
                    self.assertIn("Resource precondition failed", plan.stdout)


class PafCleanupTests(unittest.TestCase):
    """合成の所有台帳と Oracle の現在の USER_ID を使い、実際に発行する DDL を検査する。"""

    manage: ClassVar[ModuleType]

    @classmethod
    def setUpClass(cls) -> None:
        spec = importlib.util.spec_from_file_location("paf_manage", STACK / "paf/manage.py")
        assert spec and spec.loader
        cls.manage = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.manage)

    def setUp(self) -> None:
        self.cfg = {
            "username": "AGENT_FACTORY_APP_USER",
            "suffix": "A" * 20,
            "adb": "ocid1.autonomousdatabase.oc1..synthetic",
        }
        self.names, self.profile, self.registry = self.manage.owned_names(self.cfg)
        self.db = Mock()
        self.cursor = MagicMock()
        self.db.cursor.return_value = self.cursor
        self.rows = {name: (i, self.profile) for i, name in enumerate(self.names, 100)}
        self.ledger = [(self.cfg["adb"], name, uid) for name, (uid, _) in self.rows.items()]
        self.foreign_constraints = 0
        self.active_sessions = 0
        self.ddl: list[str] = []
        self.cursor.execute.side_effect = self.respond

    def respond(self, sql: str, **binds: str) -> None:
        if sql.startswith("SELECT SYS_CONTEXT"):
            self.cursor.fetchone.return_value = ("ADMIN",)
        elif sql.startswith("SELECT value"):
            self.cursor.fetchone.return_value = ("EXTENDED",)
        elif "FROM user_tables" in sql:
            self.assertEqual(binds["n"], self.registry)
            self.cursor.fetchone.return_value = (int(bool(self.ledger)),)
        elif "FROM dba_users" in sql:
            self.assertEqual(set(binds.values()), set(self.names))
            self.cursor.__iter__.return_value = [(name, *row) for name, row in self.rows.items()]
        elif "FROM dba_profiles" in sql:
            self.assertEqual(binds["p"], self.profile)
            self.cursor.fetchone.return_value = (int(bool(self.ledger)),)
        elif "FROM dba_constraints" in sql or "FROM gv$session" in sql:
            self.assertEqual(set(binds.values()), set(self.names))
            count = self.foreign_constraints if "dba_constraints" in sql else self.active_sessions
            self.cursor.fetchone.return_value = (count,)
        elif sql.startswith("SELECT") and self.registry in sql:
            self.cursor.__iter__.return_value = self.ledger
        elif sql.startswith("DROP"):
            self.ddl.append(sql)
        else:
            self.fail(f"予期しない SQL: {sql}")

    def test_preflight_rejects_accounts_without_required_authority(self) -> None:
        cfg = dict(self.cfg)
        for identity, size, rights, accepted in (
            ("ADMIN", "EXTENDED", 4, True),
            ("TEST_USER", "EXTENDED", 4, False),
            ("ADMIN", "STANDARD", 4, False),
            ("ADMIN", "EXTENDED", 3, False),
        ):
            with self.subTest(identity=identity, size=size, rights=rights):
                db = MagicMock()
                cursor = db.cursor.return_value
                cursor.fetchone.side_effect = [(identity,), (size,)]
                cursor.fetchall.return_value = [(f"privilege-{n}",) for n in range(rights)]
                if accepted:
                    self.manage.database_action(db, cfg, "check", None)
                else:
                    with self.assertRaises(ValueError):
                        self.manage.database_action(db, cfg, "check", None)
                for call in cursor.execute.call_args_list:
                    self.assertTrue(call.args[0].lstrip().upper().startswith("SELECT "))

    def test_destroy_drops_only_registered_principals_and_its_ledger(self) -> None:
        self.manage.database_action(self.db, self.cfg, "delete", None)
        self.assertCountEqual(
            self.ddl,
            [
                *(f"DROP USER {name} CASCADE" for name in self.names),
                f"DROP PROFILE {self.profile}",
                f"DROP TABLE {self.registry} PURGE",
            ],
        )

    def test_external_dependency_preserves_schemas(self) -> None:
        self.foreign_constraints = 1
        with self.assertRaises(ValueError):
            self.manage.database_action(self.db, self.cfg, "delete", None, wait=True)
        self.assertEqual(self.ddl, [])

    def wait_with(self, change: Callable[[], None] | None = None) -> None:
        # 置換前の VM のセッションが残る間に change が起き、その後セッションが切れる。
        self.active_sessions = 1

        def sleep(_: float) -> None:
            if change:
                change()
            self.active_sessions = 0

        with patch.object(self.manage.time, "sleep", side_effect=sleep):
            self.manage.database_action(self.db, self.cfg, "delete", None, wait=True)

    def test_live_sessions_block_drop(self) -> None:
        self.active_sessions = 1
        with patch.object(self.manage.time, "sleep"), self.assertRaises(ValueError):
            self.manage.database_action(self.db, self.cfg, "delete", None, wait=True)
        self.assertEqual(self.ddl, [])

    def test_drops_after_previous_sessions_end(self) -> None:
        self.wait_with()
        self.assertEqual(len(self.ddl), 4)

    def test_rechecks_recreated_user_after_wait(self) -> None:
        def recreate_user() -> None:
            name = self.names[1]
            original_id, profile = self.rows[name]
            self.rows[name] = (original_id + 1, profile)

        with self.assertRaises(ValueError):
            self.wait_with(recreate_user)
        self.assertEqual(self.ddl, [])

    def test_rechecks_new_external_reference_after_wait(self) -> None:
        def add_reference() -> None:
            self.foreign_constraints = 1

        with self.assertRaises(ValueError):
            self.wait_with(add_reference)
        self.assertEqual(self.ddl, [])

    def test_changed_identity_rejects_before_either_drop(self) -> None:
        for name in self.names:
            with self.subTest(name=name):
                original = self.rows[name]
                self.rows[name] = (original[0] + 42, self.profile)
                with self.assertRaises(ValueError):
                    self.manage.database_action(self.db, self.cfg, "delete", None)
                self.assertEqual(self.ddl, [])
                self.rows[name] = original

    def test_foreign_database_or_unregistered_principal_blocks_destroy(self) -> None:
        self.ledger[0] = ("ocid1.autonomousdatabase.oc1..other", *self.ledger[0][1:])
        with self.assertRaises(ValueError):
            self.manage.database_action(self.db, self.cfg, "delete", None)
        self.ledger.clear()
        with self.assertRaises(ValueError):
            self.manage.database_action(self.db, self.cfg, "delete", None)
        self.assertEqual(self.ddl, [])

    def test_retries_when_only_one_owned_principal_remains(self) -> None:
        del self.rows[self.names[1]]
        self.manage.database_action(self.db, self.cfg, "delete", None)
        self.assertCountEqual(
            self.ddl,
            [
                f"DROP USER {self.names[0]} CASCADE",
                f"DROP PROFILE {self.profile}",
                f"DROP TABLE {self.registry} PURGE",
            ],
        )

    def test_repeated_destroy_of_absent_deployment_is_harmless(self) -> None:
        self.rows.clear()
        self.ledger.clear()
        self.manage.database_action(self.db, self.cfg, "delete", None)
        self.assertEqual(self.ddl, [])


if __name__ == "__main__":
    unittest.main()
