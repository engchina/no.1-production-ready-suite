"""画像の頁・文書の中の画像の読み取り（D-7123）。合成のファイルだけを使う。"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import io
import threading
import time
import zipfile
from collections import Counter
from collections.abc import Callable, Sequence
from types import SimpleNamespace
from typing import Any

import pytest
from chat_attachment_fixtures import _A_NS, _PKG_REL_NS, _R_NS, _W_NS, _zip, pdf_bytes
from PIL import Image, ImageDraw
from pr_backend_core.observability.tracing import observed_span, operation_trace

from pr_system_settings.chat_attachments import (
    ChatAttachmentError,
    ChatAttachmentService,
    ChatAttachmentToolError,
    ChatAttachmentToolset,
    InMemoryChatAttachmentStore,
    ReadControl,
    parse_document,
)
from pr_system_settings.chat_attachments.isolation import extract_isolated
from pr_system_settings.chat_attachments.models import AttachmentVisual
from pr_system_settings.chat_attachments.parsing import extract_visuals

ALICE = SimpleNamespace(user_uuid="user-a", is_system_admin=False)


def _picture(format_: str = "PNG", size: tuple[int, int] = (120, 80), color: str = "red") -> bytes:
    image = Image.new("RGB", size, "white")
    ImageDraw.Draw(image).rectangle((0, 0, size[0] // 2, size[1] // 2), fill=color)
    buffer = io.BytesIO()
    image.save(buffer, format_)
    return buffer.getvalue()


def _contrast(image: Image.Image) -> int:
    values = image.convert("L").tobytes()
    return max(values) - min(values)


def _scanned_pdf(pages: int, *, blank: Sequence[int] = ()) -> bytes:
    """文字の無い PDF（`blank` は何も描かれていない頁）。"""
    images = []
    for number in range(1, pages + 1):
        image = Image.new("RGB", (300, 400), "white")
        if number not in blank:
            ImageDraw.Draw(image).rectangle((50, 50, 60 + number, 200), fill="black")
        images.append(image)
    buffer = io.BytesIO()
    images[0].save(buffer, "PDF", save_all=True, append_images=images[1:])
    return buffer.getvalue()


def _blip(relation: str) -> str:
    return f'<a:blip r:embed="{relation}"/>'


def _rels(**targets: str) -> str:
    items = "".join(
        f'<Relationship Id="{key}" Target="{value}"/>' for key, value in targets.items()
    )
    return f'<Relationships xmlns="{_PKG_REL_NS}">{items}</Relationships>'


def _docx_with_images() -> bytes:
    def paragraph(text: str = "", drawing: str = "", style: str = "") -> str:
        properties = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ""
        run = f"<w:t>{text}</w:t>" if text else f"<w:drawing>{drawing}</w:drawing>"
        return f"<w:p>{properties}<w:r>{run}</w:r></w:p>"

    body = "".join(
        [
            paragraph("一章", style="Heading1"),
            paragraph("一章の本文"),
            paragraph(drawing=_blip("rId1")),
            paragraph("二章", style="Heading1"),
            paragraph("二章の本文"),
            paragraph(drawing=_blip("rId1")),  # 同じ画像は 1 回だけ読む
            paragraph(drawing=_blip("rId2")),  # 飾りの線
            paragraph(drawing=_blip("rId3")),  # 読めない形式
        ]
    )
    return _zip(
        {
            "[Content_Types].xml": "<Types/>",
            "word/document.xml": (
                f'<w:document xmlns:w="{_W_NS}" xmlns:a="{_A_NS}" xmlns:r="{_R_NS}">'
                f"<w:body>{body}</w:body></w:document>"
            ),
            "word/styles.xml": (
                f'<w:styles xmlns:w="{_W_NS}"><w:style w:styleId="Heading1">'
                '<w:name w:val="heading 1"/></w:style></w:styles>'
            ),
            "word/_rels/document.xml.rels": _rels(
                rId1="media/image1.png", rId2="media/line.png", rId3="media/image3.emf"
            ),
            "word/media/image1.png": _picture(),
            "word/media/line.png": _picture(size=(200, 4)),
            "word/media/image3.emf": b"\x01\x00\x00\x00emf",
        }
    )


def _pptx_with_images(*, shared_emf: bool = False) -> bytes:
    p_ns = "http://schemas.openxmlformats.org/presentationml/2006/main"
    chart_ns = "http://schemas.openxmlformats.org/drawingml/2006/chart"

    def slide(text: str, extra: str) -> str:
        return (
            f'<p:sld xmlns:p="{p_ns}" xmlns:a="{_A_NS}" xmlns:r="{_R_NS}"><p:cSld><p:spTree>'
            "<p:sp><p:nvSpPr><p:nvPr/></p:nvSpPr>"
            f"<p:txBody><a:p><a:r><a:t>{text}</a:t></a:r></a:p></p:txBody></p:sp>"
            f"{extra}</p:spTree></p:cSld></p:sld>"
        )

    image = "../media/image1.emf" if shared_emf else "../media/image1.jpg"
    second = (
        f"<p:pic>{_blip('rId9')}</p:pic>"
        if shared_emf
        else (f'<c:chart xmlns:c="{chart_ns}" r:id="rId1"/>')
    )
    return _zip(
        {
            "[Content_Types].xml": "<Types/>",
            "ppt/presentation.xml": (
                f'<p:presentation xmlns:p="{p_ns}" xmlns:r="{_R_NS}"><p:sldIdLst>'
                '<p:sldId id="1" r:id="rId1"/><p:sldId id="2" r:id="rId2"/>'
                "</p:sldIdLst></p:presentation>"
            ),
            "ppt/_rels/presentation.xml.rels": _rels(
                rId1="slides/slide1.xml", rId2="slides/slide2.xml"
            ),
            "ppt/slides/slide1.xml": slide("一枚目", f"<p:pic>{_blip('rId9')}</p:pic>"),
            "ppt/slides/_rels/slide1.xml.rels": _rels(rId9=image),
            "ppt/slides/slide2.xml": slide("二枚目", second),
            "ppt/slides/_rels/slide2.xml.rels": _rels(rId9=image),
            "ppt/media/image1.emf": b"\x01\x00\x00\x00emf",
            "ppt/media/image1.jpg": _picture("JPEG"),
        }
    )


class _Vision:
    """画像を読むモデルの代わり（呼び出しの数と、同時に動いた数を数える）。"""

    def __init__(self, *, seconds: float = 0, fail: Callable[[int], bool] = lambda _n: False):
        self.calls = 0
        self.running = 0
        self.most = 0
        self.model: str | None = "vision-a"
        self._seconds = seconds
        self._fail = fail
        self._lock = threading.Lock()

    async def __call__(self, data: bytes, media_type: str, prompt: str) -> str:
        assert (
            media_type == "image/jpeg" and data.startswith(b"\xff\xd8\xff") and "Step 1" in prompt
        )
        with self._lock:
            self.calls += 1
            number = self.calls
            self.running += 1
            self.most = max(self.most, self.running)
        try:
            await asyncio.sleep(self._seconds)
            if self._fail(number):
                raise TimeoutError
            return f"画像から読んだ文 {number}"
        finally:
            with self._lock:
                self.running -= 1


def _service(vision: _Vision, **limits: int) -> ChatAttachmentService:
    settings = SimpleNamespace(**{f"chat_attachment_{key}": value for key, value in limits.items()})
    return ChatAttachmentService(
        InMemoryChatAttachmentStore(),
        product="rag",
        settings=lambda: settings,
        image_reader=vision,
        image_model_id=lambda: vision.model,
    )


def _send(service: ChatAttachmentService, files: dict[str, bytes]) -> dict[str, str]:
    ids = {
        name: asyncio.run(service.upload(ALICE, file_name=name, data=data)).attachment_id
        for name, data in files.items()
    }
    service.attach_to_conversation(
        ALICE, list(ids.values()), conversation_id="c1", owner_user_uuid="user-a"
    )
    return ids


def _texts(toolset: ChatAttachmentToolset) -> list[tuple[str, str]]:
    """全部の添付の画像の場所を上限まで読み、文のある節（文と見出し）を返す。"""
    ids = [record.attachment_id for record in toolset.records]
    toolset.read_images(ids)
    sections = [section for key in ids for section in toolset.parsed(key).sections]
    return [(section.text, section.title) for section in sections if section.text]


def _notices(toolset: ChatAttachmentToolset) -> list[tuple[str, str, list[int]]]:
    return [(item.file_name, item.code, item.pages) for item in toolset.notices]


# ---- 場所と画像の取り出し ----


def test_word_images_keep_their_place_and_unreadable_graphics_are_reported() -> None:
    parsed = parse_document("a.docx", _docx_with_images(), "word")
    assert [(item.visual_id, item.after, item.part) for item in parsed.visuals] == [
        ("i1", 1, "word/media/image1.png")
    ]
    assert parsed.warnings == ["graphics_not_read"]
    read = parsed.with_visuals(
        {"i1": parsed.visuals[0].model_copy(update={"text": "図の文"})}
    ).readable()
    assert [(item.section_id, item.from_image) for item in read.sections] == [
        ("s1", False),
        ("i1", True),
        ("s2", False),
    ]


def test_powerpoint_images_and_charts_have_slide_numbers() -> None:
    parsed = parse_document("a.pptx", _pptx_with_images(), "powerpoint")
    assert [(item.title, item.page, item.after) for item in parsed.visuals] == [
        ("スライド 1 の画像 1", 1, 1)
    ]
    assert (parsed.warnings, parsed.graphics_pages) == (["graphics_not_read"], [2])


def test_unreadable_picture_is_reported_on_every_slide_that_uses_it() -> None:
    parsed = parse_document("a.pptx", _pptx_with_images(shared_emf=True), "powerpoint")
    assert (parsed.visuals, parsed.graphics_pages) == ([], [1, 2])


@pytest.mark.parametrize("mode", ["1", "P", "L", "LA", "RGBA", "CMYK", "I;16", "I", "F"])
def test_every_picture_mode_becomes_a_jpeg_within_the_size_limit(mode: str) -> None:
    source = Image.new("L", (3000, 1000), 255)
    ImageDraw.Draw(source).rectangle((100, 100, 900, 900), fill=0)
    if mode[0] in "IF":  # 8 bit を超える値（そのまま変換すると、薄い灰色の所も白く飛ぶ）
        image = source.convert("I").point(lambda value: value * 200 + 10_000).convert(mode)
    else:
        image = source.convert(mode)
    buffer = io.BytesIO()
    image.save(buffer, "TIFF")
    data = _zip({"word/media/a.tiff": buffer.getvalue(), "word/media/broken.png": b"\x89PNG"})
    places = [
        AttachmentVisual(visual_id="i1", title="図", part="word/media/a.tiff"),
        AttachmentVisual(visual_id="i2", title="壊れた図", part="word/media/broken.png"),
        AttachmentVisual(visual_id="i3", title="無い図", part="word/media/none.png"),
    ]
    found = extract_isolated("a.docx", data, places, ReadControl())
    assert list(found) == ["i1"]
    with Image.open(io.BytesIO(found["i1"])) as result:
        assert (result.format, result.mode, max(result.size)) == ("JPEG", "RGB", 2200)
        assert _contrast(result) > 200


@pytest.mark.parametrize(
    ("inks", "width"),
    [
        *(([ink], 60) for ink in ("white", "#cccccc", "#a6a6a6", "#808080", "#404040", "black")),
        (["white", "black"], 60),
        (["white", "black"], 2),  # 大きな塗りと、その外の細い線
        (["black", "white"], 2),
    ],
)
def test_transparent_picture_keeps_ink_of_any_brightness(inks: list[str], width: int) -> None:
    """透過の画像の文字・線は、どの明るさでも地と区別できる（消えた画像を「空」にしない）。"""
    image = Image.new("RGBA", (200, 100), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rectangle((20, 20, 80, 80), fill=inks[0])
    if len(inks) > 1:
        draw.rectangle((120, 20, 119 + width, 80), fill=inks[1])
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    data = _zip({"word/media/a.png": buffer.getvalue()})
    place = AttachmentVisual(visual_id="i1", title="図", part="word/media/a.png")
    found = extract_isolated("a.docx", data, [place], ReadControl())
    with Image.open(io.BytesIO(found["i1"])) as result:
        ground = result.crop((0, 0, 10, 10))
        for left in (40, 120)[: len(inks)]:
            pair = Image.new("RGB", (12, 10))
            pair.paste(ground, (0, 0))
            pair.paste(result.crop((left, 40, left + 2, 50)), (10, 0))
            assert _contrast(pair) > 60


def test_broken_picture_does_not_hide_the_text_or_the_other_pictures() -> None:
    """zip の中の 1 つの画像が壊れていても、本文とほかの画像は読む。"""
    broken = _picture(color="blue")
    data = bytearray(
        _zip(
            {
                "word/document.xml": (
                    f'<w:document xmlns:w="{_W_NS}" xmlns:a="{_A_NS}" xmlns:r="{_R_NS}"><w:body>'
                    f"<w:p><w:r><w:t>本文</w:t></w:r></w:p><w:p>{_blip('rId1')}{_blip('rId2')}</w:p>"
                    "</w:body></w:document>"
                ),
                "word/_rels/document.xml.rels": _rels(rId1="media/a.png", rId2="media/b.png"),
                "word/media/a.png": broken,
                "word/media/b.png": _picture(),
            }
        )
    )
    with zipfile.ZipFile(io.BytesIO(bytes(data))) as archive:
        start = archive.getinfo("word/media/a.png").header_offset
    offset = start + 30 + len("word/media/a.png")
    data[offset : offset + 8] = b"\xff" * 8  # 圧縮したデータの先頭
    vision = _Vision()
    service = _service(vision)
    _send(service, {"a.docx": bytes(data)})
    toolset = service.toolset("c1")
    assert "本文" in _texts(toolset)[0][0]
    assert vision.calls == 1
    assert _notices(toolset) == [("a.docx", "graphics_not_read", [])]


# ---- 読み取り（上限・並列・保存・取消し） ----


def test_pages_are_read_in_order_saved_and_reused_by_the_next_question() -> None:
    vision = _Vision()
    service = _service(vision)
    ids = _send(service, {"a.pdf": _scanned_pdf(3, blank=[2])})
    toolset = service.toolset("c1")
    assert [title for _, title in _texts(toolset)] == ["p.1", "p.3"]
    # 何も描かれていない頁は、モデルを呼ばず、読めなかったとも知らせない。
    assert vision.calls == 2 and _notices(toolset) == []
    saved = service.store.parsed(ids["a.pdf"])
    assert saved is not None and [item.text for item in saved.visuals][1] == ""

    again = service.toolset("c1")
    assert [title for _, title in _texts(again)] == ["p.1", "p.3"]
    assert vision.calls == 2
    # 既定の Vision モデルを変えたら読み直す。
    vision.model = "vision-b"
    _texts(service.toolset("c1"))
    assert vision.calls == 4


def test_limit_is_shared_by_attachments_and_the_next_question_continues() -> None:
    vision = _Vision()
    service = _service(vision, image_max_count=4)
    _send(service, {"a.pdf": _scanned_pdf(4), "b.pdf": _scanned_pdf(3)})
    toolset = service.toolset("c1")
    _texts(toolset)
    assert vision.calls == 4
    assert _notices(toolset) == [
        ("a.pdf", "pdf_page_without_text", [3, 4]),
        ("b.pdf", "pdf_page_without_text", [3]),
    ]
    _texts(service.toolset("c1"))
    assert vision.calls == 7


def test_reads_in_parallel_and_one_failure_does_not_stop_the_others() -> None:
    vision = _Vision(seconds=0.3, fail=lambda number: number == 1)
    service = _service(vision, image_parallel=3)
    _send(service, {"a.pdf": _scanned_pdf(6)})
    toolset = service.toolset("c1")
    assert len(_texts(toolset)) == 5
    assert (vision.calls, vision.most) == (6, 3)
    assert [code for _, code, _ in _notices(toolset)] == ["pdf_page_without_text"]


def test_page_that_cannot_be_drawn_does_not_stop_the_others() -> None:
    """描画の重い 1 頁があっても、一緒に取り出すほかの頁は読む。"""

    def extract(
        name: str, data: bytes, visuals: Sequence[AttachmentVisual], control: ReadControl
    ) -> dict[str, bytes]:
        if any(visual.page == 2 for visual in visuals):
            raise ChatAttachmentError(422, "時間がかかりすぎます。", code="TIMEOUT")
        return extract_isolated(name, data, visuals, control)

    service = _service(_Vision())
    service._extract_images = extract
    _send(service, {"a.pdf": _scanned_pdf(3)})
    toolset = service.toolset("c1")
    assert [title for _, title in _texts(toolset)] == ["p.1", "p.3"]
    assert _notices(toolset) == [("a.pdf", "pdf_page_without_text", [2])]


def test_same_question_shares_the_limit_between_readings() -> None:
    """1 つの質問を分けて処理する製品（NL2SQL の確認と生成）でも、上限は質問の合計。"""
    vision = _Vision()
    service = _service(vision, image_max_count=2)
    _send(service, {"a.pdf": _scanned_pdf(5)})
    for question_id, calls in [("job-1", 2), ("job-1", 2), ("job-2", 4)]:
        _texts(service.toolset("c1", question_id=question_id))
        assert vision.calls == calls


def test_failed_pages_count_toward_the_limit_of_the_same_question() -> None:
    """モデルが失敗し続けても、同じ質問で上限を超えて呼ばない。次の質問では読み直す。"""
    vision = _Vision(fail=lambda number: number <= 3)
    service = _service(vision, image_max_count=3)
    ids = _send(service, {"a.pdf": _scanned_pdf(3)})
    for question_id, calls in [("job-1", 3), ("job-1", 3), ("job-2", 6)]:
        _texts(service.toolset("c1", question_id=question_id))
        assert vision.calls == calls
    saved = service.store.parsed(ids["a.pdf"])
    assert saved is not None and saved.unread() == []


def test_original_that_cannot_be_loaded_keeps_the_text(monkeypatch: pytest.MonkeyPatch) -> None:
    """画像のための原本の読み込みが失敗しても、解析できた本文は使う。"""
    service = _service(_Vision())
    ids = _send(service, {"a.docx": _docx_with_images()})
    assert service.ensure_parsed(ids["a.docx"]).status == "ready"

    def broken(_attachment_id: str) -> bytes:
        raise ConnectionError("合成の失敗")

    monkeypatch.setattr(service.store, "content", broken)
    toolset = service.toolset("c1")
    assert len(_texts(toolset)) == 2
    assert ("a.docx", "image_not_read", []) in _notices(toolset)


def test_opening_a_blank_page_says_that_nothing_is_drawn() -> None:
    vision = _Vision()
    service = _service(vision)
    ids = _send(service, {"a.pdf": _scanned_pdf(2, blank=[1])})
    toolset = service.toolset("c1")
    arguments = {"attachment_id": ids["a.pdf"], "section_id": "p1", "offset": 0}
    for _ in range(2):
        output = toolset.call("chat_attachment_read_section", arguments)
        assert (output["content"], output["note"]) == ("", "この場所には何も描かれていません。")
    assert (vision.calls, toolset.notices) == (0, [])


def test_notice_disappears_when_the_page_is_read_later() -> None:
    """読み直して読めた頁は、知らせから外す（Agent は 1 頁ずつ読む）。"""
    vision = _Vision(fail=lambda number: number in {1, 2})
    service = _service(vision)
    ids = _send(service, {"a.pdf": _scanned_pdf(3)})
    seen: list[list[tuple[str, list[int]]]] = []
    toolset = service.toolset(
        "c1", on_notices=lambda notices: seen.append([(n.code, n.pages) for n in notices])
    )

    def read(section_id: str) -> None:
        with contextlib.suppress(ChatAttachmentToolError):
            toolset.call(
                "chat_attachment_read_section",
                {"attachment_id": ids["a.pdf"], "section_id": section_id, "offset": 0},
            )

    for section_id in ("p1", "p2", "p1", "p2"):
        read(section_id)
    code = "pdf_page_without_text"
    assert seen == [[(code, [1])], [(code, [1, 2])], [(code, [2])], []]
    assert toolset.notices == []


def test_time_limit_uses_and_saves_what_was_read(monkeypatch: pytest.MonkeyPatch) -> None:
    class _SlowAfterTwo(_Vision):
        async def __call__(self, data: bytes, media_type: str, prompt: str) -> str:
            if self.calls >= 2:
                time.sleep(3)  # 取消しに応えない同期の呼び出し
            return await super().__call__(data, media_type, prompt)

    vision = _SlowAfterTwo()
    service = _service(vision, image_parallel=1)
    # 解析と画像の取り出しは期限の前に済ませ、機械の負荷で変わる時間を期限に入れない（#7296）。
    data = _scanned_pdf(4)
    parsed = parse_document("a.pdf", data, "pdf")
    images = {
        key: base64.b64decode(image) for key, image in extract_visuals(data, parsed.visuals).items()
    }
    assert len(images) == 4
    monkeypatch.setattr(service, "_parse", lambda *_args: parsed)
    monkeypatch.setattr(service, "_extract_images", lambda *_args: images)
    ids = _send(service, {"a.pdf": data})
    toolset = service.toolset("c1", control=ReadControl(deadline=time.monotonic() + 2.5))
    started = time.monotonic()
    assert len(_texts(toolset)) == 2
    assert time.monotonic() - started < 4
    assert _notices(toolset) == [("a.pdf", "pdf_page_without_text", [3, 4])]
    saved = service.store.parsed(ids["a.pdf"])
    assert saved is not None and len(saved.unread()) == 2


def test_cancelled_question_stops_reading_and_keeps_finished_pages() -> None:
    vision = _Vision(seconds=0.2)
    service = _service(vision, image_parallel=1)
    ids = _send(service, {"a.pdf": _scanned_pdf(20)})
    cancelled = threading.Event()
    toolset = service.toolset("c1", control=ReadControl(cancelled=cancelled.is_set))
    reader = threading.Thread(target=toolset.read_images, args=([ids["a.pdf"]],))
    reader.start()
    try:
        limit = time.monotonic() + 60
        while vision.calls < 3 and time.monotonic() < limit:
            time.sleep(0.05)
    finally:
        cancelled.set()
        reader.join(20)
    assert not reader.is_alive()
    # 応答を待たずに抜けた呼び出しが終わってから数える。
    time.sleep(0.5)
    calls = vision.calls
    time.sleep(0.5)
    assert 3 <= vision.calls == calls < 20 and toolset.notices == []
    saved = service.store.parsed(ids["a.pdf"])
    assert saved is not None and len(saved.unread()) < 20


def test_image_reading_stays_in_the_record_of_the_question() -> None:
    """並列に読んでも、event loop の中から読んでも、モデルの呼び出しは質問の実行の記録に残る。"""

    class _Traced(_Vision):
        async def __call__(self, _data: bytes, _media_type: str, _prompt: str) -> str:
            with observed_span("gen_ai.chat"):
                return "合成の図"

    service = _service(_Traced())
    _send(service, {"a.png": _picture(), "b.pdf": _scanned_pdf(2)})

    async def ask() -> list[tuple[str, str]]:
        return _texts(service.toolset("c1"))

    with operation_trace("agent.answer", operation_id="synthetic") as summary:
        assert len(asyncio.run(ask())) == 3

    assert [span.operation_name for span in summary.spans].count("gen_ai.chat") == 3


def test_without_a_vision_model_the_text_is_used_and_places_are_reported() -> None:
    vision = _Vision()
    vision.model = None
    service = _service(vision)
    _send(service, {"a.docx": _docx_with_images(), "b.pdf": pdf_bytes(["page text"])})
    toolset = service.toolset("c1")
    assert len(_texts(toolset)) == 3 and vision.calls == 0
    assert Counter(code for _, code, _ in _notices(toolset)) == {
        "graphics_not_read": 1,
        "image_not_read": 1,
    }


# ---- ツール（Agent） ----


def test_tools_read_only_the_opened_page_and_stop_at_the_limit() -> None:
    vision = _Vision()
    service = _service(vision, image_max_count=1)
    attachment_id = _send(service, {"a.pdf": _scanned_pdf(3)})["a.pdf"]
    toolset = service.toolset("c1")
    listed = toolset.call("chat_attachment_list", {})["attachments"][0]
    assert [item["section_id"] for item in listed["unread_images"]] == ["p1", "p2", "p3"]
    found = toolset.call(
        "chat_attachment_find", {"text": "読んだ文", "attachment_id": None, "limit": 5}
    )
    assert found["matches"] == [] and "unread_images" in found["unreadable"][0]["message"]
    assert vision.calls == 0 and toolset.notices == []

    def read(section_id: str) -> dict[str, Any]:
        return toolset.call(
            "chat_attachment_read_section",
            {"attachment_id": attachment_id, "section_id": section_id, "offset": 0},
        )

    section = read("p2")
    assert (section["page"], section["content_source"]) == (2, "image_transcription")
    assert section["content"] == read("p2")["content"] == "画像から読んだ文 1"
    assert vision.calls == 1 and toolset.notices == []
    with pytest.raises(ChatAttachmentToolError, match="読み取れませんでした"):
        read("p3")
    assert vision.calls == 1 and _notices(toolset) == [("a.pdf", "pdf_page_without_text", [3])]
