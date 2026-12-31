/**
 * 回答のグラフを PNG にする（#7298）。画面が明暗のどちらでも、白い地に明るい配色で書き出す（OS の強制カラーモード
 * だけは、利用者が選んだ色のまま。系列は模様・印・番号で見分けられる）。
 *
 * 写しを明るい配色の見えない枠に置いて、色と文字の位置を画面と同じ計算で確かめる。形は SVG の画像として、文字は
 * canvas に直接描く（画像にした SVG は、画面の色の変数と書体を使えない）。
 */

const SCALE = 2;
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/** `parts`（見出し・凡例・グラフ）を上から順に並べた PNG。`width` は画面でのグラフの幅。 */
export async function chartPng(parts: readonly Element[], width: number): Promise<Blob> {
  const frame = document.createElement("div");
  frame.dataset.theme = "light";
  frame.className = "invisible fixed left-0 top-0 box-content w-max space-y-action bg-surface p-block";
  frame.style.maxWidth = `${width}px`;
  frame.append(...parts.map((part) => part.cloneNode(true)));
  document.body.append(frame);
  try {
    const { shapes, texts, background, size } = readFrame(frame);
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(shapes))}`;
    await image.decode();

    const canvas = document.createElement("canvas");
    canvas.width = size.width * SCALE;
    canvas.height = size.height * SCALE;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas 2d context is unavailable");
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const text of texts) {
      context.setTransform(SCALE, 0, 0, SCALE, text.left * SCALE, text.top * SCALE);
      if (text.matrix) context.transform(text.matrix.a, text.matrix.b, text.matrix.c, text.matrix.d, text.matrix.e, text.matrix.f);
      context.font = text.font;
      context.fillStyle = text.color;
      context.textAlign = text.align;
      // HTML の文字は枠の上端の位置しか分からないので、書体の高さから文字の下の線を求める。
      context.fillText(text.value, text.x, text.y ?? context.measureText(text.value).fontBoundingBoxAscent);
    }
    return await new Promise((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("canvas.toBlob returned null"))), "image/png")
    );
  } finally {
    frame.remove();
  }
}

interface ChartText {
  value: string;
  font: string;
  color: string;
  align: CanvasTextAlign;
  /** 文字を置く枠の左上（画像の左上から）と、その中の位置。`y` が無ければ `top` は文字の上端。 */
  left: number;
  top: number;
  x: number;
  y?: number;
  matrix?: DOMMatrix;
}

const ALIGN: Record<string, CanvasTextAlign> = { start: "start", middle: "center", end: "end" };

function textStyle(element: Element) {
  const style = getComputedStyle(element);
  return { font: `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`, style };
}

/** 枠の中の形（1 つの SVG にまとめる）と文字を、決まった色と位置で取り出す。 */
function readFrame(frame: HTMLElement) {
  const origin = frame.getBoundingClientRect();
  const size = { width: Math.ceil(origin.width), height: Math.ceil(origin.height) };
  const background = getComputedStyle(frame).backgroundColor;
  const texts: ChartText[] = [];

  const walker = document.createTreeWalker(frame, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.parentElement || node.parentElement.closest("svg")) continue;
    const { font, style } = textStyle(node.parentElement);
    for (const line of textLines(node)) {
      texts.push({ value: line.value, font, color: style.color, align: "start", left: line.left - origin.left, top: line.top - origin.top, x: 0 });
    }
  }

  const shapes = document.createElementNS(SVG_NAMESPACE, "svg");
  shapes.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
  shapes.setAttribute("width", String(size.width * SCALE));
  shapes.setAttribute("height", String(size.height * SCALE));
  for (const svg of Array.from(frame.querySelectorAll("svg"))) {
    const box = svg.getBoundingClientRect();
    const [left, top] = [box.left - origin.left, box.top - origin.top];
    for (const text of Array.from(svg.querySelectorAll("text"))) {
      const { font, style } = textStyle(text);
      texts.push({
        value: text.textContent ?? "",
        font,
        color: style.fill,
        align: ALIGN[style.textAnchor] ?? "start",
        left,
        top,
        x: Number(text.getAttribute("x")),
        y: Number(text.getAttribute("y")),
        matrix: text.transform.baseVal.consolidate()?.matrix,
      });
    }
    for (const shape of Array.from(svg.querySelectorAll("[fill], [stroke]"))) {
      const style = getComputedStyle(shape);
      shape.setAttribute("fill", style.fill);
      shape.setAttribute("stroke", style.stroke);
    }
    // 移さずに写す（枠から外すと、残りの並びが詰まって位置がずれる）。
    const copy = svg.cloneNode(true) as SVGSVGElement;
    copy.querySelectorAll("text").forEach((text) => text.remove());
    copy.setAttribute("x", String(left));
    copy.setAttribute("y", String(top));
    shapes.append(copy);
  }
  return { shapes, texts, background, size };
}

/** 折り返した行ごとの文字と位置。 */
function textLines(node: Text) {
  const range = document.createRange();
  const lines: { value: string; left: number; top: number }[] = [];
  let offset = 0;
  for (const character of node.data) {
    range.setStart(node, offset);
    offset += character.length;
    range.setEnd(node, offset);
    const { left, top } = range.getBoundingClientRect();
    const line = lines.at(-1);
    if (line && Math.abs(line.top - top) < 1) line.value += character;
    else lines.push({ value: character, left, top });
  }
  return lines;
}
