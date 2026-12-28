import { WORKSPACE_NAMESPACE } from "./agent-chat/workspace-state";

// チャットの作業状態と一緒に、ログアウト・利用者の切り替えで消える。
const KEY = `${WORKSPACE_NAMESPACE}directSql`;

/**
 * チャットの SQL を「SELECT SQL を実行」の画面へ渡す（#7352）。同じ origin・同じタブの sessionStorage を使い、URL には
 * 載せない。受け取った側は 1 回で消す。
 *
 * ponytail: ローカルの開発は製品ごとに port が違うので、ほかの製品のチャットからは画面だけが開く。
 */
export function handOverSql(sql: string): void {
  try {
    window.sessionStorage.setItem(KEY, sql);
  } catch {
    // storage が使えない環境では、画面だけが開く。
  }
}

/** 渡された SQL を受け取って消す（無ければ空文字）。 */
export function takeHandedSql(): string {
  try {
    const sql = window.sessionStorage.getItem(KEY) ?? "";
    window.sessionStorage.removeItem(KEY);
    return sql.trim();
  } catch {
    return "";
  }
}
