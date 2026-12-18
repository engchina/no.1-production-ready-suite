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
    def setUp(self) -> None:
        stack = ExitStack()
        self.addCleanup(stack.close)
        modules = {"oracledb": MagicMock()}
        spec = importlib.util.spec_from_file_location(
            "paf_host", Path(__file__).resolve().parents[2] / "stack/paf/host.py"
        )
        assert spec and spec.loader
        self.host = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, modules):
            spec.loader.exec_module(self.host)
        self.base = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.config = {
            "region": "region-a",
            "username": "PAF_TEST",
            "alias": "synthetic_tp",
            "registry": {"username": "example", "token": "synthetic-token"},
            "admin_username": "system_admin@example.com",
            "admin": "synthetic-admin",
            "password": "synthetic-db",
            "image": "container-registry.oracle.com/database/applied-ai:test",
            "adb": "adb-a",
            "suffix": "A" * 20,
            "adb_admin": "synthetic-adb-admin",
            "wallet": "synthetic-wallet-password",
            "public_ip": True,
        }
        (self.base / "settings.json").write_text(json.dumps(self.config))

        def path(first: str | Path, *rest: str | Path) -> Path:
            location = Path(first, *rest)
            return self.base / location.name if str(location).startswith("/etc/paf/") else location

        stack.enter_context(patch.object(self.host, "Path", side_effect=path))
        stack.enter_context(patch.object(self.host, "SETTINGS", self.base / "settings.json"))
        stack.enter_context(patch.object(self.host, "DATABASE_READY", self.base / "database-ready"))
        stack.enter_context(patch.object(self.host, "ADMIN_REJECTED", self.base / "admin-rejected"))
        stack.enter_context(patch.object(self.host, "WALLET", self.base / "wallet.zip"))
        stack.enter_context(patch.object(self.host, "SAVED_PUBLIC_IP", self.base / "public_ip"))
        self.database = stack.enter_context(patch.object(self.host, "database_action"))
        self.host.oracledb.DatabaseError = type("DatabaseError", (Exception,), {})
        stack.enter_context(patch.object(self.host.os, "umask"))
        stack.enter_context(patch.object(self.host, "certificates"))
        stack.enter_context(patch.object(sys, "argv", ["host.py"]))
        self.probe = stack.enter_context(patch.object(self.host.subprocess, "run"))
        self.run_command: MagicMock = stack.enter_context(patch.object(self.host, "run"))
        local_directory = tempfile.TemporaryDirectory
        stack.enter_context(
            patch.object(
                self.host.tempfile,
                "TemporaryDirectory",
                side_effect=lambda **kw: local_directory(dir=self.base),
            )
        )

    def test_restart_reuses_existing_container_without_reading_database(
        self,
    ) -> None:
        self.probe.return_value.returncode = 0
        self.host.prepare()
        self.run_command.assert_not_called()

    def test_new_container_uses_wallet_and_persistent_named_volume_on_loopback(self) -> None:
        self.probe.return_value.returncode = 1
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            archive.writestr("tnsnames.ora", "synthetic")
            archive.writestr("ewallet.pem", "synthetic")
            archive.writestr("keystore.jks", "synthetic")
        wallet = data.getvalue()
        (self.base / "wallet.zip").write_bytes(wallet)
        self.host.prepare()
        checks = self.host.oracledb.connect.call_args_list
        self.assertEqual(
            [call.kwargs["user"] for call in checks], ["ADMIN", "PAF_TEST", "AAI_RO_PAF_TEST"]
        )
        self.assertEqual(checks[0].kwargs["password"], "synthetic-adb-admin")
        # D-6371: この VM の初回だけ、置換前の専用ユーザーを消してから作り直す。
        self.assertEqual(
            [(call.args[2], call.args[3], call.kwargs) for call in self.database.call_args_list],
            [("check", None, {}), ("delete", None, {"wait": True}), ("create", "synthetic-db", {})],
        )
        self.assertTrue((self.base / "database-ready").exists())
        self.assertNotIn("adb_admin", json.loads((self.base / "settings.json").read_text()))
        commands = self.run_command.call_args_list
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
        runtime = (self.base / "runtime.env").read_text()
        self.assertIn("AGENT_FACTORY_DB_CONNECTION_TYPE=Wallet", runtime)
        self.assertIn("AGENT_FACTORY_ADMIN_USERNAME=system_admin@example.com", runtime)
        login = next(call.args for call in commands if call.args[:2] == ("podman", "login"))
        self.assertEqual(login[-1], "container-registry.oracle.com")
        for call in commands:
            for sensitive in (
                "synthetic-db",
                "synthetic-admin",
                "synthetic-token",
                "synthetic-adb-admin",
            ):
                self.assertNotIn(sensitive, call.args)

    def test_rejected_admin_is_not_retried(self) -> None:
        """ADMIN の認証の拒否は 1 回だけ試し、再試行で ADMIN をロックさせない。"""
        self.probe.return_value.returncode = 1
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            archive.writestr("tnsnames.ora", "synthetic")
            archive.writestr("ewallet.pem", "synthetic")
        (self.base / "wallet.zip").write_bytes(data.getvalue())
        self.host.oracledb.connect.side_effect = self.host.oracledb.DatabaseError(
            "ORA-01017: invalid credential"
        )
        with self.assertRaises(self.host.oracledb.DatabaseError):
            self.host.prepare()
        self.assertTrue((self.base / "admin-rejected").exists())
        with self.assertRaisesRegex(ValueError, "ADMIN"):
            self.host.prepare()
        self.assertEqual(self.host.oracledb.connect.call_count, 1)
        self.database.assert_not_called()

    def test_retry_after_database_setup_skips_admin(self) -> None:
        """同じ VM の再試行では ADMIN で接続せず、専用ユーザーを消さない。"""
        (self.base / "database-ready").touch()
        self.config.pop("adb_admin")
        (self.base / "settings.json").write_text(json.dumps(self.config))
        self.probe.return_value.returncode = 1
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            archive.writestr("tnsnames.ora", "synthetic")
            archive.writestr("ewallet.pem", "synthetic")
        (self.base / "wallet.zip").write_bytes(data.getvalue())
        self.host.prepare()
        users = [call.kwargs["user"] for call in self.host.oracledb.connect.call_args_list]
        self.assertNotIn("ADMIN", users)
        self.database.assert_not_called()

    def test_public_ip_is_looked_up_like_main_compute(self) -> None:
        """#6403: 公開 IP は主 Compute と同じ照会先から得る。壊れた応答は使わない。"""
        urls = ("http://whatismyip.akamai.com/", "https://api.ipify.org", "https://ifconfig.me/ip")
        for failures in ([], [OSError()], [OSError(), io.BytesIO(b"not-an-ip")]):
            with (
                self.subTest(failures=len(failures)),
                patch.object(
                    self.host, "urlopen", side_effect=[*failures, io.BytesIO(b"203.0.113.7\n")]
                ) as get,
            ):
                self.assertEqual(str(self.host.public_ip()), "203.0.113.7")
                self.assertEqual(
                    [call.args[0] for call in get.call_args_list], list(urls[: len(failures) + 1])
                )
        # 照会が失敗したら前回の値を使い、前回も無ければ None。
        with patch.object(self.host, "urlopen", side_effect=OSError):
            self.assertEqual(str(self.host.public_ip()), "203.0.113.7")
        (self.base / "public_ip").unlink()
        with patch.object(self.host, "urlopen", side_effect=OSError):
            self.assertIsNone(self.host.public_ip())

    def test_public_image_is_pulled_without_login(self) -> None:
        """D-6379: 公開リポジトリはユーザー名を空にするとログインしない。"""
        self.config.update(
            registry={"username": "", "token": ""},
            image="iad.ocir.io/example/paf:test",
        )
        (self.base / "settings.json").write_text(json.dumps(self.config))
        self.probe.return_value.returncode = 1
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            archive.writestr("tnsnames.ora", "synthetic")
            archive.writestr("ewallet.pem", "synthetic")
        (self.base / "wallet.zip").write_bytes(data.getvalue())
        self.host.prepare()
        podman = [call.args[:2] for call in self.run_command.call_args_list]
        self.assertNotIn(("podman", "login"), podman)
        self.assertIn(
            ("podman", "pull", "iad.ocir.io/example/paf:test"),
            [call.args for call in self.run_command.call_args_list],
        )


if __name__ == "__main__":
    unittest.main()
