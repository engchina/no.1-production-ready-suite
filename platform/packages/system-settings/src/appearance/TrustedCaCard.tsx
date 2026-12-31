import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import {
  ApiErrorState,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ClearActionButton,
  DataTable,
  displayDateTimeFormat,
  EmptyState,
  FIELD_WIDTH_CLASS,
  IdentifierText,
  INFORMATION_TABLE_VISIBLE_ROWS,
  ListToolbar,
  RowActionMenu,
  SearchField,
  StatusBadge,
  TableSkeleton,
  TimedLoadingState,
  apiErrorMessage,
  matchesQuery,
  toast,
  useConfirm,
  type DataTableColumn,
} from "@production-ready/ui";

import { FileDropzone } from "../oci/FileDropzone";
import type { AppearanceMessages } from "./messages";

/** 登録した CA 証明書（`GET /api/settings/trusted-ca` の 1 件。#6469）。 */
export interface TrustedCaCertificate {
  fingerprint_sha256: string;
  subject: string;
  issuer: string;
  not_before: string;
  not_after: string;
  expired: boolean;
  added_by: string;
  added_at: string;
}

export interface TrustedCaUploadResult {
  added: TrustedCaCertificate[];
  skipped_fingerprints: string[];
}

/** 製品の API 関数（`/api/settings/trusted-ca`。system_admin だけが使える）。 */
export interface TrustedCaApi {
  list: (options: { signal?: AbortSignal }) => Promise<TrustedCaCertificate[]>;
  upload: (file: File) => Promise<TrustedCaUploadResult>;
  remove: (fingerprint: string) => Promise<unknown>;
}

export const TRUSTED_CA_QUERY_KEY = ["settings", "trusted-ca"] as const;

// システムの設定の時間帯で書く（#3265）。
const dateFormat = displayDateTimeFormat({ year: "numeric", month: "2-digit", day: "2-digit" });
const dateTimeFormat = displayDateTimeFormat({
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));
}

/** 主体・発行者・指紋で絞り込む。指紋は証明書を見る道具で書き方が違うので、「:」のある形と無い形の両方で当てる（#7433）。 */
function matches(item: TrustedCaCertificate, query: string): boolean {
  const fingerprint = item.fingerprint_sha256;
  return matchesQuery(query, item.subject, item.issuer, fingerprint, fingerprint.replaceAll(":", ""));
}

export interface TrustedCaCardProps {
  api: TrustedCaApi;
  messages: AppearanceMessages;
}

/**
 * 「信頼する CA 証明書」（#6469）: 自己署名・私有 CA の証明書を使う接続先へ接続するため、system_admin が
 * CA 証明書を登録する。登録は 3 製品で 1 つで、外部への HTTPS の検証に次の接続から効く。
 */
export function TrustedCaCard({ api, messages: m }: TrustedCaCardProps) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [uploadError, setUploadError] = useState("");
  const [resetSignal, setResetSignal] = useState(0);
  const [query, setQuery] = useState("");
  const certificates = useQuery({ queryKey: TRUSTED_CA_QUERY_KEY, queryFn: ({ signal }) => api.list({ signal }) });

  const upload = useMutation({
    mutationFn: (file: File) => api.upload(file),
    onMutate: () => setUploadError(""),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: TRUSTED_CA_QUERY_KEY });
      setResetSignal((value) => value + 1);
      if (result.added.length > 0) {
        toast.success(fill(m.trustedCaAdded, { count: result.added.length }));
      }
      if (result.skipped_fingerprints.length > 0) {
        toast.info(fill(m.trustedCaSkipped, { count: result.skipped_fingerprints.length }));
      }
    },
    onError: (error) => setUploadError(apiErrorMessage(error, m.trustedCaUploadFailed)),
  });

  const remove = useMutation({
    mutationFn: (fingerprint: string) => api.remove(fingerprint),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: TRUSTED_CA_QUERY_KEY });
      toast.success(m.trustedCaDeleted);
    },
    onError: (error) => toast.error(apiErrorMessage(error, m.trustedCaDeleteFailed)),
  });

  async function confirmRemove(certificate: TrustedCaCertificate) {
    const ok = await confirm({
      title: fill(m.trustedCaDeleteTitle, { subject: certificate.subject }),
      description: m.trustedCaDeleteDescription,
      confirmLabel: m.trustedCaDelete,
      tone: "danger",
    });
    if (ok) remove.mutate(certificate.fingerprint_sha256);
  }

  const columns: DataTableColumn<TrustedCaCertificate>[] = [
    {
      key: "subject",
      header: m.trustedCaColumnSubject,
      rowHeader: true,
      className: "md:min-w-48",
      render: (item) => <span className="block break-words font-medium text-fg">{item.subject}</span>,
    },
    {
      key: "issuer",
      header: m.trustedCaColumnIssuer,
      narrow: "summary",
      className: "break-words text-xs text-fg",
      render: (item) => item.issuer,
    },
    {
      key: "validity",
      header: m.trustedCaColumnValidity,
      narrow: "summary",
      summaryLabel: true,
      render: (item) => (
        <span className="flex flex-wrap items-center gap-2 text-xs tabular-nums text-fg">
          <span className="whitespace-nowrap">
            {`${dateFormat.format(item.not_before)} – ${dateFormat.format(item.not_after)}`}
          </span>
          {item.expired ? <StatusBadge variant="danger" label={m.trustedCaExpired} /> : null}
        </span>
      ),
    },
    {
      key: "fingerprint",
      header: m.trustedCaColumnFingerprint,
      narrow: "summary",
      summaryLabel: true,
      className: "w-56 max-w-56",
      render: (item) => (
        <IdentifierText
          value={item.fingerprint_sha256}
          truncate
          copy={{
            label: m.trustedCaCopyFingerprint,
            copiedMessage: m.trustedCaFingerprintCopied,
            failedMessage: m.trustedCaFingerprintCopyFailed,
          }}
        />
      ),
    },
    {
      key: "added",
      header: m.trustedCaColumnAdded,
      narrow: "summary",
      summaryLabel: true,
      className: "whitespace-nowrap text-xs tabular-nums text-fg-muted",
      render: (item) => `${dateTimeFormat.format(item.added_at)}（${item.added_by || "—"}）`,
    },
    {
      key: "actions",
      header: m.trustedCaColumnActions,
      align: "right",
      render: (item) => (
        <RowActionMenu
          actions={[
            { id: "delete", label: m.trustedCaDelete, icon: Trash2, tone: "danger", onSelect: () => void confirmRemove(item) },
          ]}
          ariaLabel={fill(m.trustedCaRowActions, { subject: item.subject })}
          testId={`trusted-ca-row-actions-${item.fingerprint_sha256.replaceAll(":", "")}`}
        />
      ),
    },
  ];

  const rows = certificates.data ?? [];
  const visibleRows = rows.filter((item) => matches(item, query));
  return (
    <Card className="min-w-0" data-testid="appearance-trusted-ca">
      <CardHeader>
        <CardTitle>{m.trustedCaTitle}</CardTitle>
        <CardDescription>{m.trustedCaDescription}</CardDescription>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-4">
        <FileDropzone
          variant="compact"
          controlClassName={FIELD_WIDTH_CLASS.lg}
          label={m.trustedCaFileLabel}
          accept=".pem,.crt,.cer"
          formatLabel=".PEM / .CRT / .CER"
          hint={m.trustedCaFileHint}
          errorText={uploadError}
          loading={upload.isPending}
          loadingText={m.trustedCaUploading}
          resetSignal={resetSignal}
          dataTestId="trusted-ca-upload"
          onFiles={([file]) => {
            if (file) upload.mutate(file);
          }}
        />
        {certificates.isLoading ? (
          <TimedLoadingState label={m.trustedCaLoading} testId="trusted-ca-loading">
            <TableSkeleton columns={5} />
          </TimedLoadingState>
        ) : certificates.error ? (
          <ApiErrorState
            error={certificates.error}
            fallback={m.trustedCaLoadFailed}
            retryLabel={m.trustedCaRetry}
            onRetry={() => void certificates.refetch()}
          />
        ) : rows.length === 0 ? (
          <EmptyState title={m.trustedCaEmpty} />
        ) : (
          <div className="grid min-w-0 gap-2">
            <ListToolbar
              search={
                <SearchField
                  id="trusted-ca-search"
                  label={m.trustedCaSearch}
                  value={query}
                  onSearch={setQuery}
                  clearLabel={m.trustedCaClearSearch}
                  resultCountLabel={fill(m.trustedCaSearchCount, { count: visibleRows.length })}
                />
              }
              // 件数の読み上げは検索欄が行う（#1891）。
              count={{ total: rows.length, matched: query ? visibleRows.length : undefined, live: false }}
              testId="trusted-ca-list-toolbar"
            />
            <DataTable
              rows={visibleRows}
              columns={columns}
              getRowKey={(item) => item.fingerprint_sha256}
              ariaLabel={m.trustedCaListLabel}
              empty={
                <EmptyState
                  title={m.trustedCaNoMatch}
                  action={<ClearActionButton label={m.trustedCaClearSearch} onClick={() => setQuery("")} />}
                />
              }
              stickyHeader
              visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
              // 狭い画面は主体・行の操作だけを列で出し、ほかは主体の下の補足に畳む（#6297）。
              tableClassName="w-full md:min-w-[56rem]"
              testId="trusted-ca-table"
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
