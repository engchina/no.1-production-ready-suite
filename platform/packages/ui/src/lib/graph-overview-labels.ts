import type { NodesStore, ViewportStore } from "@xyflow/react";

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Anchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

const GAP = 3;
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** 選択した名称から順に、点と他の名称に重ならない最寄りの位置を画面座標で探す。 */
export function placeOverviewLabels(anchors: readonly Anchor[], viewport: Box): Box[] {
  const occupied: Box[] = anchors.map(({ x, y }) => ({ left: x - GAP, right: x + GAP, top: y - GAP, bottom: y + GAP }));
  return anchors.map(({ x, y, width, height }) => {
    const natural = x - width / 2;
    const minX = viewport.left + GAP, maxX = Math.max(minX, viewport.right - width - GAP);
    const minY = viewport.top + GAP, maxY = Math.max(minY, viewport.bottom - height - GAP);
    let left = clamp(natural, minX, maxX);
    let top = clamp(y - height - 2 * GAP, minY, maxY);
    let nearest = Infinity;
    for (const candidate of [natural, x + 2 * GAP, x - width - 2 * GAP]) {
      const candidateLeft = clamp(candidate, minX, maxX);
      const preferred = candidate === natural ? y - height - 2 * GAP : y - height / 2;
      const column = occupied.filter(box => candidateLeft < box.right + GAP && candidateLeft + width + GAP > box.left)
        .sort((a, b) => a.top - b.top);
      // この列の空き区間だけを調べ、名称を点の近くに置く。
      let start = minY;
      function tryGap(end: number) {
        if (start > end) return;
        const candidateTop = clamp(preferred, start, end);
        const dx = x - clamp(x, candidateLeft, candidateLeft + width);
        const dy = y - clamp(y, candidateTop, candidateTop + height);
        const distance = dx * dx + dy * dy;
        if (distance < nearest) {
          nearest = distance;
          left = candidateLeft;
          top = candidateTop;
        }
      }
      for (const box of column) {
        tryGap(Math.min(maxY, box.top - GAP - height));
        start = Math.max(start, box.bottom + GAP);
        if (start > maxY) break;
      }
      tryGap(maxY);
    }
    const placed = { left, top, right: left + width, bottom: top + height };
    occupied.push(placed);
    return placed;
  });
}

/**
 * 先頭から順に、`occupied`（点・名称・選んだ線のラベル）にも、先に残したラベルにも重ならないものだけを残す。
 * 戻り値は `labels` と同じ並びで、残すものが true（#6081）。
 */
export function keepClearLabels(labels: readonly Box[], occupied: readonly Box[]): boolean[] {
  const taken = [...occupied];
  return labels.map(label => {
    if (taken.some(box => label.left < box.right && label.right > box.left && label.top < box.bottom && label.bottom > box.top)) return false;
    taken.push(label);
    return true;
  });
}

export function arrangeOverviewLabels(canvas: HTMLElement, state: Pick<NodesStore, "nodeLookup"> & Pick<ViewportStore, "transform">) {
  const bounds = { left: 0, top: 0, right: canvas.clientWidth, bottom: canvas.clientHeight };
  const [panX, panY, zoom] = state.transform;
  const items = Array.from(canvas.querySelectorAll<HTMLElement>(".graph-overview-label")).flatMap(label => {
    const marker = label.parentElement;
    const frame = marker?.closest<HTMLElement>(".react-flow__node");
    const node = state.nodeLookup.get(frame?.dataset.id ?? "");
    if (!marker || !frame || !node) return [];
    // 全体表示の直後は DOM の変換が前の描画フレームの場合がある。同じ縮尺で全節点を投影する。
    const { positionAbsolute } = node.internals;
    const x = panX + (positionAbsolute.x + frame.offsetWidth / 2) * zoom;
    const y = panY + (positionAbsolute.y + frame.offsetHeight / 2) * zoom;
    if (x < 0 || x > bounds.right || y < 0 || y > bounds.bottom) return [];
    return [{ marker, x, y, width: label.offsetWidth, height: label.offsetHeight }];
  }).sort((a, b) => Number(b.marker.hasAttribute("data-selected")) - Number(a.marker.hasAttribute("data-selected")));
  const placements = placeOverviewLabels(items, bounds);
  items.forEach(({ marker, x, y, width }, index) => {
    const box = placements[index];
    marker.style.setProperty("--graph-label-x", (box.left + width / 2 - x) + "px");
    marker.style.setProperty("--graph-label-y", (box.top - y) + "px");
    const dx = clamp(x, box.left, box.right) - x, dy = clamp(y, box.top, box.bottom) - y;
    const length = Math.hypot(dx, dy);
    marker.style.setProperty("--graph-leader", (length > 9 ? length - GAP : 0) + "px");
    marker.style.setProperty("--graph-leader-angle", Math.atan2(dy, dx) + "rad");
  });

  // まとめた線の件数のラベル（`graph-edge-count`）は、総覧でも画面上の大きさを保つので、線が集まる所で重なる。
  // 点・名称・ほかの件数のラベルに重なるものに印を付け、CSS で隠す（選んだ線・ポインタを載せた線は出す。#6081）。
  // 点の大きさは react-flow.css の `.graph-overview-node` と同じ式。
  const radius = clamp(26 * zoom, 5, 14) / 2 + GAP;
  const dots = Array.from(canvas.querySelectorAll<HTMLElement>(".graph-overview-node")).flatMap(dot => {
    const frame = dot.closest<HTMLElement>(".react-flow__node");
    const node = state.nodeLookup.get(frame?.dataset.id ?? "");
    if (!frame || !node) return [];
    const x = panX + (node.internals.positionAbsolute.x + frame.offsetWidth / 2) * zoom;
    const y = panY + (node.internals.positionAbsolute.y + frame.offsetHeight / 2) * zoom;
    return [{ left: x - radius, right: x + radius, top: y - radius, bottom: y + radius }];
  });
  const counts = Array.from(canvas.querySelectorAll<SVGGElement>(".react-flow__edge.graph-edge-count .react-flow__edge-textwrapper")).flatMap(wrapper => {
    const background = wrapper.querySelector("rect");
    // 文字の大きさを測る前（React Flow が `visibility="hidden"` にしている間）は、大きさが分からないので待つ。
    if (!background || wrapper.getAttribute("visibility") === "hidden" || !wrapper.transform.baseVal.numberOfItems) return [];
    // ラベルの位置（flow の座標）だけを縮尺で投影する。文字と背景は中心を保って画面上の大きさへ戻している。
    const { e, f } = wrapper.transform.baseVal.getItem(0).matrix;
    const width = background.width.baseVal.value, height = background.height.baseVal.value;
    const x = panX + (e + background.x.baseVal.value + width / 2) * zoom;
    const y = panY + (f + background.y.baseVal.value + height / 2) * zoom;
    const box = { left: x - width / 2, right: x + width / 2, top: y - height / 2, bottom: y + height / 2 };
    return [{ wrapper, box, selected: Boolean(wrapper.closest(".react-flow__edge.selected")) }];
  });
  // 選んだ線のラベルは必ず出るので、先に場所を取る。
  const candidates = counts.filter(count => !count.selected);
  const kept = keepClearLabels(candidates.map(count => count.box), [...dots, ...placements, ...counts.filter(count => count.selected).map(count => count.box)]);
  candidates.forEach(({ wrapper }, index) => wrapper.toggleAttribute("data-graph-crowded", !kept[index]));
  for (const count of counts) if (count.selected) count.wrapper.removeAttribute("data-graph-crowded");
}
