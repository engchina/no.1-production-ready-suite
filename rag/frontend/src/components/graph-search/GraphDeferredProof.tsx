import { Check } from "lucide-react";
import { Banner, Button, resolveContentLang, SelectField } from "@production-ready/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiErrorState } from "@/components/StateViews";
import { ApiError, request } from "@/lib/api";
import { t } from "@/lib/i18n";
import type { EdgeOptions } from "./GraphEdgeForm";
import { connector, directionLabel } from "./direction";
import { useGraphPermissions } from "./useGraphPermissions";

export function GraphDeferredProof({ source, url, reload }: {
  source: EdgeOptions & { revision: number; kind: "node" | "edge" };
  url: string;
  reload: () => void;
}) {
  const cache = useQueryClient();
  const { edit } = useGraphPermissions();
  const [id, setId] = useState("");
  const [review, setReview] = useState(false);
  const options = source.proof_sources ?? [];
  const selected = options.find((s) => s.source_id === id && s.text.trim());
  const write = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: async () => {
      if (!navigator.onLine) throw new ApiError(0, [t("graph.writeOffline")]);
      return request<EdgeOptions>(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ build_id: source.build_id, item_id: source.item_id, expected_revision: source.revision,
          expected_publication: source.publication, proof_source_id: id, edit: {} }),
      });
    },
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["kb-graph-quality", url] });
      void cache.invalidateQueries({ queryKey: [url, "changes"] });
      reload();
    },
  });
  if (write.isError) return <ApiErrorState error={write.error} fallback={t("graph.editStale")} onRetry={reload} />;
  if (source.kind !== "edge" || !source.manual || !source.source_label || !source.target_label || !source.relation_label) {
    return <Banner severity="warning" title={t("graph.edge.unavailable")} />;
  }
  const summary = [source.source_label, source.relation_label, source.target_label].join(connector(source));
  return <>
    <h4 className="font-semibold">{t("graph.edge.attach")}</h4>
    <p><span lang={resolveContentLang(undefined, summary)}>{summary}</span> · {directionLabel(source)}</p>
    {!review && <p className="text-fg-muted">{t("graph.edge.proofHint")}</p>}
    {!edit ? <Banner severity="warning" title={t("graph.edge.editorRequired")} /> :
      !options.length ? <Banner severity="warning" title={t("graph.edge.unavailable")} /> : <>
        {!review && <SelectField id="edge-proof-source" label={t("graph.edge.proof")} width="full" value={id} onValueChange={setId}
          options={[{ value: "", label: t("graph.edge.pickSource") }, ...options.map((ref, index) => ({
            value: ref.source_id, label: t("graph.edge.excerpt", { index: index + 1, text: Array.from(ref.text).slice(0, 60).join("") }),
          }))]} />}
        {review && <h4 className="font-semibold">{t("graph.edge.proof")}</h4>}
        {selected && <p className="whitespace-pre-wrap" lang={resolveContentLang(undefined, selected.text)}>{selected.text}</p>}
        {review && <Banner severity="warning" title={t("graph.confirmDraft")} />}
        <div className="flex flex-wrap gap-2">
          {review ? <>
            <Button icon={Check} disabled={!selected} loading={write.isPending} onClick={() => write.mutate()}>{t("graph.edge.attachDraft")}</Button>
            <Button variant="secondary" disabled={write.isPending} onClick={() => setReview(false)}>{t("common.cancel")}</Button>
          </> : <Button disabled={!selected} onClick={() => setReview(true)}>{t("graph.edge.checkProof")}</Button>}
        </div>
      </>}
  </>;
}
