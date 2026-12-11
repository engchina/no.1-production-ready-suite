"""Ontology 構築資料の安全な保存と決定論的な多形式抽出。"""

from __future__ import annotations

import asyncio
import contextlib
import csv
import hashlib
import importlib
import io
import logging
import mimetypes
import re
import zipfile
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import UploadFile

from app.clients.oci_auth import load_oci_config_without_prompt
from app.settings import Settings, get_settings

from .ontology_models import (
    OntologySourceDocument,
    OntologySourceRole,
    QaPair,
)
from .tabular_files import (
    WORKBOOK_SUFFIXES,
    XLS_OLE_SIGNATURE,
    normalize_workbook_scalar,
    read_workbook_sheets,
)

SUPPORTED_ONTOLOGY_SOURCE_SUFFIXES = frozenset({".csv", *WORKBOOK_SUFFIXES})
_CHUNK_SIZE = 1024 * 1024
_QA_QUESTION_KEYS = {"QUESTION", "質問", "TEXT", "PROMPT"}
_QA_SQL_KEYS = {"SQL", "ANSWERSQL", "回答SQL", "正解SQL"}
_ALLOWED_MEDIA_TYPES: dict[str, frozenset[str]] = {
    ".csv": frozenset({"text/csv", "application/csv", "text/plain"}),
    ".xlsx": frozenset({"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}),
    ".xls": frozenset({"application/vnd.ms-excel"}),
    ".xlsm": frozenset({"application/vnd.ms-excel.sheet.macroenabled.12"}),
}


# OCI SDK の既定(8 回・最大 600 秒の再試行)では、Object Storage に届かないときに資料の保存・
# 読み取りが長く止まる。RAG の保存(#2093)と同じ値で接続・読み取りの時間と再試行を区切る。
OCI_CONNECT_TIMEOUT_SECONDS = 10.0
OCI_READ_TIMEOUT_SECONDS = 120.0
OCI_MAX_ATTEMPTS = 3
OCI_RETRY_TOTAL_ELAPSED_SECONDS = 30
OCI_RETRY_MAX_WAIT_SECONDS = 5
ONTOLOGY_SOURCE_OBJECT_PREFIX = "ontology-sources/"
_MAX_OBJECT_NAME_LENGTH = 1024
# OCI の namespace / bucket の名前(設定と、保存した `oci://` の参照の検証)。
_OBJECT_STORAGE_NAME_RE = re.compile(r"[A-Za-z0-9._-]+")
# OCI に届かない(DNS・接続・時間切れ)ときの例外の型の名前(OCI SDK・requests・urllib3)。
_OCI_UNREACHABLE_ERROR_NAMES = frozenset(
    {"RequestException", "ConnectTimeout", "ConnectionError", "Timeout", "ReadTimeout"}
)
# 操作ごとの (名詞, 失敗の述語)。利用者向けの文に使う。
_OBJECT_STORAGE_OPERATIONS: dict[str, tuple[str, str]] = {
    "put": ("保存", "保存できませんでした"),
    "get": ("読み取り", "読み取れませんでした"),
    "delete": ("削除", "削除できませんでした"),
}
logger = logging.getLogger(__name__)


class OntologySourceError(ValueError):
    def __init__(self, code: str, message_ja: str) -> None:
        super().__init__(message_ja)
        self.code = code
        self.message_ja = message_ja


def decode_source_text(content: bytes) -> str:
    """日本語資料で一般的な encoding を固定順で判定し、置換文字を混入させない。"""

    if content.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return content.decode("utf-16")
        except UnicodeDecodeError as exc:
            raise OntologySourceError(
                "ONTOLOGY_SOURCE_ENCODING_INVALID", "資料の文字コードを判定できません。"
            ) from exc
    for encoding in ("utf-8-sig", "cp932"):
        try:
            return content.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise OntologySourceError(
        "ONTOLOGY_SOURCE_ENCODING_INVALID", "資料の文字コードを判定できません。"
    )


def validate_source_signature(filename: str, content: bytes) -> None:
    suffix = Path(filename).suffix.lower()
    if suffix not in SUPPORTED_ONTOLOGY_SOURCE_SUFFIXES:
        raise OntologySourceError(
            "ONTOLOGY_SOURCE_FORMAT_UNSUPPORTED",
            "CSV、XLSX、XLS、XLSM のいずれかを指定してください。",
        )
    if not content:
        raise OntologySourceError("ONTOLOGY_SOURCE_EMPTY", "空の資料は登録できません。")
    if suffix == ".xls" and not content.startswith(XLS_OLE_SIGNATURE):
        raise OntologySourceError(
            "ONTOLOGY_SOURCE_MIME_MISMATCH",
            "拡張子と XLS ファイル内容が一致しません。ファイルを確認して再選択してください。",
        )
    if suffix in {".xlsx", ".xlsm"}:
        try:
            with zipfile.ZipFile(io.BytesIO(content)) as archive:
                names = frozenset(archive.namelist())
        except (OSError, zipfile.BadZipFile) as exc:
            raise OntologySourceError(
                "ONTOLOGY_SOURCE_ARCHIVE_INVALID", "Office ファイルが壊れています。"
            ) from exc
        if "xl/workbook.xml" not in names:
            raise OntologySourceError(
                "ONTOLOGY_SOURCE_MIME_MISMATCH", "拡張子と Office ファイル内容が一致しません。"
            )
    if suffix == ".csv" and (
        b"\x00" in content[:4096]
        or content.startswith((XLS_OLE_SIGNATURE, b"PK\x03\x04", b"%PDF-"))
    ):
        raise OntologySourceError(
            "ONTOLOGY_SOURCE_BINARY_TEXT",
            "テキスト資料の拡張子と内容が一致しません。正しい形式で再選択してください。",
        )


def validate_source_path(filename: str, path: Path) -> None:
    """API のメモリへ原本全体を戻さず、保存済みファイルの magic bytes を検査する。"""

    suffix = Path(filename).suffix.lower()
    if suffix not in SUPPORTED_ONTOLOGY_SOURCE_SUFFIXES:
        raise OntologySourceError(
            "ONTOLOGY_SOURCE_FORMAT_UNSUPPORTED",
            "CSV、XLSX、XLS、XLSM のいずれかを指定してください。",
        )
    if path.stat().st_size == 0:
        raise OntologySourceError("ONTOLOGY_SOURCE_EMPTY", "空の資料は登録できません。")
    with path.open("rb") as stream:
        prefix = stream.read(4096)
    if suffix == ".xls" and not prefix.startswith(XLS_OLE_SIGNATURE):
        raise OntologySourceError(
            "ONTOLOGY_SOURCE_MIME_MISMATCH",
            "拡張子と XLS ファイル内容が一致しません。ファイルを確認して再選択してください。",
        )
    if suffix in {".xlsx", ".xlsm"}:
        try:
            with zipfile.ZipFile(path) as archive:
                names = frozenset(archive.namelist())
        except (OSError, zipfile.BadZipFile) as exc:
            raise OntologySourceError(
                "ONTOLOGY_SOURCE_ARCHIVE_INVALID", "Office ファイルが壊れています。"
            ) from exc
        if "xl/workbook.xml" not in names:
            raise OntologySourceError(
                "ONTOLOGY_SOURCE_MIME_MISMATCH", "拡張子と Office ファイル内容が一致しません。"
            )
    if suffix == ".csv" and (
        b"\x00" in prefix or prefix.startswith((XLS_OLE_SIGNATURE, b"PK\x03\x04", b"%PDF-"))
    ):
        raise OntologySourceError(
            "ONTOLOGY_SOURCE_BINARY_TEXT",
            "テキスト資料の拡張子と内容が一致しません。正しい形式で再選択してください。",
        )


def validate_source_media_type(filename: str, media_type: str) -> None:
    normalized = media_type.partition(";")[0].strip().lower()
    if not normalized or normalized == "application/octet-stream":
        return
    suffix = Path(filename).suffix.lower()
    if normalized not in _ALLOWED_MEDIA_TYPES.get(suffix, frozenset()):
        raise OntologySourceError(
            "ONTOLOGY_SOURCE_MIME_MISMATCH",
            "資料の Content-Type と拡張子が一致しません。",
        )


def _unlink_missing_ok(path: Path) -> None:
    path.unlink(missing_ok=True)


def _rmdir_if_empty(path: Path) -> None:
    with contextlib.suppress(OSError):
        path.rmdir()


class OntologySourceStorage:
    """local / OCI Object Storage を同じ URI 契約で扱う。

    OCI に保存した資料の参照は `oci://<namespace>/<bucket>/<object>`。読み取り・削除は、今の
    設定ではなく参照の namespace・bucket を使う(設定を後で変えても前の資料を読める)。
    OCI の失敗は利用者向けの日本語の `OntologySourceError` にし、OCI の詳細はログだけに出す。
    """

    def __init__(
        self,
        settings: Settings | None = None,
        storage_client: Any | None = None,
    ) -> None:
        self.settings = settings or get_settings()
        self._storage_client = storage_client

    async def save_upload(
        self,
        *,
        profile_id: str,
        upload: UploadFile,
        source_role: OntologySourceRole = OntologySourceRole.QA,
    ) -> OntologySourceDocument:
        filename = Path(upload.filename or "source").name
        suffix = Path(filename).suffix.lower()
        if suffix not in SUPPORTED_ONTOLOGY_SOURCE_SUFFIXES:
            raise OntologySourceError(
                "ONTOLOGY_SOURCE_FORMAT_UNSUPPORTED",
                "CSV、XLSX、XLS、XLSM のいずれかを指定してください。",
            )
        source_id = f"ontology_source_{uuid4().hex}"
        profile_storage_key = hashlib.sha256(profile_id.encode("utf-8")).hexdigest()[:24]
        target_dir = Path(self.settings.local_storage_dir).expanduser() / "ontology-sources"
        target_dir = target_dir / profile_storage_key / source_id
        await asyncio.to_thread(target_dir.mkdir, parents=True, exist_ok=True)
        target = target_dir / filename
        digest = hashlib.sha256()
        total = 0
        try:
            stream = await asyncio.to_thread(target.open, "wb")
            try:
                while chunk := await upload.read(_CHUNK_SIZE):
                    total += len(chunk)
                    if total > self.settings.max_upload_bytes:
                        raise OntologySourceError(
                            "ONTOLOGY_SOURCE_TOO_LARGE",
                            "資料がアップロード上限を超えています。",
                        )
                    digest.update(chunk)
                    await asyncio.to_thread(stream.write, chunk)
            finally:
                await asyncio.to_thread(stream.close)
        except Exception:
            await asyncio.to_thread(_unlink_missing_ok, target)
            await asyncio.to_thread(_rmdir_if_empty, target.parent)
            raise
        media_type = (
            upload.content_type or mimetypes.guess_type(filename)[0] or "application/octet-stream"
        )
        try:
            validate_source_media_type(filename, media_type)
            await asyncio.to_thread(validate_source_path, filename, target)
        except Exception:
            await asyncio.to_thread(_unlink_missing_ok, target)
            await asyncio.to_thread(_rmdir_if_empty, target.parent)
            raise
        storage_uri = str(target)
        if self.settings.upload_storage_backend.strip().lower() == "oci":
            try:
                storage_uri = await asyncio.to_thread(
                    self._put_object,
                    profile_storage_key,
                    source_id,
                    filename,
                    target,
                    media_type,
                )
            finally:
                # OCI へ移した後(アップロード失敗時も)ローカルコピーは残さない
                # (最大 200MiB×5/build のディスクリーク防止)
                await asyncio.to_thread(_unlink_missing_ok, target)
                await asyncio.to_thread(_rmdir_if_empty, target.parent)
        return OntologySourceDocument(
            id=source_id,
            profile_id=profile_id,
            filename=filename,
            source_role=source_role,
            media_type=media_type,
            size_bytes=total,
            sha256=digest.hexdigest(),
            storage_uri=storage_uri,
        )

    def load(self, document: OntologySourceDocument) -> bytes:
        if document.storage_uri.startswith("oci://"):
            namespace, bucket, object_name = parse_ontology_source_object_uri(document.storage_uri)
            try:
                response = self._object_storage_client().get_object(namespace, bucket, object_name)
                return _response_body_to_bytes(response)
            except Exception as exc:
                _log_object_storage_failure("get", exc)
                if _is_oci_object_not_found(exc):
                    raise OntologySourceError(
                        "ONTOLOGY_SOURCE_OBJECT_NOT_FOUND",
                        "保存済みの資料が Object Storage に見つかりません。"
                        "資料をアップロードし直してください。",
                    ) from exc
                raise OntologySourceError(
                    "ONTOLOGY_SOURCE_STORAGE_READ_FAILED",
                    _object_storage_error_message("get", exc),
                ) from exc
        try:
            return Path(document.storage_uri).read_bytes()
        except FileNotFoundError as exc:
            raise OntologySourceError(
                "ONTOLOGY_SOURCE_OBJECT_NOT_FOUND",
                "保存済みの資料が見つかりません。資料をアップロードし直してください。",
            ) from exc
        except OSError as exc:
            logger.warning(
                "ontology_source_local_read_failed",
                exc_info=True,
                extra={"source_document_id": document.id},
            )
            raise OntologySourceError(
                "ONTOLOGY_SOURCE_STORAGE_READ_FAILED",
                "保存済みの資料を読み取れませんでした。資料をアップロードし直してください。",
            ) from exc

    def delete(self, document: OntologySourceDocument) -> None:
        """アップロード実体を削除する(Profile 削除時の cleanup 用)。失敗は握り潰さない。

        OCI の object が既に無いときは削除済みとして扱う。
        """

        if document.storage_uri.startswith("oci://"):
            namespace, bucket, object_name = parse_ontology_source_object_uri(document.storage_uri)
            try:
                self._object_storage_client().delete_object(namespace, bucket, object_name)
            except Exception as exc:
                if _is_oci_object_not_found(exc):
                    return
                _log_object_storage_failure("delete", exc)
                raise OntologySourceError(
                    "ONTOLOGY_SOURCE_STORAGE_DELETE_FAILED",
                    _object_storage_error_message("delete", exc),
                ) from exc
            return
        target = Path(document.storage_uri)
        target.unlink(missing_ok=True)
        with contextlib.suppress(OSError):
            target.parent.rmdir()

    def _put_object(
        self,
        profile_storage_key: str,
        source_id: str,
        filename: str,
        target: Path,
        media_type: str,
    ) -> str:
        namespace = self.settings.object_storage_namespace.strip()
        bucket = self.settings.object_storage_bucket.strip()
        if not (
            _OBJECT_STORAGE_NAME_RE.fullmatch(namespace)
            and _OBJECT_STORAGE_NAME_RE.fullmatch(bucket)
        ):
            raise OntologySourceError(
                "ONTOLOGY_SOURCE_STORAGE_NOT_CONFIGURED",
                "Object Storage の namespace / bucket が未設定か不正です。"
                "システム設定 > アップロード保存先 を確認してください。",
            )
        object_name = f"{ONTOLOGY_SOURCE_OBJECT_PREFIX}{profile_storage_key}/{source_id}/{filename}"
        try:
            with target.open("rb") as stream:
                self._object_storage_client().put_object(
                    namespace,
                    bucket,
                    object_name,
                    stream,
                    content_type=media_type,
                )
        except Exception as exc:
            _log_object_storage_failure("put", exc)
            raise OntologySourceError(
                "ONTOLOGY_SOURCE_STORAGE_FAILED",
                _object_storage_error_message("put", exc),
            ) from exc
        return ontology_source_object_uri(namespace, bucket, object_name)

    def _object_storage_client(self) -> Any:
        """OCI Object Storage client を作る(timeout と再試行の上限つき)。

        OCI 認証・保存先の設定は画面で変わるため、注入されていなければ呼ぶたびに作る。
        """

        if self._storage_client is not None:
            return self._storage_client
        oci_config = importlib.import_module("oci.config")
        object_storage = importlib.import_module("oci.object_storage")
        oci_retry = importlib.import_module("oci.retry")
        config = load_oci_config_without_prompt(
            oci_config,
            self.settings.oci_config_file,
            self.settings.resolved_oci_config_profile,
            region=self.settings.object_storage_region or self.settings.oci_region or None,
        )
        return object_storage.ObjectStorageClient(
            config,
            timeout=(OCI_CONNECT_TIMEOUT_SECONDS, OCI_READ_TIMEOUT_SECONDS),
            retry_strategy=oci_retry.RetryStrategyBuilder(
                max_attempts=OCI_MAX_ATTEMPTS,
                total_elapsed_time_seconds=OCI_RETRY_TOTAL_ELAPSED_SECONDS,
                retry_max_wait_between_calls_seconds=OCI_RETRY_MAX_WAIT_SECONDS,
            ).get_retry_strategy(),
        )


def ontology_source_object_uri(namespace: str, bucket: str, object_name: str) -> str:
    """OCI に保存した資料の参照(`oci://<namespace>/<bucket>/<object>`)を作る。"""

    return f"oci://{namespace}/{bucket}/{object_name}"


def parse_ontology_source_object_uri(uri: str) -> tuple[str, str, str]:
    """`oci://<namespace>/<bucket>/<object>` を (namespace, bucket, object) に分ける。

    object は `ontology-sources/` の下に限る。形が違う参照(namespace を含まない参照を含む)は
    OCI を呼ばずに `OntologySourceError` にする。
    """

    parts = uri.strip().removeprefix("oci://").split("/", 2)
    if len(parts) == 3:
        namespace, bucket, object_name = parts
        if (
            _OBJECT_STORAGE_NAME_RE.fullmatch(namespace)
            and _OBJECT_STORAGE_NAME_RE.fullmatch(bucket)
            and object_name.startswith(ONTOLOGY_SOURCE_OBJECT_PREFIX)
            and len(object_name) <= _MAX_OBJECT_NAME_LENGTH
            and all(segment not in ("", ".", "..") for segment in object_name.split("/"))
        ):
            return namespace, bucket, object_name
    raise OntologySourceError(
        "ONTOLOGY_SOURCE_REFERENCE_INVALID",
        "保存済みの資料の参照の形式が不正なため、資料を扱えません。"
        "資料をアップロードし直してください。",
    )


def _is_oci_object_not_found(exc: BaseException) -> bool:
    """OCI SDK の「object が無い」(404 ObjectNotFound)か。bucket が無い 404 は含めない。"""

    return getattr(exc, "status", None) == 404 and getattr(exc, "code", None) == "ObjectNotFound"


def _object_storage_error_message(operation: str, exc: BaseException) -> str:
    """OCI の失敗を、直す場所の分かる日本語の汎用の文にする(namespace・bucket の値は入れない)。"""

    noun, failed = _OBJECT_STORAGE_OPERATIONS[operation]
    status = getattr(exc, "status", None)
    if isinstance(status, int) and getattr(exc, "code", None) is not None:
        if status == 401:
            return (
                f"OCI の認証に失敗したため、Object Storage の資料を{failed}。"
                "システム設定 > OCI 認証 の設定を確認してください。"
            )
        if status in (403, 404):
            return (
                f"Object Storage の bucket が見つからないか、資料を{noun}する権限がありません。"
                "システム設定 > アップロード保存先 の bucket 名と、OCI の IAM ポリシーを"
                "確認してください。"
            )
    elif any(cls.__name__ in _OCI_UNREACHABLE_ERROR_NAMES for cls in type(exc).__mro__):
        return (
            f"Object Storage に接続できなかったため、資料を{failed}。ネットワークと、"
            "システム設定 > アップロード保存先 のリージョンを確認してから、"
            "もう一度実行してください。"
        )
    return (
        f"資料を Object Storage で{failed}。時間をおいてもう一度実行してください。"
        "続く場合は管理者に連絡してください。"
    )


def _log_object_storage_failure(operation: str, exc: BaseException) -> None:
    """OCI の失敗の詳細(HTTP status・サービスコード・request id・例外)はログだけに出す。"""

    logger.warning(
        "ontology_source_object_storage_failed",
        exc_info=exc,
        extra={
            "operation": operation,
            "http_status": getattr(exc, "status", None),
            "service_code": getattr(exc, "code", None),
            "request_id": getattr(exc, "request_id", None),
            "error_type": type(exc).__name__,
        },
    )


def _response_body_to_bytes(response: Any) -> bytes:
    """OCI SDK の get_object の応答から本文の bytes を取り出す。"""

    data = getattr(response, "data", None)
    if isinstance(data, bytes):
        return data
    content = getattr(data, "content", None)
    if isinstance(content, bytes):
        return content
    read = getattr(data, "read", None)
    if callable(read):
        body = read()
        if isinstance(body, bytes):
            return body
    raise ValueError("OCI Object Storage の応答に本文がありません。")


def _header_key(value: str) -> str:
    return value.strip().upper().replace("_", "")


def _qa_header_indexes(headers: list[str]) -> tuple[int, int] | None:
    normalized = [_header_key(value) for value in headers]
    question_index = next(
        (i for i, value in enumerate(normalized) if value in _QA_QUESTION_KEYS), None
    )
    sql_index = next((i for i, value in enumerate(normalized) if value in _QA_SQL_KEYS), None)
    if question_index is None or sql_index is None:
        return None
    return question_index, sql_index


def read_semantic_qa(filename: str, content: bytes) -> tuple[list[QaPair], list[str]]:
    """セル内の SQL リテラル・改行・元の質問を保ち、利用者に行の位置を返す。"""
    validate_source_signature(filename, content)
    suffix = Path(filename).suffix.lower()
    if suffix == ".csv":
        sheets = [("", list(csv.reader(io.StringIO(decode_source_text(content)))))]
    elif suffix in WORKBOOK_SUFFIXES:
        sheets = [
            (s.title, [[normalize_workbook_scalar(v) for v in row] for row in s.rows])
            for s in read_workbook_sheets(filename, content)
        ]
    else:
        raise ValueError("Q/A は CSV、XLSX、XLSM または XLS で指定してください。")
    pairs = []
    warnings = []
    for sheet, rows in sheets:
        prefix = " / ".join(v for v in (filename, sheet) if v)
        indexes = _qa_header_indexes(rows[0]) if rows else None
        if indexes is None:
            warnings.append(f"{prefix} / 1 行目: 質問と正解 SQL の見出しを確認してください。")
            continue
        for n, row in enumerate(rows[1:], 2):
            if not any(v.strip() for v in row):
                continue
            question, sql = (row[i] if i < len(row) else "" for i in indexes)
            if not question.strip() or not sql.strip():
                warnings.append(f"{prefix} / {n} 行目: 質問または正解 SQL が空のため除外しました。")
                continue
            pairs.append(
                QaPair(question=question, sql=sql, source_file=filename, sheet=sheet, row=n)
            )
    return pairs, warnings
