/** `GET /api/nl2sql/db-admin/objects` の stub。サーバーと同じく、並べ替えてからページに分ける（#7816）。 */
export interface DbAdminObjectFixture {
  name: string;
  owner: string;
  object_type: string;
  row_count: number | null;
}

const byName = new Intl.Collator("ja", { numeric: true });

/** `sort`・`direction` の順。行数が未取得の行はどちらの向きでも末尾、同じ値の行はいつも名前の昇順。 */
export function sortDbAdminObjects<T extends DbAdminObjectFixture>(requestUrl: string, items: readonly T[]): T[] {
  const params = new URL(requestUrl).searchParams;
  const sort = params.get("sort") ?? "name";
  const sign = params.get("direction") === "desc" ? -1 : 1;
  const compareName = (left: T, right: T) =>
    byName.compare(left.owner, right.owner) || byName.compare(left.name, right.name);
  return [...items].sort((left, right) => {
    if (sort === "row_count") {
      const unknown = sign * Number.MAX_SAFE_INTEGER;
      return sign * ((left.row_count ?? unknown) - (right.row_count ?? unknown)) || compareName(left, right);
    }
    if (sort === "owner") return sign * byName.compare(left.owner, right.owner) || compareName(left, right);
    return sign * compareName(left, right);
  });
}

/** 種類で絞り、並べ替えた 1 ページ（`limit` 件）。続きの cursor は読み始める位置。 */
export function dbAdminObjectPage<T extends DbAdminObjectFixture>(requestUrl: string, items: readonly T[]) {
  const params = new URL(requestUrl).searchParams;
  const type = params.get("type") ?? "all";
  const sorted = sortDbAdminObjects(requestUrl, items).filter((item) => type === "all" || item.object_type === type);
  const start = Number(params.get("cursor") ?? 0);
  const end = start + Number(params.get("limit") ?? 100);
  return {
    runtime: "oracle",
    owner: "APP",
    items: sorted.slice(start, end),
    total: sorted.length,
    table_count: sorted.filter((item) => item.object_type === "table").length,
    view_count: sorted.filter((item) => item.object_type === "view").length,
    next_cursor: end < sorted.length ? String(end) : null,
    refreshed_at: "2026-10-18T09:00:00.000Z",
    catalog_version: 1,
    warnings: [],
  };
}
