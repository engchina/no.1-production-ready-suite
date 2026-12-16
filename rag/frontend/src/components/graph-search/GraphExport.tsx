import { Banner, Button, SelectField, SideSheet, useMediaQuery } from "@production-ready/ui";
import type { GraphExplorerHandle } from "@production-ready/ui/graph-explorer";
import { Download, Info } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { ApiError } from "@/lib/api";
import { saveDownloadedFile } from "@/lib/download";
import { t } from "@/lib/i18n";
import type { Result, Scope } from "./graph";
import { ExportChanged, exportData, revalidate, type Format } from "./graph-export";

type Props = {
  scope: Scope; result: Result; busy: boolean; camera: RefObject<GraphExplorerHandle | null>;
  onStale: () => void; ids: string[]; graph: boolean;
};

export function GraphExport({ scope, result, busy, camera, onStale, ids, graph }: Props) {
  const [format, setFormat] = useState<Format>("json");
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [writing, setWriting] = useState(false);
  const narrow = useMediaQuery("(max-width: 64rem)");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), [result]);
  const current = format === "png" && !graph ? "json" : format;
  async function download() {
    if (active.current || busy) return;
    const controller = new AbortController();
    active.current = controller;
    setWriting(true);
    setFailed(false);
    try {
      // 図と一覧を切り替えても、クリックした時点の表示範囲と画素を一組で照合する。
      const view = graph ? camera.current?.snapshot(current === "png") : { ids };
      if (!view) throw new Error("unavailable");
      const checked = await revalidate(scope, result, view.ids, current, controller.signal);
      if (controller.signal.aborted) return;
      const blob = current === "png" ? view.image : exportData(checked, current);
      if (!blob) throw new Error("unavailable");
      saveDownloadedFile({ blob, fileName: "graph." + current });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ExportChanged || (error instanceof ApiError && [401, 403, 404, 409].includes(error.status))) onStale();
      else setFailed(true);
    } finally {
      active.current = null;
      setWriting(false);
    }
  }
  const builds = new Map(result.nodes.map((n) => [n.build_id, n.kb_name]));
  const selected = new Set(ids);
  const tooLarge = ids.length > 1800 || new Set([...result.nodes, ...result.edges]
    .filter((item) => selected.has(item.id)).flatMap((item) => item.evidence_ids)).size > 2000;
  const paths = result.paths.filter((path) => [...path.nodes, ...path.edges].every((id) => selected.has(id)));
  return <>
    <Button size="sm" variant="ghost" icon={Info} onClick={() => setOpen(true)}>{t("graph.diagnostics")}</Button>
    <SelectField id="graph-export" width="sm" size="sm" label={t("graph.format")} labelHidden value={current}
      disabled={writing || busy} onValueChange={setFormat} options={([ "json", "csv", "png" ] as const)
        .filter((v) => v !== "png" || graph).map((value) => ({ value, label: value.toUpperCase() }))} />
    <Button size="sm" variant="secondary" icon={Download} loading={writing} disabled={busy || !ids.length || tooLarge}
      onClick={() => void download()}>{t("graph.export")}</Button>
    {(tooLarge || failed) && <Banner severity="warning" title={t(tooLarge ? "graph.exportLimit" : "graph.exportRetry")} />}
    <SideSheet open={open} onClose={() => setOpen(false)} inGraphScreen side={narrow ? "bottom" : "right"}
      title={t("graph.diagnostics")} closeLabel={t("wiki.search.closeDetail")}>
      <div className="space-y-3 overflow-auto break-all p-4 text-sm">
        <p>{t("graph.method", { method: t(`graph.${result.strategy}`) })}</p>
        <p>{t("graph.stats", { nodes: result.nodes.length, edges: result.edges.length, evidence: result.evidence.length })}</p>
        <p>{t("graph.metrics", { paths: paths.length, hops: Math.max(0, ...paths.map((p) => p.edges.length)), ms: result.elapsed_ms ?? 0 })}</p>
        <p>{t(result.partial ? "graph.partial" : result.truncated ? "graph.truncated" : "graph.complete")}</p>
        <h3 className="font-semibold">{t("graph.version")}</h3>
        {[...builds].map(([id, name]) => <div key={id}>{name}<p className="font-mono text-xs text-fg-muted">{id}</p></div>)}
      </div>
    </SideSheet>
  </>;
}
