import type { PersonalDocument } from "../lib/api";

/** 同じ内容の資料があるために取り込んでいない資料（#7728。文書インデックスの「重複」と同じ条件）。 */
export function isUningestedDuplicate(doc: PersonalDocument): boolean {
  return doc.duplicate_of_document_id !== null && !doc.indexed_at;
}
