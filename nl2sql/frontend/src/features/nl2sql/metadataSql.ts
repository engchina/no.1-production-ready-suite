import { formatDbObjectName } from "./dbObjectIdentity";
import type { MetadataInputObject, SchemaAnnotation, SchemaColumn } from "./types";

/**
 * 「情報を取得」で取り直した表（共通の取得の結果。#6355）を、入力情報の欄に出す文にする。
 * 表示だけに使い、生成の材料は backend が保存したカタログから読む（画面の文を送らない）。
 */
export function buildMetadataInputTexts(objects: MetadataInputObject[]) {
  const structure: string[] = [];
  const primaryKeys: string[] = [];
  const foreignKeys: string[] = [];
  const samples: string[] = [];
  const annotations: string[] = [];

  for (const object of objects) {
    const qualifiedName = formatDbObjectName(object);
    structure.push(
      [
        `OBJECT: ${qualifiedName}`,
        `TYPE: ${object.object_type}`,
        `COMMENT: ${object.comment || "-"}`,
        "COLUMNS:",
        ...object.columns.map(
          (column) =>
            `- ${column.column_name}: ${column.data_type} ` +
            `NULLABLE=${column.nullable ? "Y" : "N"} ` +
            // 既存ドメインは COMMENT より前に置く(コメント本文と混ざらない)。
            (column.domain_name ? `DOMAIN=${column.domain_name} ` : "") +
            `COMMENT=${column.comment || "-"}`
        ),
      ].join("\n")
    );

    const constraints = object.constraints ?? [];
    const pk = constraints.filter((constraint) => /\sP(\(|$)/.test(constraint));
    if (pk.length > 0) primaryKeys.push(`OBJECT: ${qualifiedName}\n${pk.join("\n")}`);
    const fk = constraints.filter((constraint) => /\sR(\(|$)/.test(constraint));
    if (fk.length > 0) foreignKeys.push(`OBJECT: ${qualifiedName}\n${fk.join("\n")}`);

    const sampleLines = object.columns.map((column) => `${column.column_name}: ${sampleSummary(column)}`);
    if (sampleLines.length > 0) samples.push(`OBJECT: ${qualifiedName}\n${sampleLines.join("\n")}`);

    const annotationLines = [
      ...(object.annotations.length > 0 ? [`(${tableLabel})  ${annotationText(object.annotations)}`] : []),
      ...object.columns
        .filter((column) => (column.annotations ?? []).length > 0)
        .map((column) => `${column.column_name}  ${annotationText(column.annotations ?? [])}`),
    ];
    if (annotationLines.length > 0) annotations.push(`OBJECT: ${qualifiedName}\n${annotationLines.join("\n")}`);
  }

  return {
    structureText: structure.join("\n\n"),
    primaryKeyText: primaryKeys.join("\n\n"),
    foreignKeyText: foreignKeys.join("\n\n"),
    sampleText: samples.join("\n\n"),
    annotationText: annotations.join("\n\n"),
  };
}

const tableLabel = "TABLE";

function annotationText(items: SchemaAnnotation[]) {
  return items.map((item) => (item.value ? `${item.name}='${item.value}'` : item.name)).join("; ");
}

/** 値の例の欄の 1 列（採取の状態が値でないときは、その理由の記号を出す）。 */
export function sampleSummary(column: SchemaColumn) {
  const profile = column.profile;
  const status = profile?.sampling ?? "not_profiled";
  if (status !== "sampled") return `[${status}${profile?.pii_category ? `:${profile.pii_category}` : ""}]`;
  const values = column.sample_values.join(", ");
  const marks = [
    profile?.complete_values ? "ALL" : "",
    profile?.is_unique ? "UNIQUE" : "",
    profile?.value_format ? `FORMAT=${profile.value_format}` : "",
  ].filter(Boolean);
  return [values || "-", ...marks.map((mark) => `[${mark}]`)].join(" ");
}

/** 採取の状態の行（列ごとの上書きの表の 1 行）。 */
export interface SamplingRow {
  key: string;
  owner: string;
  objectName: string;
  qualifiedName: string;
  column: SchemaColumn;
}

export function samplingRows(objects: MetadataInputObject[]): SamplingRow[] {
  return objects.flatMap((object) =>
    object.columns.map((column) => ({
      key: `${object.owner}.${object.name}.${column.column_name}`,
      owner: object.owner,
      objectName: object.name,
      qualifiedName: formatDbObjectName(object),
      column,
    }))
  );
}
