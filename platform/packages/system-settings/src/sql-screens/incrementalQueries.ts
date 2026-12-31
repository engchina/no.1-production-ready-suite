import {
  useWorkspaceActive,
} from "./components/WorkspaceState";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import {
  matchesQuery,
} from "@production-ready/ui";
import {
  ApiError,
  apiGet,
  apiGetWithMetadata,
  apiPost,
} from "./lib/api";
import {
  t,
} from "./lib/i18n";
import {
  API_TIMEOUT_MS,
} from "./lib/requestPolicy";
import {
  type Nl2SqlProfile,
  type ProfileSummaryPage,
  type ProfileUsageContext,
  type SchemaCatalogHead,
  type SchemaCatalog,
  type SchemaObjectPage,
  type SchemaObjectDetail,
  type SchemaRefreshActiveJobData,
  type SchemaRefreshJob,
} from "./types";
import {
  filterUserVisibleCatalog,
  filterUserVisibleSchemaObjectPage,
  isUserVisibleSchemaObject,
} from "./objectVisibility";
import {
  formatDbObjectPart,
} from "./dbObjectIdentity";
import {
  profileSummaryPageFromLegacyList,
  type ProfileListSortState,
} from "./profileListState";


export const LEGACY_COMPATIBILITY_STATUSES = new Set([404, 410, 501]);


export type DbAdminObjectQueryScope = "all" | "name_comment";


/** 業務プロファイルが削除済み・アーカイブ済み・権限なしで使えない（利用の情報を取れない。#3355）。 */
export class ProfileUnavailableError extends Error {
  readonly profileId: string;

  constructor(profileId: string) {
    super(t("profiles.error.notFound"));
    this.name = "ProfileUnavailableError";
    this.profileId = profileId;
  }
}


export function isLegacyCompatibilityError(error: unknown): boolean {
  return error instanceof ApiError && LEGACY_COMPATIBILITY_STATUSES.has(error.status);
}


export async function legacyCatalog(signal?: AbortSignal): Promise<SchemaCatalog> {
  return filterUserVisibleCatalog(
    await apiGet<SchemaCatalog>("/api/schema/catalog", {
      signal,
      timeoutMs: API_TIMEOUT_MS.interactiveList,
    })
  );
}


export const nl2sqlIncrementalKeys = {
  profiles: (query: string, sort: string, direction: string) =>
    ["nl2sql", "profiles", "search", query, sort, direction] as const,
  profile: (profileId: string) => ["nl2sql", "profiles", "detail", profileId] as const,
  profileUsageContext: (profileId: string) =>
    ["nl2sql", "profiles", "usage-context", profileId] as const,
  profileOntologyView: (profileId: string) =>
    ["nl2sql", "profiles", "ontology-view", profileId] as const,
  schemaHead: ["schema", "catalog", "head"] as const,
  schemaObjects: (query: string, objectType: string, profileId: string, rowState: string) =>
    ["schema", "objects", query, objectType, profileId, rowState] as const,
  dbAdminObjects: (
    query: string,
    objectType: string,
    rowState: string,
    ownerPrefix = "",
    queryScope: DbAdminObjectQueryScope = "all"
  ) =>
    [
      "nl2sql",
      "db-admin",
      "objects",
      query,
      objectType,
      rowState,
      ownerPrefix,
      queryScope,
    ] as const,
  schemaRefreshJob: (jobId: string) => ["schema", "refresh-job", jobId] as const,
  activeSchemaRefreshJob: ["schema", "refresh-job-discovery", "active"] as const,
  selectAiDbProfileRefreshJob: (jobId: string) =>
    ["nl2sql", "select-ai", "db-profile-refresh-job", jobId] as const,
};


export const DEFAULT_PROFILE_SORT: ProfileListSortState = { key: "name", direction: "asc" };


export function useProfileSummaries(
  query: string,
  sort: ProfileListSortState = DEFAULT_PROFILE_SORT
) {
  const workspaceActive = useWorkspaceActive();
  return useInfiniteQuery({
    enabled: workspaceActive,
    queryKey: nl2sqlIncrementalKeys.profiles(query.trim(), sort.key, sort.direction),
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({
        limit: "50",
        q: query.trim(),
        sort: sort.key,
        direction: sort.direction,
      });
      if (pageParam) params.set("cursor", pageParam);
      return apiGet<ProfileSummaryPage>(`/api/nl2sql/profiles/search?${params}`, {
        signal,
        timeoutMs: API_TIMEOUT_MS.interactiveList,
      }).catch(
        async (error: unknown) => {
          if (!isLegacyCompatibilityError(error)) throw error;
          const profiles = await apiGet<Nl2SqlProfile[]>("/api/nl2sql/profiles", {
            signal,
            timeoutMs: API_TIMEOUT_MS.interactiveList,
          });
          // legacy 一覧 API は sort 非対応。全件返るためこの経路のみ client 側で並べる。
          return profileSummaryPageFromLegacyList(profiles, query, sort);
        }
      );
    },
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    staleTime: 5_000,
  });
}


export function useProfileUsageContext(profileId: string) {
  const workspaceActive = useWorkspaceActive();
  return useQuery({
    queryKey: nl2sqlIncrementalKeys.profileUsageContext(profileId),
    queryFn: async ({ signal }) => {
      const response = await apiGetWithMetadata<ProfileUsageContext>(
        `/api/nl2sql/profiles/${encodeURIComponent(profileId)}/usage-context`,
        { signal, timeoutMs: API_TIMEOUT_MS.interactiveList }
      ).catch(async (error: unknown) => {
        if (!isLegacyCompatibilityError(error)) throw error;
        const profiles = await apiGet<Nl2SqlProfile[]>("/api/nl2sql/profiles", {
          signal,
          timeoutMs: API_TIMEOUT_MS.interactiveList,
        });
        const profile = profiles.find((item) => item.id === profileId && !item.archived);
        if (!profile) throw new ProfileUnavailableError(profileId);
        return {
          data: {
            id: profile.id,
            name: profile.name,
            category: profile.category ?? "",
            description: profile.description,
            allowed_tables: profile.allowed_tables,
            allowed_views: profile.allowed_views,
            clarification_policy: profile.clarification_policy ?? "confirm",
            archived: profile.archived,
            object_scope_version: profile.object_scope_version ?? 1,
            version: profile.version ?? 1,
            etag: profile.etag ?? "",
            updated_at: profile.updated_at ?? "",
          },
          etag: profile.etag ?? "",
        };
      });
      return { profile: response.data, etag: response.etag || response.data.etag };
    },
    enabled: workspaceActive && Boolean(profileId),
    staleTime: 5_000,
    retry: false,
  });
}


export function useSchemaCatalogHead() {
  const workspaceActive = useWorkspaceActive();
  return useQuery({
    enabled: workspaceActive,
    queryKey: nl2sqlIncrementalKeys.schemaHead,
    queryFn: ({ signal }) =>
      apiGet<SchemaCatalogHead>("/api/schema/catalog/head", {
        signal,
        timeoutMs: API_TIMEOUT_MS.interactiveList,
      }).catch(async (error: unknown) => {
        if (!isLegacyCompatibilityError(error)) throw error;
        const catalog = await legacyCatalog(signal);
        return {
          catalog_version: 0,
          schema_fingerprint: catalog.schema_fingerprint ?? "",
          refreshed_at: catalog.refreshed_at,
          object_count: catalog.tables.length,
          column_count: catalog.tables.reduce((total, table) => total + table.columns.length, 0),
          change_token: 0,
          etag: catalog.schema_fingerprint ?? "",
        };
      }),
    staleTime: 5_000,
  });
}


export function useSchemaObjects(
  query: string,
  objectType: string,
  profileId = "",
  rowState = "",
  enabled = true
) {
  const workspaceActive = useWorkspaceActive();
  return useInfiniteQuery({
    enabled: workspaceActive && enabled,
    queryKey: nl2sqlIncrementalKeys.schemaObjects(query.trim(), objectType, profileId, rowState),
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({
        limit: "50",
        q: query.trim(),
        type: objectType,
      });
      if (pageParam) params.set("cursor", pageParam);
      if (pageParam) params.set("include_counts", "false");
      if (profileId) params.set("profile_id", profileId);
      if (rowState) params.set("row_state", rowState);
      return apiGet<SchemaObjectPage>(`/api/schema/objects?${params}`, {
        signal,
        timeoutMs: API_TIMEOUT_MS.interactiveList,
      }).then(filterUserVisibleSchemaObjectPage).catch(async (error: unknown) => {
        if (!isLegacyCompatibilityError(error)) throw error;
        const catalog = await legacyCatalog(signal);
        const items = catalog.tables
          .filter(
            (table) =>
              isUserVisibleSchemaObject(table.owner, table.table_name) &&
              (!objectType || table.table_type.toUpperCase() === objectType.toUpperCase()) &&
              matchesQuery(query, table.owner, table.table_name, table.logical_name, table.comment)
          )
          .map((table) => ({
            owner: table.owner,
            object_name: table.table_name,
            object_type: table.table_type,
            logical_name: table.logical_name,
            comment: table.comment,
            row_count: table.row_count,
            column_count: table.columns.length,
            last_ddl_at: "",
          }));
        return {
          items,
          next_cursor: null,
          total: items.length,
          catalog_version: 0,
        };
      });
    },
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    staleTime: 5_000,
  });
}


export async function getSchemaObjectDetail(
  owner: string,
  objectName: string,
  signal?: AbortSignal
) {
  // path は Oracle の引用規則で解釈される。カタログ上の名前を token（`"Mixed_Case"`）にして送り、
  // 大文字の同名表 `MIXED_CASE` の詳細を読まない（#563）。
  return apiGet<SchemaObjectDetail>(
    `/api/schema/objects/${encodeURIComponent(formatDbObjectPart(owner))}/${encodeURIComponent(
      formatDbObjectPart(objectName)
    )}`,
    { signal, timeoutMs: API_TIMEOUT_MS.interactiveDetail }
  ).catch(async (error: unknown) => {
    if (!isLegacyCompatibilityError(error)) throw error;
    const catalog = await legacyCatalog(signal);
    const table = catalog.tables.find(
      (item) =>
        item.owner === owner && item.table_name === objectName
    );
    if (!table) throw new Error(t("nl2sql.schema.objectNotFound"));
    return {
      table,
      dependencies: (catalog.view_dependencies ?? []).filter(
        (item) =>
          (item.owner ?? "") === owner && item.view_name === objectName
      ),
      catalog_version: 0,
      etag: catalog.schema_fingerprint ?? "",
    };
  });
}


export function useStartSchemaRefresh() {
  return useMutation({
    mutationFn: () =>
      apiPost<SchemaRefreshJob>("/api/schema/refresh-jobs", undefined, {
        timeoutMs: API_TIMEOUT_MS.jobControl,
      }),
  });
}


export function useSchemaRefreshJob(jobId: string) {
  return useQuery({
    queryKey: nl2sqlIncrementalKeys.schemaRefreshJob(jobId),
    queryFn: ({ signal }) =>
      apiGet<SchemaRefreshJob>(`/api/schema/refresh-jobs/${jobId}`, {
        signal,
        timeoutMs: API_TIMEOUT_MS.jobControl,
      }),
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "done" || status === "error" ? false : 1_000;
    },
    retry: false,
  });
}


export function useActiveSchemaRefreshJob(enabled = true) {
  return useQuery({
    queryKey: nl2sqlIncrementalKeys.activeSchemaRefreshJob,
    queryFn: ({ signal }) =>
      apiGet<SchemaRefreshActiveJobData>("/api/schema/refresh-jobs/active", {
        signal,
        timeoutMs: API_TIMEOUT_MS.jobControl,
      }),
    staleTime: 0,
    enabled,
    refetchOnMount: "always",
    refetchOnReconnect: "always",
    refetchOnWindowFocus: "always",
    retry: false,
  });
}
