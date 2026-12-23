import { Button, Disclosure, SelectField, Switch, TextField, TextareaField, ToggleChip } from "@production-ready/ui";
import { Plus, Trash2 } from "lucide-react";
import { t } from "@/lib/i18n";
import { canRemove, newEntity, type ColorRole, type EntityType, type GraphSettings, type RelationType } from "./kb-graph";

const roles = (["primary", "detail", "group", "technical"] as const)
  .map((value) => ({ value, label: t(`knowledgeBases.graph.role.${value}`) }));

function Endpoints({ row, types, edit, disabled }: {
  row: RelationType; types: EntityType[]; edit: (patch: Partial<RelationType>) => void; disabled: boolean;
}) {
  return <>
    {(["source_types", "target_types"] as const).map((key) => (
      <fieldset key={key} className="min-w-0 space-y-1">
        <legend className="text-sm font-medium">{t(`knowledgeBases.graph.${key}`)}</legend>
        <div className="flex flex-wrap gap-1">
          {types.map(({ id, name }) => {
            const selected = row[key].includes(id);
            return <ToggleChip key={id} selected={selected} disabled={disabled || !name.trim()}
              onClick={() => edit({ [key]: selected ? row[key].filter((v) => v !== id) : [...row[key], id] })}>
              <span className="break-all">{name || t("knowledgeBases.graph.nameRequired")}</span>
            </ToggleChip>;
          })}
        </div>
      </fieldset>
    ))}
    <p className="text-xs text-fg-muted">{t("knowledgeBases.graph.all")}</p>
  </>;
}

export function GraphTypes({ data, change, disabled, relation, colorDisabled = disabled }: {
  data: GraphSettings; change: (value: GraphSettings) => void; disabled: boolean; relation: boolean; colorDisabled?: boolean;
}) {
  const { config, display } = data;
  const label = t(relation ? "knowledgeBases.graph.relations" : "knowledgeBases.graph.entities");
  const key = relation ? "relation_types" : "entity_types";
  const rows = config[key];
  const roleById = new Map(display.roles);

  function add() {
    const row = newEntity();
    const updated = relation
      ? [...config.relation_types, { ...row, directed: true, source_types: [], target_types: [] }]
      : [...config.entity_types, row];
    const mode = !relation && !rows.length && config.mode === "automatic" ? "guided" : config.mode;
    change({ ...data, config: { ...config, [key]: updated, mode } });
    requestAnimationFrame(() => document.getElementById(`graph-name-${row.id}`)?.focus());
  }

  function remove(id: string) {
    const updated = rows.filter((row) => row.id !== id);
    const mode = !relation && !updated.length && config.mode === "guided" ? "automatic" : config.mode;
    change({ ...data, config: { ...config, [key]: updated, mode },
      display: { roles: display.roles.filter(([type]) => type !== id) } });
  }

  function updateRole(id: string, role: ColorRole) {
    const next = display.roles.filter(([type]) => type !== id);
    if (role !== "primary") next.push([id, role]);
    change({ ...data, display: { roles: next } });
  }

  return <section aria-label={label} className="min-w-0 space-y-3 border-t border-border pt-4">
    <h3 className="text-sm font-semibold">{label} <span className="tnum text-fg-muted">{rows.length}</span></h3>
    {/* 下の「説明と例」を出すスイッチなので、一覧より前に置く。関係型が無ければ効かないので出さない（#7102）。 */}
    {relation && rows.length > 0 && <div className="space-y-1">
      <label className="flex w-fit items-center gap-2 text-sm">
        <Switch aria-describedby="graph-map-relations-help" disabled={disabled} checked={config.map_relations}
          onCheckedChange={(map_relations) => change({ ...data, config: { ...config, map_relations } })} />
        {t("knowledgeBases.graph.map_relations")}
      </label>
      <p id="graph-map-relations-help" className="text-xs text-fg-muted">{t("knowledgeBases.graph.mapRelationsHelp")}</p>
    </div>}
    {rows.map((row, index) => {
      const edit = (patch: Partial<RelationType>) => change({ ...data, config: { ...config,
        [key]: rows.map((r) => r.id === row.id ? { ...r, ...patch } : r) } });
      const removable = canRemove(config, row.id);
      return <div key={row.id} className="min-w-0 space-y-3 rounded-md border border-border bg-surface-sunken p-3">
        <div className="flex min-w-0 flex-wrap items-end gap-3">
          <TextField id={`graph-name-${row.id}`} label={t("knowledgeBases.graph.name")} required width="md"
            value={row.name} disabled={disabled} onValueChange={(name) => edit({ name })} />
          {"directed" in row ? (
            <label className="flex items-center gap-2 self-center text-sm">
              <Switch checked={row.directed} disabled={disabled} onCheckedChange={(directed) => edit({ directed })} />
              {t("knowledgeBases.graph.directed")}
            </label>
          ) : (
            <SelectField id={`graph-role-${row.id}`} label={t("knowledgeBases.graph.role")} width="md"
              options={roles} disabled={colorDisabled} value={roleById.get(row.id) ?? "primary"}
              onValueChange={(role) => updateRole(row.id, role)} />
          )}
          <Button type="button" variant="ghost" iconOnly icon={Trash2} disabled={disabled || !removable}
            aria-label={t("knowledgeBases.graph.remove", { type: label, index: index + 1 })} onClick={() => remove(row.id)} />
        </div>
        {!removable && <p className="text-xs text-fg-muted">{t("knowledgeBases.graph.used")}</p>}
        {"directed" in row && config.entity_types.length > 0 &&
          <Endpoints row={row} edit={edit} types={config.entity_types} disabled={disabled} />}
        {/* エンティティ型の説明と例は構築に使わないので欄を出さない。保存済みの値はそのまま送り返す（#7097）。 */}
        {relation && config.map_relations && <Disclosure variant="plain" summary={t("knowledgeBases.graph.extra")}>
          <p className="mb-3 text-xs text-fg-muted">{t("knowledgeBases.graph.extraHint")}</p>
          <div className="grid min-w-0 gap-3 lg:grid-cols-2">
            <TextareaField id={`graph-description-${row.id}`} label={t("knowledgeBases.graph.description")} rows={3}
              width="full" disabled={disabled} value={row.description ?? ""} onValueChange={(description) => edit({ description: description || null })} />
            <TextareaField id={`graph-examples-${row.id}`} label={t("knowledgeBases.graph.examples")} rows={3}
              width="full" disabled={disabled} value={row.examples.join("\n")} onValueChange={(value) => edit({ examples: value ? value.split("\n") : [] })} />
          </div>
        </Disclosure>}
      </div>;
    })}
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" variant="secondary" icon={Plus} disabled={disabled} onClick={add}>
        {t(relation ? "knowledgeBases.graph.addRelation" : "knowledgeBases.graph.addEntity")}
      </Button>
      {!relation && <p className="text-xs text-fg-muted">{t("knowledgeBases.graph.colorHint")}</p>}
    </div>
  </section>;
}
