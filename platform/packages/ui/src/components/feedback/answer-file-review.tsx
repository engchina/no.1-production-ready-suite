import { matchesQuery } from "../../lib/text-match";
import { BookOpen, CheckCircle2, Info, MessageSquareText, PencilLine, RotateCcw, Search, ThumbsDown, ThumbsUp } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { ListSkeleton, Skeleton } from "../ui/skeleton";
import { ProcessingIndicator, TimedLoadingState, REFRESH_REVEAL_DELAY_MS } from "./processing-state";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { useConfirm } from "../ui/confirm-dialog";
import { RadioOptionGroup } from "../ui/radio-option-group";
import { SearchField } from "../ui/search-field";
import { SelectedSources } from "../ui/selected-sources";
import { SideSheet } from "../ui/side-sheet";
import {
  FeedbackDetailsForm,
  type FeedbackControlsSubmission,
  type FeedbackControlsValue,
  type FeedbackDetailsFormLabels,
  type FeedbackReasonOption,
} from "./feedback-controls";
import {
  cited,
  files,
  locator,
  page,
  passagePageLabel,
  position,
  selectionLimit,
  type AnswerRating,
  type FileReviewAction,
  type FileReviewMethod,
  type FileReviewState,
  type ReviewText,
} from "./file-review-model";
import { MessageText } from "../ui/message-text";

type Mode = FileReviewMethod;
type Activity = "restore" | "open" | "reload" | "original" | "vote" | "details";

/**
 * 「解決しなかった」の理由・コメント・修正した回答の入力（#5906）。評価そのものは `vote` が先に保存し、ここは任意で足す。
 * 修正した回答は品質評価のケースと登録済み Q&A の元になるので、資料の選び直しとは別に残せるようにする。
 */
export interface AnswerFileReviewDetails {
  reasons: readonly FeedbackReasonOption[];
  labels: FeedbackDetailsFormLabels;
  /** 「修正した回答」の欄を出す。 */
  correctedAnswer?: boolean;
  commentMaxLength?: number;
  /** その回答の保存済みの内容（無ければ空で開く）。 */
  value?: (id: string) => FeedbackControlsValue | null | undefined;
  /** 保存する。成功の Toast は製品が出す。 */
  save: (id: string, submission: FeedbackControlsSubmission) => Promise<void>;
}
const progressLabels = {
  open: "fileReview.loading", reload: "fileReview.loading", original: "fileReview.reading",
  restore: "fileReview.restoringOpen",
} as const;

interface Props {
  /** 評価する回答の ID（評価・理由の保存先）。 */
  rootId: string;
  t: ReviewText;
  readOnly?: boolean;
  disabled?: boolean;
  loadingRating?: boolean;
  /** 資料を選ぶ面の状態（回答で AI に渡した資料・外している資料・選べる数の上限）。面を開くときに読む。 */
  load: () => Promise<FileReviewState>;
  /** 長さを制限した根拠の原文を読み直す（製品が持つときだけ）。 */
  original?: (documentId: string) => Promise<Record<string, string>>;
  /**
   * 送り直す（`answer`）・外した資料を戻す（`restore`）。送り直しは面を閉じてから渡す: 製品が同じ質問を検索の範囲
   * つきで送り直し、検索と回答の経過は通常の送信と同じ場所（主画面）に出る。返すのは操作の後の状態。
   */
  change: (action: FileReviewAction) => Promise<FileReviewState>;
  vote: (id: string, value: AnswerRating) => Promise<void>;
  details?: AnswerFileReviewDetails;
  initialRating?: AnswerRating | null;
}

/**
 * 回答の評価と、資料を選んで同じ質問を送り直す面（#6053・#6057。3 製品で同じ形）。
 *
 * 方法は「選んだ資料だけで回答」と「ほかの資料も探して回答」（0 件でも押せる）の 2 つ。主ボタンを押すと面を閉じ、
 * 製品が同じ質問を送り直す（回答は会話・検索の新しい回答になる）。選ばなかった資料は外し、明示的に戻すまで
 * 使わない。
 */
export function AnswerFileReview({
  rootId,
  t,
  readOnly,
  disabled,
  loadingRating,
  load,
  original,
  change,
  vote,
  details,
  initialRating,
}: Props) {
  const [state, setState] = useState<FileReviewState | null>(null);
  const [rating, setRating] = useState<AnswerRating | null>(initialRating ?? null);
  const [error, setError] = useState("");
  const [activity, setActivity] = useState<Activity | null>(null);
  const running = useRef(false);
  const retryFailed = useRef<(() => void) | undefined>(undefined);
  const busy = activity !== null;
  const [open, setOpen] = useState(false);
  // 既定の方法は「選んだ資料だけで回答」（#6051）。面を開くたびに既定へ戻す。
  const [mode, setMode] = useState<Mode>("only");
  const [checked, setChecked] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState("");
  const [passages, setPassages] = useState<Record<string, string>>({});
  const [manage, setManage] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  // この画面で理由を保存したか。製品が保存済みの内容をまだ返していなくても、消す前に確かめるために持つ。
  const [recorded, setRecorded] = useState(false);
  const [voting, setVoting] = useState<AnswerRating | null>(null);
  const confirm = useConfirm();
  const list = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const selectionId = useId();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const groups = useMemo(
    () => files(state?.citations ?? []).filter((file) => !Object.hasOwn(state?.excluded ?? {}, file.id)),
    [state?.citations, state?.excluded],
  );
  const matching = groups.filter((f) => matchesQuery(query, f.name));
  const shown = new Set(matching.map((f) => f.id));
  const dropping = groups.filter((f) => !checked.includes(f.id));
  const hidden = dropping.filter((f) => !shown.has(f.id)).length;
  const excluded = state?.excluded ?? {};
  const total = new Set([...Object.keys(excluded), ...dropping.map((f) => f.id)]).size;
  const selectedFile = groups.find((f) => f.id === preview);
  // 選べる資料の数の上限（#5981）。上限に達したら、選んでいない資料を選べなくする（選んだ資料は外せる）。
  const limit = selectionLimit(state);
  const atLimit = checked.length >= limit;
  /** 面を開いた最初の状態（方法は既定、選択なし、一覧の先頭）に戻す。 */
  function start() {
    setQuery("");
    setPreview("");
    setManage(false);
    setMode("only");
    setChecked([]);
    if (list.current) list.current.scrollTop = 0;
  }
  async function operation(kind: Activity, fn: () => Promise<void>, retry?: () => void) {
    if (running.current) return;
    running.current = true;
    retryFailed.current = retry;
    setActivity(kind);
    setError("");
    try {
      await fn();
    } catch (e) {
      if (active.current) setError(e instanceof Error ? e.message : t("fileReview.error"));
    } finally {
      running.current = false;
      if (active.current) setActivity(null);
    }
  }
  const hasDetails = () => {
    const saved = details?.value?.(rootId);
    return recorded || !!(saved && (saved.reason || saved.comment || saved.correctedAnswer));
  };
  /** 評価だけを保存する。資料の選び直しと理由の入力は、評価の後に出る別のボタンから開く（1 つのボタンに 1 つの処理。#5906）。 */
  async function mark(value: AnswerRating) {
    const current = rating ?? initialRating;
    if (current === value || running.current) return;
    // 「解決した」は理由・コメント・修正した回答を持たないので、変える前に確かめる（保存は同じ行の上書き）。
    if (
      value === "helpful" &&
      hasDetails() &&
      !(await confirm({
        title: t("fileReview.clearDetailsTitle"),
        description: t("fileReview.clearDetailsDescription"),
        confirmLabel: t("fileReview.clearDetailsConfirm"),
        tone: "warning",
      }))
    )
      return;
    setVoting(value);
    void operation("vote", async () => {
      await vote(rootId, value);
      if (!active.current) return;
      setRating(value);
      if (value === "helpful") {
        setDetailsOpen(false);
        setRecorded(false);
      }
    }, () => void mark(value));
  }
  /** 資料を選ぶ面を開く。 */
  function review() {
    void operation("open", async () => {
      setOpen(true);
      start();
      const s = await load();
      if (!active.current) return;
      if (!Array.isArray(s?.citations)) throw new Error(t("fileReview.error"));
      setState(s);
    }, review);
  }
  function saveDetails(submission: FeedbackControlsSubmission) {
    if (!details) return;
    void operation("details", async () => {
      await details.save(rootId, submission);
      if (!active.current) return;
      setRecorded(true);
      setDetailsOpen(false);
    }, () => saveDetails(submission));
  }
  function readOriginal(documentId: string) {
    if (!original) return;
    void operation("original", async () => {
      const result = await original(documentId);
      if (active.current) setPassages(result);
    }, () => readOriginal(documentId));
  }
  /** 同じ質問を送り直す。面を閉じてから製品へ渡し、検索と回答の経過は主画面に出る。 */
  function resend() {
    setOpen(false);
    setError("");
    change({ action: "answer", selected: checked, method: mode }).then(
      (s) => {
        if (active.current) setState(s);
      },
      (e) => {
        if (active.current) setError(e instanceof Error ? e.message : t("fileReview.error"));
      },
    );
  }
  function restore(selected: string[]) {
    void operation("restore", async () => {
      const s = await change({ action: "restore", selected, method: mode });
      if (!active.current) return;
      setState(s);
      // すべて戻したら資料の一覧へ戻る。
      setManage(Object.keys(s.excluded).length > 0);
    });
  }
  const close = () => {
    if (!busy) {
      setOpen(false);
      setError("");
    }
  };
  const back = () => {
    if (selectedFile) {
      setPreview("");
      requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
    } else if (manage) {
      setManage(false);
    } else close();
  };
  const errorView = error && (
    <Banner
      severity="danger"
      action={
        <Button
          size="sm"
          icon={RotateCcw}
          loading={activity === "reload"}
          variant="secondary"
          onClick={() => retryFailed.current ? retryFailed.current() :
            void operation("reload", async () => {
              const s = await load();
              if (active.current) setState(s);
            })
          }
        >
          {t("fileReview.retry")}
        </Button>
      }
    >
      {error}
    </Banner>
  );
  const currentRating = rating ?? initialRating;
  const title = activity === "open" ? t("fileReview.title") : selectedFile
    ? t("fileReview.original")
    : manage
      ? t("fileReview.manage", { count: Object.keys(excluded).length })
      : t("fileReview.title");
  // 主ボタンは、方法だけで名前を決める（チェックの有無で変えない。#5921）。
  const mixing = mode === "mix";
  const actionTitle = t(mixing ? "fileReview.confirmOpen" : "fileReview.confirm");
  const processing = activity && activity !== "vote" && activity !== "details" ? t(progressLabels[activity]) : null;
  const replaceBody = activity === "open" || activity === "original" || (activity === "reload" && !state);
  const listing = !!state && !replaceBody && !selectedFile && !manage;
  return (
    <div className="space-y-action" data-testid="answer-file-review">
      {!open && loadingRating && (
        // 回答ごとに出るので、経過時間つきの枠にせず、評価のボタンの形の骨組みだけを出す（#5921）。
        <div className="flex gap-action" role="status" aria-label={t("fileReview.loading")}>
          <Skeleton className="h-[var(--button-height-sm)] w-24" />
          <Skeleton className="h-[var(--button-height-sm)] w-32" />
        </div>
      )}
      {!readOnly && !(!open && loadingRating) && (
        <div role="group" aria-labelledby={selectionId + "-question"} className="space-y-action">
          <p id={selectionId + "-question"} className="text-sm">
            {t("fileReview.question")}
          </p>
          <div className="flex flex-wrap gap-action">
            {(["helpful", "not_helpful"] as const).map((value) => (
              <Button
                key={value}
                size="sm"
                variant="secondary"
                icon={value === "helpful" ? ThumbsUp : ThumbsDown}
                loading={activity === "vote" && voting === value}
                disabled={busy || disabled || loadingRating}
                aria-pressed={currentRating === value}
                onClick={() => void mark(value)}
              >
                {t(value === "helpful" ? "fileReview.helpful" : "fileReview.notHelpful")}
              </Button>
            ))}
          </div>
          {currentRating === "not_helpful" && (
            <>
              <div className="flex flex-wrap items-center gap-action" data-testid="file-review-next">
                <Button
                  size="sm"
                  variant="secondary"
                  icon={Search}
                  loading={activity === "open"}
                  disabled={busy || disabled}
                  onClick={review}
                >
                  {t("fileReview.title")}
                </Button>
                {details && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={PencilLine}
                    disabled={busy || disabled}
                    aria-expanded={detailsOpen}
                    onClick={() => setDetailsOpen((previous) => !previous)}
                  >
                    {t(details.correctedAnswer ? "fileReview.detailsWithAnswer" : "fileReview.details")}
                  </Button>
                )}
                {details && hasDetails() && (
                  <span className="inline-flex items-center gap-text text-xs text-fg-muted" role="status">
                    <CheckCircle2 size={14} className="text-success-fg" aria-hidden />
                    {t("fileReview.detailsSaved")}
                  </span>
                )}
              </div>
              {details && detailsOpen && (
                <FeedbackDetailsForm
                  reasons={details.reasons}
                  labels={details.labels}
                  value={details.value?.(rootId)}
                  correctedAnswer={details.correctedAnswer}
                  commentMaxLength={details.commentMaxLength}
                  disabled={busy || disabled}
                  saving={activity === "details"}
                  onSubmit={saveDetails}
                  onCancel={() => setDetailsOpen(false)}
                />
              )}
            </>
          )}
        </div>
      )}
      {!open && errorView}
      {(state || open) && (
        <SideSheet
          side="right"
          size="md"
          fullScreenBelowSm
          initialFocus="dialog"
          open={open}
          onClose={close}
          title={title}
          closeLabel={t("fileReview.close")}
          bodyClassName="flex min-h-0 flex-col gap-action"
          footer={
            <div className="space-y-action">
              {errorView}
              {listing && (
                <p className="flex flex-col text-xs text-fg-muted tnum sm:flex-row sm:flex-wrap sm:gap-x-action" role="status" aria-atomic="true">
                  <span>
                    {t("fileReview.selectionCountLimited", {
                      scope: t(query ? "fileReview.showing" : "fileReview.all", { shown: matching.length, total: groups.length }),
                      keep: checked.length,
                      limit,
                    })}
                  </span>{" "}
                  <span>
                    {t(hidden ? "fileReview.exclusionWithHidden" : "fileReview.exclusionCount", {
                      remove: dropping.length, total, hidden,
                    })}
                  </span>
                  {atLimit && (
                    // 選べない理由。件数と同じ読み上げの領域に置き、選べないチェックボックスからも参照する。
                    <span
                      id={selectionId + "-limit"}
                      data-testid="file-review-limit"
                      className="flex basis-full items-start gap-text"
                    >
                      <span className="pr-icon-line"><Info size={14} aria-hidden /></span>
                      <span>{t("fileReview.selectionLimit", { limit })}</span>
                    </span>
                  )}
                </p>
              )}
              {listing && (
                <SelectedSources
                  label={t("fileReview.selected")}
                  removeLabel={(name) => t("fileReview.remove", { name })}
                  items={groups.filter((file) => checked.includes(file.id))}
                  onRemove={(id) => setChecked((previous) => previous.filter((key) => key !== id))}
                  focusAfterLast={() => document.getElementById(selectionId + "-search")?.focus()}
                  disabled={busy}
                />
              )}
              <div className="flex flex-wrap items-center gap-action">
                {listing && (
                  <Button
                    icon={MessageSquareText}
                    // 「ほかの資料も探して回答」は 0 件でも押せる（出ている資料をすべて外して探し直す）。
                    disabled={busy || (!checked.length && !mixing)}
                    onClick={resend}
                  >
                    {actionTitle}
                  </Button>
                )}
                <Button disabled={busy} variant="secondary" onClick={back}>
                  {t("fileReview.back")}
                </Button>
              </div>
            </div>
          }
        >
          {processing && (replaceBody ? (
            <TimedLoadingState label={processing} operationKey={activity} activityIcon={activity === "open" ? "spinner" : "none"} testId="file-review-progress">
              <ListSkeleton rows={{ base: 3, md: 5 }} rowClassName="h-16" />
            </TimedLoadingState>
          ) : (
            <ProcessingIndicator active label={processing} operationKey={activity} revealDelayMs={REFRESH_REVEAL_DELAY_MS}
              activityIcon={activity === "reload" ? "none" : "spinner"} testId="file-review-progress" />
          ))}
          {!replaceBody && state && (
            <div
              hidden={!!selectedFile || manage}
              className={selectedFile || manage ? "hidden" : "flex h-full min-h-0 flex-col gap-action"}
            >
              <RadioOptionGroup<Mode>
                legend={t("fileReview.method")}
                className="[&_[data-field-width-exempt]]:grid-cols-1 sm:[&_[data-field-width-exempt]]:grid-cols-2"
                options={[
                  { value: "only", label: t("fileReview.only") },
                  { value: "mix", label: t("fileReview.mixOpen") },
                ]}
                value={mode}
                disabled={busy}
                onValueChange={setMode}
              />
              <h3 className="shrink-0 text-sm font-semibold">{t("fileReview.given")}</h3>
              <SearchField
                id={selectionId + "-search"}
                value={query}
                disabled={busy}
                onSearch={setQuery}
                label={t("fileReview.filename")}
                placeholder={t("fileReview.placeholder")}
                clearLabel={t("fileReview.clear")}
                aria-controls={selectionId}
                debounceMs={0}
              />
              <div
                id={selectionId}
                ref={list}
                role="region"
                aria-label={t("fileReview.candidates")}
                tabIndex={0}
                className="min-h-32 flex-1 space-y-action overflow-y-auto overscroll-contain rounded-md border border-border bg-surface-sunken p-action"
              >
                {!matching.length && (
                  <p className="text-sm text-fg-muted"><MessageText text={t(query ? "fileReview.noMatch" : "fileReview.none")} /></p>
                )}
                {matching.map((f) => {
                  const selected = checked.includes(f.id);
                  const count = f.hits.filter(cited).length;
                  // 上限に達したら、選んでいない資料は選べない（選んだ資料は外せる）。
                  const blocked = atLimit && !selected;
                  return (
                    <div
                      key={f.id}
                      className={
                        "rounded-md border p-action " +
                        (selected ? "border-primary bg-surface-selected" : "border-border bg-surface")
                      }
                    >
                      <div className="flex items-start justify-between gap-action">
                        <label
                          className={"flex min-w-0 items-baseline gap-action text-sm font-medium " + (blocked ? "cursor-not-allowed text-fg-muted" : "")}
                        >
                          <input
                            type="checkbox"
                            checked={selected}
                            disabled={busy || blocked}
                            aria-describedby={blocked ? selectionId + "-limit" : undefined}
                            onChange={() =>
                              setChecked((old) => (selected ? old.filter((id) => id !== f.id) : [...old, f.id]))
                            }
                          />
                          <span className="break-all">{f.name}</span>
                        </label>
                        <Button
                          size="sm"
                          icon={BookOpen}
                          variant="ghost"
                          disabled={busy}
                          onClick={(e) => {
                            opener.current = e.currentTarget;
                            setPassages({});
                            setPreview(f.id);
                            if (original && f.hits.some((hit) => hit.truncated)) {
                              readOriginal(f.id);
                            }
                          }}
                        >
                          {t("fileReview.showOriginal")}
                        </Button>
                      </div>
                      <p className="text-xs text-fg-muted">
                        {[
                          t("fileReview.locations", { count: f.hits.length }),
                          f.pages.remaining ? t("fileReview.morePages", { pages: f.pages.label, count: f.pages.remaining }) : f.pages.label,
                          t(count ? "fileReview.cited" : "fileReview.noCites", { count }),
                        ]
                          .filter(Boolean)
                          .join("・")}
                      </p>
                      <p className="truncate text-sm text-fg-muted">{f.excerpt.text ?? f.excerpt.excerpt}</p>
                    </div>
                  );
                })}
              </div>
              {Object.keys(excluded).length > 0 && (
                <div className="flex shrink-0 flex-wrap gap-action">
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => setManage(true)}>
                    {t("fileReview.showManage", { count: Object.keys(excluded).length })}
                  </Button>
                </div>
              )}
            </div>
          )}
          {!replaceBody && selectedFile && (
            <div className="space-y-block overflow-y-auto">
              <h3 className="break-all font-semibold">{selectedFile.name}</h3>
              {[...selectedFile.hits]
                .sort((a, b) => page(a) - page(b) || position(a) - position(b))
                .map((hit) => (
                  <section key={hit.chunk_id} className="space-y-text border-t border-border pt-action">
                    <p className="text-xs text-fg-muted">
                      {[
                        passagePageLabel(hit),
                        locator(hit).section_title ?? "",
                        cited(hit) ? t("fileReview.used") : "",
                      ]
                        .filter(Boolean)
                        .join("・")}
                    </p>
                    <p className="whitespace-pre-wrap break-words text-sm">
                      {passages[hit.chunk_id] ?? hit.text ?? hit.excerpt}
                    </p>
                  </section>
                ))}
            </div>
          )}
          {!replaceBody && manage &&
            Object.entries(excluded).map(([id, name]) => (
              <div className="flex items-center justify-between gap-action" key={id}>
                <span className="min-w-0 break-all">{name}</span>
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => restore([id])}>
                  {t("fileReview.restoreOne")}
                </Button>
              </div>
            ))}
          {!replaceBody && manage && Object.keys(excluded).length > 0 && (
            <div className="flex shrink-0 justify-end">
              <Button variant="ghost" size="sm" icon={RotateCcw} disabled={busy} onClick={() => restore(Object.keys(excluded))}>
                {t("fileReview.restoreAll")}
              </Button>
            </div>
          )}
        </SideSheet>
      )}
    </div>
  );
}
