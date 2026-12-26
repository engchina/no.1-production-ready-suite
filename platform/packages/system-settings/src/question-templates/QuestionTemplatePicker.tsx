import { useId, useRef, useState, type RefObject } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { TextQuote } from "lucide-react";
import { flushSync } from "react-dom";
import { Link, useLocation } from "react-router-dom";
import {
  ApiErrorState,
  apiErrorMessage,
  Button,
  ButtonLink,
  compareNames,
  EmptyState,
  LoadMoreFooter,
  SearchField,
  SideSheet,
  StatusBadge,
  TableSkeleton,
  TimedLoadingState,
  useConfirm,
} from "@production-ready/ui";

import { QUESTION_TEMPLATES_PATH } from "../paths";
import { QUESTION_TEMPLATE_MESSAGES as m } from "./messages";
import {
  QUESTION_TEMPLATE_KIND_LABELS,
  QUESTION_TEMPLATE_QUERY_KEY,
  questionTemplatePath,
  type QuestionTemplatePageData,
  type QuestionTemplateProduct,
  type QuestionTemplatesApi,
} from "./types";

const PAGE_SIZE = 100;

/** 製品が画面に持つ、固定のテンプレート（翻訳済み）。 */
export interface BuiltInQuestionTemplate {
  id: string;
  name: string;
  body: string;
}

export interface QuestionTemplatePickerProps {
  api: QuestionTemplatesApi;
  product: QuestionTemplateProduct;
  /** 入力欄の今の値。空でなければ、置き換える前に確かめる。 */
  value: string;
  /** 選んだ本文を入力欄に入れる（送信はしない）。 */
  onInsert: (body: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  builtIns?: readonly BuiltInQuestionTemplate[];
  disabled?: boolean;
}

interface Choice {
  id: string;
  name: string;
  description?: string;
  body: string;
  kind: string;
}

/**
 * 質問の入力欄に置く「質問テンプレート」（3 製品共通。#7273）。選ぶと本文が入力欄に入り、利用者が編集してから送る。
 */
export function QuestionTemplatePicker({
  api,
  product,
  value,
  onInsert,
  textareaRef,
  builtIns = [],
  disabled = false,
}: QuestionTemplatePickerProps) {
  const confirm = useConfirm();
  const sheetId = useId();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [openedPath, setOpenedPath] = useState(pathname);
  // 離れてもマウントしたままの画面（NL2SQL）で、移った先の画面をシートで覆わない。
  if (openedPath !== pathname) {
    setOpenedPath(pathname);
    setOpen(false);
  }
  const [keyword, setKeyword] = useState("");
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const templates = useInfiniteQuery({
    queryKey: [...QUESTION_TEMPLATE_QUERY_KEY, "picker", product, keyword],
    queryFn: ({ signal, pageParam }) =>
      api.get<QuestionTemplatePageData>(
        questionTemplatePath("", { product, keyword, usable: true, limit: PAGE_SIZE, offset: pageParam }),
        { signal }
      ),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
      return last.items.length > 0 && loaded < last.total ? loaded : undefined;
    },
    enabled: open,
  });

  const terms = keyword.toLowerCase().split(/\s+/).filter(Boolean);
  const matchedBuiltIns = builtIns.filter(({ name }) => terms.every((term) => name.toLowerCase().includes(term)));
  const stored = templates.data?.pages.flatMap((page) => page.items) ?? [];
  const choices: Choice[] = stored.map((item) => ({
    ...item,
    id: item.template_id,
    kind: QUESTION_TEMPLATE_KIND_LABELS[item.kind],
  }));
  // 組み込みも名前の順に入れる（先頭に寄せない。#2753）。読み込んだ範囲より後ろの物は、続きを読んだときに出す。
  // 読み込み中は、押す直前に並びが動かないように出さない（読めなかったときは組み込みだけを出す）。
  for (const item of templates.isLoading && templates.failureCount === 0 ? [] : matchedBuiltIns) {
    const index = choices.findIndex((choice) => compareNames(item.name, choice.name) < 0);
    if (index >= 0) choices.splice(index, 0, { ...item, kind: m.kindBuiltIn });
    else if (!templates.hasNextPage) choices.push({ ...item, kind: m.kindBuiltIn });
  }
  const total = matchedBuiltIns.length + (templates.data?.pages.at(-1)?.total ?? 0);
  const countText = m.pickerCount
    .replace("{shown}", choices.length.toLocaleString("ja-JP"))
    .replace("{total}", total.toLocaleString("ja-JP"));

  function show() {
    setKeyword("");
    setOpen(true);
  }

  async function choose(body: string) {
    setOpen(false);
    if (value.trim() && value !== body) {
      const ok = await confirm({
        title: m.replaceTitle,
        description: m.replaceDescription,
        confirmLabel: m.replaceConfirm,
        tone: "warning",
        returnFocus: textareaRef.current,
      });
      if (!ok) return;
    }
    // 本文・閉じたシートと確認・カーソルを 1 回で決める。後から動かすと、打ち始めた文の途中へカーソルが移る。
    flushSync(() => onInsert(body));
    const textarea = textareaRef.current;
    if (!textarea) return;
    // 穴埋めの本文（1 行目が「〜：」で終わる）は 1 行目の末尾、ほかは文の末尾から書く。
    const firstLine = body.split("\n", 1)[0];
    const caret = /[：:]$/.test(firstLine) ? firstLine.length : body.length;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(caret, caret);
  }

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        variant="secondary"
        size="sm"
        icon={TextQuote}
        className="justify-self-start self-start"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? sheetId : undefined}
        data-testid="question-template-open"
        onClick={show}
      >
        {m.pickerOpen}
      </Button>
      <SideSheet
        id={sheetId}
        open={open}
        onClose={() => setOpen(false)}
        title={m.pickerTitle}
        closeLabel={m.pickerClose}
        side="right"
        size="md"
        fullScreenBelowSm
        initialFocusRef={searchRef}
        returnFocusRef={triggerRef}
        data-testid="question-template-picker"
        footer={
          <ButtonLink to={QUESTION_TEMPLATES_PATH} linkComponent={Link} variant="secondary" size="sm">
            {m.pickerManage}
          </ButtonLink>
        }
      >
        <div className="grid gap-3">
          <SearchField
            ref={searchRef}
            id={`${sheetId}-search`}
            label={m.search}
            placeholder={m.search}
            value={keyword}
            maxLength={200}
            onSearch={setKeyword}
            clearLabel={m.clearSearch}
            resultCountLabel={m.count.replace("{count}", String(total))}
          />
          {choices.length > 0 ? (
            <ul className="grid gap-2" aria-label={m.list}>
              {choices.map((choice) => (
                <li key={choice.id}>
                  <button
                    type="button"
                    className="grid w-full gap-1 rounded-md border border-border bg-surface px-3 py-2 text-left hover:bg-surface-hover"
                    data-testid={`question-template-choice-${choice.id}`}
                    onClick={() => void choose(choice.body)}
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0 break-words text-sm font-medium text-fg">{choice.name}</span>
                      <StatusBadge variant="neutral" icon={false} label={choice.kind} />
                    </span>
                    {choice.description ? (
                      <span className="break-words text-xs text-fg">{choice.description}</span>
                    ) : null}
                    <span className="line-clamp-2 whitespace-pre-line break-words text-xs text-fg-muted">
                      {choice.body}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {templates.isLoading ? (
            <TimedLoadingState label={m.loading} testId="question-template-picker-loading">
              <TableSkeleton columns={1} />
            </TimedLoadingState>
          ) : templates.error && !templates.data ? (
            <ApiErrorState
              error={templates.error}
              fallback={m.loadFailed}
              retryLabel={m.retry}
              onRetry={() => void templates.refetch()}
            />
          ) : choices.length === 0 ? (
            <EmptyState title={keyword ? m.noMatch : m.empty} hint={keyword ? m.noMatchHint : m.pickerEmptyHint} />
          ) : (
            <LoadMoreFooter
              summary={countText}
              hasMore={templates.hasNextPage}
              loadingMore={templates.isFetchingNextPage}
              loadMoreError={templates.isFetchNextPageError ? apiErrorMessage(templates.error, m.loadFailed) : undefined}
              onLoadMore={() => void templates.fetchNextPage()}
              loadMoreLabel={m.loadMore}
              retryLabel={m.retry}
            />
          )}
        </div>
      </SideSheet>
    </>
  );
}
