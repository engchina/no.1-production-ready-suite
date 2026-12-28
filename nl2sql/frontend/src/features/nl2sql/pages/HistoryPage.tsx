import { RunHistoryPage } from "@production-ready/system-settings/agent-chat";
import { useSearchParams } from "react-router-dom";

import { HistoryRunDetail } from "../components/HistoryRunDetail";

/** 実行履歴（3 製品で同じ画面。#7353）。`?id=<run_id>` は、SQL 生成の詳細（この製品だけの画面）。 */
export function HistoryPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const openId = searchParams.get("id")?.trim() ?? "";
  const backToList = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("id");
    setSearchParams(next);
  };
  return (
    <RunHistoryPage
      detail={openId ? <HistoryRunDetail key={openId} historyId={openId} onBack={backToList} /> : undefined}
    />
  );
}
