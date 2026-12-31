// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../src/sql-screens/lib/permissions", () => ({ useAuth: () => ({ user: { user_uuid: "u-1" } }) }));

import { useWorkspaceUrlSelection, WorkspacePage } from "../src/sql-screens/components/WorkspaceState";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let removed: (id: string) => void;
let select: (id: string) => void;
let clear: () => void;
let go: (path: string) => void;
let url = "";

function Tables() {
  const selection = useWorkspaceUrlSelection("table", { singlePane: true });
  ({ removed, select, clear } = selection);
  return <p>{selection.selectedId ?? "一覧"}</p>;
}

// 画面は離れても描いたまま隠す（keep-alive）。
function App() {
  const location = useLocation();
  const navigate = useNavigate();
  url = location.pathname + location.search;
  go = (path) => void navigate(path);
  return (
    <WorkspacePage active={location.pathname === "/tables"} page="/tables">
      <Tables />
    </WorkspacePage>
  );
}

let root: Root;
beforeEach(() => {
  window.sessionStorage.clear();
  root = createRoot(document.createElement("div"));
  act(() => root.render(<MemoryRouter initialEntries={["/tables?table=T"]}><App /></MemoryRouter>));
});
afterEach(() => act(() => root.unmount()));

it("隠れている間に削除が終わったら、引き戻さず、戻っても消えた対象を開き直さない（#7531）", () => {
  act(() => go("/history"));
  act(() => removed("T"));
  expect(url).toBe("/history");
  act(() => go("/tables"));
  expect(url).toBe("/tables");
});

it("別の対象の削除では、戻ったときに最後の選択を開く", () => {
  act(() => go("/history"));
  act(() => removed("OTHER"));
  act(() => go("/tables"));
  expect(url).toBe("/tables?table=T");
});

it("ほかの画面へ行って戻った後の「一覧へ戻る」は、履歴で前の画面へ戻らず一覧を出す（#7570）", () => {
  const back = vi.spyOn(window.history, "back").mockImplementation(() => undefined);
  act(() => clear());
  act(() => select("T2"));
  act(() => go("/history"));
  act(() => go("/tables"));
  expect(url).toBe("/tables?table=T2");
  act(() => clear());
  expect(back).not.toHaveBeenCalled();
  expect(url).toBe("/tables");
  back.mockRestore();
});
