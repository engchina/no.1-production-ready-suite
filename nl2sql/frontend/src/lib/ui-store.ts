import { createUiStore } from "@production-ready/ui";

/** サイドバーの開閉と配色（保存は 3 製品で共有。#7351）。 */
export const useUiStore = createUiStore();

export {
  FIXED_SPLIT_STORAGE_PREFIX,
} from "@production-ready/system-settings/sql-screens/lib/storage-prefixes";

/** 一覧 + 詳細（共有 ListDetailLayout）の一覧の幅と開閉を保存する localStorage key の前置き（#2281）。 */
export const LIST_DETAIL_STORAGE_PREFIX = "production-ready-nl2sql.listDetail";
