import { Banner, Disclosure, SelectField, Switch, TextField } from "@production-ready/ui";
import { t } from "@/lib/i18n";

type Identifier = { namespace: string; value: string; source_id: string; start: number; confirmed: boolean };
export type Identity = { merge_into?: string | null; identifier?: Identifier | null };
export type IdentityOptions = {
  merge_choices?: { label: string; item_id: string; excerpt: string }[];
  identifier_sources?: { source_id: string; text: string; document_id?: string | null }[];
  choices_partial?: boolean;
};

export function identitySummary(options: IdentityOptions, value: Identity) {
  const target = options.merge_choices?.find((row) => row.item_id === value.merge_into);
  if (value.merge_into) return t("graph.mergedInto", { label: target?.label ?? t("graph.missingOwner") });
  if (value.identifier) return t("graph.verifiedAs", { namespace: value.identifier.namespace, value: value.identifier.value });
  return t("graph.standalone");
}

export function validIdentity({ identifier: proof }: Identity) {
  return !proof || (proof.confirmed && proof.start >= 0 && !!proof.value && proof.value === proof.value.trim() && /^[a-z][a-z0-9._-]{0,63}$/.test(proof.namespace));
}

export function IdentityFields({ options, value, onChange }: {
  options: IdentityOptions; value: Identity; onChange: (next: Identity) => void;
}) {
  const choices = options.merge_choices ?? [];
  const sources = options.identifier_sources ?? [];
  const proof = value.identifier;
  const selected = sources.find((s) => s.source_id === proof?.source_id);
  const owner = choices.find((row) => row.item_id === value.merge_into);
  const match = proof?.value && selected ? selected.text.indexOf(proof.value) : -1;
  const ambiguous = !!(proof && selected && match >= 0 && selected.text.indexOf(proof.value, match + 1) >= 0);
  function update(next: Identifier) {
    const text = sources.find((row) => row.source_id === next.source_id)?.text ?? "";
    const position = next.value ? text.indexOf(next.value) : -1;
    // JavaScript の文字位置を、原文を検証する Python と同じコードポイント単位にする。
    const start = position < 0 ? -1 : Array.from(text.slice(0, position)).length;
    onChange({ identifier: { ...next, start, confirmed: false } });
  }
  if (!choices.length && !sources.length && !value.merge_into && !proof) return null;
  return <Disclosure summary={t("graph.identity")}>
    <div className="mt-3 space-y-3">
      {options.choices_partial && <Banner severity="warning" title={t("graph.editPartial")} />}
      <SelectField width="full" id="identity-owner" label={t("graph.owner")} disabled={!!proof || (!choices.length && !value.merge_into)}
        value={value.merge_into ?? ""} onValueChange={(key) => onChange({ merge_into: key || null })}
        options={[{ value: "", label: t("graph.noOwner") }, ...choices.map((row, i) => ({
          value: row.item_id, label: t("graph.choice", { index: i + 1, label: row.label }),
        }))]} />
      {owner && <p className="rounded-md bg-surface-subtle p-2">{owner.excerpt}</p>}
      <p className="text-xs text-fg-muted">{t("graph.ownerHint")}</p>
      <label className="flex items-center justify-between gap-2 border-t border-border pt-3">
        {t("graph.registerCode")}
        <Switch checked={!!proof} disabled={!!value.merge_into || !sources.length}
          onCheckedChange={(on) => onChange({ identifier: on
            ? { namespace: "", value: "", source_id: sources[0].source_id, start: -1, confirmed: false } : null })} />
      </label>
      {proof && <>
        <TextField width="full" id="identity-namespace" maxLength={64} label={t("graph.namespace")}
          value={proof.namespace} onChange={(event) => update({ ...proof, namespace: event.target.value })} />
        <p className="text-xs text-fg-muted">{t("graph.namespaceHint")}</p>
        {sources.length > 1 && <SelectField width="full" id="identity-source" label={t("graph.proofSource")}
          value={proof.source_id} onValueChange={(id) => update({ ...proof, source_id: id })}
          options={sources.map((row, i) => ({ value: row.source_id, label: t("graph.choice", { index: i + 1, label: row.text.slice(0, 40) }) }))} />}
        <blockquote className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md border border-border p-2">
          {selected && match >= 0 ? <>{selected.text.slice(0, match)}<mark>{proof.value}</mark>
            {selected.text.slice(match + proof.value.length)}</> : selected?.text}
        </blockquote>
        <TextField width="full" id="identity-value" maxLength={256} label={t("graph.code")}
          value={proof.value} onChange={(e) => update({ ...proof, value: e.target.value })} onBlur={() => { if (proof.value !== proof.value.trim()) update({ ...proof, value: proof.value.trim() }); }} />
        {proof.value && match < 0 && <Banner severity="warning" title={t("graph.noCode")} />}
        {ambiguous && <p className="text-xs text-fg-muted">{t("graph.firstCode")}</p>}
        <label className="flex items-center justify-between gap-2">{t("graph.codeConfirm")}
          <Switch disabled={match < 0} checked={proof.confirmed}
            onCheckedChange={(confirmed) => onChange({ identifier: { ...proof, confirmed } })} />
        </label>
      </>}
    </div>
  </Disclosure>;
}
