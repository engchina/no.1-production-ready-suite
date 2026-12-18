"""取得途中の モデルを再利用せず、検証済みファイルだけを公開する。"""

from __future__ import annotations

import hashlib
import io
from http.client import IncompleteRead
from pathlib import Path
from unittest.mock import patch

import pytest
from rag_parser_core import model_integrity as integrity
from rag_parser_core.model_integrity import ModelArtifact

from rag_engine.resources import docling_models as models


def artifact(content: bytes = b"synthetic-valid-model") -> ModelArtifact:
    return ModelArtifact("model.onnx", "https://example.invalid/model.onnx", hashlib.sha256(content).hexdigest())


def test_valid_cache_is_offline_and_unchanged(tmp_path: Path) -> None:
    spec = artifact()
    path = tmp_path / spec.name
    path.write_bytes(b"synthetic-valid-model")
    before = path.stat().st_mtime_ns
    with patch.object(models, "_registered_models", return_value={spec.name: [spec]}), patch.object(integrity, "urlopen") as get:
        assert models.verify_rapidocr_cache(tmp_path) == []
    get.assert_not_called()
    assert path.stat().st_mtime_ns == before


def test_corrupt_cache_is_repaired_atomically(tmp_path: Path) -> None:
    spec = artifact()
    path = tmp_path / spec.name
    path.write_bytes(b"incomplete")

    def download(*args: object, **kwargs: object) -> io.BytesIO:
        assert path.read_bytes() == b"incomplete"
        return io.BytesIO(b"synthetic-valid-model")

    with (
        patch.object(models, "_registered_models", return_value={spec.name: [spec]}),
        patch.object(integrity, "urlopen", side_effect=download),
    ):
        assert models.verify_rapidocr_cache(tmp_path) == [spec.name]
    assert path.read_bytes() == b"synthetic-valid-model"
    assert list(tmp_path.glob("*.part")) == []


@pytest.mark.parametrize("failure", [OSError("interrupted"), IncompleteRead(b"partial", 100), b"<html>not a model</html>"])
def test_failed_download_keeps_original_and_cleans_temporary_files(tmp_path: Path, failure: bytes | Exception) -> None:
    spec = artifact()
    path = tmp_path / spec.name
    path.write_bytes(b"incomplete")

    def download(*args: object, **kwargs: object) -> io.BytesIO:
        if isinstance(failure, Exception):
            raise failure
        return io.BytesIO(failure)

    with (
        patch.object(models, "_registered_models", return_value={spec.name: [spec]}),
        patch.object(integrity, "urlopen", side_effect=download) as get,
        patch("time.sleep"),
        pytest.raises(RuntimeError, match="モデル"),
    ):
        models.verify_rapidocr_cache(tmp_path)
    assert get.call_count == 3
    assert path.read_bytes() == b"incomplete"
    assert list(tmp_path.glob("*.part")) == []


def test_check_only_never_downloads_or_overwrites(tmp_path: Path) -> None:
    spec = artifact()
    (tmp_path / spec.name).write_bytes(b"incomplete")
    with (
        patch.object(models, "_registered_models", return_value={spec.name: [spec]}),
        patch.object(integrity, "urlopen") as get,
        pytest.raises(RuntimeError, match="モデル"),
    ):
        models.verify_rapidocr_cache(tmp_path, repair=False)
    get.assert_not_called()


def test_unknown_custom_model_is_not_overwritten(tmp_path: Path) -> None:
    path = tmp_path / "custom.onnx"
    path.write_bytes(b"custom")
    with patch.object(models, "_registered_models", return_value={}), patch.object(integrity, "urlopen") as get:
        assert models.verify_rapidocr_cache(tmp_path) == []
    assert path.read_bytes() == b"custom"
    get.assert_not_called()


def test_absent_cache_does_not_import_optional_ocr_dependencies(tmp_path: Path) -> None:
    with patch.object(models, "_registered_models") as registry:
        assert models.verify_rapidocr_cache(tmp_path / "missing") == []
    registry.assert_not_called()


def test_ambiguous_registry_does_not_choose_first_url(tmp_path: Path) -> None:
    spec = artifact()
    (tmp_path / spec.name).write_bytes(b"incomplete")
    other = ModelArtifact(spec.name, "https://example.invalid/other.onnx", "0" * 64)
    with (
        patch.object(models, "_registered_models", return_value={spec.name: [spec, other]}),
        patch.object(integrity, "urlopen") as get,
        pytest.raises(RuntimeError, match="一意"),
    ):
        models.verify_rapidocr_cache(tmp_path)
    get.assert_not_called()


@pytest.mark.parametrize("suffix", [".onnx", ".pth", ".pdmodel"])
def test_other_registered_model_formats_are_also_repaired(tmp_path: Path, suffix: str) -> None:
    spec = ModelArtifact(f"model{suffix}", f"https://example.invalid/model{suffix}", artifact().digest)
    (tmp_path / spec.name).write_bytes(b"incomplete")
    with (
        patch.object(models, "_registered_models", return_value={spec.name: [spec]}),
        patch.object(integrity, "urlopen", return_value=io.BytesIO(b"synthetic-valid-model")),
    ):
        assert models.verify_rapidocr_cache(tmp_path) == [spec.name]


def hf_cache(root: Path, filename: str, content: bytes, *, git: bool = False) -> Path:
    repo = root / "synthetic--layout-model"
    file = repo / filename
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_bytes(content)
    digest = (
        hashlib.sha1(f"blob {len(content)}\0".encode() + content, usedforsecurity=False).hexdigest()
        if git
        else hashlib.sha256(content).hexdigest()
    )
    metadata = repo / ".cache/huggingface/download" / f"{filename}.metadata"
    metadata.parent.mkdir(parents=True, exist_ok=True)
    metadata.write_text(f"{'a' * 40}\n{digest}\n123.0\n")
    return file


def test_hf_weights_and_git_blob_config_are_verified_offline(tmp_path: Path) -> None:
    hf_cache(tmp_path, "model.safetensors", b"weights")
    hf_cache(tmp_path, "config.json", b'{"model_type":"synthetic"}', git=True)
    with patch.object(models, "_hf_url", return_value="https://example.invalid/model"), patch.object(integrity, "urlopen") as get:
        assert models.verify_docling_cache(tmp_path) == []
    get.assert_not_called()


@pytest.mark.parametrize("missing", [False, True])
def test_hf_corrupt_or_missing_file_is_retrieved_at_recorded_revision(tmp_path: Path, missing: bool) -> None:
    bad = hf_cache(tmp_path, "accurate/weights.safetensors", b"valid")
    good = hf_cache(tmp_path, "config.json", b"{}", git=True)
    before = good.stat().st_mtime_ns
    if missing:
        bad.unlink()
    else:
        bad.write_bytes(b"incomplete")
    with (
        patch.object(models, "_hf_url", return_value="https://example.invalid/pinned") as url,
        patch.object(integrity, "urlopen", return_value=io.BytesIO(b"valid")),
    ):
        assert models.verify_docling_cache(tmp_path) == ["accurate/weights.safetensors"]
    url.assert_any_call("synthetic/layout-model", "accurate/weights.safetensors", "a" * 40)
    assert bad.read_bytes() == b"valid"
    assert good.stat().st_mtime_ns == before


def test_hf_file_without_digest_is_not_claimed_as_verified(tmp_path: Path) -> None:
    repo = tmp_path / "synthetic--model"
    repo.mkdir()
    (repo / "weights.bin").write_bytes(b"unknown")
    with pytest.raises(RuntimeError, match="公式 hash"):
        models.verify_docling_cache(tmp_path)


def test_request_time_check_never_repairs_and_guides_redeploy(tmp_path: Path) -> None:
    """解析の要求の時は取得・修復せず、配備のやり直しを案内する(#4557)。"""
    bad = hf_cache(tmp_path, "model.safetensors", b"valid")
    bad.write_bytes(b"incomplete")
    with (
        patch.object(models, "_hf_url", return_value="https://example.invalid/pinned"),
        patch.object(integrity, "urlopen") as get,
        pytest.raises(integrity.ModelsNotDeployedError, match="配備し直して") as raised,
    ):
        models.check_docling_cache(tmp_path)
    get.assert_not_called()
    assert bad.read_bytes() == b"incomplete"
    assert raised.value.safe_for_user
    assert str(tmp_path) not in str(raised.value)


@pytest.mark.parametrize("create_dir", [False, True], ids=["absent", "empty"])
def test_request_time_check_fails_when_models_were_not_deployed(tmp_path: Path, create_dir: bool) -> None:
    root = tmp_path / "models"
    if create_dir:
        root.mkdir()
    with patch.object(integrity, "urlopen") as get, pytest.raises(integrity.ModelsNotDeployedError, match="配備し直して"):
        models.check_docling_cache(root)
    get.assert_not_called()


def test_request_time_check_reuses_result_until_files_change(tmp_path: Path) -> None:
    weights = hf_cache(tmp_path, "model.safetensors", b"valid")
    with (
        patch.object(models, "_hf_url", return_value="https://example.invalid/pinned"),
        patch.object(models, "verify_docling_cache", wraps=models.verify_docling_cache) as verify,
    ):
        models.check_docling_cache(tmp_path)
        models.check_docling_cache(tmp_path)
        assert verify.call_count == 1
        verify.assert_called_with(tmp_path, repair=False, include_ocr=True)
        weights.write_bytes(b"corrupt")
        with pytest.raises(integrity.ModelsNotDeployedError):
            models.check_docling_cache(tmp_path)
        assert verify.call_count == 2
