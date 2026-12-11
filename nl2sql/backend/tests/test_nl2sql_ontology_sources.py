from __future__ import annotations

import io
import tempfile
from pathlib import Path
from typing import BinaryIO, cast

import pytest
from fastapi import UploadFile
from openpyxl import Workbook  # type: ignore[import-untyped]

from app.features.nl2sql.ontology_sources import (
    OntologySourceError,
    OntologySourceStorage,
    read_semantic_qa,
)
from app.settings import Settings


def _multi_sheet_qa_workbook_bytes() -> bytes:
    workbook = Workbook()
    first = workbook.active
    first.title = "Q&A-1"
    first.append(["QUESTION", "SQL"])
    first.append(["受注件数", "SELECT COUNT(*) FROM APP.ORDERS"])
    second = workbook.create_sheet("Q&A-2")
    second.append(["QUESTION", "SQL"])
    second.append(["顧客一覧", "SELECT * FROM APP.CUSTOMERS"])
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


@pytest.mark.parametrize("suffix", ["pdf", "docx", "md", "txt", "tsv"])
def test_non_qa_document_formats_are_rejected(suffix: str) -> None:
    with pytest.raises(OntologySourceError) as error:
        read_semantic_qa(f"fixture.{suffix}", b"fixture")
    assert error.value.code == "ONTOLOGY_SOURCE_FORMAT_UNSUPPORTED"


def test_cp932_csv_preserves_the_original_question_and_sql() -> None:
    pairs, warnings = read_semantic_qa(
        "fixture.csv", "質問,SQL\n件数,SELECT 1 FROM DUAL".encode("cp932")
    )
    assert not warnings
    assert [(p.question, p.sql, p.row) for p in pairs] == [("件数", "SELECT 1 FROM DUAL", 2)]


@pytest.mark.asyncio
async def test_streaming_upload_enforces_size_limit_and_removes_partial_file(
    tmp_path: Path,
) -> None:
    root = str(tmp_path)
    storage = OntologySourceStorage(
        Settings(
            local_storage_dir=root,
            max_upload_bytes=4,
            upload_storage_backend="local",
        )
    )
    with tempfile.SpooledTemporaryFile() as stream:
        stream.write(b"12345")
        stream.seek(0)
        upload = UploadFile(filename="large.csv", file=cast(BinaryIO, stream))
        with pytest.raises(OntologySourceError) as too_large:
            await storage.save_upload(profile_id="sales", upload=upload)
    assert too_large.value.code == "ONTOLOGY_SOURCE_TOO_LARGE"
    assert not list(Path(root).rglob("large.csv"))


@pytest.mark.asyncio
async def test_streaming_upload_keeps_untrusted_profile_id_inside_storage_root(
    tmp_path: Path,
) -> None:
    storage = OntologySourceStorage(
        Settings(
            local_storage_dir=str(tmp_path),
            max_upload_bytes=1024,
            upload_storage_backend="local",
        )
    )
    with tempfile.SpooledTemporaryFile() as stream:
        stream.write("受注".encode())
        stream.seek(0)
        upload = UploadFile(
            filename="business.csv",
            file=cast(BinaryIO, stream),
        )
        document = await storage.save_upload(profile_id="../outside", upload=upload)

    stored = Path(document.storage_uri).resolve()
    assert stored.is_relative_to(tmp_path.resolve())
    assert stored.read_text() == "受注"


@pytest.mark.asyncio
async def test_oci_upload_failure_removes_local_temporary_file(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """OCI への put_object が失敗しても、ローカルの一時ファイルを残さない。"""

    storage = OntologySourceStorage(
        Settings(
            local_storage_dir=str(tmp_path),
            max_upload_bytes=1024,
            upload_storage_backend="oci",
        )
    )

    def failing_put_object(*_args: object) -> str:
        raise RuntimeError("object storage unavailable")

    monkeypatch.setattr(storage, "_put_object", failing_put_object)
    with tempfile.SpooledTemporaryFile() as stream:
        stream.write("受注".encode())
        stream.seek(0)
        upload = UploadFile(filename="business.csv", file=cast(BinaryIO, stream))
        with pytest.raises(RuntimeError, match="object storage unavailable"):
            await storage.save_upload(profile_id="sales", upload=upload)

    assert [path for path in tmp_path.rglob("*") if path.is_file()] == []
