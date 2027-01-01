"""撮影した画面に赤枠・番号・塗りつぶしを描き、規約の大きさに切り出す（#7620）。

規格の正本は docs/manuals/撮影規約.md。規格から外れる指定はエラーにする。

使い方:
  uv run --with pillow python docs/manuals/tools/annotate.py spec.json
  uv run --with pillow python docs/manuals/tools/annotate.py --self-test

spec.json（位置はすべて画面の CSS px で [x, y, 幅, 高さ]）:
  [{"src": "raw/01.png", "out": "img/01.png", "kind": "operation",
    "crop": [300, 120, 840, 520],
    "marks": [[320, 200, 180, 36]],
    "fills": [[20, 1000, 200, 40]]}]

kind は operation（操作図。crop が必須）か overview（全体図。画面全体）。
marks は本文で説明する順に並べる（番号 1, 2, 3… が付く）。
"""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

VIEW = (1426, 1070)  # 撮影する画面の大きさ（CSS px）
MIN_VIEW_WIDTH = 1180  # 横に長い表が切り出しに収まらないときだけ、ここまで幅を狭めて撮る
SCALE = 3  # 画素の倍率（deviceScaleFactor）
MAX_CROP = (840, 670)  # B5 の本文幅 148 mm・高さ 118 mm。14 px の文字が 7 pt になる
MAX_MARKS = 5
RED = (232, 32, 42)
FILL = (71, 85, 105)
SUPERSAMPLE = 2
FONTS = (
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
)

type Box = tuple[float, float, float, float]


def _font(size: int) -> ImageFont.FreeTypeFont:
    path = next((path for path in FONTS if Path(path).exists()), None)
    if path is None:
        raise SystemExit("番号の字体がありません（fonts-noto-cjk か fonts-dejavu を入れる）")
    return ImageFont.truetype(path, size)


def _check(spec: dict[str, Any], size: tuple[int, int]) -> Box:
    """規格から外れる指定を止め、切り出す範囲を返す。"""
    name = spec["out"]
    view = (size[0] / SCALE, size[1] / SCALE)
    if not MIN_VIEW_WIDTH <= view[0] <= VIEW[0] or view[1] != VIEW[1]:
        raise ValueError(
            f"{name}: 元の画像は {VIEW[0]}×{VIEW[1]} の {SCALE} 倍で撮る（今は {size}）"
        )
    if len(spec.get("marks", [])) > MAX_MARKS:
        raise ValueError(f"{name}: 赤枠は {MAX_MARKS} つまで。図を分ける")
    if spec["kind"] == "overview":
        return (0, 0, *view)
    x, y, width, height = spec["crop"]
    if width > MAX_CROP[0] or height > MAX_CROP[1]:
        raise ValueError(f"{name}: 切り出しは {MAX_CROP[0]}×{MAX_CROP[1]} まで。図を分ける")
    if x < 0 or y < 0 or x + width > view[0] or y + height > view[1]:
        raise ValueError(f"{name}: 切り出しが画面の外に出ている")
    for mark in spec.get("marks", []):
        if not (x <= mark[0] and mark[0] + mark[2] <= x + width) or not (
            y <= mark[1] and mark[1] + mark[3] <= y + height
        ):
            raise ValueError(f"{name}: 赤枠 {mark} が切り出しの外に出ている")
    return (x, y, width, height)


def render(spec: dict[str, Any], base: Path) -> Path:
    image = Image.open(base / spec["src"]).convert("RGB")
    x, y, width, height = _check(spec, image.size)
    # 塗りつぶしは不透明。元の画素を残さない。
    draw = ImageDraw.Draw(image)
    for left, top, w, h in spec.get("fills", []):
        draw.rectangle([v * SCALE for v in (left, top, left + w, top + h)], fill=FILL)
    image = image.crop((x * SCALE, y * SCALE, (x + width) * SCALE, (y + height) * SCALE))

    # 全体図は小さく刷られるので、枠と番号をその分だけ大きくする。
    zoom = max(1.0, width / MAX_CROP[0]) * SCALE * SUPERSAMPLE
    unit = SCALE * SUPERSAMPLE
    layer = Image.new("RGBA", (image.width * SUPERSAMPLE, image.height * SUPERSAMPLE))
    draw = ImageDraw.Draw(layer)
    boxes = []
    for left, top, w, h in spec.get("marks", []):
        pad, edge = 4 * zoom, 2 * zoom
        box = (
            max(edge, (left - x) * unit - pad),
            max(edge, (top - y) * unit - pad),
            min(layer.width - edge, (left - x + w) * unit + pad),
            min(layer.height - edge, (top - y + h) * unit + pad),
        )
        boxes.append(box)
        draw.rounded_rectangle(box, radius=6 * zoom, outline=RED, width=round(2.5 * zoom))
    radius = 12 * zoom
    font = _font(round(15 * zoom))
    for number, box in enumerate(boxes, 1):
        # 番号は枠の左上の角の外側に置き、中の文字を隠さない。端では内側へ寄せる。
        cx = max(radius + zoom, box[0] - radius * 0.6)
        cy = max(radius + zoom, box[1] - radius * 0.6)
        draw.ellipse(
            [cx - radius, cy - radius, cx + radius, cy + radius],
            fill=RED,
            outline="white",
            width=round(1.5 * zoom),
        )
        draw.text((cx, cy), str(number), font=font, fill="white", anchor="mm")
    layer = layer.resize(image.size, Image.Resampling.LANCZOS)
    image.paste(layer, mask=layer)

    out: Path = base / spec["out"]
    out.parent.mkdir(parents=True, exist_ok=True)
    image.save(out, optimize=True, dpi=(image.width / (width * 148 / 840 / 25.4),) * 2)
    return out


def self_test() -> None:
    with tempfile.TemporaryDirectory() as directory:
        base = Path(directory)
        raw = Image.new("RGB", (VIEW[0] * SCALE, VIEW[1] * SCALE), "white")
        raw.save(base / "raw.png")
        spec: dict[str, Any] = {
            "src": "raw.png",
            "out": "out.png",
            "kind": "operation",
            "crop": [100, 100, 840, 600],
            "marks": [[200, 200, 100, 40]],
            "fills": [[400, 400, 100, 40]],
        }
        image = Image.open(render(spec, base)).convert("RGB")
        assert image.size == (2520, 1800)
        assert image.getpixel((350 * SCALE, 320 * SCALE)) == FILL
        assert image.getpixel((150 * SCALE, 120 * SCALE)) == (255, 255, 255)
        assert image.getpixel((150 * SCALE, 97 * SCALE)) == RED
        overview = {**spec, "kind": "overview"}
        assert Image.open(render(overview, base)).size == raw.size
        Image.new("RGB", (1179 * SCALE, VIEW[1] * SCALE)).save(base / "narrow.png")
        for bad in (
            {"src": "narrow.png"},
            {"crop": [0, 0, 841, 600]},
            {"crop": [0, 0, 840, 671]},
            {"crop": [700, 0, 840, 600]},
            {"marks": [[0, 0, 10, 10]]},
            {"marks": [[200, 200, 10, 10]] * 6},
        ):
            try:
                render({**spec, **bad}, base)
            except ValueError:
                continue
            raise AssertionError(f"規格外の指定が通った: {bad}")
    print("self-test OK")


def main() -> None:
    if sys.argv[1:] == ["--self-test"]:
        self_test()
        return
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    path = Path(sys.argv[1])
    for spec in json.loads(path.read_text(encoding="utf-8")):
        print(render(spec, path.parent))


if __name__ == "__main__":
    main()
