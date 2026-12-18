"""pdfium rendering の挙動を保護するテスト。"""

import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from rag_engine.parsing.rendering import get_pdf_page_count, pdf_text_lines_in_bbox, render_pdf_pages


class _FakeImage:
    size = (200, 100)

    def convert(self, mode: str) -> "_FakeImage":
        if mode != "RGB":
            raise AssertionError(mode)
        return self

    def save(self, path: str | Path) -> None:
        Path(path).write_bytes(b"png")


class _FakeBitmap:
    def __init__(self) -> None:
        self.closed = False

    def to_pil(self) -> _FakeImage:
        return _FakeImage()

    def close(self) -> None:
        self.closed = True


class _FakeTextPage:
    def __init__(self, text: str = "行1\n行2\n行3") -> None:
        self.closed = False
        self.text = text

    def get_text_range(self) -> str:
        return self.text

    def get_text_bounded(self, *, left: float, bottom: float, right: float, top: float) -> str:
        if bottom > top:
            raise AssertionError((bottom, top))
        return "行2\n行3の途中"

    def close(self) -> None:
        self.closed = True


class _FakePage:
    def __init__(self) -> None:
        self.closed = False
        self.bitmap: _FakeBitmap | None = None
        self.textpage: _FakeTextPage | None = None

    def get_height(self) -> float:
        return 50.0

    def get_textpage(self) -> _FakeTextPage:
        self.textpage = _FakeTextPage()
        return self.textpage

    def get_size(self) -> tuple[float, float]:
        return (100.0, 50.0)

    def render(self, *, scale: float, rotation: int) -> _FakeBitmap:
        if scale != 2.0 or rotation != 0:
            raise AssertionError((scale, rotation))
        self.bitmap = _FakeBitmap()
        return self.bitmap

    def close(self) -> None:
        self.closed = True


class _FakeDocument:
    instances: list["_FakeDocument"] = []

    def __init__(self, path: str | Path) -> None:
        self.path = path
        self.closed = False
        self.pages = [_FakePage(), _FakePage()]
        self.instances.append(self)

    def __len__(self) -> int:
        return len(self.pages)

    def __getitem__(self, index: int) -> _FakePage:
        return self.pages[index]

    def close(self) -> None:
        self.closed = True


class PdfiumRenderingTests(unittest.TestCase):
    def setUp(self) -> None:
        _FakeDocument.instances.clear()
        self.pdfium = SimpleNamespace(PdfDocument=_FakeDocument)

    def test_get_pdf_page_count_closes_document(self) -> None:
        with patch("rag_engine.parsing.rendering._import_pdfium", return_value=self.pdfium):
            self.assertEqual(get_pdf_page_count("sample.pdf"), 2)

        self.assertTrue(_FakeDocument.instances[0].closed)

    def test_render_pdf_pages_uses_pdfium_dimensions_and_closes_resources(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with patch("rag_engine.parsing.rendering._import_pdfium", return_value=self.pdfium):
                pages = render_pdf_pages("sample.pdf", [1], tmp, dpi=144)

            self.assertTrue(Path(pages[0].image_path).exists())

        document = _FakeDocument.instances[0]
        page = document.pages[0]
        self.assertEqual((pages[0].width, pages[0].height), (200, 100))
        self.assertEqual((pages[0].pdf_width, pages[0].pdf_height), (100.0, 50.0))
        assert page.bitmap is not None
        self.assertTrue(page.bitmap.closed)
        self.assertTrue(page.closed)
        self.assertTrue(document.closed)

    def test_pdf_text_lines_in_bbox_closes_page_and_textpage(self) -> None:
        # render_pdf_pages と同じく page / textpage を明示的に閉じる (#791)。
        with patch("rag_engine.parsing.rendering._import_pdfium", return_value=self.pdfium):
            lines = pdf_text_lines_in_bbox("source.pdf", 2, {"l": 1, "t": 40, "r": 90, "b": 10, "coord_origin": "TOPLEFT"})

        self.assertEqual(lines, ["行2"])
        document = _FakeDocument.instances[-1]
        page = document.pages[1]
        assert page.textpage is not None
        self.assertTrue(page.textpage.closed)
        self.assertTrue(page.closed)
        self.assertTrue(document.closed)

    def test_pdf_text_lines_in_bbox_closes_resources_on_error(self) -> None:
        with patch("rag_engine.parsing.rendering._import_pdfium", return_value=self.pdfium), self.assertRaises(KeyError):
            pdf_text_lines_in_bbox("source.pdf", 1, {"l": 1, "t": 40})  # r / b が無い

        page = _FakeDocument.instances[-1].pages[0]
        self.assertTrue(page.closed)
        self.assertTrue(_FakeDocument.instances[-1].closed)


if __name__ == "__main__":
    unittest.main()
