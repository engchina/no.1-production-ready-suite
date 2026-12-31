/** 「AI 活用」の RAG の 4 画面の path。RAG でも Agent でも同じ（#7518）。 */
export const RAG_SCREEN_PATHS = {
  search: "/search",
  wikiSearch: "/wiki-search",
  graphSearch: "/graph-search",
  personalDocuments: "/personal-documents",
} as const;

/** 開いている製品のチャット（3 製品で同じ path。D-7348）。 */
export const CHAT_PATH = "/chat";
