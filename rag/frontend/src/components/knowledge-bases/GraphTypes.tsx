import { Button, SelectField, TextField } from "@production-ready/ui";
import { Plus, Trash2 } from "lucide-react";
import { t } from "@/lib/i18n";
import { canRemove, newEntity, type ColorRole, type EntityType, type GraphSettings } from "./kb-graph";

const roles = (["primary", "detail", "group", "technical"] as const)
  .map((value) => ({ value, label: t(`knowledgeBases.graph.role.${value}`) }));

export function GraphTypes({ data, change, disabled, colorDisabled }: {
  data: GraphSettings; change: (value: GraphSettings) => void; disabled: boolean; colorDisabled: boolean;
}) {
  const { config, display } = data;
  const label = t("knowledgeBases.graph.entities");
  const rows = config.entity_types;
  const roleById = new Map(display.roles);

  function update(entity_types: EntityType[], roles = display.roles) {
    // 最初の型を足したら「型を指定」に、最後の型を消したら「型を指定しない」に替える。
    const mode = !entity_types.length ? "automatic" : !rows.length ? "typed" : config.mode;
    change({ ...data, config: { ...config, entity_types, mode }, display: { roles } });
  }

  function add() {
    const row = newEntity();
    update([...rows, row]);
    requestAnimationFrame(() => document.getElementById(`graph-name-${row.id}`)?.focus());
  }

  function updateRole(id: string, role: ColorRole) {
    const next = display.roles.filter(([type]) => type !== id);
    if (role !== "primary") next.push([id, role]);
    change({ ...data, display: { roles: next } });
  }

  return <section aria-label={label} className="min-w-0 space-y-block border-t border-border pt-block">
    <h3 className="text-sm font-semibold">{label} <span className="tnum text-fg-muted">{rows.length}</span></h3>
    {rows.map((row, index) => {
      const removable = canRemove(config, row.id);
      return <div key={row.id} className="min-w-0 space-y-block rounded-md border border-border bg-surface-sunken p-frame">
        <div className="flex min-w-0 flex-wrap items-end gap-block">
          <TextField id={`graph-name-${row.id}`} label={t("knowledgeBases.graph.name")} required width="md"
            value={row.name} disabled={disabled} onValueChange={(name) => update(rows.map((r) => r.id === row.id ? { ...r, name } : r))} />
          <SelectField id={`graph-role-${row.id}`} label={t("knowledgeBases.graph.role")} width="md"
            options={roles} disabled={colorDisabled} value={roleById.get(row.id) ?? "primary"}
            onValueChange={(role) => updateRole(row.id, role)} />
          <Button type="button" variant="ghost" iconOnly icon={Trash2} disabled={disabled || !removable}
            aria-label={t("knowledgeBases.graph.remove", { type: label, index: index + 1 })}
            onClick={() => update(rows.filter((r) => r.id !== row.id), display.roles.filter(([type]) => type !== row.id))} />
        </div>
        {!removable && <p className="text-xs text-fg-muted">{t("knowledgeBases.graph.used")}</p>}
      </div>;
    })}
    <div className="flex flex-wrap items-center gap-block">
      <Button type="button" variant="secondary" icon={Plus} disabled={disabled} onClick={add}>
        {t("knowledgeBases.graph.addEntity")}
      </Button>
      <p className="text-xs text-fg-muted">{t("knowledgeBases.graph.colorHint")}</p>
    </div>
  </section>;
}
