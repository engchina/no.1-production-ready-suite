"""画像の頁・文書の中の画像の読み取り（#7123）。合成のファイルだけを使う。"""

from __future__ import annotations

import asyncio
import io
import threading
import time
from collections import Counter
from collections.abc import Callable, Sequence
from types import SimpleNamespace
from typing import Any

import pytest
from chat_attachment_fixtures import _A_NS, _PKG_REL_NS, _R_NS, _W_NS, _zip, pdf_bytes
from PIL import Image, ImageDraw

from pr_system_settings.chat_attachments import (
    ChatAttachmentService,
    ChatAttachmentToolError,
    ChatAttachmentToolset,
    InMemoryChatAttachmentStore,
    ReadControl,
    parse_document,
    read_attachments,
)
from pr_system_settings.chat_attachments.isolation import extract_isolated
from pr_system_settings.chat_attachments.models import AttachmentVisual

ALICE = SimpleNamespace(user_uuid="user-a", is_system_admin=False)


def _picture(format_: str = "PNG", size: tuple[int, int] = (120, 80), color: str = "red") -> bytes:
    image = Image.new("RGB", size, "white")
    ImageDraw.Draw(image).rectangle((0, 0, size[0] // 2, size[1] // 2), fill=color)
    buffer = io.BytesIO()
    image.save(buffer, format_)
    return buffer.getvalue()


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


def _pptx_with_images() -> bytes:
    p_ns = "http://schemas.openxmlformats.org/presentationml/2006/main"
    chart_ns = "http://schemas.openxmlformats.org/drawingml/2006/chart"

    def slide(text: str, extra: str) -> str:
        return (
            f'<p:sld xmlns:p="{p_ns}" xmlns:a="{_A_NS}" xmlns:r="{_R_NS}"><p:cSld><p:spTree>'
            "<p:sp><p:nvSpPr><p:nvPr/></p:nvSpPr>"
            f"<p:txBody><a:p><a:r><a:t>{text}</a:t></a:r></a:p></p:txBody></p:sp>"
            f"{extra}</p:spTree></p:cSld></p:sld>"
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
            "ppt/slides/_rels/slide1.xml.rels": _rels(rId9="../media/image1.jpg"),
            "ppt/slides/slide2.xml": slide(
                "二枚目", f'<c:chart xmlns:c="{chart_ns}" r:id="rId1"/>'
            ),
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


def _texts(toolset: ChatAttachmentToolset, **kwargs: Any) -> list[tuple[str, str | None]]:
    reading = asyncio.run(read_attachments(toolset, "質問", **kwargs))
    return [(unit.text, unit.section_title) for unit, _ in reading.units]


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


@pytest.mark.parametrize("mode", ["1", "P", "L", "LA", "RGBA", "CMYK", "I;16"])
def test_every_picture_mode_becomes_a_jpeg_within_the_size_limit(mode: str) -> None:
    source = Image.new("L", (3000, 1000), 255)
    ImageDraw.Draw(source).rectangle((100, 100, 900, 900), fill=0)
    image = source.convert("I").convert("I;16") if mode == "I;16" else source.convert(mode)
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


# ---- 質問に使う読み取り（RAG・NL2SQL） ----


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
    # 同じ質問の 2 回目の読み取り（NL2SQL の確認の後の生成）は、上限をもう一度使わない。
    second = service.toolset("c1")
    assert len(_texts(second, read_images=False)) == 4
    assert vision.calls == 4 and len(_notices(second)) == 2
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


def test_time_limit_uses_and_saves_what_was_read(monkeypatch: pytest.MonkeyPatch) -> None:
    class _SlowAfterTwo(_Vision):
        async def __call__(self, data: bytes, media_type: str, prompt: str) -> str:
            if self.calls >= 2:
                time.sleep(3)  # 取消しに応えない同期の呼び出し
            return await super().__call__(data, media_type, prompt)

    vision = _SlowAfterTwo()
    service = _service(vision, image_parallel=1)
    ids = _send(service, {"a.pdf": _scanned_pdf(4)})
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
    toolset = service.toolset("c1")

    async def ask() -> None:
        task = asyncio.create_task(read_attachments(toolset, "質問"))
        while vision.calls < 3:
            await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(ask())
    for _ in range(50):
        saved = service.store.parsed(ids["a.pdf"])
        if saved is not None and len(saved.unread()) < 20:
            break
        time.sleep(0.1)
    calls = vision.calls
    time.sleep(0.5)
    assert vision.calls == calls < 20 and toolset.notices == []
    assert saved is not None and len(saved.unread()) < 20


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
