"""PAF の専用ホストでの初期化と、既存コンテナの再起動を合成入力で確認する。"""

from __future__ import annotations

import importlib.util
import io
import json
import sys
import tempfile
import unittest
import zipfile
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import MagicMock, patch


class PafHostTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        modules = {"oci": MagicMock(), "oracledb": MagicMock()}
        spec = importlib.util.spec_from_file_location(
            "paf_host", Path(__file__).resolve().parents[2] / "stack/paf/host.py"
        )
        self.host = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, modules):
            spec.loader.exec_module(self.host)
        self.base = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.config = {
            "region": "region-a",
            "username": "PAF_TEST",
            "alias": "synthetic_tp",
            "registry": "registry",
            "admin": "admin",
            "password": "db",
            "image": "container-registry.oracle.com/database/applied-ai:test",
            "adb": "adb-a",
        }
        (self.base / "settings.json").write_text(json.dumps(self.config))

        def path(first, *rest):
            location = Path(first, *rest)
            return (
                self.base / location.name
                if str(location).startswith("/etc/paf/")
                else location
            )

        stack.enter_context(patch.object(self.host, "Path", side_effect=path))
        stack.enter_context(patch.object(self.host.os, "umask"))
        stack.enter_context(patch.object(self.host, "certificates"))
        stack.enter_context(patch.object(sys, "argv", ["host.py"]))
        self.probe = stack.enter_context(patch.object(self.host.subprocess, "run"))
        self.run = stack.enter_context(patch.object(self.host, "run"))
        local_directory = tempfile.TemporaryDirectory
        stack.enter_context(
            patch.object(
                self.host.tempfile,
                "TemporaryDirectory",
                side_effect=lambda **kw: local_directory(dir=self.base),
            )
        )
        self.vault = stack.enter_context(
            patch.object(
                self.host,
                "secret",
                side_effect=lambda v, key: {
                    "db": b"synthetic-db",
                    "admin": b"synthetic-admin",
                    "registry": b'{"username":"example","token":"synthetic-token"}',
                }[key],
            )
        )

    def test_restart_reuses_existing_container_without_reading_database_or_secrets(
        self,
    ):
        self.probe.return_value.returncode = 0
        self.host.prepare()
        self.vault.assert_not_called()
        self.host.oci.database.DatabaseClient.assert_not_called()
        self.run.assert_not_called()

    def test_new_container_uses_wallet_and_persistent_named_volume_on_loopback(self):
        self.probe.return_value.returncode = 1
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            archive.writestr("tnsnames.ora", "synthetic")
            archive.writestr("ewallet.pem", "synthetic")
            archive.writestr("keystore.jks", "synthetic")
        wallet = data.getvalue()
        self.host.oci.database.DatabaseClient.return_value.generate_autonomous_database_wallet.return_value.data.content = wallet
        self.host.prepare()
        checks = self.host.oracledb.connect.call_args_list
        self.assertEqual(
            [call.kwargs["user"] for call in checks], ["PAF_TEST", "AAI_RO_PAF_TEST"]
        )
        commands = self.run.call_args_list
        self.assertTrue(
            any(
                call.args[:4] == ("podman", "secret", "create", "--replace")
                and call.args[4] == "db_wallet.zip"
                and call.kwargs["data"] == wallet
                for call in commands
            )
        )
        create = commands[-1].args
        self.assertEqual(create[:2], ("podman", "create"))
        self.assertIn("127.0.0.1:8080:8080", create)
        self.assertIn("paf_data:/mount:Z", create)
        self.assertIn(
            "AGENT_FACTORY_DB_CONNECTION_TYPE=Wallet",
            (self.base / "runtime.env").read_text(),
        )
        for call in commands:
            for sensitive in ("synthetic-db", "synthetic-admin", "synthetic-token"):
                self.assertNotIn(sensitive, call.args)



if __name__ == "__main__":
    unittest.main()
