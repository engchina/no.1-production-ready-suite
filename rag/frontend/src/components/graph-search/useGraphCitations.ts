import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "@/lib/api";
import { suggestionGraph, type CitationSuggestions } from "./citationSuggestions";
import type { CitationResult } from "./GraphCitationResults";

export type CitationOrigin = { id: string; kb_id: string };
type View =
  | { kind: "loading" }
  | { kind: "failed"; reason: "offline" | "stale" | "manualFailed" | "suggestLimit" | "suggestFailed" | "tooMany" | "unavailable" | "failed" }
  | { kind: "result"; data: CitationResult; question?: string };

export function useGraphCitations(profileId: string | undefined, names: Map<string, string>, stale: () => void) {
  const [view, setView] = useState<View>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  // 画面で確認した範囲を固定し、通信の失敗や再接続で自動送信しない。
  async function open(origin: string | CitationOrigin, suggest = false, manualQuestion?: string) {
    if (active.current || !profileId || !names.size) return;
    if (!navigator.onLine) {
      setView({ kind: "failed", reason: "offline" });
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setView({ kind: "loading" });
    const question = typeof origin === "string" ? origin : undefined;
    try {
      const init = {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profile_id: profileId, kb_ids: [...names.keys()],
          ...(typeof origin === "string" ? { question } : { kb_id: origin.kb_id, source_id: origin.id }),
        }),
      };
      const data = suggest && typeof origin !== "string"
        ? suggestionGraph(await request<CitationSuggestions>("/api/graph/citations/suggestions", init), origin, names)
        : await request<CitationResult>("/api/graph/citations", init, { timeoutMs: 270_000 });
      if (controller.signal.aborted) return;
      if (!data?.sources.length || data.sources.some((source) => !source.kb_id || !names.has(source.kb_id))) {
        setView(question ? { kind: "failed", reason: "stale" } : undefined);
        stale();
        return;
      }
      setView({ kind: "result", data, question: question ?? manualQuestion });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && [401, 403, 404, 409].includes(error.status)) {
        setView(question ? { kind: "failed", reason: "stale" } : undefined);
        stale();
        return;
      }
      setView({ kind: "failed", reason: suggest
        ? error instanceof ApiError && error.status === 422 ? "suggestLimit" : "suggestFailed"
        : !question
        // もう絞れないときは、絞る案内を出さない（#7153）。
        ? names.size > 1 ? "manualFailed" : error instanceof ApiError && error.status === 422 ? "tooMany" : "failed" :
        error instanceof ApiError && error.status === 422 ? "unavailable" : "failed" });
    } finally {
      active.current = null;
    }
  }

  return { view, open, close: () => setView(undefined) };
}
