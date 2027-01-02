/**
 * タブが表に出ている間だけ、`intervalMs` ごとに `callback` を呼ぶ（#7994）。裏に回ると止め、表に戻ったら
 * すぐ 1 回呼んで間隔を数え直す。返り値は止める関数。
 *
 * 状態の取り直しは、まず TanStack Query の `refetchInterval` を使う（同じ動き）。1 つの query に収まらない
 * 取り直し（複数の query をまとめる・ジョブの結果で別の処理を始める）にだけ使う。
 */
export function startVisibleInterval(callback: () => void, intervalMs: number): () => void {
  const isHidden = () => document.visibilityState === "hidden";
  let hidden = isHidden();
  let timer = hidden ? undefined : window.setInterval(callback, intervalMs);
  const onVisibilityChange = () => {
    if (isHidden() === hidden) return;
    hidden = !hidden;
    window.clearInterval(timer);
    if (hidden) return;
    timer = window.setInterval(callback, intervalMs);
    callback();
  };
  window.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
