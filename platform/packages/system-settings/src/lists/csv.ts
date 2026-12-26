/** CSV をファイルとして保存する。 */
export function saveCsv(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function csvCell(value: string): string {
  // 先頭が 0 の番号は、引用符で囲んでも Excel が数値にして 0 を落とす。数字だけなので数式にしても安全。
  if (/^0[0-9]+$/.test(value)) return `"=""${value}"""`;
  // 表計算ソフトが数式として実行しない文字列にする（OWASP の CSV injection の対策。backend の `csv_cell` と同じ）。
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}

/** 画面で作る CSV。BOM が無いと、日本語の Excel が Shift_JIS として読む。 */
export function csvBlob(rows: readonly (readonly string[])[]): Blob {
  const lines = rows.map((row) => row.map(csvCell).join(","));
  return new Blob(["\ufeff", lines.join("\r\n"), "\r\n"], { type: "text/csv;charset=utf-8" });
}
