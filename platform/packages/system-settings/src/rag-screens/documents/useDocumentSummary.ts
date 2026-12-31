import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { invalidateSummaryChunks, useDocumentContentSummary, useRegenerateDocumentContentSummary } from "../lib/queries";

import { SUMMARY_AWAIT_AFTER_INGESTION_MS } from "./DocumentSummaryPanel.logic";

// タブを閉じても取込直後の監視と実行中の操作を保持する。
export function useDocumentSummary(documentId: string, ingesting: boolean) {
  const awaiting = useAwaitAfter(ingesting, SUMMARY_AWAIT_AFTER_INGESTION_MS);
  const query = useDocumentContentSummary(documentId, { awaiting });
  const regenerate = useRegenerateDocumentContentSummary();
  const qc = useQueryClient();
  const waiting = query.data?.summary?.generating || (awaiting && !query.data?.summary);
  const pendingDocument = useRef<string | null>(null);
  useEffect(() => {
    if (waiting) {
      pendingDocument.current = documentId;
    } else if (pendingDocument.current === documentId && query.data?.summary) {
      pendingDocument.current = null;
      void invalidateSummaryChunks(qc, documentId);
    }
  }, [documentId, qc, query.data?.summary, waiting]);
  return { query, regenerate };
}

/** `active` の間と、`active` が終わってから `holdMs` の間 true。 */
function useAwaitAfter(active: boolean, holdMs: number): boolean {
  const [holding, setHolding] = useState(false);
  const wasActive = useRef(active);
  useEffect(() => {
    if (active) {
      wasActive.current = true;
      return;
    }
    if (!wasActive.current) return;
    wasActive.current = false;
    setHolding(true);
    const timer = window.setTimeout(() => setHolding(false), holdMs);
    return () => window.clearTimeout(timer);
  }, [active, holdMs]);
  return active || holding;
}
