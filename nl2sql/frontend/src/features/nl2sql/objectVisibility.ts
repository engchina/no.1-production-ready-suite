import {
  type DbAdminObjectPage,
} from "./types";
import {
  isUserVisibleSchemaObject,
} from "@production-ready/system-settings/sql-screens/objectVisibility";

export {
  isUserVisibleObjectName,
  isUserVisibleSchemaObject,
  filterUserVisibleCatalog,
  filterUserVisibleSchemaObjectPage,
} from "@production-ready/system-settings/sql-screens/objectVisibility";


export function filterUserVisibleDbAdminObjectPage(page: DbAdminObjectPage): DbAdminObjectPage {
  const hidden = page.items.filter((item) => !isUserVisibleSchemaObject(item.owner, item.name));
  const hiddenTables = hidden.filter((item) => item.object_type !== "view").length;
  const hiddenViews = hidden.length - hiddenTables;
  return {
    ...page,
    items: page.items.filter((item) => isUserVisibleSchemaObject(item.owner, item.name)),
    total: Math.max(0, page.total - hidden.length),
    table_count: Math.max(0, page.table_count - hiddenTables),
    view_count: Math.max(0, page.view_count - hiddenViews),
  };
}
