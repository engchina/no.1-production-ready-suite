import { Banner, Button, Disclosure, SelectField, TextField } from "@production-ready/ui";
import { useMutation } from "@tanstack/react-query";
import { ArrowDownToLine, Copy, FileSearch, FileUp } from "lucide-react";
import { useState } from "react";
import { ApiErrorState } from "@/components/StateViews";
import { request } from "@/lib/api";
import { saveDownloadedFile } from "@/lib/download";
import { t, type I18nKey } from "@/lib/i18n";
import { useKnowledgeBases } from "@/lib/queries";
import { useGraphPermissions } from "@/components/graph-search/useGraphPermissions";
import { graphPath, type GraphSettings } from "./kb-graph";

type Settings = Pick<GraphSettings, "config" | "display">;
type Changes = { added: string[]; removed: string[]; changed: string[] };
type Preview = {
  update: Settings & { expected_revision: number; expected_display_revision: number };
  changed_fields: string[]; entity_types: Changes; relation_types: Changes;
};
type Props = { id: string; current: GraphSettings; dirty: boolean; onApply: (settings: GraphSettings) => void };
// 型の削除に伴う配色の削除と、新しい型の既定色は表示設定の変更に含めない。
function changesColor(current: Settings, update: Settings) {
  const before = new Map(current.display.roles);
  const after = new Map(update.display.roles);
  return update.config.entity_types.some(({ id }) => (before.get(id) ?? "primary") !== (after.get(id) ?? "primary"));
}
const fields: Record<string, I18nKey> = {
  mode: "knowledgeBases.graph.mode", publication: "knowledgeBases.graph.publication",
  entity_types: "knowledgeBases.graph.entities", relation_types: "knowledgeBases.graph.relations",
  entity_mappings: "knowledgeBases.graph.transfer.entityMappings", relation_mappings: "knowledgeBases.graph.transfer.relationMappings",
  normalize_entities: "knowledgeBases.graph.normalize_entities", map_relations: "knowledgeBases.graph.map_relations",
  language: "knowledgeBases.graph.transfer.language", display: "knowledgeBases.graph.transfer.display",
};

async function downloadSettings(id: string) {
  const settings = await request<Settings>(`${graphPath(id)}/config/export`);
  const blob = new Blob([JSON.stringify(settings)], { type: "application/json" });
  saveDownloadedFile({ blob, fileName: "graph-settings.json" });
}

export function GraphTransfer(props: Props) {
  const [open, setOpen] = useState(false);
  return <Disclosure summaryProps={{ "data-surface-tint-hover": "neutral" }} icon={FileUp} summary={t("knowledgeBases.graph.transfer.title")}
    description={t("knowledgeBases.graph.transfer.hint")} open={open} onOpenChange={setOpen}>
    {open && (props.dirty ? <Banner severity="warning" title={t("knowledgeBases.graph.transfer.dirty")} /> :
      <TransferForm {...props} />)}
  </Disclosure>;
}

function TransferForm({ id, current, onApply }: Props) {
  const [mode, setMode] = useState<"file" | "copy">("file");
  const [file, setFile] = useState<File>();
  const [source, setSource] = useState("");
  const download = useMutation({ mutationFn: () => downloadSettings(id), retry: false });
  const preview = useMutation({
    retry: false,
    mutationFn: async () => {
      let body: string;
      if (mode === "copy") body = JSON.stringify({ source_knowledge_base_id: source });
      else {
        if (!file || file.size > 1024 * 1024) throw new RangeError();
        const raw = await file.text();
        // 重複した項目名をサーバーで検出できるよう、構文だけ確かめて元の文字列を送る。
        JSON.parse(raw);
        body = `{"settings":${raw}}`;
        if (new Blob([body]).size > 1024 * 1024) throw new RangeError();
      }
      return request<Preview>(`${graphPath(id)}/config/preview`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body,
      });
    },
  });
  const result = preview.data;
  const update = result?.update;
  const stale = update && (update.expected_revision !== current.revision || update.expected_display_revision !== current.display_revision);
  const access = useGraphPermissions(id);
  const restricted = update && ((!access.publish && current.config.publication !== update.config.publication) ||
    (!access.display && changesColor(current, update)));
  const pending = preview.isPending;
  return <div className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-end gap-3">
      <SelectField id="graph-transfer" width="md" label={t("knowledgeBases.graph.transfer.source")}
        value={mode} disabled={pending} onValueChange={(value) => { setMode(value); setSource(""); setFile(undefined); preview.reset(); }}
        options={([ "file", "copy" ] as const).map((value) => ({ value, label: t(`knowledgeBases.graph.transfer.${value}`) }))} />
      <Button variant="secondary" icon={ArrowDownToLine} loading={download.isPending} disabled={!current.revision}
        onClick={() => download.mutate()}>{t("knowledgeBases.graph.transfer.export")}</Button>
    </div>
    {download.isError && <ApiErrorState error={download.error} fallback={t("knowledgeBases.graph.transfer.exportError")} />}
    {mode === "file" ? <TextField id="graph-settings-file" type="file" accept=".json,application/json" width="full"
      label={t("knowledgeBases.graph.transfer.file")} disabled={pending}
      onChange={(e) => { setFile(e.target.files?.[0]); preview.reset(); }} /> :
      <SourcePicker id={id} value={source} disabled={pending} onChange={(value) => { setSource(value); preview.reset(); }} />}
    <Button variant="secondary" icon={FileSearch} loading={pending} disabled={mode === "file" ? !file : !source}
      onClick={() => preview.mutate()}>{t("knowledgeBases.graph.transfer.preview")}</Button>
    {preview.isError && (preview.error instanceof SyntaxError || preview.error instanceof RangeError
      ? <Banner severity="danger" title={t("knowledgeBases.graph.transfer.invalid")} />
      : <ApiErrorState error={preview.error} fallback={t("knowledgeBases.graph.transfer.error")} />)}
    {result && update && (stale ? <Banner severity="warning" title={t("knowledgeBases.graph.transfer.stale")} /> :
      !result.changed_fields.length ? <Banner severity="info" title={t("knowledgeBases.graph.transfer.same")} /> :
        <div className="space-y-3 rounded-lg border border-border p-3 text-sm">
          <p>{t("knowledgeBases.graph.transfer.diff", { fields: result.changed_fields.map((name) =>
            Object.hasOwn(fields, name) ? t(fields[name]) : name).join("、") })}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {(["entity_types", "relation_types"] as const).map((key) => <div key={key} className="min-w-0">
              <h4 className="font-semibold">{t(key === "entity_types" ? "knowledgeBases.graph.entities" : "knowledgeBases.graph.relations")}</h4>
              {(["added", "removed", "changed"] as const).map((kind) => <p key={kind} className="break-all">
                {t(`knowledgeBases.graph.transfer.${kind}`, { count: result[key][kind].length })} {result[key][kind].join("、")}
              </p>)}
            </div>)}
          </div>
          {restricted && <Banner severity="warning" title={t("knowledgeBases.graph.restrictedTransfer")} />}
          <Button icon={Copy} disabled={restricted} onClick={() => onApply({ ...current, config: update.config, display: update.display })}>
            {t("knowledgeBases.graph.transfer.apply")}
          </Button>
        </div>)}
  </div>;
}

function SourcePicker({ id, value, disabled, onChange }: {
  id: string; value: string; disabled: boolean; onChange: (id: string) => void;
}) {
  const [term, setTerm] = useState("");
  const query = useKnowledgeBases({ status: "ACTIVE", q: term.trim(), limit: 50, offset: 0 });
  const choices = query.data?.items.filter((item) => item.id !== id) ?? [];
  return <div className="flex flex-wrap items-end gap-3">
    <TextField id="graph-copy-filter" label={t("knowledgeBases.graph.transfer.filter")} value={term} disabled={disabled}
      onChange={(e) => { setTerm(e.target.value); onChange(""); }} />
    <SelectField id="graph-copy-source" label={t("knowledgeBases.graph.transfer.copy")} width="lg"
      value={value} disabled={disabled || query.isFetching || query.isError} onValueChange={onChange}
      options={[{ value: "", label: t("knowledgeBases.graph.transfer.choose") }, ...choices.map((item) => ({ value: item.id, label: item.name }))]} />
    {query.data?.has_next && <p className="text-xs text-fg-muted">{t("knowledgeBases.graph.transfer.more")}</p>}
    {query.isError && <ApiErrorState error={query.error} fallback={t("knowledgeBases.graph.transfer.sourceError")} onRetry={() => void query.refetch()} />}
  </div>;
}
