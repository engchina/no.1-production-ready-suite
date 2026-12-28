"""3 製品の実際の JSON を共有画面の型に代入し、必須項目と null の契約を確認する。"""

from __future__ import annotations

import json
import os
import subprocess

from .boundary_support import Client, domain, httpx
from .servers import ROOT, TOOLS


def check_api_keys(servers: Client) -> None:
    endpoint = "/api/account/api-keys"
    platform = ROOT / "platform"
    types = platform / "packages/system-settings/src/api-keys/types"
    declarations = [
        "import type { ApiKeyCreateRequest, ApiKeyCreated, MyApiKeysList }"
        f" from {json.dumps(os.path.relpath(types, servers.dir))};"
    ]
    for product in TOOLS:
        with httpx.Client(base_url=servers.url(product), trust_env=False) as browser:
            browser.post(
                "/api/auth/login",
                json={"login_user_id": "test-reader", "password": os.environ["BOUNDARY_PASSWORD"]},
            ).raise_for_status()
            browser.headers["Cookie"] = "; ".join(f"{k}={v}" for k, v in browser.cookies.items())
            browser.headers["X-CSRF-Token"] = browser.cookies[domain.DEFAULT_CSRF_COOKIE_NAME]
            before = browser.get(endpoint).raise_for_status().json()["data"]["keys"]
            # 必須項目の省略、null、型違いでキーが発行されない。
            for payload in (
                {"products": [product]},
                {"name": None, "products": [product]},
                {"name": "合成検査", "products": product},
            ):
                assert browser.post(endpoint, json=payload).status_code in (400, 422)
            after = browser.get(endpoint).raise_for_status().json()["data"]["keys"]
            assert {k["id"] for k in before} == {k["id"] for k in after}
            for days in (None, 30):
                request = {"name": "合成検査", "products": [product], "expires_in_days": days}
                created = browser.post(endpoint, json=request).raise_for_status().json()["data"]
                listed = browser.get(endpoint).raise_for_status().json()["data"]
                # 秘密は発行応答だけに許し、型検査用ファイルには代替値を渡す。
                token = created.pop("token")
                if not isinstance(token, str) or not token or token in json.dumps(listed):
                    raise AssertionError("発行したキーの返却範囲が不正です")
                created["token"] = "synthetic"
                key = created["key"]
                assert (key["expires_at"] is None) == (days is None)
                assert key["last_used_at"] is None and key["products"] == [product]
                assert key in listed["keys"]
                browser.delete(f"{endpoint}/{key['id']}").raise_for_status()
                declarations.extend(
                    [
                        f"({json.dumps(request)}) satisfies ApiKeyCreateRequest;",
                        f"({json.dumps(created)}) satisfies ApiKeyCreated;",
                        f"({json.dumps(listed)}) satisfies MyApiKeysList;",
                    ]
                )
    target = servers.dir / "api-contract.ts"
    target.write_text("\n".join(declarations), encoding="utf-8")
    subprocess.run(
        [
            "node",
            str(platform / "node_modules/@typescript/native/bin/tsc"),
            "--strict",
            "--noEmit",
            "--target",
            "ES2022",
            str(target),
        ],
        cwd=servers.dir,
        check=True,
        timeout=60,
    )
