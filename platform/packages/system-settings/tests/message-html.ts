/** `MessageText` が文ごとに付ける `span` を外し、文言をそのまま比べられる HTML にする（#7190）。 */
export function withoutMessageSpans(html: string): string {
  return html
    .replace(/<span[^>]*data-message-sentence="true">([^<]*)<\/span>/g, "$1")
    .replace(/<span[^>]*data-message-text="true">([^<]*)<\/span>/g, "$1");
}
