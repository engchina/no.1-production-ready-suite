import type { Page } from "./test";

/** 実行のエラーや同期を検査する spec 用の、DB を変えない取込プレビュー。2 列目は列名にできない見出し。 */
export async function mockTabularPreview(page: Page) {
  await page.route("**/api/nl2sql/db-admin/import-tabular", async (route) => {
    const request = route.request().postDataJSON() as Record<string, unknown>;
    if (!request.preview) return route.fallback();
    const types = (request.column_types ?? {}) as Record<string, string>;
    const names = (request.column_names ?? {}) as Record<string, string>;
    const columns = [
      { source_name: "ID", default_column_name: "ID", data_type: "NUMBER" },
      { source_name: "氏名", default_column_name: "COLUMN_2", data_type: "VARCHAR2(40 CHAR)" },
    ].map((column) => ({
      ...column,
      column_name: (names[column.default_column_name] ?? column.default_column_name).toUpperCase(),
      data_type: types[column.default_column_name] ?? column.data_type,
      nullable: true,
    }));
    const [id, name] = columns;
    const table = `"${String(request.table_name)}"`;
    return route.fulfill({ json: { data: {
      table_name: request.table_name, owner: "APP", qualified_name: `APP.${request.table_name}`,
      filename: request.filename, sheet_name: request.sheet_name, mode: request.mode,
      columns,
      row_count: 1, executed: false, preview: true,
      ddl: `CREATE TABLE ${table} ("${id.column_name}" ${id.data_type}, "${name.column_name}" ${name.data_type});\n`
        + `COMMENT ON COLUMN ${table}."${name.column_name}" IS '氏名'`,
      insert_sql: `INSERT INTO ${table} ("${id.column_name}", "${name.column_name}") VALUES (:c0, :c1)`,
      warnings: [], sample_rows: [{ [id.column_name]: "1", [name.column_name]: "担当者 A" }],
    } } });
  });
}
