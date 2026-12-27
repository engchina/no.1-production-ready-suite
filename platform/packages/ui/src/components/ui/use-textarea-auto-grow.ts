import { useLayoutEffect, useRef } from "react";

/**
 * 今の内容に合う高さを欄に付け、その値を返す。最小は `rows` の高さ、上限は CSS の `max-h-*`。
 * 上限を超える間だけ欄の中でスクロールする。高さは inline の px で持ち、`max-height` は測るときだけ効かせる
 * （つまみでは上限より大きくできる）。
 */
function fitHeight(node: HTMLTextAreaElement): string {
  const { style } = node;
  // 画面に出ていない間は測れない。出たときに ResizeObserver が測り直す。
  if (node.offsetWidth === 0) return style.height;
  // 測る間に欄が縮んでも外側の並びを動かさない（会話の欄が一瞬伸びると、そのスクロール位置が末尾から外れる）。
  const box = node.parentElement;
  if (box) box.style.height = getComputedStyle(box).height;
  // 測る間は折り返しが減って中身が短くなり、欄の中のスクロールが上へ戻る。書いている行が隠れないように後で戻す。
  const { scrollTop } = node;
  // スクロールバーの幅で折り返しが変わらないように、隠して測る。
  style.overflowY = "hidden";
  style.maxHeight = "";
  style.height = "";
  const contentHeight = node.scrollHeight;
  if (contentHeight > node.offsetHeight) style.height = `${contentHeight}px`;
  const height = getComputedStyle(node).height;
  style.overflowY = contentHeight > Number.parseFloat(height) + 1 ? "auto" : "hidden";
  style.height = height;
  style.maxHeight = "none";
  node.scrollTop = scrollTop;
  if (box) box.style.height = "";
  // ブラウザーは書いた値を丸めて持つので、読み直した値を比べる相手にする。
  return style.height;
}

/**
 * 複数行の入力欄の高さを、入力の量に合わせる（`TextareaField` の `autoGrow`。#7299）。
 *
 * - 値が変わるたびに測るので、入力・削除・貼り付け・日本語の変換中・プログラムからの変更（質問テンプレートの挿入、
 *   送信の後の空、下書きの復元）を同じに扱う。欄の幅・画面の大きさが変わったときも測り直す。
 * - 自動と手動の優先: つまみで高さを変えたら、**欄が空になるまで**（送信など）その高さを保つ。空になったら自動に戻る。
 *   手動かどうかは、inline の高さが自動で付けた値と違うことで分かる（つまみは inline の高さを書き換える）。
 * - CSS の `field-sizing: content` は使わない（対応しないブラウザーがある。計算を 1 つだけにする）。
 */
export function useTextareaAutoGrow(node: HTMLTextAreaElement | null, enabled: boolean, value: unknown) {
  const autoHeightRef = useRef("");

  useLayoutEffect(() => {
    if (!enabled || !node) return;
    if (value === "" || node.style.height === autoHeightRef.current) autoHeightRef.current = fitHeight(node);
  }, [node, enabled, value]);

  useLayoutEffect(() => {
    if (!enabled || !node) return undefined;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (node.style.height === autoHeightRef.current) autoHeightRef.current = fitHeight(node);
      // 手で縮めた欄の中身も読めるように、スクロールを戻す。
      else node.style.overflowY = "";
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(node);
    window.addEventListener("resize", schedule);
    // Web フォントは文字を打った後に届くことがあり、折り返しが変わる。
    document.fonts?.addEventListener("loadingdone", schedule);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
      document.fonts?.removeEventListener("loadingdone", schedule);
    };
  }, [node, enabled]);
}
