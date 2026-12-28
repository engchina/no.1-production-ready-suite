import { withBasePath } from "@production-ready/ui";

let agentBasePath = "/";

/**
 * Agent の API の基点（#7352）。Agent の画面は自分の配信の基点（配備では `/agent/`、ローカルは `/`）、ほかの製品は
 * いつも `/agent/`（配備は Nginx、ローカルは Vite の proxy が Agent の backend へ渡す）を、起動のときに渡す。
 */
export function setAgentBasePath(base: string): void {
  agentBasePath = base;
}

/** Agent の API の path（`/api/...`）に基点を付ける。 */
export function appPath(path: string): string {
  return withBasePath(path, agentBasePath);
}
