import { Banner, Button, Disclosure } from "@production-ready/ui";
import { BookOpen } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, request } from "@/lib/api";
import { t } from "@/lib/i18n";
import type { Result } from "./graph";

type References = {
  sources: { index: number; file_name: string | null; section_path: string | null; text: string }[];
  edges: { source: number; target: number; label: string }[];
  unresolved: { source: number; label: string }[];
  truncated: boolean;
};

type Props = {
  profileId: string;
  evidence: Result["evidence"][number];
  onStale: () => void;
};

// 検索の順位・図・回答用の原文には加えない。閉じた後の再表示では閲覧範囲を照合し直す。
export function GraphReferences({ profileId, evidence, onStale }: Props) {
  const id = useId();
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<"closed" | "loading" | "failed" | References>("closed");
  useEffect(() => () => active.current?.abort(), []);
  const open = state !== "closed";

  async function toggle() {
    active.current?.abort();
    if (open) {
      setState("closed");
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setState("loading");
    try {
      const data = await request<References>("/api/graph/references", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ profile_id: profileId, kb_id: evidence.kb_id, source_id: evidence.id }),
      });
      if (!controller.signal.aborted) setState(data);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && [401, 403, 404, 409].includes(error.status)) onStale();
      else setState("failed");
    }
  }

  return <div className="min-w-0">
    <Button size="sm" variant="secondary" icon={BookOpen} aria-expanded={open} aria-controls={id}
      onClick={() => void toggle()}>{t(open ? "graph.references.close" : "graph.references.open")}</Button>
    <div id={id} hidden={!open} className="space-y-2 py-2 [overflow-wrap:anywhere]">
      {state === "loading" && <p role="status">{t("graph.references.loading")}</p>}
      {state === "failed" && <Banner severity="warning" title={t("graph.references.failed")} />}
      {typeof state === "object" && <PathDetails data={state} />}
    </div>
  </div>;
}

function PathDetails({ data }: { data: References }) {
  const sources = new Map(data.sources.map((item) => [item.index, item]));
  const number = (index: number) => t("graph.references.number", { number: index + 1 });
  const name = (index: number) => {
    const row = sources.get(index);
    return [number(index), row?.file_name, row?.section_path].filter(Boolean).join(" / ");
  };
  return <>
    <p role="status" className="text-xs text-fg-muted">{t("graph.references.scope")}</p>
    {!!data.edges.length && <>
      <p className="text-xs">{t("graph.references.start", { name: name(0) })}</p>
      <ol className="space-y-2">
        {data.edges.map(({ source, target, label }, i) =>
          <li key={i}>
            <Disclosure variant="plain" summary={t("graph.references.step", {
              source: number(source), label, target: name(target),
            })}>
              <p className="whitespace-pre-wrap">{sources.get(target)?.text}</p>
            </Disclosure>
          </li>)}
      </ol>
    </>}
    {!data.edges.length && !data.unresolved.length && !data.truncated && <p>{t("graph.references.empty")}</p>}
    {data.unresolved.map(({ source, label }, i) => <p key={i} className="text-xs text-fg-muted">
      {t("graph.references.unresolved", { source: number(source), label })}
    </p>)}
    {data.truncated && <p className="text-xs text-fg-muted">{t("answer.referenceIncomplete")}</p>}
  </>;
}
