import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";

import { INFORMATION_TABLE_ROW_CLASS } from "../../lib/list-density";
import { DataTable, type DataTableColumn } from "../data/data-table";
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../data/page-size";
import { OffsetPagination } from "../data/pagination";
import { DocumentPreview, type DocumentTextRange } from "../document-preview/document-preview";
import { ApiErrorState } from "../feedback/api-error-banner";
import { TimedLoadingState } from "../feedback/processing-state";
import { EmptyState } from "../feedback/state-views";
import { MessageText } from "../ui/message-text";
import { SelectField } from "../ui/select-field";
import { Skeleton } from "../ui/skeleton";
import { chatAttachmentWarningTexts } from "./chat-attachment-notices";

/** 添付のプレビューの種類と、頁・表の一覧（backend の `AttachmentPreviewData`）。 */
interface PreviewData {
  attachment_id: string;
  file_name: string;
  view: "pages" | "image" | "text" | "table";
  extracted: boolean;
  pages: { page_number: number; width: number; height: number }[];
  pages_truncated: boolean;
  tables: { name: string; columns: string[]; row_count: number }[];
  has_text: boolean;
  warnings: string[];
}

type CellValue = string | number | boolean | null;

interface TableRows {
  rows: CellValue[][];
  offset: number;
  total: number;
}

/** 添付の中身を読む道具（製品の fetch の作法と URL の作り方）。 */
export interface ChatAttachmentPreviewApi {
  request: <T>(path: string, init?: RequestInit) => Promise<T>;
  /** `<img>` で読む URL（製品の配信の path を付ける）。 */
  url: (path: string) => string;
}

const FETCH_ERROR = "プレビューを表示できませんでした。";
/** 表の選択で、表のほかに読み取った文を表す値。 */
const TEXT_CHOICE = "text";

type Load<T> = { key: string; data?: T; error?: unknown };

/** `path` を読む（変わったら前の要求を取り消して読み直す）。 */
function useLoad<T>(api: ChatAttachmentPreviewApi, path: string) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Load<T>>({ key: "" });
  const key = `${attempt}:${path}`;
  const { request } = api;
  useEffect(() => {
    const controller = new AbortController();
    request<T>(path, { signal: controller.signal }).then(
      (data) => !controller.signal.aborted && setState({ key, data }),
      (error: unknown) => !controller.signal.aborted && setState({ key, error })
    );
    return () => controller.abort();
  }, [request, path, key]);
  return {
    /** 読み直している間は前の内容。 */
    data: state.data,
    error: state.key === key ? state.error : undefined,
    loading: state.key !== key,
    retry: () => setAttempt((value) => value + 1),
  };
}

function PreviewLoading({ label }: { label: string }) {
  return (
    <TimedLoadingState
      label={label}
      placement="panel"
      testId="chat-attachment-preview-loading"
      className="min-h-80 flex-1 grid-rows-[auto_minmax(0,1fr)]"
    >
      <Skeleton className="h-full min-h-60 w-full" />
    </TimedLoadingState>
  );
}

/**
 * 添付のプレビューの中身（3 製品共通。#7123）。PDF は頁の画像、画像・テキストは原本、Excel・CSV は読み取った表、
 * Word・PowerPoint は読み取った文を出す。原本は共通の `DocumentPreview` で描く。
 */
export function ChatAttachmentPreview({
  api,
  attachmentId,
  fileName,
}: {
  api: ChatAttachmentPreviewApi;
  attachmentId: string;
  fileName: string;
}) {
  const base = `/api/chat-attachments/${encodeURIComponent(attachmentId)}`;
  const { data, error, loading, retry } = useLoad<PreviewData>(api, `${base}/preview`);
  const { url, request } = api;
  const pages = useMemo(
    () =>
      data?.pages.map((page) => ({
        pageNumber: page.page_number,
        width: page.width,
        height: page.height,
        imageUrl: (dpi: number) => url(`${base}/pages/${page.page_number}?dpi=${dpi}`),
      })) ?? [],
    [base, data, url]
  );
  const loadTextRange = useCallback(
    (offset: number, signal: AbortSignal) =>
      request<DocumentTextRange>(`${base}/text?offset=${offset}`, { signal }),
    [base, request]
  );

  if (loading) return <PreviewLoading label="プレビューを読み込んでいます" />;
  if (error || !data) return <ApiErrorState error={error} fallback={FETCH_ERROR} onRetry={retry} />;
  const text = (
    <DocumentPreview
      kind="text"
      fileName={fileName}
      loadTextRange={loadTextRange}
      textKey={attachmentId}
      className="min-h-0 flex-1"
    />
  );
  const notes = [
    data.extracted ? "読み取った内容です。書式・画像は表示しません。" : "",
    data.pages_truncated ? `先頭の ${data.pages.length} ページだけを表示しています。` : "",
    ...chatAttachmentWarningTexts(data.warnings),
  ].filter(Boolean);
  return (
    <>
      {notes.length ? (
        <p className="shrink-0 text-xs text-fg-muted" data-testid="chat-attachment-preview-notes">
          <MessageText text={notes.join("")} />
        </p>
      ) : null}
      {data.view === "pages" ? (
        <DocumentPreview
          kind="pdf"
          fileName={fileName}
          pages={{ status: "ready", pages }}
          className="min-h-0 flex-1"
        />
      ) : data.view === "image" ? (
        <DocumentPreview kind="image" fileName={fileName} imageUrl={url(`${base}/image`)} className="min-h-0 flex-1" />
      ) : data.tables.length ? (
        <AttachmentTables api={api} base={base} tables={data.tables} text={data.has_text ? text : null} />
      ) : data.has_text || !data.extracted ? (
        text
      ) : (
        <EmptyState title="表示できる内容がありません" />
      )}
    </>
  );
}

/** 読み取った表（シートの選択・行のページ送り）と、表のほかの文。 */
function AttachmentTables({
  api,
  base,
  tables,
  text,
}: {
  api: ChatAttachmentPreviewApi;
  base: string;
  tables: PreviewData["tables"];
  text: ReactNode;
}) {
  const fieldId = useId();
  const [choice, setChoice] = useState("0");
  const options = [
    ...tables.map((table, index) => ({ value: String(index), label: table.name })),
    ...(text ? [{ value: TEXT_CHOICE, label: "表以外の文" }] : []),
  ];
  return (
    <>
      {options.length > 1 ? (
        <SelectField
          id={fieldId}
          label="表示する内容"
          value={choice}
          options={options}
          onValueChange={setChoice}
          width="lg"
          className="shrink-0"
          data-testid="chat-attachment-preview-table"
        />
      ) : null}
      {choice === TEXT_CHOICE ? (
        text
      ) : (
        <AttachmentTable key={choice} api={api} base={base} index={Number(choice)} table={tables[Number(choice)]} />
      )}
    </>
  );
}

function cellText(value: CellValue | undefined): string {
  return value === null || value === undefined ? "" : String(value);
}

function AttachmentTable({
  api,
  base,
  index,
  table,
}: {
  api: ChatAttachmentPreviewApi;
  base: string;
  index: number;
  table: PreviewData["tables"][number];
}) {
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState<number>(DEFAULT_PAGE_SIZE);
  const { data, error, loading, retry } = useLoad<TableRows>(
    api,
    `${base}/rows?table=${index}&offset=${offset}&limit=${limit}`
  );
  const columns = useMemo<DataTableColumn<CellValue[]>[]>(
    () =>
      table.columns.map((name, column) => ({
        key: String(column),
        header: name,
        render: (row) => cellText(row[column]),
      })),
    [table.columns]
  );
  if (error) return <ApiErrorState error={error} fallback={FETCH_ERROR} onRetry={retry} />;
  if (!data) return <PreviewLoading label="表を読み込んでいます" />;
  return (
    // パネルの残りの高さを表に使い、表の中だけをスクロールさせる（ページ送りは常に見える）。
    <div className="flex min-h-60 min-w-0 flex-1 flex-col gap-action" aria-busy={loading || undefined}>
      <DataTable
        columns={columns}
        rows={data.rows}
        getRowKey={(_, row) => data.offset + row}
        rowProps={() => ({ className: INFORMATION_TABLE_ROW_CLASS })}
        stickyHeader
        horizontalScroll
        className="min-h-0"
        scrollAriaLabel={table.name}
        empty={<EmptyState title="行がありません" />}
        testId="chat-attachment-preview-rows"
      />
      <OffsetPagination
        offset={data.offset}
        limit={limit}
        total={data.total}
        count={data.rows.length}
        disabled={loading}
        onPageChange={(_, next) => setOffset(next)}
        onPageSizeChange={(next) => {
          setLimit(next);
          setOffset(0);
        }}
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        hideSinglePage
      />
    </div>
  );
}
