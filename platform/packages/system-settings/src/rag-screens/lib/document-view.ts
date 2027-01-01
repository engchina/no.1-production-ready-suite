/** 根拠の原文を読む API（RAG の backend の `_DOCUMENT_VIEW`）を使える権限。どれか 1 つでよい。 */
const DOCUMENT_VIEW_PERMISSIONS = ["menu.upload", "menu.file_list", "menu.search", "menu.chat", "menu.knowledge_bases"];

/**
 * 「根拠を表示」と、回答の引用から原文を開く操作を出すか（#1890・D-7644）。
 * 無い利用者が開くと 403 で権限なしの画面へ移るので、実行履歴と業務ガイドの「試す」では抜粋だけを見せる。
 */
export function canViewDocumentSource(hasPermission: (permission: string) => boolean): boolean {
  return DOCUMENT_VIEW_PERMISSIONS.some((permission) => hasPermission(permission));
}
