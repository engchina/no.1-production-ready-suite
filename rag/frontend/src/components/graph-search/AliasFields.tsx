import { SelectField } from "@production-ready/ui";
import { t } from "@/lib/i18n";
import type { IdentityOptions } from "./IdentityFields";

type Proof = { value: string; source_id: string; start: number; scope: "document" | "kb" };
export type Aliases = { aliases: string[]; alias_proofs?: Proof[] };
type Sources = NonNullable<IdentityOptions["identifier_sources"]>;

function position(source: string, proof: Proof) {
  if (proof.start < 0 || !Number.isInteger(proof.start)) return -1;
  const chars = Array.from(source);
  return chars.slice(proof.start, proof.start + Array.from(proof.value).length).join("") === proof.value
    ? chars.slice(0, proof.start).join("").length : -1;
}

function location(sources: Sources, index: number, start: number) {
  const document = sources[index].document_id;
  const documents = [...new Set(sources.map((s) => s.document_id).filter(Boolean))];
  return (document ? t("graph.alias.file", { index: documents.indexOf(document) + 1 }) + " · " : "") +
    t("graph.alias.location", { source: index + 1, start: start + 1 });
}

function reference(sources: Sources, proof: Proof) {
  const index = sources.findIndex((s) => s.source_id === proof.source_id);
  const text = sources[index]?.text;
  const at = text ? position(text, proof) : -1;
  if (at < 0) return null;
  const after = at + proof.value.length;
  return { index, before: text.slice(Math.max(0, at - 60), at), after: text.slice(after, after + 60) };
}

export function validAliasProofs(sources: Sources, data: Aliases, initial: Aliases) {
  return data.aliases.every((name) => {
    const proof = data.alias_proofs?.find((p) => p.value === name);
    if (proof) return !!reference(sources, proof);
    return initial.aliases.includes(name) && !initial.alias_proofs?.some((p) => p.value === name);
  });
}

export function aliasSummary(sources: Sources, data: Aliases) {
  return data.aliases.map((name) => {
    const proof = data.alias_proofs?.find((p) => p.value === name);
    const match = proof && reference(sources, proof);
    return !proof || !match ? name + " · " + t("graph.alias.unverified") : [
      name, t(`graph.alias.${proof.scope}`), location(sources, match.index, proof.start),
      match.before + name + match.after,
    ].join(" · ");
  }).join("\n") || t("graph.noAliases");
}

export function AliasFields({ sources, data, initial, update }: {
  sources: Sources; data: Aliases; initial: Aliases; update: (proofs: Proof[]) => void;
}) {
  return <>{data.aliases.map((name, i) => {
    const proofs = data.alias_proofs ?? [];
    const proof = proofs.find((p) => p.value === name);
    const match = proof && reference(sources, proof);
    const legacy = initial.aliases.includes(name) && !initial.alias_proofs?.some((p) => p.value === name);
    const options = sources.flatMap((source, index) => {
      const rows: { value: string; label: string }[] = [];
      let previous = 0;
      let start = 0;
      for (let at = source.text.indexOf(name); at >= 0; at = source.text.indexOf(name, at + 1)) {
        // 保存先と同じく Unicode のコードポイントで数える。
        start += Array.from(source.text.slice(previous, at)).length;
        previous = at;
        rows.push({ value: JSON.stringify([source.source_id, start]),
          label: location(sources, index, start) + " · " +
            source.text.slice(Math.max(at - 16, 0), at + name.length + 16) });
      }
      return rows;
    });
    function change(next?: Proof) {
      const rest = proofs.filter((p) => p.value !== name);
      update(next ? [...rest, next] : rest);
    }
    return <fieldset key={name} className="min-w-0 space-y-2 rounded-lg border border-border p-3">
      <legend className="max-w-full break-all px-1 font-medium">{name}</legend>
      {!!options.length && <SelectField width="full" id={"alias-source-" + i} label={t("graph.alias.source")}
        value={proof && match ? JSON.stringify([proof.source_id, proof.start]) : ""}
        options={[{ value: "", label: t("graph.select") }, ...options]}
        onValueChange={(key) => {
          if (!key) return change();
          const [source_id, start] = JSON.parse(key) as [string, number];
          change({ value: name, source_id, start, scope: "document" });
        }} />}
      {proof && match ? <>
        <blockquote className="whitespace-pre-wrap break-all rounded-md bg-surface-subtle p-2">
          {match.before}<mark>{name}</mark>{match.after}
        </blockquote>
        <SelectField width="full" id={"alias-scope-" + i} label={t("graph.alias.scope")} value={proof.scope}
          options={([ "document", "kb" ] as const).map((value) => ({ value, label: t(`graph.alias.${value}`) }))}
          onValueChange={(scope) => change({ ...proof, scope })} />
      </> : <p className="text-xs text-fg-muted">
        {t(legacy ? "graph.alias.unverified" : options.length ? "graph.alias.required" : "graph.alias.notFound")}
      </p>}
    </fieldset>;
  })}</>;
}
