import type { CombinedBannerItem } from "../ui/banner";
import { MessageText } from "../ui/message-text";

/** 添付の使い方の知らせ（backend の `AttachmentNotice`。3 製品の回答が `attachment_notices` で返す。#7123）。 */
export interface ChatAttachmentApiNotice {
  attachment_id: string;
  file_name: string;
  /** 読み取りの警告か、質問に使うときの理由（`chatAttachmentNoticeText`）。 */
  code: string;
  /** 読めなかった頁など。 */
  pages?: number[];
}

/** 頁などを並べる数。多いときは残りの数だけを出す。 */
const LISTED_PLACES = 10;

/** 場所つきの文（`pages` があるとき。例:「3、5 ページの文字を読めませんでした。」）。 */
const PLACE_TEXTS: Record<string, (places: string) => string> = {
  pdf_page_without_text: (places) => `${places} ページの文字を読めませんでした。`,
  graphics_not_read: (places) => `${places} ページのグラフ・図形は読み取っていません。`,
};

/**
 * code の文（3 製品で同じ。画面が作る）。入力欄の添付・プレビュー・回答の下の知らせで同じ文を使う。
 * Excel の読み取りの警告は `excel_header_low_confidence:<シート>` のように値がコロンで続く。
 */
const TEXTS: Record<string, string> = {
  // 読み取りの警告（`parsing.WARNING_*`・Excel の解析）
  macros_not_executed: "マクロは実行していません。",
  no_content: "読み取れる内容がありませんでした。",
  pdf_page_without_text: "文字を読めないページがあります。",
  graphics_not_read: "グラフ・図形は読み取っていません。",
  word_hidden_text: "隠し文字は読み取っていません。",
  text_truncated: "長いため、途中までを読み取りました。",
  rows_truncated: "行が多いため、途中までを読み取りました。",
  columns_truncated: "列が多いため、一部の列を読み取りました。",
  pages_truncated: "ページが多いため、途中までを読み取りました。",
  excel_reparse_failed: "読み直せなかったため、前に読み取った内容を使いました。",
  excel_header_low_confidence: "表の見出しの行を正しく読めていない可能性があります。",
  excel_formula_without_cached_value: "計算結果の無い数式のセルがあります。Excel で保存し直すと読み取れます。",
  excel_sheet_skipped: "読み取っていないシートがあります。",
  // 質問に使うときの理由（`models.NOTICE_*`）
  unavailable: "添付ファイルを読み込めず、使わずに回答しました。",
  unreadable: "読み取れず、使わずに回答しました。",
  partial: "質問に関係する箇所だけを使いました。",
  image_not_read: "文書の中の画像を読めませんでした。",
  table_not_used: "途中までしか読めない表は、集計に使っていません。",
  safety_blocked: "安全チェックにより、使わずに回答しました。",
  safety_unavailable: "安全チェックを行えず、使わずに回答しました。",
};

const UNKNOWN_TEXT = "一部を読み取れていない可能性があります。";

/** 知らせ・読み取りの警告の文。知らない code も黙って捨てず、一般の文にする。 */
export function chatAttachmentNoticeText(code: string, pages: readonly number[] = []): string {
  const placed = PLACE_TEXTS[code];
  if (placed && pages.length) {
    const rest = pages.length - LISTED_PLACES;
    const listed = pages.slice(0, LISTED_PLACES).join("、");
    return placed(rest > 0 ? `${listed} ほか ${rest}` : listed);
  }
  return TEXTS[code.split(":", 1)[0]] ?? UNKNOWN_TEXT;
}

/** 警告の code の文（同じ文は 1 回だけ）。 */
export function chatAttachmentWarningTexts(codes: readonly string[] | undefined): string[] {
  return [...new Set((codes ?? []).map((code) => chatAttachmentNoticeText(code)))];
}

/**
 * 回答の下の知らせ（3 製品で同じ。#7123）。回答の案内の枠（`CombinedBanner`）の 1 項目にし、ファイルごとに 1 行で
 * 出す。知らせが無ければ null（枠に足さない）。
 */
export function chatAttachmentNoticeItem(
  notices: readonly ChatAttachmentApiNotice[] | null | undefined
): CombinedBannerItem | null {
  if (!notices?.length) return null;
  const files = new Map<string, { name: string; texts: Set<string> }>();
  for (const notice of notices) {
    const file = files.get(notice.attachment_id) ?? { name: notice.file_name, texts: new Set<string>() };
    file.texts.add(chatAttachmentNoticeText(notice.code, notice.pages));
    files.set(notice.attachment_id, file);
  }
  return {
    id: "chat-attachments",
    severity: "warning",
    title: "添付ファイルの一部を使っていません",
    children: (
      <ul className="space-y-text">
        {[...files].map(([id, file]) => (
          <li key={id} className="break-words">
            <MessageText text={`${file.name ? `${file.name}: ` : ""}${[...file.texts].join("")}`} />
          </li>
        ))}
      </ul>
    ),
    testId: "chat-attachment-notices",
  };
}
