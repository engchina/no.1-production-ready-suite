"""専用 VM の初回初期化。通常起動では既存コンテナと /mount を再利用する。"""

from __future__ import annotations

import fcntl
import io
import ipaddress
import json
import os
import subprocess
import sys
import tempfile
import zipfile
from collections.abc import Mapping
from pathlib import Path
from urllib.request import Request, urlopen

import oracledb

sys.path.insert(0, str(Path(__file__).resolve().parent))
from manage import database_action  # noqa: E402 - cloud-init が同じ場所に置く。

SETTINGS = Path("/etc/paf/settings.json")
DATABASE_READY = Path("/var/lib/paf/database-ready")
WALLET = Path("/etc/paf/wallet.zip")
SAVED_PUBLIC_IP = Path("/var/lib/paf/public_ip")
# ADMIN の認証の拒否を再試行で繰り返すと、共有 ADB の ADMIN がロックされ Suite も巻き込む。
ADMIN_REJECTED = Path("/var/lib/paf/admin-rejected")


def run(*command: str, data: bytes | None = None) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(command, input=data, stdout=subprocess.DEVNULL, check=True)


# 主 Compute（platform/deploy/suite-tls.sh の SUITE_TLS_PUBLIC_IP_URLS）と同じ照会先。
PUBLIC_IP_URLS = (
    "http://whatismyip.akamai.com/",
    "https://api.ipify.org",
    "https://ifconfig.me/ip",
)


def public_ip() -> ipaddress.IPv4Address | None:
    # IMDS は公開 IP を返さないため、主 Compute と同じく外部に問い合わせる（#6403）。
    # 照会が一時的に失敗したら、前回の値に戻す（証明書から公開 IP を外さない）。
    for url in PUBLIC_IP_URLS:
        try:
            with urlopen(url, timeout=10) as response:
                found = ipaddress.IPv4Address(response.read().decode().strip())
        except (OSError, ValueError):
            continue
        SAVED_PUBLIC_IP.write_text(str(found))
        return found
    try:
        return ipaddress.IPv4Address(SAVED_PUBLIC_IP.read_text().strip())
    except (OSError, ValueError):
        return None


def certificates(cfg: Mapping[str, object]) -> None:
    # paf-certificate.timer と paf.service が同時に証明書を作り直さないようにする。
    with open("/run/paf-certificates.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        renew_certificates(cfg)


def renew_certificates(cfg: Mapping[str, object]) -> None:
    request = Request(
        "http://169.254.169.254/opc/v2/vnics/",
        headers={"Authorization": "Bearer Oracle"},
    )
    with urlopen(request, timeout=10) as response:
        vnic = json.load(response)[0]
    ips = [ipaddress.ip_address(vnic["privateIp"])]
    if cfg.get("public_ip") and (found := public_ip()):
        ips.append(found)
    tls = Path("/etc/paf/tls")
    extensions = "subjectAltName=" + ",".join("IP:" + str(ip) for ip in ips)
    marker = tls / "addresses"
    certificate = Path("/etc/pki/tls/certs/paf.crt")
    key = Path("/etc/pki/tls/private/paf.key")
    valid = (
        certificate.exists()
        and subprocess.run(
            [
                "openssl",
                "x509",
                "-checkend",
                "2592000",
                "-noout",
                "-in",
                str(certificate),
            ],
            stdout=subprocess.DEVNULL,
            check=False,
        ).returncode
        == 0
    )
    if not marker.exists() or marker.read_text() != extensions or not valid:
        (tls / "server.ext").write_text(extensions + "\nextendedKeyUsage=serverAuth\n")
        run(
            "openssl",
            "x509",
            "-req",
            "-CA",
            str(tls / "ca.crt"),
            "-CAkey",
            str(tls / "ca.key"),
            "-CAcreateserial",
            "-days",
            "365",
            "-in",
            str(tls / "server.csr"),
            "-extfile",
            str(tls / "server.ext"),
            "-out",
            str(certificate.with_suffix(".new")),
        )
        certificate.with_suffix(".new").replace(certificate)
        marker.write_text(extensions)
        run("restorecon", str(certificate), str(key))
        run("systemctl", "reload-or-restart", "nginx")
    run("systemctl", "enable", "--now", "nginx")


def prepare() -> None:
    os.umask(0o077)
    cfg = json.loads(SETTINGS.read_text())
    certificates(cfg)
    if (
        sys.argv[1:] == ["--certificates"]
        or subprocess.run(["podman", "container", "exists", "paf"], check=False).returncode == 0
    ):
        return
    # Wallet は Terraform が作り cloud-init で置く（主 Compute と同じ）。
    wallet = WALLET.read_bytes()
    wallet_password = cfg["wallet"]
    db_password = cfg["password"].encode()
    with tempfile.TemporaryDirectory(dir="/run") as work:
        with zipfile.ZipFile(io.BytesIO(wallet)) as archive:
            for name in ("tnsnames.ora", "ewallet.pem"):
                Path(work, name).write_bytes(archive.read(name))
        connect = dict(
            dsn=cfg["alias"],
            wallet_location=work,
            wallet_password=wallet_password,
            config_dir=work,
        )
        if not DATABASE_READY.exists():
            # この VM で初めて：置換前の VM が作った専用ユーザーとデータを消してから作る（D-6371）。
            # 同じ VM の再試行はコンテナ作成前なので、消しても PAF のデータは無い。
            if ADMIN_REJECTED.exists():
                raise ValueError(
                    "共有 ADB が ADMIN の資格を拒否しました。stack で ADMIN パスワードを直して "
                    "Apply するか（VM を置き換えます）、正しいなら "
                    "/var/lib/paf/admin-rejected を消してください。"
                )
            try:
                admin = oracledb.connect(user="ADMIN", password=cfg["adb_admin"], **connect)
            except oracledb.DatabaseError as error:
                # ロック中（ORA-28000）の失敗は回数を増やさないため、
                # ロックが解けるまで再試行してよい。
                if "ORA-01017" in str(error):
                    ADMIN_REJECTED.touch()
                raise
            with admin as conn:
                database_action(conn, cfg, "check", None)
                database_action(conn, cfg, "delete", None, wait=True)
                database_action(conn, cfg, "create", cfg["password"])
            DATABASE_READY.touch()
            # ADB の ADMIN パスワードを VM
            # のファイルに残さない（インスタンスのメタデータには残る）。
            cfg.pop("adb_admin")
            SETTINGS.write_text(json.dumps(cfg))
        # 管理者の初期化が完了してから初めてコンテナを作る。
        for username in (cfg["username"], "AAI_RO_" + cfg["username"]):
            with oracledb.connect(user=username, password=db_password.decode(), **connect) as conn:
                conn.ping()
        registry = cfg["registry"]
        auth = str(Path(work, "registry.json"))
        pull = ["podman", "pull", cfg["image"]]
        # 公開リポジトリはログインせずに取得する（D-6379）。
        if registry["username"]:
            run(
                "podman",
                "login",
                "--authfile",
                auth,
                "--username",
                registry["username"],
                "--password-stdin",
                cfg["image"].split("/", 1)[0],
                data=registry["token"].encode(),
            )
            pull[2:2] = ["--authfile", auth]
        run(*pull)
    inputs = {
        "agent_factory_admin_password": cfg["admin"].encode(),
        "agent_factory_db_password": db_password,
        "db_wallet.zip": wallet,
        "agent_factory_db_wallet_password": wallet_password.encode(),
    }
    secret_flags = []
    for name, value in inputs.items():
        run("podman", "secret", "create", "--replace", name, "-", data=value)
        secret_flags.extend(["--secret", name])
    settings = {
        "MODE": "prod",
        "SILENT_INSTALL": "true",
        # Marketplace の stack と同じく、LLM の設定は画面で後から行う。
        "SILENT_INSTALL_REQUIRE_LLM": "false",
        "ADMIN_USERNAME": cfg["admin_username"],
        "DB_CONNECTION_TYPE": "Wallet",
        "DB_USERNAME": cfg["username"],
        "DB_IS_AIR_GAPPED": "no",
        "DB_USES_WALLET": "yes",
        "DB_WALLET_HAS_OCI_CERTIFICATES": "yes",
        "DB_SELECTED_TNS_ALIAS": cfg["alias"],
        "BIND_HOST": "0.0.0.0",
    }
    path = Path("/etc/paf/runtime.env")
    path.write_text("".join(f"AGENT_FACTORY_{key}={value}\n" for key, value in settings.items()))
    run(
        "podman",
        "create",
        "--name",
        "paf",
        "-p",
        "127.0.0.1:8080:8080",
        "-v",
        "paf_data:/mount:Z",
        "-v",
        str(path) + ":/etc/agent-factory/runtime.env:ro,Z",
        *secret_flags,
        cfg["image"],
    )


if __name__ == "__main__":
    try:
        prepare()
    except Exception as error:  # noqa: BLE001 - 秘密を含み得る例外の全文を外に出さない。
        # 自前の ValueError の文だけを出す（driver の全文に資格情報・DDL を展開しない）。
        detail = (
            str(error)
            if type(error) is ValueError and str(error).endswith("。")
            else type(error).__name__
        )
        print(f"PAF 初期化を再試行します（{detail}）。", file=sys.stderr)
        sys.exit(1)
