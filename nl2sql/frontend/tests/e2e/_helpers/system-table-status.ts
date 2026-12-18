/** 接続確認・システムテーブル管理・夜間検査で同じ管理オブジェクトから件数と明細を返す。 */
export type SchemaStatus = "missing" | "partial" | "outdated" | "ready";
type SystemObjectType = "TABLE" | "INDEX" | "SEQUENCE" | "PACKAGE" | "PACKAGE BODY";

const SCHEMA_HEAD = 17;
export const EXPECTED_OBJECT_COUNT = 51;
export const EXPECTED_TABLE_COUNT = 27;
export const APPLIED_VERSIONS = [0, 1, 2, 3, 5, 6, 7, 8, 9, 15, 17] as const;

const SYSTEM_TABLE_NAMES = [
  "NL2SQL_SCHEMA_OPERATIONS",
  "NL2SQL_SCHEMA_MIGRATIONS",
  "NL2SQL_ONTOLOGY_REVISIONS",
  "NL2SQL_ONTOLOGY_NODES",
  "NL2SQL_ONTOLOGY_EDGES",
  "NL2SQL_ONTOLOGY_PROFILE_VIEWS",
  "NL2SQL_ONTOLOGY_QUERY_SESSIONS",
  "NL2SQL_ONTOLOGY_ARTIFACTS",
  "NL2SQL_ONTOLOGY_PROPOSALS",
  "NL2SQL_ONTOLOGY_IDEMPOTENCY",
  "NL2SQL_ONTOLOGY_SOURCE_DOCS",
  "NL2SQL_ONTOLOGY_JOBS",
  "NL2SQL_ONTOLOGY_RECOMMENDATIONS",
  "NL2SQL_CHANGE_TOKENS",
  "NL2SQL_PROFILES",
  "NL2SQL_SCHEMA_CATALOG_HEAD",
  "NL2SQL_SCHEMA_OBJECTS",
  "NL2SQL_SCHEMA_COLUMNS",
  "NL2SQL_SCHEMA_CONSTRAINTS",
  "NL2SQL_SCHEMA_DEPENDENCIES",
  "NL2SQL_SCHEMA_SAMPLES",
  "NL2SQL_SCHEMA_REFRESH_JOBS",
  "NL2SQL_STATE_DOCUMENTS",
  "NL2SQL_MIGRATION_OUTBOX",
  "NL2SQL_ONTOLOGY_PROFILE_VIEW_REVISIONS",
  "NL2SQL_EVALUATION_JOBS",
  "NL2SQL_EVALUATION_RESULTS",
] as const;

const SYSTEM_INDEX_NAMES = [
  "IX_NL2SQL_ONT_NODE_PHYSICAL",
  "IX_NL2SQL_ONT_NODE_EMBED",
  "IX_NL2SQL_ONT_EDGE_SOURCE",
  "IX_NL2SQL_ONT_EDGE_TARGET",
  "IX_NL2SQL_ONT_SESSION_PROFILE",
  "IX_NL2SQL_ONT_ART_SESSION",
  "IX_NL2SQL_ONT_PROP_SESSION",
  "IX_NL2SQL_ONT_IDEMPOTENCY_RESOURCE",
  "IX_NL2SQL_ONT_SOURCE_PROFILE",
  "IX_NL2SQL_ONT_JOB_STATE",
  "IX_NL2SQL_ONT_REC_QUESTION",
  "UX_NL2SQL_ONT_ONE_PUBLISHED",
  "IX_NL2SQL_PROFILES_LIST",
  "IX_NL2SQL_SCHEMA_OBJECT_LIST",
  "IX_NL2SQL_SCHEMA_COLUMN_SEARCH",
  "IX_NL2SQL_SCHEMA_REFRESH_STATE",
  "IX_NL2SQL_STATE_DOCUMENT_LIST",
  "UX_NL2SQL_MIGRATION_OUTBOX_VERSION",
  "IX_NL2SQL_ONT_VIEW_REVISION",
  "IX_NL2SQL_ONT_PROPOSAL_PROFILE",
  "IX_NL2SQL_SCHEMA_REFRESH_LEASE",
  "IX_NL2SQL_EVAL_JOB_STATE",
  "IX_NL2SQL_EVAL_JOB_LEASE",
] as const;

const SYSTEM_REQUIRED_OBJECTS: ReadonlyArray<{
  name: string;
  object_type: SystemObjectType;
}> = [
  ...SYSTEM_TABLE_NAMES.map((name) => ({ name, object_type: "TABLE" as const })),
  ...SYSTEM_INDEX_NAMES.map((name) => ({ name, object_type: "INDEX" as const })),
  { name: "NL2SQL_MIGRATION_SNAPSHOT_SEQ", object_type: "SEQUENCE" },
];

const PARTIAL_MISSING_NAMES = new Set([
  "NL2SQL_EVALUATION_JOBS",
  "NL2SQL_EVALUATION_RESULTS",
  "IX_NL2SQL_EVAL_JOB_STATE",
  "IX_NL2SQL_EVAL_JOB_LEASE",
]);

function systemObjectRows(status: SchemaStatus, count = EXPECTED_OBJECT_COUNT) {
  return SYSTEM_REQUIRED_OBJECTS.slice(0, count).map((object, index) => {
    const exists =
      status === "ready" ||
      status === "outdated" ||
      (status === "partial" && !PARTIAL_MISSING_NAMES.has(object.name));
    const isTable = object.object_type === "TABLE";
    return {
      ...object,
      owner: "NL2SQL_APP",
      qualified_name: `NL2SQL_APP.${object.name}`,
      exists,
      estimated_rows: exists && isTable ? index + 1 : null,
      created_at: exists ? "2026-07-19T00:00:00Z" : null,
      last_analyzed_at: exists && isTable ? "2026-07-19T01:00:00Z" : null,
    };
  });
}

export function systemTables(
  status: SchemaStatus,
  options: {
    operationStatus?: string;
    objectCount?: number;
    lastErrorCode?: string;
  } = {}
) {
  const ready = status === "ready";
  const missing = status === "missing";
  const operationStatus = options.operationStatus ?? "idle";
  const missingObjects =
    status === "partial"
      ? SYSTEM_REQUIRED_OBJECTS.filter((object) => PARTIAL_MISSING_NAMES.has(object.name))
      : status === "missing"
        ? [...SYSTEM_REQUIRED_OBJECTS]
        : [];
  const missingTableCount = missingObjects.filter(
    (object) => object.object_type === "TABLE"
  ).length;
  const tableRows = systemObjectRows(status).filter(
    (object) => object.object_type === "TABLE"
  );
  return {
    status,
    schema_head: SCHEMA_HEAD,
    applied_versions: missing ? [] : ready ? [...APPLIED_VERSIONS] : [0, 1, 2, 3, 5, 6],
    pending_versions: missing ? [...APPLIED_VERSIONS] : ready ? [] : [7, 8, 9, 15, 17],
    expected_object_count: EXPECTED_OBJECT_COUNT,
    existing_object_count: EXPECTED_OBJECT_COUNT - missingObjects.length,
    expected_table_count: EXPECTED_TABLE_COUNT,
    existing_table_count: EXPECTED_TABLE_COUNT - missingTableCount,
    missing_objects: missingObjects,
    tables: tableRows.map((object) => ({
      name: object.name,
      exists: object.exists,
      estimated_rows: object.estimated_rows,
      created_at: object.created_at,
      last_analyzed_at: object.last_analyzed_at,
    })),
    objects: systemObjectRows(status, options.objectCount),
    operation_state: {
      status: operationStatus,
      operation_kind: operationStatus === "running" ? "initialize" : null,
      lease_expires_at: operationStatus === "running" ? "2026-07-19T00:02:00Z" : null,
      last_error_code:
        operationStatus === "failed"
          ? (options.lastErrorCode ?? "ORA-00600")
          : null,
      schema_epoch: missing ? 0 : 7,
      updated_at: missing ? null : "2026-07-19T00:00:00Z",
    },
  };
}
