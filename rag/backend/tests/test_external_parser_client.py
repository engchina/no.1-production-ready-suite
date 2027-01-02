"""外部 GPU parser の native protocol と共通抽出変換のテスト。"""

from __future__ import annotations

import io
import json
import logging
from collections.abc import Callable

import httpx
import pytest
from PIL import Image
from pypdf import PdfWriter

from app.clients.external_parser import (
    ExternalParserCallError,
    ExternalParserClient,
    _dots_bboxes_to_page_px,
    _dots_model_input_size,
    _RenderedPage,
)
from app.clients.parser_service import ParserServiceClient, ParserServiceUnavailableError
from app.config import Settings
from app.schemas.document import SourceModality, SourceProfile
from tests.fixtures.synthetic_pdf import text_pdf


def _profile(name: str = "scan.pdf", *, content_type: str = "application/pdf") -> SourceProfile:
    modality = SourceModality.PDF if content_type == "application/pdf" else SourceModality.IMAGE
    return SourceProfile(
        original_file_name=name,
        sanitized_file_name=name,
        content_type=content_type,
        file_size_bytes=3,
        content_sha256="0" * 64,
        modality=modality,
        parser_profile="pdf" if modality == SourceModality.PDF else "image",
    )


def _install_transport(
    monkeypatch: pytest.MonkeyPatch,
    handler: Callable[[httpx.Request], httpx.Response],
) -> None:
    original = httpx.Client
    transport = httpx.MockTransport(handler)

    def factory(*args: object, **kwargs: object) -> httpx.Client:
        kwargs.pop("timeout", None)
        return original(transport=transport)

    monkeypatch.setattr(httpx, "Client", factory)


def _pdf(page_count: int = 2) -> bytes:
    return text_pdf(
        [f"page {index + 1}" for index in range(page_count)], size=(120, 80), at=(12, 30)
    )


@pytest.mark.parametrize("override", [None, "合成の読み取り指示"])
def test_dots_openai_layout_json_renders_pdf_pages_with_bounded_calls(
    monkeypatch: pytest.MonkeyPatch,
    override: str | None,
) -> None:
    calls: list[dict[str, object]] = []

    def handle(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        calls.append(body)
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {
                            "content": json.dumps(
                                [
                                    {
                                        "bbox": [1, 2, 30, 20],
                                        "category": "Table",
                                        "text": "<table><tr><td>A</td></tr></table>",
                                    }
                                ]
                            )
                        },
                    }
                ]
            },
        )

    _install_transport(monkeypatch, handle)
    result = ExternalParserClient(
        Settings(
            rag_parser_dots_ocr_api_host="https://dots.example.com/v1/",
            rag_parser_dots_ocr_model="dots-model",
            rag_parser_dots_ocr_pdf_workers=2,
        ),
        dots_ocr_prompt=override,
    ).parse("dots_ocr", _pdf(), _profile(), "application/pdf")

    if override:
        assert all(override in str(call["messages"]) for call in calls)
    assert len(calls) == 2
    assert all(call["model"] == "dots-model" for call in calls)
    assert result.extraction is not None
    assert [element.page_number for element in result.extraction.elements] == [1, 2]
    assert all(element.content_kind == "table" for element in result.extraction.elements)
    assert len(result.extraction.pages) == 2
    assert all(page.width and page.height for page in result.extraction.pages)


def test_dots_picture_without_text_is_kept_only_as_asset(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def handle(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {
                            "content": json.dumps([{"bbox": [1, 2, 30, 20], "category": "Picture"}])
                        },
                    }
                ]
            },
        )

    _install_transport(monkeypatch, handle)
    result = ExternalParserClient(
        Settings(
            rag_parser_dots_ocr_api_host="https://dots.example.com/v1/",
            rag_parser_dots_ocr_model="dots-model",
        )
    ).parse("dots_ocr", _pdf(), _profile(), "application/pdf")

    assert result.extraction is not None
    assert result.extraction.raw_text == ""
    assert result.extraction.elements == []
    assert len(result.extraction.assets) == 2
    assert all(asset.kind == "picture" for asset in result.extraction.assets)
    assert all(asset.alt_text is None for asset in result.extraction.assets)
    assert result.extraction.parser_artifacts["adapter_asset_count"] == 2


def test_dots_renders_only_one_worker_batch_ahead(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rendered: list[int] = []
    rendered_at_call: list[int] = []
    parser = ExternalParserClient(
        Settings(
            rag_parser_dots_ocr_api_host="https://dots.example.com",
            rag_parser_dots_ocr_model="dots-model",
            rag_parser_dots_ocr_pdf_workers=2,
        )
    )

    def source_images(*_args: object) -> object:
        for number in range(1, 6):
            rendered.append(number)
            yield _RenderedPage(number, b"png", 120, 80)

    def openai_chat(*_args: object, **_kwargs: object) -> str:
        rendered_at_call.append(len(rendered))
        return json.dumps([{"bbox": [1, 2, 30, 20], "category": "Text", "text": "本文"}])

    monkeypatch.setattr(parser, "_source_images", source_images)
    monkeypatch.setattr(parser, "_openai_chat", openai_chat)

    result = parser.parse("dots_ocr", b"%PDF", _profile(), "application/pdf")

    assert sorted(rendered_at_call) == [2, 2, 4, 4, 5]
    assert result.extraction is not None
    assert [page.page_number for page in result.extraction.pages] == [1, 2, 3, 4, 5]


def test_status_health_models_retry_and_missing_model(monkeypatch: pytest.MonkeyPatch) -> None:
    attempts = 0

    def handle(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(503, json={"detail": "loading"})
        return httpx.Response(200, json={"data": [{"id": "served-model"}]})

    _install_transport(monkeypatch, handle)
    settings = Settings(
        rag_parser_dots_ocr_api_host="https://dots.example.com/v1",
        rag_parser_dots_ocr_model="missing-model",
        rag_http_service_retry_attempts=2,
        rag_http_service_retry_initial_delay_seconds=0,
    )
    parser = ExternalParserClient(settings)

    dots = parser.status("dots_ocr")

    assert dots.status == "model_missing"
    assert attempts == 2


@pytest.mark.parametrize(
    ("payload", "warning_code"),
    [
        ({"choices": []}, "dots_ocr_external_invalid_response"),
        (
            {"choices": [{"finish_reason": "length", "message": {"content": "partial"}}]},
            "dots_ocr_external_truncated",
        ),
        (
            {"choices": [{"finish_reason": "stop", "message": {"content": ""}}]},
            "dots_ocr_external_invalid_response",
        ),
    ],
)
def test_openai_invalid_truncated_and_empty_results_fail_fast(
    monkeypatch: pytest.MonkeyPatch,
    payload: dict[str, object],
    warning_code: str,
) -> None:
    _install_transport(monkeypatch, lambda _request: httpx.Response(200, json=payload))
    parser = ExternalParserClient(
        Settings(
            rag_parser_dots_ocr_api_host="https://dots.example.com",
            rag_parser_dots_ocr_model="dots-model",
        )
    )

    with pytest.raises(ExternalParserCallError) as exc_info:
        parser.parse(
            "dots_ocr", b"png", _profile("scan.png", content_type="image/png"), "image/png"
        )

    assert exc_info.value.warning_code == warning_code


def test_password_protected_pdf_is_not_reported_as_unreadable() -> None:
    """外部の解析エンジンでも、パスワードで保護された PDF は破損と別の理由にする(#7661)。"""
    writer = PdfWriter(clone_from=io.BytesIO(_pdf(1)))
    writer.encrypt("synthetic", algorithm="RC4-128")
    data = io.BytesIO()
    writer.write(data)
    client = ParserServiceClient(
        Settings(
            rag_parser_dots_ocr_api_host="https://dots.example.com",
            rag_parser_dots_ocr_model="dots-model",
        )
    )

    with pytest.raises(ParserServiceUnavailableError) as exc_info:
        client.runner("dots_ocr", data.getvalue(), _profile(), "application/pdf", fail_fast=True)

    assert exc_info.value.reason == "adapter_password_protected"
    assert "保護を外した PDF を登録し直してください" in str(exc_info.value)


@pytest.mark.parametrize(("status", "sends"), [(400, 1), (503, 3)], ids=["not_retried", "retried"])
def test_http_error_reports_actual_attempts(
    monkeypatch: pytest.MonkeyPatch, status: int, sends: int
) -> None:
    """失敗の試行回数は、設定の上限ではなく実際に送った回数(#5685)。"""
    calls = 0

    def handle(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(status, json={"detail": "synthetic"})

    _install_transport(monkeypatch, handle)
    parser = ExternalParserClient(
        Settings(
            rag_parser_dots_ocr_api_host="https://dots.example.com",
            rag_parser_dots_ocr_model="dots-model",
            rag_http_service_retry_attempts=3,
            rag_http_service_retry_initial_delay_seconds=0,
        )
    )

    with pytest.raises(ExternalParserCallError) as exc_info:
        parser.parse(
            "dots_ocr", b"png", _profile("scan.png", content_type="image/png"), "image/png"
        )

    assert exc_info.value.reason == "http_error"
    assert calls == sends
    assert exc_info.value.attempts == sends


def test_api_key_is_not_exposed_in_error_or_logs(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    secret = "never-log-this-key"
    _install_transport(
        monkeypatch,
        lambda _request: httpx.Response(401, json={"detail": f"invalid {secret}"}),
    )
    parser = ExternalParserClient(
        Settings(
            rag_parser_dots_ocr_api_host="https://dots.example.com",
            rag_parser_dots_ocr_model="dots-model",
            rag_parser_dots_ocr_api_key=secret,
            rag_http_service_retry_attempts=1,
        )
    )

    with caplog.at_level(logging.WARNING), pytest.raises(ExternalParserCallError) as exc_info:
        parser.parse(
            "dots_ocr", b"png", _profile("scan.png", content_type="image/png"), "image/png"
        )

    assert secret not in str(exc_info.value)
    assert secret not in caplog.text


# dots.ocr の smart_resize(公式の dots_ocr/utils/image_utils.py)で計算した、モデルへ入る画像の寸法。
# A4 を 200 dpi で描いた寸法は丸めで数 px、max_pixels(11289600)を超える寸法は縮小される(#502)。
@pytest.mark.parametrize(
    ("size", "expected"),
    [
        ((1653, 2339), (1652, 2352)),
        ((1200, 800), (1204, 812)),
        ((3306, 4678), (2800, 3976)),
        ((10, 10), (56, 56)),
    ],
    ids=["a4_200dpi", "image_1200x800", "a4_400dpi_over_max_pixels", "under_min_pixels"],
)
def test_dots_model_input_size_matches_official_smart_resize(
    size: tuple[int, int], expected: tuple[int, int]
) -> None:
    assert _dots_model_input_size(*size) == expected


def test_dots_bbox_is_mapped_from_model_input_to_rendered_page_pixels() -> None:
    """dots.ocr の bbox(smart_resize した入力画像の px)を、描いたページ画像の px へ戻す。"""
    page = _RenderedPage(1, b"", 3306, 4678)
    # 図の実際の位置 [556, 1111, 2556, 2445](ページ画像の px)をモデルの入力の寸法で表した値。
    elements: list[dict[str, object]] = [{"bbox": [471, 945, 2165, 2078], "category": "Picture"}]

    mapped = _dots_bboxes_to_page_px(elements, page)

    bbox = mapped[0]["bbox"]
    assert isinstance(bbox, list)
    assert [round(value) for value in bbox] == [556, 1112, 2556, 2445]


def test_dots_300dpi_a4_matches_ai_foundations_lab_observation() -> None:
    """ai-foundations-lab の dots.mocr の検証(300 dpi の A4)と、この換算が合うこと(#512)。

    lab(engchina/ai-foundations-lab、commit 572e9fa の 20260819/README.md)は、300 dpi の A4 の
    画像パッチを約 44,000 と記録している。smart_resize は縮小せず 28 の倍数へ丸めるだけなので、
    lab のように bbox をそのままページ画像の px として使っても 0.5% 未満の差で重なって見える。
    その丸めの差(右下の角で 12px / 9px)も、ここの換算で戻す。
    """
    width, height = 2480, 3509  # A4(595x842 pt)を 300 dpi で描いた寸法
    input_width, input_height = _dots_model_input_size(width, height)
    assert (input_width, input_height) == (2492, 3500)
    assert input_width * input_height // (14 * 14) == 44_500

    elements: list[dict[str, object]] = [
        {"bbox": [0, 0, input_width, input_height], "category": "Picture"}
    ]
    bbox = _dots_bboxes_to_page_px(elements, _RenderedPage(1, b"", width, height))[0]["bbox"]
    assert bbox == [0.0, 0.0, float(width), float(height)]
    # lab の扱い(そのまま使い、ページ内へ収める)との差は丸めの分だけ。
    assert abs(input_width - width) <= 14 and abs(input_height - height) <= 14


def test_dots_bbox_is_not_mapped_without_page_size() -> None:
    elements: list[dict[str, object]] = [{"bbox": [1, 2, 30, 20], "category": "Text"}]

    assert _dots_bboxes_to_page_px(elements, _RenderedPage(1, b"png", 0, 0)) == [
        {"bbox": [1, 2, 30, 20], "category": "Text"}
    ]


def test_dots_image_file_bbox_and_page_size_use_original_image_pixels(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """画像ファイルは元画像の寸法をページの寸法にし、bbox を元画像の px へ戻す(#502)。"""
    buffer = io.BytesIO()
    Image.new("RGB", (1200, 800), "white").save(buffer, format="PNG")
    layout = [{"bbox": [100, 101, 1104, 710], "category": "Picture"}]
    _install_transport(
        monkeypatch,
        lambda _request: httpx.Response(
            200,
            json={
                "choices": [{"finish_reason": "stop", "message": {"content": json.dumps(layout)}}]
            },
        ),
    )

    result = ExternalParserClient(
        Settings(
            rag_parser_dots_ocr_api_host="https://dots.example.com/v1/",
            rag_parser_dots_ocr_model="dots-model",
        )
    ).parse(
        "dots_ocr",
        buffer.getvalue(),
        _profile("screen.png", content_type="image/png"),
        "image/png",
    )

    assert result.extraction is not None
    page = result.extraction.pages[0]
    assert (page.width, page.height) == (1200.0, 800.0)
    asset = result.extraction.assets[0]
    assert asset.bbox is not None
    assert [round(value) for value in asset.bbox] == [100, 100, 1100, 700]
