"""添付のプレビュー（#7123）。合成のファイルだけを使う。"""

from __future__ import annotations

import io
import threading
from typing import Any

import pytest
from chat_attachment_fixtures import (
    docx_bytes,
    image_bytes,
    pdf_bytes,
    pptx_bytes,
    xlsx_bytes,
)
from fastapi.testclient import TestClient
from PIL import Image
from test_chat_attachments import ADMIN, ALICE, BOB, _client, _service, _upload

from pr_system_settings.chat_attachments import isolation, preview
from pr_system_settings.chat_attachments.preview import TEXT_PAGE_CHARACTERS


def _open(name: str, data: bytes, viewer: Any = ALICE) -> tuple[TestClient, str]:
    """送る前の添付（1 件）と、それを開く利用者の client。"""
    service = _service()
    item = _upload(service, ALICE, name, data)
    return _client(service, viewer), f"/api/chat-attachments/{item.attachment_id}"


def test_pdf_shows_each_page_as_an_image() -> None:
    client, base = _open("a.pdf", pdf_bytes(["Page one", "", "Page three"]))
    preview = client.get(f"{base}/preview").json()["data"]
    assert preview["view"] == "pages" and preview["extracted"] is False
    assert [page["page_number"] for page in preview["pages"]] == [1, 2, 3]
    page = client.get(f"{base}/pages/1", params={"dpi": 96})
    assert page.headers["content-type"] == "image/png"
    assert page.headers["cache-control"] == "private, no-store"
    assert page.headers["x-content-type-options"] == "nosniff"
    with Image.open(io.BytesIO(page.content)) as image:
        assert image.width == pytest.approx(preview["pages"][0]["width"] * 96 / 72, abs=1)
    assert client.get(f"{base}/pages/4").status_code == 422
    assert client.get(f"{base}/pages/0").status_code == 422
    assert client.get(f"{base}/image").status_code == 404


def test_broken_pdf_tells_the_reason() -> None:
    client, base = _open("a.pdf", b"%PDF-1.4 broken")
    response = client.get(f"{base}/preview")
    assert (response.status_code, response.json()["code"]) == (422, "CHAT_ATTACHMENT_UNREADABLE")


def test_broken_page_does_not_hide_the_other_pages() -> None:
    data = pdf_bytes(["Page one", "Page two"]).replace(b"[3 0 R 5 0 R]", b"[3 0 R 9 0 R]")
    client, base = _open("a.pdf", data)
    assert len(client.get(f"{base}/preview").json()["data"]["pages"]) == 2
    assert client.get(f"{base}/pages/1").status_code == 200
    broken = client.get(f"{base}/pages/2")
    assert (broken.status_code, broken.json()["code"]) == (422, "CHAT_ATTACHMENT_UNREADABLE")


@pytest.mark.parametrize(
    ("name", "data"), [("a.pdf", pdf_bytes(["One"])), ("a.docx", docx_bytes())]
)
def test_no_free_process_asks_to_try_again(
    monkeypatch: pytest.MonkeyPatch, name: str, data: bytes
) -> None:
    client, base = _open(name, data)
    with monkeypatch.context() as patch:
        patch.setattr(isolation, "_SLOTS", threading.BoundedSemaphore(1))
        patch.setattr(preview, "PREVIEW_WAIT_SECONDS", 0.2)
        with isolation._SLOTS:
            response = client.get(f"{base}/preview")
    assert (response.status_code, response.json()["code"]) == (503, "CHAT_ATTACHMENT_PREVIEW_BUSY")
    assert "質問" not in response.json()["message"]
    assert client.get(f"{base}/preview").status_code == 200


def test_image_and_text_show_the_original() -> None:
    picture = image_bytes("PNG", (40, 30))
    client, base = _open("a.png", picture)
    assert client.get(f"{base}/preview").json()["data"]["view"] == "image"
    image = client.get(f"{base}/image")
    assert image.content == picture and image.headers["content-type"] == "image/png"
    assert "sandbox" in image.headers["content-security-policy"]

    text = "見出し\r\n" + "あ" * TEXT_PAGE_CHARACTERS
    client, base = _open("a.txt", text.encode("cp932"))
    first = client.get(f"{base}/text").json()["data"]
    assert first["total"] == len(text) and first["previous_offset"] is None
    second = client.get(f"{base}/text", params={"offset": first["next_offset"]}).json()["data"]
    assert first["text"] + second["text"] == text
    assert (second["next_offset"], second["previous_offset"]) == (None, 0)


@pytest.mark.parametrize(
    ("name", "data"), [("a.docx", docx_bytes()), ("a.pptx", pptx_bytes())], ids=["word", "slides"]
)
def test_office_shows_the_text_that_was_read(name: str, data: bytes) -> None:
    client, base = _open(name, data)
    preview = client.get(f"{base}/preview").json()["data"]
    assert (preview["view"], preview["extracted"]) == ("text", True)
    assert client.get(f"{base}/text").json()["data"]["total"] > 0


def test_tables_show_the_rows_that_were_read_by_page() -> None:
    lines = ["品目,金額", *(f"品目{number},{number}" for number in range(1, 251))]
    client, base = _open("a.csv", "\n".join(lines).encode())
    preview = client.get(f"{base}/preview").json()["data"]
    assert (preview["view"], preview["extracted"]) == ("table", True)
    assert [(t["columns"], t["row_count"]) for t in preview["tables"]] == [(["品目", "金額"], 250)]
    last = client.get(f"{base}/rows", params={"offset": 200, "limit": 100}).json()["data"]
    assert (last["total"], len(last["rows"]), last["rows"][-1]) == (250, 50, ["品目250", "250"])
    assert client.get(f"{base}/rows", params={"table": 1}).status_code == 404

    client, base = _open("a.xlsx", xlsx_bytes())
    assert client.get(f"{base}/preview").json()["data"]["tables"]
    assert client.get(f"{base}/rows").json()["data"]["rows"]


def test_only_people_who_can_see_the_attachment_can_open_it() -> None:
    for viewer, status in ((BOB, 404), (ADMIN, 200)):
        client, base = _open("a.csv", b"col\n1\n", viewer)
        paths = ("preview", "rows", "text")
        assert {client.get(f"{base}/{path}").status_code for path in paths} == {status}
    client, base = _open("a.csv", b"col\n1\n")
    client.delete(base)
    assert client.get(f"{base}/preview").status_code == 404
