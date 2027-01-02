/** 表頭の推定の信頼度が低いシートの warning（rag_parser_core の EXCEL_HEADER_LOW_CONFIDENCE_WARNING。#1229）。 */
export const EXCEL_HEADER_LOW_CONFIDENCE = "excel_header_low_confidence";

/** backend の warning（`<コード>:<引数>…`）をコードと引数に分ける。 */
export function splitWarning(warning: string): [string, string[]] {
  const [code, ...args] = warning.split(":");
  return [code.trim(), args];
}

/** 表頭の推定の信頼度が低いシート（重複は除く）。文書レシピが確認（REVIEW）で止まる理由。 */
export function lowConfidenceHeaderSheets(warnings: readonly string[]): string[] {
  const sheets: string[] = [];
  for (const warning of warnings) {
    const [code, args] = splitWarning(warning);
    const sheet = args.join(":");
    if (code === EXCEL_HEADER_LOW_CONFIDENCE && sheet && !sheets.includes(sheet)) sheets.push(sheet);
  }
  return sheets;
}
