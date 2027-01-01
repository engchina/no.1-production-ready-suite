"""共有モデル設定のプロセス間競合と、ファイルの置き換え失敗からの復旧。"""

from __future__ import annotations

import json
import multiprocessing
import threading
import time
from concurrent.futures import ProcessPoolExecutor
from copy import deepcopy
from multiprocessing.connection import Connection
from pathlib import Path
from typing import Any

import pytest
from dotenv import dotenv_values
from test_model import PAYLOAD, FakeSettings, make_client, make_store

from pr_system_settings.env_file import locked_env_file
from pr_system_settings.model import (
    ENTERPRISE_AI_API_KEY_ENV,
    ENTERPRISE_AI_QUATERNARY_API_KEY_ENV,
    ENTERPRISE_AI_SECONDARY_API_KEY_ENV,
    ENTERPRISE_AI_TERTIARY_API_KEY_ENV,
)

URL = "/api/settings/model"


@pytest.fixture(autouse=True)
def _isolate(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (
        ENTERPRISE_AI_API_KEY_ENV,
        ENTERPRISE_AI_SECONDARY_API_KEY_ENV,
        ENTERPRISE_AI_TERTIARY_API_KEY_ENV,
        ENTERPRISE_AI_QUATERNARY_API_KEY_ENV,
    ):
        monkeypatch.delenv(name, raising=False)


def _payload(label: str, revision: str) -> dict[str, Any]:
    payload: dict[str, Any] = deepcopy(PAYLOAD)
    payload["base_revision"] = revision
    payload["enterprise_ai"]["api_key"] = f"synthetic-{label}"
    payload["generative_ai"]["rerank_model"] = label
    return payload


def _save(directory: Path, label: str, pipe: Connection) -> tuple[int, str, bool]:
    settings = FakeSettings()
    store = make_store(directory)
    store.load(settings)
    with pipe, make_client(settings, store) as client:
        revision = client.get(URL).json()["data"]["revision"]
        pipe.send(revision)
        assert pipe.poll(30) and pipe.recv() == "save"
        response = client.patch(URL, json=_payload(label, revision))
        current = client.get(URL).json()["data"]["settings"]["generative_ai"]["rerank_model"]
        return (
            response.status_code,
            current,
            settings.oci_enterprise_ai_api_key == f"synthetic-{current}",
        )


def test_concurrent_saves_preserve_winning_revision(tmp_path: Path) -> None:
    """integration: component"""
    context = multiprocessing.get_context("spawn")
    a, worker_a = context.Pipe()
    b, worker_b = context.Pipe()
    with (
        a,
        b,
        worker_a,
        worker_b,
        ProcessPoolExecutor(max_workers=2, mp_context=context) as workers,
    ):
        first = workers.submit(_save, tmp_path, "first", worker_a)
        second = workers.submit(_save, tmp_path, "second", worker_b)
        # 双方が同じ版を読んでから競合させる。どちらが先に lock を得てもよい。
        assert a.poll(30) and b.poll(30)
        revision = a.recv()
        assert revision and revision == b.recv()
        a.send("save")
        b.send("save")
        results = [first.result(timeout=30), second.result(timeout=30)]
    assert sorted(code for code, _, _ in results) == [200, 409]
    winner = "first" if results[0][0] == 200 else "second"
    assert all(current == winner and consistent for _, current, consistent in results)
    assert dotenv_values(tmp_path / ".env")[ENTERPRISE_AI_API_KEY_ENV] == f"synthetic-{winner}"


def test_atomic_replace_failure_restores_secrets_and_allows_retry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """integration: component"""
    settings = FakeSettings()
    store = make_store(tmp_path)
    path = store.path(settings)
    path.write_text('{"other": {"enabled": true}}', encoding="utf-8")
    store.load(settings)
    replace = Path.replace

    def fail_json(source: Path, target: Path) -> Path:
        if target == path:
            raise OSError("合成の書込障害")
        return replace(source, target)

    with make_client(settings, store) as client:
        initial = client.patch(URL, json=PAYLOAD).json()["data"]
        before = path.read_bytes()
        old = dotenv_values(tmp_path / ".env")
        request = _payload("retry", initial["revision"])
        with monkeypatch.context() as patch:
            patch.setattr(Path, "replace", fail_json)
            assert client.patch(URL, json=request).status_code == 500
        assert path.read_bytes() == before
        assert not list(tmp_path.glob(f".{path.name}.tmp-*"))
        assert dotenv_values(tmp_path / ".env") == old
        assert client.get(URL).json()["data"]["revision"] == initial["revision"]
        assert settings.oci_enterprise_ai_api_key == old[ENTERPRISE_AI_API_KEY_ENV]
        assert client.patch(URL, json=request).status_code == 200
    restored = FakeSettings()
    make_store(tmp_path).load(restored)
    assert restored.oci_enterprise_ai_api_key == "synthetic-retry"
    assert restored.oci_genai_rerank_model == "retry"
    assert json.loads(path.read_bytes())["other"] == {"enabled": True}
    assert "synthetic-retry" not in path.read_text(encoding="utf-8")


def test_model_save_does_not_deadlock_with_a_shared_settings_save(tmp_path: Path) -> None:
    """共通の設定の保存は `.env` の lock の中でモデル設定を読む。モデル設定の保存も同じ順で取る。"""
    (tmp_path / "model-settings.json.lock").touch()
    env_locked = threading.Event()
    statuses: list[int] = []

    def save_shared() -> None:
        with locked_env_file(tmp_path / ".env"):
            env_locked.set()
            time.sleep(0.3)  # この間に、モデル設定の保存が lock を取りに来る。
            make_store(tmp_path).load(FakeSettings(), refresh_secret=True)

    def save_model() -> None:
        settings = FakeSettings()
        store = make_store(tmp_path)
        with make_client(settings, store) as client:
            revision = client.get(URL).json()["data"]["revision"]
            assert env_locked.wait(5)
            statuses.append(client.patch(URL, json=_payload("a", revision)).status_code)

    threads = [threading.Thread(target=run, daemon=True) for run in (save_model, save_shared)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)
    assert not any(thread.is_alive() for thread in threads)
    assert statuses == [200]
