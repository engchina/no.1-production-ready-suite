// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";

import type { RunState } from "../../src/agent-chat/api";
import { productPath, productScreen, setChatHost } from "../../src/agent-chat/base-path";
import { isFileSelection, prepareNewChat, runSelection, selectionScope } from "../../src/agent-chat/file-selection";
import { runToolResults, runToolResultTables } from "../../src/agent-chat/run-tables";
import { readWorkspaceValue, writeWorkspaceValue } from "../../src/agent-chat/workspace-state";
import { handOverSql, takeHandedSql } from "../../src/sql-handoff";

const run = (metadata: Record<string, unknown>, steps: unknown[] = []) => ({ metadata, steps }) as unknown as RunState;

beforeEach(() => window.sessionStorage.clear());

describe("選んだファイル（D-7188・#7352）", () => {
  it("選んだファイルだけの範囲とプロファイルを付け、選んでいなければ付けない", () => {
    expect(selectionScope({ profileId: "", files: [] })).toBeUndefined();
    expect(selectionScope({ profileId: "p", files: [{ id: "d", name: null }] })).toEqual({
      method: "only", selected: [{ document_id: "d", file_name: "" }], search_answer_profile_id: "p",
    });
  });

  it("送った質問の範囲に戻す。ほかの資料も探した質問は、選択なしに戻す", () => {
    const selected = [{ document_id: "d", file_name: "a.md" }];
    expect(runSelection(run({ file_scope: { method: "only", selected, search_answer_profile_id: "p" } }))).toEqual({ profileId: "p", files: [{ id: "d", name: "a.md" }] });
    // 回答から選び直した質問は、プロファイルを RAG の検索の引数から読む。
    const steps = [{ tool_call: { arguments: { search_answer_profile_id: "q" } } }];
    expect(runSelection(run({ file_scope: { method: "only", selected } }, steps)).profileId).toBe("q");
    // RAG が選び直したプロファイルは、渡した ID より優先する。
    const reselected = [{ ...steps[0], tool_result: { output: { auto_selected_search_answer_profile: { id: "r" } } } }];
    expect(runSelection(run({ file_scope: { method: "only", selected } }, reselected)).profileId).toBe("r");
    expect(runSelection(run({ file_scope: { method: "mix", selected } })).files).toEqual([]);
    expect(isFileSelection({ profileId: "p", files: [{ id: 1 }] })).toBe(false);
  });

  it("新しい会話で始めるとき、編集していた質問ではなく書きかけの質問に戻す（#7236）", () => {
    writeWorkspaceValue("chat", "threadId", "t-1");
    writeWorkspaceValue("chat", "draft", "編集中の質問");
    writeWorkspaceValue("chat", "includePersonalDocuments", false);
    writeWorkspaceValue("chat", "questionEdit", {
      conversationId: "t-1", turnId: "q-1", parentId: null, attachments: [], previousDraft: "書きかけの質問", previousAttachments: [],
      previousModel: { conversationId: "", modelId: "", carried: false }, notes: [], previousExtras: { includePersonal: true },
    });
    prepareNewChat({ agentId: "rag-chat" });
    expect(readWorkspaceValue("chat", "draft", "")).toBe("書きかけの質問");
    expect(readWorkspaceValue("chat", "includePersonalDocuments", true)).toBe(true);
    expect(readWorkspaceValue("chat", "agentId", "")).toBe("rag-chat");
    expect(readWorkspaceValue("chat", "threadId", null)).toBeNull();
    prepareNewChat({ agentId: "rag-chat", question: "検索した質問" });
    expect(readWorkspaceValue("chat", "draft", "")).toBe("検索した質問");
  });
});

it("自分の製品は自分の基点、ほかの製品は /<製品>/ を付ける", () => {
  setChatHost("rag", "/");
  expect([productPath("agent", "/api/runs"), productPath("rag", "/api/x")]).toEqual(["/agent/api/runs", "/api/x"]);
  setChatHost("rag", "/rag/");
  expect([productPath("agent", "/api/runs"), productPath("rag", "/api/x")]).toEqual(["/agent/api/runs", "/rag/api/x"]);
  setChatHost("agent", "/");
  expect(productPath("agent", "/api/runs")).toBe("/api/runs");
});

it("ほかの製品の画面は、開発では製品の port、配備では製品の path で開く（#7384）", () => {
  setChatHost("rag", "/");
  expect(productScreen("nl2sql", "/history?id=1")).toMatch(/^https?:\/\/[^/]+:3001\/history\?id=1$/);
  expect(productScreen("rag", "/history/1")).toBe("/history/1");
  setChatHost("rag", "/rag/");
  expect(productScreen("nl2sql", "/history?id=1")).toBe("/nl2sql/history?id=1");
  expect(productScreen("rag", "/history/1")).toBe("/rag/history/1");
  setChatHost("agent", "/");
});

it("実行に失敗した SQL も結果に残し、表の一覧には入れない", () => {
  const failed = run({}, [{
    id: "s", status: "completed", tool_call: { name: "nl2sql_query", arguments: {} },
    tool_result: { success: true, output: { status: "error", generated_sql: "SELECT 1", model_notice: "案内" } },
  }]);
  expect(runToolResults(failed)).toMatchObject([{ data: null, sql: { text: "SELECT 1", executed: false, failed: true, modelNotice: "案内" } }]);
  expect(runToolResultTables(failed)).toEqual([]);
});

it("渡した SQL は 1 回だけ受け取れる", () => {
  handOverSql(" SELECT 1 ");
  expect([takeHandedSql(), takeHandedSql()]).toEqual(["SELECT 1", ""]);
});
