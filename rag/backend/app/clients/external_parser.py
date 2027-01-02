"""外部で運用される GPU 文書解析エンジンの native API クライアント。"""

from __future__ import annotations

import base64
import io
import json
import logging
import math
from collections.abc import Callable, Iterable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from itertools import batched
from typing import Any, Literal, cast

import httpx
from pr_backend_core.internal_http import http_client_options
from rag_parser_core.extraction import ExtractionMetadataValue, ExtractionPage
from rag_parser_core.input_errors import input_error_code
from rag_parser_core.result import ParserRegistryResult

from app.clients.http_retry import RetryAttempts, request_with_retry, retry_config_from_settings
from app.config import Settings
from app.rag.pdf_backend import PdfSource, SourceOpenError, png_bytes
from app.schemas.document import SourceProfile

logger = logging.getLogger(__name__)

ExternalParserBackend = Literal["dots_ocr"]
ExternalParserProtocol = Literal["openai_chat_completions"]
ExternalParserStatusValue = Literal[
    "available", "unconfigured", "unreachable", "model_missing", "invalid_response"
]


@dataclass(frozen=True)
class ExternalParserEngineSpec:
    backend: ExternalParserBackend
    protocol: ExternalParserProtocol
    capabilities: tuple[str, ...]
    endpoint_field: str
    model_field: str
    api_key_field: str
    call: Callable[..., ExternalParserOutput]
    convert: Callable[..., ParserRegistryResult]


@dataclass(frozen=True)
class ExternalParserOutput:
    """解析エンジンの出力（共通の抽出の変換に渡す block の列と頁）。"""

    rendered: object
    pages: list[ExtractionPage]


ENGINE_SPECS: dict[ExternalParserBackend, ExternalParserEngineSpec]
EXTERNAL_PARSER_BACKENDS: tuple[ExternalParserBackend, ...]


@dataclass(frozen=True)
class ExternalParserConnection:
    backend: ExternalParserBackend
    protocol: ExternalParserProtocol
    endpoint: str
    model: str
    api_key: str

    @property
    def configured(self) -> bool:
        return bool(self.endpoint and self.model)


@dataclass(frozen=True)
class ExternalParserStatus:
    backend: ExternalParserBackend
    status: ExternalParserStatusValue
    version: str | None = None
    warning_code: str | None = None


class ExternalParserCallError(RuntimeError):
    safe_for_user = True

    def __init__(
        self,
        reason: str,
        *,
        status_code: int | None = None,
        warning_code: str | None = None,
        attempts: int = 1,
    ) -> None:
        self.reason = reason
        self.status_code = status_code
        self.warning_code = warning_code
        # 失敗した要求を実際に送った回数(設定の上限ではない。#5685)。
        self.attempts = attempts
        super().__init__(warning_code or reason)


@dataclass(frozen=True)
class _RenderedPage:
    number: int
    png: bytes
    width: int
    height: int
    mime_type: str = "image/png"


def external_parser_connection(
    settings: Settings, backend: ExternalParserBackend
) -> ExternalParserConnection:
    spec = ENGINE_SPECS[backend]
    model = str(getattr(settings, spec.model_field, "") or "").strip()
    return ExternalParserConnection(
        backend=backend,
        protocol=spec.protocol,
        endpoint=str(getattr(settings, spec.endpoint_field, "") or "").strip().rstrip("/"),
        model=model,
        api_key=str(getattr(settings, spec.api_key_field, "") or "").strip(),
    )


class ExternalParserClient:
    """設定済み外部 parser を呼び、共通抽出 schema へ変換する。"""

    def __init__(self, settings: Settings, *, dots_ocr_prompt: str | None = None) -> None:
        self._dots_ocr_prompt = dots_ocr_prompt
        self._settings = settings
        self._timeout = float(settings.rag_parser_service_timeout_seconds)
        self._retry = retry_config_from_settings(settings)

    def status(self, backend: ExternalParserBackend) -> ExternalParserStatus:
        connection = external_parser_connection(self._settings, backend)
        if not connection.configured:
            return ExternalParserStatus(
                backend,
                "unconfigured",
                warning_code="external_parser_unconfigured",
            )
        try:
            payload = self._request_json(
                "GET",
                f"{_openai_base(connection.endpoint)}/models",
                connection,
                timeout=self._settings.rag_service_status_probe_timeout_seconds,
            )
            if not isinstance(payload, dict) or not isinstance(payload.get("data"), list):
                raise ExternalParserCallError(
                    "invalid_response",
                    warning_code=f"{backend}_external_invalid_response",
                )
            model_ids = {
                str(item.get("id"))
                for item in payload["data"]
                if isinstance(item, dict) and item.get("id")
            }
            if connection.model not in model_ids:
                return ExternalParserStatus(
                    backend, "model_missing", warning_code="external_parser_model_missing"
                )
            return ExternalParserStatus(backend, "available", version=connection.model)
        except ExternalParserCallError as exc:
            status: ExternalParserStatusValue = (
                "invalid_response" if exc.reason == "invalid_response" else "unreachable"
            )
            return ExternalParserStatus(backend, status, warning_code=exc.warning_code)

    def parse(
        self,
        backend: ExternalParserBackend,
        source_bytes: bytes,
        source_profile: SourceProfile | None,
        content_type: str,
    ) -> ParserRegistryResult:
        connection = external_parser_connection(self._settings, backend)
        if not connection.configured:
            raise ExternalParserCallError("unconfigured", warning_code=f"{backend}_unconfigured")
        try:
            spec = ENGINE_SPECS[backend]
            output = spec.call(self, source_bytes, source_profile, content_type, connection)
            result = spec.convert(
                output.rendered,
                backend=backend,
                source_profile=source_profile,
                parser_version=f"external:{connection.model}",
                pages=output.pages,
                extra_artifacts={
                    "external_protocol": connection.protocol,
                    "external_model": connection.model,
                },
            )
            if result.extraction is None:
                raise ExternalParserCallError(
                    "adapter_empty_result", warning_code=f"{backend}_adapter_empty"
                )
            return result
        except ExternalParserCallError:
            raise
        except httpx.TimeoutException as exc:
            raise ExternalParserCallError(
                "timeout", warning_code=f"{backend}_external_timeout"
            ) from exc
        except httpx.HTTPStatusError as exc:
            raise ExternalParserCallError(
                "http_error",
                status_code=exc.response.status_code,
                warning_code=f"{backend}_external_http_error",
            ) from exc
        except (json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
            raise ExternalParserCallError(
                "invalid_response", warning_code=f"{backend}_external_invalid_response"
            ) from exc

    def _parse_dots(
        self,
        source_bytes: bytes,
        source_profile: SourceProfile | None,
        content_type: str,
        connection: ExternalParserConnection,
    ) -> ExternalParserOutput:
        rendered_pages = self._source_images(
            source_bytes, source_profile, content_type, self._settings.rag_parser_dots_ocr_dpi
        )
        workers = self._settings.rag_parser_dots_ocr_pdf_workers

        def parse_page(page: _RenderedPage) -> list[dict[str, object]]:
            text = self._openai_chat(
                connection,
                [(page.png, page.mime_type)],
                _DOTS_IMAGE_TOKENS + (self._dots_ocr_prompt or DOTS_OCR_PROMPT),
                max_tokens=32768,
                max_tokens_key="max_completion_tokens",
                temperature=0.1,
                extra={"top_p": 0.9},
                text_after_images=True,
            )
            return _dots_bboxes_to_page_px(_dots_elements(text, page.number), page)

        elements: list[dict[str, object]] = []
        pages: list[ExtractionPage] = []
        with ThreadPoolExecutor(max_workers=workers) as pool:
            for page_batch in batched(rendered_pages, workers):
                pages.extend(_extraction_pages(page_batch))
                elements.extend(
                    element
                    for page_elements in pool.map(parse_page, page_batch)
                    for element in page_elements
                )
        if not elements:
            raise ValueError("dots output is empty")
        return ExternalParserOutput(elements, pages)

    def _source_images(
        self,
        source_bytes: bytes,
        source_profile: SourceProfile | None,
        content_type: str,
        dpi: int,
    ) -> Iterator[_RenderedPage]:
        is_pdf = content_type.split(";", 1)[0].strip().casefold() == "application/pdf" or (
            source_profile is not None and (source_profile.extension or "").casefold() == ".pdf"
        )
        if not is_pdf:
            mime_type = content_type.split(";", 1)[0].strip().casefold()
            if not mime_type.startswith("image/"):
                mime_type = "image/png"
            width, height = _image_size(source_bytes)
            yield _RenderedPage(1, source_bytes, width, height, mime_type)
            return
        try:
            source = PdfSource(source_bytes)
        except SourceOpenError as exc:
            if input_error_code(exc) == "password_protected":
                raise ExternalParserCallError(
                    "adapter_password_protected",
                    warning_code="external_parser_pdf_password_protected",
                ) from exc
            raise ExternalParserCallError(
                "adapter_invalid_input", warning_code="external_parser_pdf_render_failed"
            ) from exc
        with source:
            if source.page_count < 1:
                raise ExternalParserCallError(
                    "adapter_invalid_input", warning_code="external_parser_pdf_empty"
                )
            for index in range(source.page_count):
                try:
                    # 描画は PDFium の lock の中、PNG の符号化は lock の外で行う。
                    image = source.render(index, dpi / 72)
                    png = png_bytes(image)
                except Exception as exc:
                    raise ExternalParserCallError(
                        "adapter_invalid_input", warning_code="external_parser_pdf_render_failed"
                    ) from exc
                yield _RenderedPage(
                    number=index + 1, png=png, width=image.width, height=image.height
                )

    def _openai_chat(
        self,
        connection: ExternalParserConnection,
        images: list[tuple[bytes, str]],
        prompt: str,
        *,
        max_tokens: int,
        max_tokens_key: str = "max_tokens",
        temperature: float = 0.0,
        extra: dict[str, object] | None = None,
        text_after_images: bool = False,
    ) -> str:
        content: list[dict[str, object]] = []
        text_part: dict[str, object] = {"type": "text", "text": prompt}
        if not text_after_images:
            content.append(text_part)
        content.extend(
            {
                "type": "image_url",
                "image_url": {
                    "url": f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"
                },
            }
            for data, mime in images
        )
        if text_after_images:
            content.append(text_part)
        body: dict[str, object] = {
            "model": connection.model,
            "messages": [{"role": "user", "content": content}],
            "temperature": temperature,
            max_tokens_key: max_tokens,
            **(extra or {}),
        }
        payload = self._request_json(
            "POST",
            f"{_openai_base(connection.endpoint)}/chat/completions",
            connection,
            json=body,
        )
        choices = payload.get("choices") if isinstance(payload, dict) else None
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            raise ValueError("openai choices is empty")
        if choices[0].get("finish_reason") == "length":
            raise ExternalParserCallError(
                "invalid_response", warning_code=f"{connection.backend}_external_truncated"
            )
        message = choices[0].get("message")
        if not isinstance(message, dict):
            raise ValueError("openai message is invalid")
        return _message_text(message.get("content"))

    def _request(
        self,
        method: str,
        url: str,
        connection: ExternalParserConnection,
        *,
        timeout: float | None = None,
        **kwargs: Any,
    ) -> httpx.Response:
        """外部 parser へ 1 回の request を送る（失敗は ExternalParserCallError にそろえる）。"""
        headers = dict(kwargs.pop("headers", {}) or {})
        if connection.api_key:
            headers["Authorization"] = f"Bearer {connection.api_key}"
        sent = RetryAttempts()
        try:
            with httpx.Client(
                timeout=timeout or self._timeout, **http_client_options(url)
            ) as client:
                response = request_with_retry(
                    client,
                    method,
                    url,
                    retry=self._retry,
                    logger=logger,
                    log_extra={
                        "parser_backend": connection.backend,
                        "service_url": connection.endpoint,
                    },
                    headers=headers,
                    sent=sent,
                    **kwargs,
                )
                response.raise_for_status()
                return response
        except httpx.TimeoutException as exc:
            raise ExternalParserCallError(
                "timeout",
                warning_code=f"{connection.backend}_external_timeout",
                attempts=sent.count,
            ) from exc
        except httpx.HTTPStatusError as exc:
            raise ExternalParserCallError(
                "http_error",
                status_code=exc.response.status_code,
                warning_code=f"{connection.backend}_external_http_error",
                attempts=sent.count,
            ) from exc
        except httpx.HTTPError as exc:
            raise ExternalParserCallError(
                "unreachable",
                warning_code=f"{connection.backend}_external_unreachable",
                attempts=sent.count,
            ) from exc

    def _request_json(
        self,
        method: str,
        url: str,
        connection: ExternalParserConnection,
        *,
        timeout: float | None = None,
        **kwargs: Any,
    ) -> object:
        response = self._request(method, url, connection, timeout=timeout, **kwargs)
        try:
            return response.json()
        except (json.JSONDecodeError, ValueError, TypeError) as exc:
            raise ExternalParserCallError(
                "invalid_response", warning_code=f"{connection.backend}_external_invalid_response"
            ) from exc


def _openai_base(endpoint: str) -> str:
    endpoint = endpoint.rstrip("/")
    return endpoint if endpoint.endswith("/v1") else f"{endpoint}/v1"


def _extraction_pages(pages: Iterable[_RenderedPage]) -> list[ExtractionPage]:
    return [
        ExtractionPage(
            page_number=page.number,
            label=f"page {page.number}",
            width=float(page.width) if page.width else None,
            height=float(page.height) if page.height else None,
        )
        for page in pages
    ]


def _message_text(value: object) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(
            str(item.get("text") or "") for item in value if isinstance(item, dict)
        ).strip()
    raise ValueError("openai content is invalid")


def _image_size(data: bytes) -> tuple[int, int]:
    """画像ファイルの寸法(px)。読めなければ (0, 0)(bbox の換算とページの寸法を持たない)。"""
    from PIL import Image

    try:
        with Image.open(io.BytesIO(data)) as image:
            return int(image.width), int(image.height)
    except Exception:
        return 0, 0


# dots.ocr の bbox の座標系(#502)。モデルへ入れた画像は、画像処理(HF の preprocessor_config.json
# の Qwen2VLImageProcessor: patch_size 14 x merge_size 2 = 28、min_pixels 3136、max_pixels
# 11289600)で smart_resize した寸法になり、出力の bbox はその寸法の px になる。公式の parser は
# post_process_cells で元の画像の px へ戻している(rednote-hilab/dots.ocr の
# dots_ocr/utils/layout_utils.py・image_utils.py・consts.py。commit 36d7248、2026-03-24 時点)。
# backend は OpenAI 互換 API を直接呼ぶので、同じ換算をここで行い、bbox を送った画像(PDF は
# 描いたページ画像、画像ファイルは元の画像)の px にそろえる。
# ai-foundations-lab(engchina/ai-foundations-lab、commit 572e9fa の 20260819/。#512)の検証とも
# 合う: 後継の dots.mocr も同じ preprocessor_config.json(HF rednote-hilab/dots.mocr、revision
# e539fbb)で、lab の README は 300 dpi の A4 の画像パッチを約 44,000(= 2492x3500 / 14^2。
# smart_resize で縮小されず 28 の倍数へ丸めるだけ)と記録し、prompt_grounding_ocr の bbox は
# 「processor 側の resize と合わない」としている。lab は bbox をページ画像の px としてそのまま
# 使うが、それは 300 dpi の A4 では丸めの差(0.5% 未満)しかないためで、ここの換算がその差も消す。
_DOTS_IMAGE_FACTOR = 28
_DOTS_MIN_PIXELS = 3136
_DOTS_MAX_PIXELS = 11289600


def _dots_model_input_size(width: int, height: int) -> tuple[int, int]:
    """dots.ocr の smart_resize と同じ規則で、モデルへ入る画像の寸法(幅, 高さ)を返す。"""
    factor = _DOTS_IMAGE_FACTOR
    h_bar = max(factor, round(height / factor) * factor)
    w_bar = max(factor, round(width / factor) * factor)
    if h_bar * w_bar > _DOTS_MAX_PIXELS:
        beta = math.sqrt((height * width) / _DOTS_MAX_PIXELS)
        h_bar = max(factor, math.floor(height / beta / factor) * factor)
        w_bar = max(factor, math.floor(width / beta / factor) * factor)
    elif h_bar * w_bar < _DOTS_MIN_PIXELS:
        beta = math.sqrt(_DOTS_MIN_PIXELS / (height * width))
        h_bar = math.ceil(height * beta / factor) * factor
        w_bar = math.ceil(width * beta / factor) * factor
        if h_bar * w_bar > _DOTS_MAX_PIXELS:
            beta = math.sqrt((h_bar * w_bar) / _DOTS_MAX_PIXELS)
            h_bar = max(factor, math.floor(h_bar / beta / factor) * factor)
            w_bar = max(factor, math.floor(w_bar / beta / factor) * factor)
    return w_bar, h_bar


def _dots_bboxes_to_page_px(
    elements: list[dict[str, object]], page: _RenderedPage
) -> list[dict[str, object]]:
    """dots.ocr の bbox(モデルの入力画像の px)を、送った画像の px(``page`` の寸法)へ戻す。

    寸法が分からない画像(読めない画像ファイル)は換算しない。
    """
    if page.width <= 0 or page.height <= 0:
        return elements
    input_width, input_height = _dots_model_input_size(page.width, page.height)
    sx = page.width / input_width
    sy = page.height / input_height
    for element in elements:
        x0, y0, x1, y1 = (float(value) for value in cast(list[float], element["bbox"]))
        element["bbox"] = [
            round(min(max(x0 * sx, 0.0), page.width), 2),
            round(min(max(y0 * sy, 0.0), page.height), 2),
            round(min(max(x1 * sx, 0.0), page.width), 2),
            round(min(max(y1 * sy, 0.0), page.height), 2),
        ]
    return elements


def _strip_fences(value: str) -> str:
    return "\n".join(
        line for line in value.splitlines() if not line.strip().startswith("```")
    ).strip()


def _dots_elements(value: str, page_number: int) -> list[dict[str, object]]:
    parsed = json.loads(_strip_fences(value))
    if isinstance(parsed, dict) and {"bbox", "category"} <= parsed.keys():
        parsed = [parsed]
    if not isinstance(parsed, list):
        raise ValueError("dots layout must be a list")
    allowed = {
        "Caption",
        "Footnote",
        "Formula",
        "List-item",
        "Page-footer",
        "Page-header",
        "Picture",
        "Section-header",
        "Table",
        "Text",
        "Title",
    }
    result: list[dict[str, object]] = []
    for item in parsed:
        if not isinstance(item, dict) or item.get("category") not in allowed:
            raise ValueError("dots layout category is invalid")
        bbox = item.get("bbox")
        if (
            not isinstance(bbox, list)
            or len(bbox) != 4
            or not all(
                isinstance(number, int | float) and not isinstance(number, bool) for number in bbox
            )
        ):
            raise ValueError("dots layout bbox is invalid")
        if item["category"] != "Picture" and not isinstance(item.get("text"), str):
            raise ValueError("dots layout text is missing")
        mapped = dict(item)
        mapped["page_number"] = page_number
        if item["category"] == "Table":
            mapped["text_as_html"] = item.get("text")
        result.append(mapped)
    return result


# 外部の Dots.OCR API へページの画像と一緒に渡す指示（回答プロンプトの画面にも載せる。#2054）。
DOTS_OCR_PROMPT = (
    "## Step 1: Identify the layout elem"
    "ents\n"
    "Please output the layout informatio"
    "n from the PDF image, including eac"
    "h layout element's bbox, its catego"
    "ry, and the corresponding text cont"
    "ent within the bbox.\n"
    "\n"
    "## Step 2: Record bounding boxes\n"
    "Bbox format: [x1, y1, x2, y2]\n"
    "\n"
    "## Step 3: Classify each element\n"
    "Layout Categories: The possible cat"
    "egories are ['Caption', 'Footnote',"
    " 'Formula', 'List-item', 'Page-foot"
    "er', 'Page-header', 'Picture', 'Sec"
    "tion-header', 'Table', 'Text', 'Tit"
    "le'].\n"
    "\n"
    "## Step 4: Extract and format the o"
    "riginal text\n"
    "    - Picture: For the 'Picture' ca"
    "tegory, the text field should be om"
    "itted.\n"
    "    - Formula: Format its text as L"
    "aTeX.\n"
    "    - Table: Format its text as HTM"
    "L.\n"
    "    - All Others (Text, Title, etc."
    "): Format their text as Markdown.\n"
    "\n"
    "## Step 5: Check fidelity and readi"
    "ng order\n"
    "    - The output text must be the o"
    "riginal text from the image, with n"
    "o translation.\n"
    "    - All layout elements must be s"
    "orted according to human reading or"
    "der.\n"
    "\n"
    "## Step 6: Return the result\n"
    "Final Output: The entire output mus"
    "t be a single JSON object.\n"
)
_DOTS_IMAGE_TOKENS = "<|img|><|imgpad|><|endofimg|>"


def _convert_external_output(
    rendered: object,
    *,
    backend: ExternalParserBackend,
    source_profile: SourceProfile | None,
    parser_version: str,
    pages: list[ExtractionPage],
    extra_artifacts: dict[str, ExtractionMetadataValue],
) -> ParserRegistryResult:
    # backend 起動時は重い registry を load せず、実際の解析時だけ変換実装を読む。
    from rag_parser_core.registry import remap_external_ocr_output

    return remap_external_ocr_output(
        backend,
        rendered,
        source_profile=source_profile,
        parser_version=parser_version,
        pages=pages,
        extra_artifacts=extra_artifacts,
    )


# ponytail: 実装に必要な差分だけを登録し、動的 plugin/DSL は持たない。
ENGINE_SPECS = {
    "dots_ocr": ExternalParserEngineSpec(
        backend="dots_ocr",
        protocol="openai_chat_completions",
        capabilities=("pdf", "image"),
        endpoint_field="rag_parser_dots_ocr_api_host",
        model_field="rag_parser_dots_ocr_model",
        api_key_field="rag_parser_dots_ocr_api_key",
        call=ExternalParserClient._parse_dots,
        convert=_convert_external_output,
    ),
}
EXTERNAL_PARSER_BACKENDS = tuple(ENGINE_SPECS)
