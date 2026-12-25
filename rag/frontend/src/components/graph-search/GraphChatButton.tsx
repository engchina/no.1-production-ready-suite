import { Banner, Button, SelectedSources } from "@production-ready/ui";
import { MessagesSquare } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/components/security/AuthProvider";
import { t } from "@/lib/i18n";
import { MENU_PERMISSIONS } from "@/lib/permissions";
import { APP_ROUTES } from "@/lib/routes";
import { removeWorkspace, useWorkspaceState, writeWorkspace } from "@/lib/workspace-state";
import type { Result } from "./graph";

type Draft = { profileId: string; id: string; documentId: string; chunkId: string; name: string };

function isDraft(value: unknown): value is Draft | null {
  if (value === null) return true;
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<Draft>;
  return [data.id, data.profileId, data.documentId, data.chunkId, data.name].every((v) => typeof v === "string" && v.length > 0);
}

/** 質問とプロファイルをチャットに渡す。`evidence` を渡すと、その原文だけで答える。 */
export function GraphChatButton({ profileId, evidence, name = "", question }: {
  profileId?: string; evidence?: Result["evidence"][number]; name?: string; question?: string;
}) {
  const auth = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState(false);
  if (!profileId || !auth.hasPermission(MENU_PERMISSIONS.chat) || !auth.hasPermission(MENU_PERMISSIONS.graphSearch)) return null;
  function open() {
    if (!profileId) return;
    if (evidence) {
      // 本文は保存しない。見出しは表示だけに使う（#7152）。送信時にサーバーが原文と閲覧権限を確認する。
      const draft: Draft = { profileId, id: evidence.id, documentId: evidence.document_id, chunkId: evidence.chunk_id, name };
      if (!writeWorkspace("chat.graphSource", draft)) {
        setError(true);
        return;
      }
    } else removeWorkspace("chat.graphSource");
    writeWorkspace("chat.composer", question ?? "");
    for (const key of ["chat.conversationId", "chat.faqChoice", "chat.clarifyChoice", "chat.wikiSources"] as const) removeWorkspace(key);
    navigate(APP_ROUTES.chat + "?search_answer_profile_id=" + encodeURIComponent(profileId));
  }
  return <>
    <Button size="sm" variant="secondary" icon={MessagesSquare} onClick={open}>{t(evidence ? "graph.askSource" : "graph.askChat")}</Button>
    {error && <Banner severity="warning" title={t("graph.transferError")} />}
  </>;
}

export function useGraphDraft(profileId: string | null) {
  const auth = useAuth();
  const [draft, setDraft] = useWorkspaceState<Draft | null>("chat.graphSource", null, isDraft);
  const active = draft && draft.profileId === profileId && auth.hasPermission(MENU_PERMISSIONS.graphSearch) ? draft : null;
  function clear() { setDraft(null); }
  function options(disabled: boolean, focus: () => void) {
    if (!active) return undefined;
    return <div className="min-w-0" data-testid="chat-graph-source">
      <SelectedSources label={t("graph.only")} items={[{ id: active.id, name: active.name }]}
        removeLabel={(name) => t("fileReview.remove", { name })} onRemove={clear} disabled={disabled} focusAfterLast={focus} />
    </div>;
  }
  return { active, clear, options };
}
