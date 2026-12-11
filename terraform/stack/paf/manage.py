"""共有 ADB 内のこの PAF 配備のユーザーを管理する。DBA の情報はホストに送らない。"""

import base64
import contextlib
import io
import json
import os
import re
import secrets
import socket
import sys
import tempfile
import time
import zipfile
from pathlib import Path
from unittest.mock import patch


def clients(region):
    import oci

    def setting(name):
        return os.getenv(f"TF_VAR_{name}") or os.getenv(f"OCI_{name.upper()}")

    auth = (setting("auth") or "").lower()
    if os.environ.get("OCI_RESOURCE_PRINCIPAL_VERSION"):
        signer = oci.auth.signers.get_resource_principals_signer()
        config = {"region": region}
    elif (
        setting("obo_token_path")
        or os.environ.get("OCI_DELEGATION_TOKEN_FILE")
        or setting("obo_token")
    ):
        filename = setting("obo_token_path") or os.environ.get(
            "OCI_DELEGATION_TOKEN_FILE"
        )
        token = Path(filename).read_text().strip() if filename else setting("obo_token")
        signer = oci.auth.signers.InstancePrincipalsDelegationTokenSigner(
            delegation_token=token
        )
        config = {"region": region}
    elif auth == "instanceprincipal":
        signer = oci.auth.signers.InstancePrincipalsSecurityTokenSigner()
        config = {"region": region}
    elif setting("user_ocid") and (
        setting("private_key") or setting("private_key_path")
    ):
        signer = oci.signer.Signer(
            tenancy=setting("tenancy_ocid"),
            user=setting("user_ocid"),
            fingerprint=setting("fingerprint"),
            private_key_file_location=setting("private_key_path"),
            private_key_content=setting("private_key"),
            pass_phrase=setting("private_key_password"),
        )
        config = {"region": region}
    else:
        config = oci.config.from_file(
            os.getenv("OCI_CONFIG_FILE", oci.config.DEFAULT_LOCATION),
            os.getenv("OCI_CLI_PROFILE", "DEFAULT"),
        )
        config["region"] = region
        signer = None
    options = {"signer": signer} if signer is not None else {}
    return (
        oci.database.DatabaseClient(config, **options),
        oci.secrets.SecretsClient(config, **options),
        oci.core.ComputeClient(config, **options),
    )


def read_secret(vault, ocid):
    bundle = vault.get_secret_bundle(ocid, stage="CURRENT").data
    return base64.b64decode(
        bundle.secret_bundle_content.content, validate=True
    ).decode()


def owned_names(username):
    if not re.fullmatch(r"PAF_[A-F0-9]{20}", username):
        raise ValueError("専用の DB ユーザー名を確認できません。")
    suffix = username[4:]
    return (username, "AAI_RO_" + username), "PF_" + suffix, "PO_" + suffix


def stop_owned_host(compute, cfg):
    import oci

    response = compute.get_instance(cfg["instance"])
    vm = response.data
    if (
        vm.compartment_id != cfg["compartment"]
        or vm.freeform_tags.get("paf-owner") != cfg["username"]
    ):
        raise ValueError("専用 VM の所有を照合できません。")
    if vm.lifecycle_state in ("TERMINATED", "STOPPED"):
        return
    if vm.lifecycle_state == "RUNNING":
        compute.instance_action(
            vm.id, "SOFTSTOP", if_match=response.headers.get("etag")
        )
    oci.wait_until(
        compute,
        compute.get_instance(vm.id),
        evaluate_response=lambda r: r.data.lifecycle_state in ("STOPPED", "TERMINATED"),
        max_wait_seconds=900,
    )


def database_action(db, cfg, action, db_password, stop_host=None):
    names, profile, registry = owned_names(cfg["username"])
    c = db.cursor()
    c.execute("SELECT SYS_CONTEXT('USERENV','SESSION_USER') FROM DUAL")
    if c.fetchone()[0] != "ADMIN":
        raise ValueError("共有 ADB の ADMIN 資格情報が必要です。")
    c.execute("SELECT value FROM v$parameter WHERE name='max_string_size'")
    if action != "delete" and c.fetchone()[0].upper() != "EXTENDED":
        raise ValueError("PAF は MAX_STRING_SIZE=EXTENDED の ADB を必要とします。")
    if action == "check":
        c.execute(
            "SELECT privilege FROM session_privs WHERE privilege IN ('CREATE USER','DROP USER','CREATE PROFILE','DROP PROFILE')"
        )
        if len(c.fetchall()) != 4:
            raise ValueError(
                "PAF 専用ユーザーとプロファイルを管理する権限が不足しています。"
            )
        return
    c.execute("SELECT COUNT(*) FROM user_tables WHERE table_name=:n", n=registry)
    registered = c.fetchone()[0] == 1
    c.execute(
        "SELECT username, user_id, profile FROM dba_users WHERE username IN (:a,:b)",
        a=names[0],
        b=names[1],
    )
    actual = {name: (uid, assigned) for name, uid, assigned in c}
    c.execute("SELECT COUNT(*) FROM dba_profiles WHERE profile=:p", p=profile)
    profile_exists = bool(c.fetchone()[0])
    if not registered:
        if actual or profile_exists:
            raise ValueError("所有を確認できない同名の DB オブジェクトがあります。")
        if action == "delete":
            return
        # CTAS で台帳と対象 ADB の記録を同じ DDL にする。
        if not re.fullmatch(r"ocid1\.autonomousdatabase\.[A-Za-z0-9.-]+", cfg["adb"]):
            raise ValueError("ADB の OCID が正しくありません。")
        c.execute(f"""CREATE TABLE {registry} AS SELECT '{cfg["adb"]}' adb_id,
                   CAST(column_value AS VARCHAR2(128)) username, CAST(NULL AS NUMBER) user_id
                   FROM TABLE(sys.odcivarchar2list('{names[0]}','{names[1]}'))""")
    c.execute(f"SELECT adb_id,username,user_id FROM {registry}")
    rows = list(c)
    if len(rows) != 2 or {name for adb, name, uid in rows if adb == cfg["adb"]} != set(
        names
    ):
        raise ValueError("所有台帳が対象 ADB と一致しません。")
    saved = {name: uid for adb, name, uid in rows}
    for name, (uid, assigned) in actual.items():
        # CREATE USER と USER_ID 登録の間で中断しても専用 profile は DDL と同時に設定される。
        if saved[name] not in (None, uid) or assigned != profile:
            raise ValueError("ユーザーの所有情報が変わっています。処理を中止しました。")
    if action == "delete":
        # CASCADE に伴う別スキーマの参照制約の削除を防ぐ。
        c.execute(
            """SELECT COUNT(*) FROM dba_constraints WHERE constraint_type='R'
                     AND r_owner IN (:a,:b) AND owner NOT IN (:a,:b)""",
            a=names[0],
            b=names[1],
        )
        if c.fetchone()[0]:
            raise ValueError("外部スキーマの参照制約があるため削除できません。")
        if stop_host:
            stop_host()
            for attempt in range(60):
                c.execute(
                    "SELECT COUNT(*) FROM gv$session WHERE username IN (:a,:b)",
                    a=names[0],
                    b=names[1],
                )
                if not c.fetchone()[0]:
                    break
                time.sleep(5)
            else:
                raise ValueError(
                    "専用ユーザーのセッション終了後に、再度 Apply してください。"
                )
        if stop_host:
            # 停止待ちの間にユーザーや参照制約が変わり得るため、最新の台帳から検査し直す。
            return database_action(db, cfg, "delete", None)
        for name in reversed(names):
            if name in actual:
                c.execute(f"DROP USER {name} CASCADE")
        if profile_exists:
            c.execute(f"DROP PROFILE {profile}")
        c.execute(f"DROP TABLE {registry} PURGE")
        return
    if not db_password or any(ch in db_password for ch in ('"', "\r", "\n", "\0")):
        raise ValueError("専用 DB パスワードに利用できない文字が含まれています。")
    if not profile_exists:
        c.execute(f"CREATE PROFILE {profile} LIMIT PASSWORD_REUSE_MAX DEFAULT")
    for name in names:
        if name not in actual:
            if saved[name] is not None:
                raise ValueError("記録済みユーザーがデータベースから削除されています。")
            c.execute(
                f'CREATE USER {name} IDENTIFIED BY "{db_password}" PROFILE {profile} ACCOUNT UNLOCK'
            )
            c.execute(
                f"UPDATE {registry} SET user_id=(SELECT user_id FROM dba_users WHERE username=:n) WHERE username=:n",
                n=name,
            )
            db.commit()
        elif saved[name] is None:
            c.execute(
                f"UPDATE {registry} SET user_id=:i WHERE username=:n",
                i=actual[name][0],
                n=name,
            )
            db.commit()
    user, companion = names
    c.execute(f"ALTER USER {user} DEFAULT TABLESPACE DATA QUOTA UNLIMITED ON DATA")
    c.execute(
        f"GRANT CREATE SESSION, CREATE TABLE, CREATE SEQUENCE, CREATE TRIGGER, CREATE TYPE, CREATE PROCEDURE, CREATE VIEW, CREATE SYNONYM, CREATE JOB, CTXAPP TO {user}"
    )
    for grant in (
        "READ, WRITE ON DIRECTORY DATA_PUMP_DIR",
        "SELECT ON SYS.V_$PARAMETER",
        "EXECUTE ON CTXSYS.CTX_DDL",
        "SELECT ON SYS.V_$SQL_PLAN",
        "EXECUTE ON SYS.DBMS_AQ",
        "EXECUTE ON SYS.DBMS_AQADM",
    ):
        c.execute(f"GRANT {grant} TO {user}")
    c.execute(f"GRANT CREATE SESSION TO {companion}")


def main(action):
    import oci
    import oracledb

    if action not in ("check", "create", "delete"):
        raise ValueError("管理操作が正しくありません。")
    cfg = json.loads(os.environ["PAF_MANAGEMENT"])
    adb, vault, compute = clients(cfg["region"])
    password = read_secret(vault, cfg["admin"])
    wallet_password = secrets.token_hex(12) + "Aa1!"
    details = oci.database.models.GenerateAutonomousDatabaseWalletDetails(
        password=wallet_password, generate_type="SINGLE"
    )
    wallet = adb.generate_autonomous_database_wallet(cfg["adb"], details).data.content
    with (
        tempfile.TemporaryDirectory() as directory,
        zipfile.ZipFile(io.BytesIO(wallet)) as z,
    ):
        for name in ("tnsnames.ora", "ewallet.pem"):
            Path(directory, name).write_bytes(z.read(name))
        params = oracledb.ConnectParams(
            config_dir=directory,
            wallet_location=directory,
            wallet_password=wallet_password,
        )
        params.parse_connect_string(cfg["alias"])
        target = params.host
        original_resolver = socket.getaddrinfo

        def resolve(host, *args, **kwargs):
            return original_resolver(
                cfg["private_ip"] if host == target else host, *args, **kwargs
            )

        # TLS の照合名を Wallet の元のホスト名に保ち、接続先の IP だけを ORM の転送先にする。
        proxy = (
            patch.object(socket, "getaddrinfo", resolve)
            if cfg["private_ip"]
            else contextlib.nullcontext()
        )
        with (
            proxy,
            oracledb.connect(user="ADMIN", password=password, params=params) as db,
        ):
            database_action(
                db,
                cfg,
                action,
                read_secret(vault, cfg["password"]) if action == "create" else None,
                lambda: stop_owned_host(compute, cfg),
            )


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except Exception as error:  # noqa: BLE001 - 秘密を含み得る例外の全文を外に出さない。
        # driver の全文に資格情報・DDL・接続先を展開しない。
        detail = (
            str(error)
            if type(error) is ValueError and str(error).endswith("。")
            else type(error).__name__
        )
        print(f"PAF の ADB 管理処理が失敗しました（{detail}）。", file=sys.stderr)
        sys.exit(1)
