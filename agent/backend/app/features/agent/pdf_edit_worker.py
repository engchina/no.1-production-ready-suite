"""既存の PDF を加工する子の process（`pdf_edit` が起動する。#7198）。

外から来た PDF を開くので、Agent のサーバーの process と分け、読むのは標準ライブラリと `pypdf`
だけにする（`app` を import しない。設定・接続情報を持たない）。作業のフォルダを 1 つ受け取り、
中の `spec.json`・`source-<番号>.pdf`・`watermark.pdf` を読んで、`output-<番号>.pdf` と
`result.json` を書く。

`result.json` は、できたもの（`pages`: ファイルごとの [元の指定の番号, ページの数]、`signed`:
電子署名のあるファイルの番号）か、断った理由（`error`: `code` と番号）。

ページを開く・写す途中の例外は、そのファイルを読めないものとして断る（`pypdf` は壊れた PDF を
さまざまな例外にする）。
"""

from __future__ import annotations

import json
import math
import resource
import sys
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from errno import EFBIG
from pathlib import Path
from typing import Any
from uuid import uuid4

from pypdf import PageObject, PdfReader, PdfWriter
from pypdf.generic import (
    ArrayObject,
    DictionaryObject,
    FloatObject,
    NameObject,
    NullObject,
    NumberObject,
    StreamObject,
)

# 透かしの体裁: 濃さ、対角線に対する文字の幅、短い辺に対する文字の高さの上限。
WATERMARK_OPACITY = 0.2
WATERMARK_WIDTH_RATIO = 0.7
WATERMARK_HEIGHT_RATIO = 0.18
# 文字の高さに対する、baseline から文字の中央までの割合。
_MIDDLE_OF_TEXT = 0.36


class EditError(Exception):
    """加工を断る理由（`code` と、理由に付ける番号）。"""

    def __init__(self, code: str, **detail: int) -> None:
        super().__init__(code)
        self.result: dict[str, Any] = {"code": code, **detail}


@contextmanager
def _reading(source: int) -> Iterator[None]:
    try:
        yield
    except (EditError, MemoryError):
        raise
    except Exception as exc:  # 壊れた PDF は pypdf がさまざまな例外にする
        raise EditError("unreadable", source=source) from exc


def _is_signed(reader: PdfReader) -> bool:
    """値の入った電子署名の欄があるか。"""
    if "/Perms" in reader.root_object:
        return True
    return any(
        field.get("/FT") == "/Sig" and field.get("/V") is not None
        for field in (reader.get_fields() or {}).values()
    )


# 文書の中のリンク（注釈・行き先のページの番号・表示のしかた）。
_Link = tuple[DictionaryObject, int, list[Any]]

# リンクの注釈から写す項目。ほかは、ページやほかの注釈を指して、取り除いたページまで写しうる。
_LINK_KEYS = [
    "/Type",
    "/Subtype",
    "/Rect",
    "/QuadPoints",
    "/Border",
    "/BS",
    "/C",
    "/H",
    "/F",
    "/Contents",
    "/NM",
    "/M",
    "/AP",
    "/AS",
    "/OC",
]


class _Destinations:
    """文書の中の行き先（リンクとしおり）を、名前ではなくページで読む。

    `append` に任せると、一緒に写さなかったページへのリンクが消え、別のファイルに同じ名前の
    行き先があるとそちらへ飛ぶ。
    """

    def __init__(self, reader: PdfReader) -> None:
        self._reader = reader
        self._named = reader.named_destinations
        self._numbers = {
            page.indirect_reference.idnum: number
            for number, page in enumerate(reader.pages)
            if page.indirect_reference is not None
        }

    @staticmethod
    def _internal(node: DictionaryObject) -> Any:
        """文書の中の行き先（書かれたまま）。Web などへのリンクは None。"""
        if "/Dest" in node:
            return node["/Dest"]
        action = node.get("/A", NullObject()).get_object()
        if isinstance(action, DictionaryObject) and action.get("/S") == "/GoTo":
            return action["/D"] if "/D" in action else NullObject()
        return None

    def _resolve(self, value: Any) -> tuple[int, list[Any]] | None:
        if isinstance(value, (str, bytes)):
            named = self._named.get(str(value))
            value = named.dest_array if named is not None else None
        elif isinstance(value, DictionaryObject):
            value = value.get("/D", NullObject()).get_object()
        if not isinstance(value, ArrayObject) or not value:
            return None
        page = value[0]
        if isinstance(page, int):
            number = int(page) if 0 <= page < len(self._reader.pages) else None
        else:
            # ファイルに直接書かれた null などは、この属性を持たない。
            reference = getattr(page, "indirect_reference", None)
            number = self._numbers.get(reference.idnum) if reference is not None else None
        return None if number is None else (number, list(value[1:]))

    def take_links(self) -> dict[int, list[_Link]]:
        """文書の中のリンクをページから外して返す（並べ終えてから `_add_links` が付ける）。"""
        links: dict[int, list[_Link]] = {}
        for number, page in enumerate(self._reader.pages):
            annotations = page.get("/Annots", NullObject()).get_object()
            if not isinstance(annotations, ArrayObject):
                continue
            rest = ArrayObject()
            for item in annotations:
                annotation = item.get_object()
                target = None
                if isinstance(annotation, DictionaryObject) and (
                    annotation.get("/Subtype") == "/Link"
                ):
                    target = self._internal(annotation)
                if target is None:
                    rest.append(item)
                elif (found := self._resolve(target)) is not None:
                    links.setdefault(number, []).append((annotation, *found))
            page[NameObject("/Annots")] = rest
        return links

    def fix_outline(self, items: Sequence[Any] | None = None) -> None:
        """しおりの行き先を、名前ではなくページで書く。"""
        for item in self._reader.outline if items is None else items:
            if isinstance(item, list):
                self.fix_outline(item)
                continue
            node = item.node
            if node is None or (target := self._internal(node)) is None:
                continue
            for name in ("/A", "/Dest"):
                node.pop(name, None)
            if (found := self._resolve(target)) is not None:
                page = self._reader.pages[found[0]].indirect_reference
                node[NameObject("/Dest")] = ArrayObject([page, *found[1]])


class _Sources:
    def __init__(self, paths: Sequence[Path]) -> None:
        self.readers: list[PdfReader] = []
        self.counts: list[int] = []
        self.signed: list[int] = []
        self.links: list[dict[int, list[_Link]]] = []
        names: set[str] = set()
        for index, path in enumerate(paths):
            with _reading(index):
                reader = PdfReader(path)
                if reader.is_encrypted:
                    raise EditError("encrypted", source=index)
                count = len(reader.pages)
                if count == 0:
                    raise EditError("unreadable", source=index)
                if _is_signed(reader):
                    self.signed.append(index)
                # 別のファイルに同じ名前の入力欄があると、片方の値がもう片方に出る。
                fields = {name.split(".")[0] for name in reader.get_fields() or {}}
                if fields & names:
                    reader.add_form_topname(f"file{index + 1}")
                names |= fields
                destinations = _Destinations(reader)
                self.links.append(destinations.take_links())
                destinations.fix_outline()
            self.readers.append(reader)
            self.counts.append(count)


def _pages(
    ranges: Sequence[Sequence[int | None]] | None, count: int, error: EditError
) -> list[int]:
    """ページの範囲（1 から数えた [最初, 最後]。最後の null は末尾まで）を、0 からの番号にする。"""
    if ranges is None:
        return list(range(count))
    pages: list[int] = []
    for first, last in ranges:
        end = count if last is None else last
        if first is None or not 1 <= first <= end <= count:
            raise error
        pages.extend(range(first - 1, end))
    return pages


class _Watermark:
    """透かしの文字だけのページ（中央寄せの 1 行）を、ほかのページに重ねる。"""

    def __init__(self, path: Path) -> None:
        self._page = PdfReader(path).pages[0]
        runs: list[tuple[float, float, float]] = []

        def visit(text: str, _cm: Any, matrix: Any, _font: Any, size: float) -> None:
            if text.strip():
                runs.append((float(matrix[4]), float(matrix[5]), float(size)))

        self._page.extract_text(visitor_text=visit)
        if not runs:
            raise EditError("watermark_empty")
        self._height = max(size for _, _, size in runs)
        self._x = float(self._page.mediabox.width) / 2
        self._width = 2 * (self._x - min(x for x, _, _ in runs))
        self._y = runs[0][1] + self._height * _MIDDLE_OF_TEXT
        # ページの resources の名前と重ならない名前（透かしを重ねて入れても、前の透かしが残る）。
        self._name = f"PrWatermark{uuid4().hex[:12]}"

    def stamp(self, writer: PdfWriter, pages: Sequence[PageObject]) -> None:
        contents = self._page.get_contents()
        form = StreamObject()
        form.set_data(contents.get_data() if contents is not None else b"")
        form.update(
            {
                NameObject("/Type"): NameObject("/XObject"),
                NameObject("/Subtype"): NameObject("/Form"),
                NameObject("/BBox"): ArrayObject(FloatObject(v) for v in self._page.mediabox),
                NameObject("/Resources"): self._page["/Resources"].clone(writer),
            }
        )
        state = DictionaryObject(
            {
                NameObject("/Type"): NameObject("/ExtGState"),
                NameObject("/ca"): FloatObject(WATERMARK_OPACITY),
                NameObject("/CA"): FloatObject(WATERMARK_OPACITY),
            }
        )
        shared = {"/XObject": writer._add_object(form), "/ExtGState": writer._add_object(state)}
        save = self._stream(writer, "q\n")
        for page in pages:
            resources = self._entry(page, "/Resources")
            for kind, item in shared.items():
                self._entry(resources, kind)[NameObject(f"/{self._name}")] = item
            matrix = " ".join(f"{value:.4f}" for value in self._matrix(page))
            draw = f"\nQ\nq /{self._name} gs {matrix} cm /{self._name} Do Q\n"
            # 元の内容を q・Q で囲み、座標の変換を透かしに引き継がせない。
            page[NameObject("/Contents")] = ArrayObject(
                [save, *self._content_streams(page), self._stream(writer, draw)]
            )

    @staticmethod
    def _stream(writer: PdfWriter, text: str) -> Any:
        stream = StreamObject()
        stream.set_data(text.encode("ascii"))
        return writer._add_object(stream)

    @staticmethod
    def _entry(owner: DictionaryObject, key: str) -> DictionaryObject:
        value = owner.get(key)
        value = value.get_object() if value is not None else None
        if not isinstance(value, DictionaryObject):
            value = DictionaryObject()
            owner[NameObject(key)] = value
        return value

    @staticmethod
    def _content_streams(page: PageObject) -> list[Any]:
        if page.get("/Contents") is None:
            return []
        raw = page.raw_get("/Contents")
        content = raw.get_object()
        if isinstance(content, ArrayObject):
            return list(content)
        return [raw] if isinstance(content, StreamObject) else []

    def _matrix(self, page: PageObject) -> tuple[float, ...]:
        """見えている向きの対角線に沿って、ページの中央に置く変換。"""
        box = page.cropbox
        width, height = float(box.width), float(box.height)
        turned = page.rotation % 180 == 90
        angle = math.atan2(width, height) if turned else math.atan2(height, width)
        # `/Rotate` は表示のときに時計回りに回すので、その分だけ先に逆へ回しておく。
        angle += math.radians(page.rotation % 360)
        scale = min(
            WATERMARK_WIDTH_RATIO * math.hypot(width, height) / self._width,
            WATERMARK_HEIGHT_RATIO * min(width, height) / self._height,
        )
        a, b = scale * math.cos(angle), scale * math.sin(angle)
        x = float(box.left) + width / 2 - (a * self._x - b * self._y)
        y = float(box.bottom) + height / 2 - (b * self._x + a * self._y)
        return a, b, -b, a, x, y


# 1 ページの加工（ファイルの番号・ページ・回す角度・透かしを入れるか）。
_Step = tuple[int, int, int, bool]


def _plan(item: dict[str, Any], number: int, sources: _Sources, marks: Any) -> list[_Step]:
    chosen: list[tuple[int, int, int]] = []
    for part, content in enumerate(item["parts"]):
        source = content["source"]
        count = sources.counts[source]
        error = EditError("page_out_of_range", file=number, part=part, page_count=count)
        chosen += [
            (source, page, content["rotate"]) for page in _pages(content["pages"], count, error)
        ]
    if marks is None:
        return [(*step, False) for step in chosen]
    error = EditError("watermark_out_of_range", file=number, page_count=len(chosen))
    marked = set(_pages(marks["pages"], len(chosen), error))
    return [(*step, index in marked) for index, step in enumerate(chosen)]


def _copy_layers(writer: PdfWriter, reader: PdfReader) -> None:
    """レイヤーの表示の設定を足す（`append` は写さず、隠したレイヤーが見えてしまう）。

    ページと一緒に写したレイヤーは、`clone` が同じ写しを指す。設定はファイルに 1 つだけなので、
    既定で隠すレイヤーを `/OFF` にそろえてつなぐ。
    """
    layers = reader.root_object.get("/OCProperties")
    if layers is None:
        return
    copied: Any = layers.get_object().clone(writer)
    config = copied["/D"].get_object()
    groups = copied["/OCGs"].get_object()
    lists = {
        name: list(config[name].get_object())
        for name in ("/ON", "/OFF", "/Order", "/AS", "/RBGroups", "/Locked")
        if name in config
    }
    shown = lists.pop("/ON", [])
    if config.get("/BaseState") == "/OFF":
        lists["/OFF"] = [group for group in groups if group not in shown]
    if "/OCProperties" not in writer.root_object:
        writer.root_object[NameObject("/OCProperties")] = DictionaryObject(
            {NameObject("/OCGs"): ArrayObject(), NameObject("/D"): DictionaryObject()}
        )
    merged: Any = writer.root_object["/OCProperties"]
    merged["/OCGs"].extend(groups)
    for name, values in lists.items():
        merged["/D"].setdefault(NameObject(name), ArrayObject()).extend(values)


def _add_links(writer: PdfWriter, steps: Sequence[_Step], sources: _Sources) -> None:
    """文書の中のリンクを、できた PDF のページにつなぐ（行き先のページが無いものは付けない）。

    同じページが何度も出るときは、同じ回のページへつなぐ（2 部目のリンクは 2 部目のページへ）。
    """
    places: dict[tuple[int, int], list[int]] = {}
    turns: list[int] = []
    for index, step in enumerate(steps):
        same = places.setdefault(step[:2], [])
        turns.append(len(same))
        same.append(index)
    for (source, number, _, _), turn, page in zip(steps, turns, writer.pages, strict=True):
        with _reading(source):
            for annotation, target, view in sources.links[source].get(number, ()):
                found = places.get((source, target))
                if found is None:
                    continue
                place = found[turn] if turn < len(found) else found[0]
                link = DictionaryObject(
                    {
                        NameObject(name): value.clone(writer)
                        for name, value in annotation.items()
                        if name in _LINK_KEYS
                    }
                )
                link[NameObject("/P")] = page.indirect_reference
                link[NameObject("/Dest")] = ArrayObject(
                    [writer.pages[place].indirect_reference, *(item.clone(writer) for item in view)]
                )
                if "/Annots" not in page:
                    page[NameObject("/Annots")] = ArrayObject()
                annotations: Any = page["/Annots"]
                annotations.append(writer._add_object(link))


def _build(steps: Sequence[_Step], sources: _Sources, watermark: _Watermark | None) -> PdfWriter:
    writer = PdfWriter()
    start = 0
    while start < len(steps):
        source = steps[start][0]
        pages: list[int] = []
        # 続くページをまとめて写す（同じページの 2 回目は、別のページとして写す）。
        for other, page, _, _ in steps[start:]:
            if other != source or page in pages:
                break
            pages.append(page)
        with _reading(source):
            writer.append(sources.readers[source], pages=pages)
            for index in range(start, start + len(pages)):
                if rotate := steps[index][2]:
                    written = writer.pages[index]
                    written[NameObject("/Rotate")] = NumberObject((written.rotation + rotate) % 360)
        start += len(pages)
    _add_links(writer, steps, sources)
    for source in dict.fromkeys(step[0] for step in steps):
        with _reading(source):
            _copy_layers(writer, sources.readers[source])
    if watermark is not None:
        watermark.stamp(writer, [writer.pages[i] for i, step in enumerate(steps) if step[3]])
    return writer


def edit(folder: Path, spec: dict[str, Any]) -> dict[str, Any]:
    sources = _Sources([folder / f"source-{index}.pdf" for index in range(spec["sources"])])
    marks = spec["watermark"]
    watermark = _Watermark(folder / "watermark.pdf") if marks is not None else None
    plans: list[tuple[int, list[_Step]]] = []
    for number, item in enumerate(spec["files"]):
        steps = _plan(item, number, sources, marks)
        size = item["split_every"] or len(steps)
        plans += [(number, steps[at : at + size]) for at in range(0, len(steps), size)]
    if sum(len(steps) for _, steps in plans) > spec["max_pages"]:
        raise EditError("too_many_pages")
    total = 0
    for index, (_, steps) in enumerate(plans):
        path = folder / f"output-{index}.pdf"
        _build(steps, sources, watermark).write(path)
        total += path.stat().st_size
        if total > spec["max_total_bytes"]:
            raise EditError("too_large")
        if len(PdfReader(path).pages) != len(steps):
            raise EditError("failed")
    return {"pages": [[number, len(steps)] for number, steps in plans], "signed": sources.signed}


def main(folder: Path) -> None:
    spec = json.loads((folder / "spec.json").read_text(encoding="utf-8"))
    limits = {
        resource.RLIMIT_AS: spec["max_memory_bytes"],
        resource.RLIMIT_CPU: spec["max_cpu_seconds"],
        resource.RLIMIT_FSIZE: spec["max_file_bytes"],
        resource.RLIMIT_CORE: 0,
    }
    for kind, value in limits.items():
        resource.setrlimit(kind, (value, value))
    try:
        result = edit(folder, spec)
    except EditError as exc:
        result = {"error": exc.result}
    except MemoryError:
        result = {"error": {"code": "too_large"}}
    except OSError as exc:
        # 1 つのファイルの上限（RLIMIT_FSIZE）を超えて書いた。
        result = {"error": {"code": "too_large" if exc.errno == EFBIG else "failed"}}
    except Exception as exc:  # 理由は呼び出し側のログに残す（値は含めない）
        result = {"error": {"code": "failed", "type": type(exc).__name__}}
    (folder / "result.json").write_text(json.dumps(result), encoding="utf-8")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
