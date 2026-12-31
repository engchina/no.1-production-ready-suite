import { TraceDetailsLabelsProvider } from "@production-ready/ui";
import { RAG_TRACE_DETAILS_LABELS } from "@production-ready/system-settings/rag-screens/lib/answer-process";
import { Outlet } from "react-router-dom";

/** 「AI 活用」の RAG の画面を包む。「トレースの詳細」の段の名前だけは RAG の文言にする（#7518）。 */
export function RagScreenLayout() {
  return (
    <TraceDetailsLabelsProvider labels={RAG_TRACE_DETAILS_LABELS}>
      <Outlet />
    </TraceDetailsLabelsProvider>
  );
}
