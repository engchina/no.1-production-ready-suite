"""解析の失敗が入力のファイル自体の不正(破損・偽装拡張子・暗号化)によるものかの判定。"""

from __future__ import annotations

from typing import Literal

# 利用者が直せる入力の不正の種類。解析の warning の code(``<backend>_adapter_<種類>``)になる。
InputErrorCode = Literal["invalid_input", "password_protected"]

# PDFium の ``FPDF_ERR_PASSWORD``(pypdfium2 の ``PdfiumError.err_code``)。
_PDFIUM_PASSWORD_ERROR = 4

# 「入力ファイル自体が不正(破損・偽装拡張子・暗号化)」を示す例外の型名。
# core は pypdfium2 / PIL 等の adapter 依存を import できない(adapter 未導入環境でも
# registry は import される)ため、型そのものではなく型名でマッチする。
_INVALID_INPUT_EXCEPTION_NAMES = frozenset(
    {
        "PdfiumError",  # pypdfium2: "Data format error" 等
        "PDFSyntaxError",  # pdfminer(unstructured)
        "PSEOF",
        "PSSyntaxError",
        "UnidentifiedImageError",  # PIL(画像系 OCR adapter)
        "BadZipFile",  # docx/pptx/xlsx(unstructured/docling)
        "FileDataError",  # dots.ocr の公式 parser が内部で PDF を開けないとき
        "EmptyFileError",
    }
)
_INVALID_INPUT_MESSAGE_MARKERS = (
    "data format error",
    "cannot open broken document",
    "not a pdf",
    "cannot identify image",
    "file has not been decrypted",
    "password",
)

_OLE_SIGNATURE = bytes.fromhex("d0cf11e0a1b11ae1")
# OLE の目録の項目の先頭: 名前(UTF-16LE。終端の NUL を含み 64 バイトまで 0 で埋める)と、その長さ。
_ENCRYPTED_PACKAGE_NAME = "EncryptedPackage\0".encode("utf-16-le")
_ENCRYPTED_PACKAGE_ENTRY = _ENCRYPTED_PACKAGE_NAME.ljust(64, b"\0") + len(
    _ENCRYPTED_PACKAGE_NAME
).to_bytes(2, "little")


def is_encrypted_office(data: bytes) -> bool:
    """パスワードなどで保護した .docx / .xlsx / .pptx か(#7725)。

    保護すると ZIP ではなく、中身を ``EncryptedPackage`` に入れた OLE の複合文書になる。
    例外の文の語では決めず、ファイルの構造だけで決める。
    """
    return data.startswith(_OLE_SIGNATURE) and _ENCRYPTED_PACKAGE_ENTRY in data


def input_error_code(exc: BaseException) -> InputErrorCode | None:
    """例外連鎖を辿り、入力のファイル自体の不正の種類を返す。入力の不正でなければ None。

    パスワードで保護された PDF は、PDFium のエラーの番号で破損と分ける(#7661。Office のファイルは
    ``is_encrypted_office``)。adapter の実行
    (``run_external_adapter``)・解析サービスが自分で解析する経路(``service_failure_warning``)・
    外部の解析 API に渡す PDF の描画が、この 1 か所の判定を使う(#3217)。
    """
    invalid = False
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        name = type(current).__name__
        if name == "PdfiumError" and getattr(current, "err_code", None) == _PDFIUM_PASSWORD_ERROR:
            return "password_protected"
        message = str(current).casefold()
        invalid = (
            invalid
            or name in _INVALID_INPUT_EXCEPTION_NAMES
            or any(marker in message for marker in _INVALID_INPUT_MESSAGE_MARKERS)
        )
        current = current.__cause__ or current.__context__
    return "invalid_input" if invalid else None
