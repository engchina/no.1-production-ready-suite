"""共有モデル設定を保存するプロセスがファイル置換の途中で終了した場合（#6983）。"""

from __future__ import annotations

import json
import multiprocessing
import os
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from dotenv import dotenv_values
from test_model import FakeSettings, make_client, make_store
from test_model_connections import two_connection_payload
from test_model_processes import URL, _payload
from test_model_processes import _isolate as _isolate

from pr_system_settings.model import ENTERPRISE_AI_API_KEY_ENV

_DOCUMENT = "model-settings.json"
_STAGE = ".model-settings.json.pending"


def _save(root: Path, label: str) -> str:
    store = make_store(root)
    settings = FakeSettings()
    store.load(settings)
    with make_client(settings, store) as client:
        current = client.get(URL).json()["data"]["revision"]
        response = client.patch(URL, json=_payload(label, current))
        assert response.status_code == 200
        return str(response.json()["data"]["revision"])


def _interrupt(root: Path, target_name: str, action: str) -> None:
    original = Path.replace

    def replace(path: Path, target: Path) -> Path:
        result = original(path, target)
        if target.name == target_name:
            os._exit(81)
        return result

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(Path, "replace", replace)
        store = make_store(root)
        settings = FakeSettings()
        store.load(settings)
        with make_client(settings, store) as client:
            request = _payload("second", client.get(URL).json()["data"]["revision"])
            if action == "clear":
                request["enterprise_ai"].update(api_key="", clear_api_key=True)
            if action == "multi":
                request["enterprise_ai"] = two_connection_payload()["enterprise_ai"]
            assert client.patch(URL, json=request).status_code == 200


def _crash(root: Path, target_name: str = ".env", action: str = "rotate") -> None:
    proc = multiprocessing.get_context("spawn").Process(
        target=_interrupt, args=(root, target_name, action)
    )
    proc.start()
    proc.join(30)
    if proc.is_alive():
        proc.kill()
        proc.join()
    assert proc.exitcode == 81


def _read(root: Path) -> tuple[str, str]:
    settings = FakeSettings()
    make_store(root).load(settings)
    return settings.oci_genai_rerank_model, settings.oci_enterprise_ai_api_key


def test_first_save_recovers_without_previous_json(tmp_path: Path) -> None:
    """integration: component"""
    _crash(tmp_path)
    assert not (tmp_path / _DOCUMENT).exists()
    assert _read(tmp_path) == ("second", "synthetic-second")
    assert not (tmp_path / _STAGE).exists()


def test_before_secret_swap_retains_old_pair(tmp_path: Path) -> None:
    """integration: component"""
    _save(tmp_path, "first")
    _crash(tmp_path, _STAGE)
    assert _read(tmp_path) == ("first", "synthetic-first")
    assert not (tmp_path / _STAGE).exists()


def test_completed_json_is_not_published_again(tmp_path: Path) -> None:
    """integration: component"""
    _save(tmp_path, "first")
    _crash(tmp_path, _DOCUMENT)
    before = (tmp_path / _DOCUMENT).stat()
    assert _read(tmp_path) == ("second", "synthetic-second")
    assert os.path.samestat(before, (tmp_path / _DOCUMENT).stat())
    assert not (tmp_path / _STAGE).exists()


def test_running_worker_notices_interruption_without_json_change(tmp_path: Path) -> None:
    """integration: component"""
    _save(tmp_path, "first")
    current = FakeSettings()
    store = make_store(tmp_path)
    store.load(current)
    before = (tmp_path / _DOCUMENT).read_bytes()
    _crash(tmp_path)
    assert before == (tmp_path / _DOCUMENT).read_bytes()
    with make_client(current, store) as client:
        result = client.get(URL)
        assert result.json()["data"]["settings"]["generative_ai"]["rerank_model"] == "second"
        assert "synthetic-second" not in result.text
    assert current.oci_enterprise_ai_api_key == "synthetic-second"


def test_stale_patch_cannot_overwrite_interrupted_save(tmp_path: Path) -> None:
    """integration: component"""
    previous = _save(tmp_path, "first")
    _crash(tmp_path)
    with make_client(FakeSettings(), make_store(tmp_path)) as client:
        assert client.patch(URL, json=_payload("third", previous)).status_code == 409
    assert _read(tmp_path) == ("second", "synthetic-second")
    _save(tmp_path, "third")
    assert _read(tmp_path) == ("third", "synthetic-third")


def test_recovered_clear_does_not_restore_removed_key(tmp_path: Path) -> None:
    """integration: component"""
    _save(tmp_path, "first")
    _crash(tmp_path, action="clear")
    assert _read(tmp_path) == ("second", "")
    assert ENTERPRISE_AI_API_KEY_ENV not in dotenv_values(tmp_path / ".env")


def test_recovered_connections_keep_distinct_keys(tmp_path: Path) -> None:
    """integration: component"""
    _save(tmp_path, "first")
    _crash(tmp_path, action="multi")
    settings = FakeSettings()
    make_store(tmp_path).load(settings)
    assert settings.oci_enterprise_ai_api_key == "sk-primary"
    assert settings.oci_enterprise_ai_secondary_api_key == "sk-secondary"
    assert settings.oci_enterprise_ai_secondary_endpoint == "https://secondary.invalid/openai/v1"
    assert settings.oci_genai_rerank_model == "second"


def test_recovery_preserves_unrelated_data_without_copying_secrets(tmp_path: Path) -> None:
    """integration: component"""
    (tmp_path / _DOCUMENT).write_text('{"other": {"mode":"local"}}', encoding="utf-8")
    (tmp_path / ".env").write_text("OTHER=synthetic-unrelated\n", encoding="utf-8")
    _save(tmp_path, "first")
    _crash(tmp_path)
    stage = tmp_path / _STAGE
    assert stage.stat().st_mode & 0o777 == 0o600
    assert "synthetic-" not in stage.read_text(encoding="utf-8")
    assert _read(tmp_path) == ("second", "synthetic-second")
    assert json.loads((tmp_path / _DOCUMENT).read_bytes())["other"] == {"mode": "local"}
    assert dotenv_values(tmp_path / ".env")["OTHER"] == "synthetic-unrelated"


def test_concurrent_restarts_converge(tmp_path: Path) -> None:
    """integration: component"""
    _save(tmp_path, "first")
    _crash(tmp_path)
    with ProcessPoolExecutor(
        max_workers=3, mp_context=multiprocessing.get_context("spawn")
    ) as pool:
        assert list(pool.map(_read, [tmp_path] * 3)) == [("second", "synthetic-second")] * 3
    assert not (tmp_path / _STAGE).exists()


def test_failed_recovery_can_resume_under_save_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """integration: component"""
    _save(tmp_path, "first")
    _crash(tmp_path)

    def fail(*args: Any) -> None:
        raise OSError("合成の書込障害")

    current = FakeSettings()
    store = make_store(tmp_path)
    with monkeypatch.context() as patch:
        patch.setattr(Path, "replace", fail)
        with pytest.raises(OSError):
            store.load(current)
        assert current.oci_enterprise_ai_api_key == ""
    with store.lock(current):
        store.reload_if_changed(current)
    assert current.oci_genai_rerank_model == "second"
    assert current.oci_enterprise_ai_api_key == "synthetic-second"


def test_corrupt_stage_never_applies_mixed_settings(tmp_path: Path) -> None:
    """integration: component"""
    _save(tmp_path, "first")
    _crash(tmp_path)
    (tmp_path / _STAGE).write_text('{"bad": "synthetic-invalid"', encoding="utf-8")
    settings = FakeSettings()
    with pytest.raises(OSError, match="復旧") as error:
        make_store(tmp_path).load(settings)
    assert "synthetic-invalid" not in str(error.value)
    assert settings.oci_enterprise_ai_api_key == ""
    assert (tmp_path / _STAGE).exists()


def test_recovery_never_overwrites_external_change(tmp_path: Path) -> None:
    """integration: component"""
    _save(tmp_path, "first")
    _crash(tmp_path)
    external = tmp_path / "replacement.json"
    external.write_text('{"other": "edited"}', encoding="utf-8")
    external.replace(tmp_path / _DOCUMENT)
    with pytest.raises(OSError, match="復旧"):
        _read(tmp_path)
    assert json.loads((tmp_path / _DOCUMENT).read_bytes()) == {"other": "edited"}


def test_existing_read_only_configuration_needs_no_write(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """integration: component"""
    _save(tmp_path, "first")
    original = Path.open

    def readonly(path: Path, mode: str = "r", **kwargs: Any) -> Any:
        assert mode in {"r", "rb"}
        return original(path, mode, **kwargs)

    monkeypatch.setattr(Path, "open", readonly)
    assert _read(tmp_path) == ("first", "synthetic-first")
