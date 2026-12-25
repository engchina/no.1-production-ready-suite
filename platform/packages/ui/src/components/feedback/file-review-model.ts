/** RAG と Agent が返す資料選択の契約。根拠の表示には製品ごとのカードを使う。 */
export type AnswerRating = "helpful" | "not_helpful";
export interface ReviewCitation {
  document_id: string;
  chunk_id: string;
  file_name?: string | null;
  text?: string;
  excerpt?: string;
  truncated?: boolean;
  metadata?: Record<string, unknown>;
  locator?: Record<string, unknown> | null;
  retrieval_rank?: number | null;
  used_in_answer?: boolean;
  cited?: boolean;
}
/** 資料を選ぶ面の状態（#6053・#6057）。 */
export interface FileReviewState {
  /** 回答で AI に渡した資料の根拠。 */
  citations: ReviewCitation[];
  /** 外している資料（文書 ID → ファイル名）。一覧に出さず、明示的に戻すまで検索に使わない。 */
  excluded: Record<string, string>;
  /** 一度に選べる資料の数の上限（RAG の設定。Agent は RAG から読めなかったとき null）。 */
  selection_limit: number | null;
}
/**
 * 送り直しの方法。only: 選んだ資料だけで回答（既定。選んだ資料の中だけを探す）/ mix: ほかの資料も探して回答
 * （選んだ資料を必ず使い、外していない残りからも探す。#6051）。
 */
export type FileReviewMethod = "only" | "mix";
export interface FileReviewAction {
  /** answer: 同じ質問を送り直す / restore: 外した資料（selected）を戻す。 */
  action: "answer" | "restore";
  selected: string[];
  method: FileReviewMethod;
}
/** 状態が上限を持たないとき（RAG から読めなかった Agent の応答）に使う予備の値。 */
export const FILE_REVIEW_DEFAULT_SELECTION_LIMIT = 50;
/** 資料を選び直す面で一度に選べる資料の数。 */
export function selectionLimit(state: Pick<FileReviewState, "selection_limit"> | null | undefined) {
  const limit = state?.selection_limit;
  return typeof limit === "number" && Number.isInteger(limit) && limit >= 1 ? limit : FILE_REVIEW_DEFAULT_SELECTION_LIMIT;
}
export const FILE_REVIEW_JA = {
  "fileReview.question": "この回答で質問は解決しましたか？",
  "fileReview.helpful": "解決した",
  "fileReview.notHelpful": "解決しなかった",
  "fileReview.details": "理由を記録",
  "fileReview.detailsWithAnswer": "理由と修正した回答を記録",
  "fileReview.detailsSaved": "記録済み・変更できます",
  "fileReview.clearDetailsTitle": "評価を「解決した」に変更しますか？",
  "fileReview.clearDetailsDescription": "この回答に記録した理由・コメント・修正した回答は削除されます。",
  "fileReview.clearDetailsConfirm": "変更する",
  "fileReview.title": "資料を選んで再検索",
  "fileReview.candidates": "回答に使う資料を選ぶ",
  "fileReview.method": "再検索の方法",
  "fileReview.only": "選んだ資料だけで回答",
  "fileReview.given": "AI に渡した資料",
  "fileReview.selected": "選択した資料",
  "fileReview.remove": "{name}を外す",
  "fileReview.filename": "資料の名前で絞り込み",
  "fileReview.placeholder": "資料の名前の一部を入力",
  "fileReview.clear": "絞り込みを解除",
  "fileReview.all": "全 {total} 件",
  "fileReview.showing": "{shown} 件（全 {total} 件）",
  "fileReview.morePages": "{pages}、ほか {count} ページ",
  "fileReview.locations": "{count} 箇所",
  "fileReview.cited": "{count} 箇所を引用",
  "fileReview.noCites": "引用なし",
  "fileReview.used": "回答で引用",
  "fileReview.original": "原文",
  "fileReview.showOriginal": "原文を表示",
  "fileReview.back": "戻る",
  "fileReview.close": "閉じる",
  "fileReview.confirm": "選んだ資料で再回答",
  "fileReview.manage": "除外した資料（{count} 件）",
  "fileReview.showManage": "除外した資料を表示（{count} 件）",
  "fileReview.selectionCountLimited": "{scope}・選択 {keep} / {limit} 件",
  "fileReview.selectionLimit": "一度に選べる資料は {limit} 件までです。",
  "fileReview.exclusionCount": "今回外す {remove} 件・除外の合計 {total} 件",
  "fileReview.exclusionWithHidden": "今回外す {remove} 件（うち非表示 {hidden} 件）・除外の合計 {total} 件",
  "fileReview.none": "選べる資料はありません。",
  "fileReview.noMatch": "一致する資料はありません。",
  "fileReview.loading": "評価と資料の選択を読み込んでいます",
  "fileReview.reading": "原文を読み込んでいます",
  "fileReview.mixOpen": "ほかの資料も探して回答",
  "fileReview.confirmOpen": "資料を探して再回答",
  "fileReview.restoreOne": "戻す",
  "fileReview.restoreAll": "すべて戻す",
  "fileReview.restoringOpen": "外した資料を戻しています",
  "fileReview.excludedNotice": "この会話では {count} 件の資料を外しています",
  "fileReview.excludedNoticeSearch": "この質問では {count} 件の資料を外しています",
  "fileReview.excludedOpen": "一覧を開く",
  "fileReview.excludedTitle": "外している資料（{count} 件）",
  "fileReview.excludedHelp": "戻した資料は、次に送る質問から検索に使います。",
  "fileReview.scopeOnly": "選んだ資料 {count} 件だけで再検索",
  "fileReview.scopeMix": "{count} 件を使い、{excluded} 件を外して再検索",
  "fileReview.scopeMixSelected": "{count} 件を使って再検索",
  "fileReview.scopeMixExcluded": "{excluded} 件を外して再検索",
  "fileReview.scopeMixNone": "同じ範囲で再検索",
  "fileReview.error": "操作を完了できませんでした。時間をおいて再試行してください。",
  "fileReview.retry": "再試行",
} as const;
export type ReviewText = (key: keyof typeof FILE_REVIEW_JA, params?: Record<string, string | number>) => string;

/** 送り直した質問の検索の範囲（#6053）。送った時点の写し。 */
export interface FileScopeSummary {
  method: "only" | "mix";
  /** 選んだ資料の数。 */
  selected: number;
  /** この送り直しで新しく外した資料の数。 */
  excluded: number;
}
/** 検索の範囲に出てくる資料（文書 ID と、画面に出すファイル名）。 */
export interface FileScopeDocument {
  document_id: string;
  file_name: string;
}
/**
 * 面で選んだ資料から、送り直しの検索の範囲を作る: 選んだ資料と、一覧に出ていて選ばなかった資料（外す資料）。
 * 一覧は回答で AI に渡した資料から、もう外している資料を除いたもの（出た順。同じ資料は 1 つ）。
 */
export function fileScopeDocuments(
  citations: readonly Pick<ReviewCitation, "document_id" | "file_name">[],
  excluded: Record<string, string>,
  selected: readonly string[],
): { selected: FileScopeDocument[]; excluded: FileScopeDocument[] } {
  const shown = new Map<string, string>();
  for (const hit of citations) {
    if (!hit.document_id || Object.hasOwn(excluded, hit.document_id) || shown.has(hit.document_id)) continue;
    shown.set(hit.document_id, hit.file_name || hit.document_id);
  }
  const chosen = new Set(selected);
  const documents = [...shown].map(([document_id, file_name]) => ({ document_id, file_name }));
  return {
    selected: documents.filter((item) => chosen.has(item.document_id)),
    excluded: documents.filter((item) => !chosen.has(item.document_id)),
  };
}
/** 送り直した質問に付ける検索の範囲の印（「選んだ資料 2 件だけで再検索」など）。 */
export function fileScopeLabel(t: ReviewText, { method, selected, excluded }: FileScopeSummary) {
  const params = { count: selected, excluded };
  if (method === "only") return t("fileReview.scopeOnly", params);
  if (selected && excluded) return t("fileReview.scopeMix", params);
  if (selected) return t("fileReview.scopeMixSelected", params);
  return t(excluded ? "fileReview.scopeMixExcluded" : "fileReview.scopeMixNone", params);
}

export function cited(hit: ReviewCitation) {
  return hit.cited ?? hit.used_in_answer ?? hit.metadata?.evidence_model_used === true;
}
export function locator(hit: ReviewCitation) {
  return hit.locator ?? hit.metadata ?? {};
}
export function page(hit: ReviewCitation) {
  const loc = locator(hit);
  return Number(loc.page_start ?? loc.page_number ?? loc.page) || 0;
}

function pageRange(hit: ReviewCitation) {
  const start = page(hit);
  if (!Number.isSafeInteger(start) || start < 1) return null;
  const end = Number(locator(hit).page_end);
  return { start, end: Number.isSafeInteger(end) && end >= start ? end : start };
}

function rangeText({ start, end }: { start: number; end: number }) {
  return start === end ? String(start) : `${start}–${end}`;
}

export function passagePageLabel(hit: ReviewCitation) {
  const range = pageRange(hit);
  return range ? "p." + rangeText(range) : "";
}

/** 重なる頁と隣接する頁だけをまとめる。間の未命中の頁は含めない。 */
function filePages(hits: ReviewCitation[]) {
  const ranges = hits.map(pageRange).filter(range => range !== null).sort((a, b) => a.start - b.start);
  const merged: typeof ranges = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end + 1) previous.end = Math.max(previous.end, range.end);
    else merged.push(range);
  }
  const displayed = merged.slice(0, 3).map(rangeText);
  return {
    label: displayed.length ? "p." + displayed.join("、") : "",
    remaining: merged.slice(displayed.length).reduce((count, range) => count + range.end - range.start + 1, 0),
  };
}
export function position(hit: ReviewCitation) {
  const loc = locator(hit);
  return (
    Number(
      loc.source_line_start ??
        loc.line_start ??
        loc.row_start ??
        loc.char_start ??
        loc.chunk_index ??
        hit.chunk_id.match(/:(\d+)$/)?.[1],
    ) || 0
  );
}
export function files(citations: ReviewCitation[]) {
  const groups = new Map<string, ReviewCitation[]>();
  const unique = new Set<string>();
  for (const hit of citations) {
    const key = JSON.stringify([hit.document_id, hit.chunk_id]);
    if (unique.has(key)) continue;
    unique.add(key);
    const group = groups.get(hit.document_id);
    if (group) group.push(hit);
    else groups.set(hit.document_id, [hit]);
  }
  return [...groups].map(([id, hits]) => ({
    id,
    hits,
    name: hits[0].file_name || id,
    excerpt: [...hits].sort(
      (a, b) =>
        Number(cited(b)) - Number(cited(a)) ||
        Number(a.retrieval_rank ?? a.metadata?.evidence_retrieval_rank ?? Infinity) -
          Number(b.retrieval_rank ?? b.metadata?.evidence_retrieval_rank ?? Infinity),
    )[0],
    pages: filePages(hits),
  }));
}
