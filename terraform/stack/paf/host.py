"""専用 VM の初回初期化。通常起動では既存コンテナと /mount を再利用する。"""

import base64
import io
import ipaddress
import json
import os
import secrets
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from urllib.request import Request, urlopen

import oci
import oracledb


def run(*command, data=None):
    return subprocess.run(command, input=data, stdout=subprocess.DEVNULL, check=True)


def secret(vault, ocid):
    value = vault.get_secret_bundle(ocid, stage="CURRENT").data.secret_bundle_content
    return base64.b64decode(value.content, validate=True)


def certificates(client):
    request = Request(
        "http://169.254.169.254/opc/v2/vnics/",
        headers={"Authorization": "Bearer Oracle"},
    )
    with urlopen(request, timeout=10) as response:
        vnic = json.load(response)[0]
    info = client.get_vnic(vnic["vnicId"]).data
    ips = [
        ipaddress.ip_address(value)
        for value in (info.private_ip, info.public_ip)
        if value
    ]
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


def prepare():
    os.umask(0o077)
    cfg = json.loads(Path("/etc/paf/settings.json").read_text())
    signer = oci.auth.signers.InstancePrincipalsSecurityTokenSigner()
    options = {"region": cfg["region"]}
    certificates(oci.core.VirtualNetworkClient(options, signer=signer))
    if (
        sys.argv[1:] == ["--certificates"]
        or subprocess.run(
            ["podman", "container", "exists", "paf"], check=False
        ).returncode
        == 0
    ):
        return
    vault = oci.secrets.SecretsClient(options, signer=signer)
    db = oci.database.DatabaseClient(options, signer=signer)
    wallet_password = secrets.token_hex(12) + "Aa1!"
    details = oci.database.models.GenerateAutonomousDatabaseWalletDetails(
        password=wallet_password, generate_type="SINGLE"
    )
    wallet = db.generate_autonomous_database_wallet(cfg["adb"], details).data.content
    db_password = secret(vault, cfg["password"])
    with tempfile.TemporaryDirectory(dir="/run") as work:
        with zipfile.ZipFile(io.BytesIO(wallet)) as archive:
            for name in ("tnsnames.ora", "ewallet.pem"):
                Path(work, name).write_bytes(archive.read(name))
        # 管理者の初期化が完了してから初めてコンテナを作る。
        for username in (cfg["username"], "AAI_RO_" + cfg["username"]):
            with oracledb.connect(
                user=username,
                password=db_password.decode(),
                dsn=cfg["alias"],
                wallet_location=work,
                wallet_password=wallet_password,
                config_dir=work,
            ) as conn:
                conn.ping()
        registry = json.loads(secret(vault, cfg["registry"]))
        auth = str(Path(work, "registry.json"))
        run(
            "podman",
            "login",
            "--authfile",
            auth,
            "--username",
            registry["username"],
            "--password-stdin",
            "container-registry.oracle.com",
            data=registry["token"].encode(),
        )
        run("podman", "pull", "--authfile", auth, cfg["image"])
    inputs = {
        "agent_factory_admin_password": secret(vault, cfg["admin"]),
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
        "ADMIN_USERNAME": "admin@example.com",
        "DB_CONNECTION_TYPE": "Wallet",
        "DB_USERNAME": cfg["username"],
        "DB_IS_AIR_GAPPED": "no",
        "DB_USES_WALLET": "yes",
        "DB_WALLET_HAS_OCI_CERTIFICATES": "yes",
        "DB_SELECTED_TNS_ALIAS": cfg["alias"],
        "BIND_HOST": "0.0.0.0",
    }
    path = Path("/etc/paf/runtime.env")
    path.write_text(
        "".join(f"AGENT_FACTORY_{key}={value}\n" for key, value in settings.items())
    )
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
        print(f"PAF 初期化を再試行します（{type(error).__name__}）。", file=sys.stderr)
        sys.exit(1)
