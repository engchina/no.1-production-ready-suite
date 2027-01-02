import {
  useWorkspaceActive,
} from "@production-ready/system-settings/sql-screens/components/WorkspaceState";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import {
  compareNames,
  matchesQuery,
} from "@production-ready/ui";
import {
  ApiError,
  apiGet,
  apiGetWithMetadata,
  apiPost,
} from "@/lib/api";
import {
  t,
} from "@/lib/i18n";
import {
  API_TIMEOUT_MS,
} from "@production-ready/system-settings/sql-screens/lib/requestPolicy";
import {
  type DbAdminObjectPage,
  type Nl2SqlProfile,
  type SchemaObjectPage,
  type SchemaTable,
  type SelectAiDbProfileRefreshJobData,
} from "./types";
import {
  filterUserVisibleDbAdminObjectPage,
  isUserVisibleSchemaObject,
} from "./objectVisibility";
import {
  formatDbObjectName,
  formatDbObjectPart,
} from "./dbObjectIdentity";
import type { DbObjectSortState } from "./components/DbObjectManagementShared";
import {
  type ProfileOntologyViewData,
} from "@production-ready/system-settings/sql-screens/ontology/types";
import {
  nl2sqlIncrementalKeys,
  isLegacyCompatibilityError,
  type DbAdminObjectQueryScope,
  legacyCatalog,
} from "@production-ready/system-settings/sql-screens/incrementalQueries";

export {
  nl2sqlIncrementalKeys,
  useProfileSummaries,
  useSchemaCatalogHead,
  useSchemaObjects,
  useSchemaRefreshJob,
} from "@production-ready/system-settings/sql-screens/incrementalQueries";


/**
 * 一時的な失敗(ネットワーク断・タイムアウト・認証 cookie 反映前の 401・408/429)のみ
 * 最大 2 回再試行する。HTTP ステータスを持つそれ以外の応答(404/5xx 等)は再試行せず、
 * 既存の ErrorState + 手動「再試行」導線に委ねる。
 * ログイン直後の遷移でワークスペースが ErrorState のまま残るレースの回復用。
 */
function retryTransientOnly(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false;
  if (error instanceof ApiError) {
    return error.status === 401 || error.status === 408 || error.status === 429;
  }
  return true;
}


export function useProfileDetail(profileId: string) {
  const workspaceActive = useWorkspaceActive();
  return useQuery({
    queryKey: nl2sqlIncrementalKeys.profile(profileId),
    queryFn: async ({ signal }) => {
      const response = await apiGetWithMetadata<Nl2SqlProfile>(
        `/api/nl2sql/profiles/${encodeURIComponent(profileId)}`,
        { signal, timeoutMs: API_TIMEOUT_MS.interactiveList }
      ).catch(async (error: unknown) => {
        if (!isLegacyCompatibilityError(error)) throw error;
        const profiles = await apiGet<Nl2SqlProfile[]>("/api/nl2sql/profiles", {
          signal,
          timeoutMs: API_TIMEOUT_MS.interactiveList,
        });
        const profile = profiles.find((item) => item.id === profileId);
        if (!profile) throw new Error(t("profiles.error.notFound"));
        return { data: profile, etag: profile.etag ?? "" };
      });
      return { profile: response.data, etag: response.etag || response.data.etag };
    },
    enabled: workspaceActive && Boolean(profileId),
    staleTime: 5_000,
    retry: retryTransientOnly,
  });
}


export function useProfileOntologyView(profileId: string, enabled = true) {
  const workspaceActive = useWorkspaceActive();
  return useQuery({
    queryKey: nl2sqlIncrementalKeys.profileOntologyView(profileId),
    queryFn: ({ signal }) =>
      apiGet<ProfileOntologyViewData>(
        `/api/nl2sql/profiles/${encodeURIComponent(profileId)}/ontology-view`,
        { signal, timeoutMs: API_TIMEOUT_MS.interactiveDetail }
      ),
    enabled: workspaceActive && Boolean(profileId) && enabled,
    staleTime: 5_000,
    retry: retryTransientOnly,
  });
}


export function useDbAdminObjects(
  query: string,
  objectType: string,
  rowState: string,
  ownerPrefix = "",
  queryScope: DbAdminObjectQueryScope = "all",
  /** 並べ替え。サーバーが全件を並べてからページに分ける（#7816）。 */
  sort: DbObjectSortState = { key: "name", direction: "asc" }
) {
  const workspaceActive = useWorkspaceActive();
  return useInfiniteQuery({
    enabled: workspaceActive,
    queryKey: [
      ...nl2sqlIncrementalKeys.dbAdminObjects(query.trim(), objectType, rowState, ownerPrefix.trim(), queryScope),
      sort.key,
      sort.direction,
    ],
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({
        limit: "100",
        q: query.trim(),
        type: objectType || "all",
        row_state: rowState || "all",
      });
      if (sort.key !== "name" || sort.direction !== "asc") {
        params.set("sort", sort.key);
        params.set("direction", sort.direction);
      }
      if (pageParam) params.set("cursor", pageParam);
      if (pageParam) params.set("include_counts", "false");
      if (ownerPrefix.trim()) params.set("owner_prefix", ownerPrefix.trim());
      if (queryScope !== "all") params.set("query_scope", queryScope);
      return apiGet<DbAdminObjectPage>(`/api/nl2sql/db-admin/objects?${params}`, {
        signal,
        timeoutMs: API_TIMEOUT_MS.interactiveList,
      }).then(filterUserVisibleDbAdminObjectPage);
    },
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    staleTime: 5_000,
    placeholderData: (previous) => previous,
    retry: false,
  });
}


/** Catalog 検索と同じ突合対象で 1 object を判定する(legacy fallback 用)。 */
function legacySchemaObjectMatchesQuery(table: SchemaTable, query: string) {
  return matchesQuery(
    query,
    table.owner,
    table.table_name,
    table.logical_name,
    table.comment,
    ...table.columns.flatMap((column) => [column.column_name, column.logical_name])
  );
}


export async function getSchemaObjectSnapshot(
  owner: string,
  objectType: string,
  query = "",
  signal?: AbortSignal
) {
  const normalizedQuery = query.trim();
  const names = new Set<string>();
  let cursor = "";
  const seenCursors = new Set<string>();
  try {
    do {
      const params = new URLSearchParams({
        limit: "100",
        // API の owner は Oracle の引用規則で解釈される。カタログ上の名前を token にして送る（#563）。
        owner: formatDbObjectPart(owner),
        type: objectType.trim().toUpperCase(),
        q: normalizedQuery,
        include_counts: "false",
      });
      if (cursor) params.set("cursor", cursor);
      const page = await apiGet<SchemaObjectPage>(`/api/schema/objects?${params}`, {
        signal,
        timeoutMs: API_TIMEOUT_MS.interactiveList,
      });
      for (const object of page.items) {
        if (!isUserVisibleSchemaObject(object.owner, object.object_name)) continue;
        // 引用名を大文字化すると、大文字の同名表として選択される（#561）。
        names.add(formatDbObjectName({ owner: object.owner, name: object.object_name }));
      }
      const next = page.next_cursor ?? "";
      if (!next || seenCursors.has(next)) break;
      seenCursors.add(next);
      cursor = next;
    } while (cursor);
    // 名前の順（数は数値の順。#2765）。
    return [...names].sort((left, right) => compareNames(left, right));
  } catch (error) {
    if (!isLegacyCompatibilityError(error)) throw error;
    const catalog = await legacyCatalog(signal);
    return catalog.tables
      .filter(
        (table) =>
          isUserVisibleSchemaObject(table.owner, table.table_name) &&
          table.owner === owner.trim() &&
          (objectType.toUpperCase() === "VIEW"
            ? ["VIEW", "MATERIALIZED VIEW"].includes(table.table_type.toUpperCase())
            : table.table_type.toUpperCase() === objectType.toUpperCase()) &&
          legacySchemaObjectMatchesQuery(table, normalizedQuery)
      )
      .map((table) => formatDbObjectName({ owner: table.owner, name: table.table_name }))
      .sort((left, right) => compareNames(left, right));
  }
}


export function useStartSelectAiDbProfileRefresh() {
  return useMutation({
    mutationFn: () =>
      apiPost<SelectAiDbProfileRefreshJobData>(
        "/api/nl2sql/select-ai/db-profiles/refresh-jobs",
        undefined,
        {
          timeoutMs: API_TIMEOUT_MS.jobControl,
        }
      ),
  });
}


export function useSelectAiDbProfileRefreshJob(jobId: string) {
  return useQuery({
    queryKey: nl2sqlIncrementalKeys.selectAiDbProfileRefreshJob(jobId),
    queryFn: ({ signal }) =>
      apiGet<SelectAiDbProfileRefreshJobData>(
        `/api/nl2sql/select-ai/db-profile-refresh-jobs/${jobId}`,
        {
          signal,
          timeoutMs: API_TIMEOUT_MS.jobControl,
        }
      ),
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "pending" || status === "running" ? 1_000 : false;
    },
    retry: false,
  });
}
