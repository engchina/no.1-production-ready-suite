import { CheckCircle2, Save, ThumbsDown, ThumbsUp } from "lucide-react";
import { useId, useState } from "react";

import { isEditConflict } from "../../lib/editable-form";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { FieldLegend } from "../ui/field-label";
import { TextareaField } from "../ui/textarea-field";
import { ToggleChip } from "../ui/toggle-chip";
import { MessageText } from "../ui/message-text";
import { SaveErrorBanner } from "./save-error-banner";

export type FeedbackRating = "helpful" | "not_helpful";

/** 保存済みの評価（製品の API の形から変換して渡す）。 */
export interface FeedbackControlsValue<R extends string = string> {
  rating: FeedbackRating;
  reason?: R | null;
  comment?: string | null;
  correctedAnswer?: string | null;
  /** 編集の版。評価を始めたときの版を `onSubmit` に渡す（ほかの人も付けられる評価だけ）。 */
  version?: string;
}

/** 保存する評価。コメント・修正した回答は前後の空白を除き、空なら null。「解決した」は理由・コメントを持たない。 */
export interface FeedbackControlsSubmission<R extends string = string> {
  rating: FeedbackRating;
  reason: R | null;
  comment: string | null;
  correctedAnswer: string | null;
}

export interface FeedbackReasonOption<R extends string = string> {
  value: R;
  /** 翻訳済みの理由の名前。 */
  label: string;
}

/** 文言（すべて翻訳済み。製品の i18n から渡す）。 */
export interface FeedbackControlsLabels {
  /** 問い（例:「この回答で質問は解決しましたか？」）。ボタンの組の名前にもなる。 */
  question: string;
  /** 👍 のボタンの文字（例:「解決した」）。`compact` では読み上げの名前と Tooltip。 */
  helpful: string;
  /** 👎 のボタンの文字（例:「解決しなかった」）。`compact` では読み上げの名前と Tooltip。 */
  notHelpful: string;
  /** 保存済みの表示（例:「保存済み・変更できます」）。`compact` では出さない。 */
  savedInline: string;
  reasonLegend: string;
  commentLabel: string;
  commentPlaceholder?: string;
  /** コメントの文字数の表示。省略すると表示しない。 */
  commentCount?: (count: number, maxLength: number) => string;
  correctedAnswerLabel?: string;
  correctedAnswerPlaceholder?: string;
  correctedAnswerHelp?: string;
  save: string;
  cancel: string;
  retry: string;
  /** 保存の失敗の既定の文言（`getErrorMessage` が文言を返さないとき）。 */
  saveError: string;
}

export interface FeedbackControlsProps<R extends string = string> {
  /** 保存済みの評価。無ければ null。 */
  value: FeedbackControlsValue<R> | null | undefined;
  /** 「解決しなかった」の理由の選択肢（並び順のまま出す）。 */
  reasons: readonly FeedbackReasonOption<R>[];
  /**
   * 保存する。解決したら理由の欄を閉じる（成功の Toast・保存した値の反映は製品が行う）。
   * reject したら `getErrorMessage` の文言と「再試行」を出す。`version` は評価を始めたときの `value.version`。
   */
  onSubmit: (submission: FeedbackControlsSubmission<R>, version?: string) => Promise<unknown>;
  /** ほかの人が先に評価を変えていて保存を断られたとき、最新の評価を読み込む（読めなければ reject する）。 */
  onReloadLatest?: () => Promise<unknown>;
  labels: FeedbackControlsLabels;
  /** 失敗の文言。undefined / 空なら `labels.saveError`。 */
  getErrorMessage?: (error: unknown) => string | null | undefined;
  /** コメントの最大文字数（既定 1000）。 */
  commentMaxLength?: number;
  /** 「修正した回答」の欄を出す（回答の評価だけ。引用の評価では出さない）。 */
  correctedAnswer?: boolean;
  /** 修正した回答の最大文字数（既定 20000）。 */
  correctedAnswerMaxLength?: number;
  /** 引用のカードの中などの小さな形。問いは読み上げだけ、ボタンはアイコンだけ、右寄せ、保存済みの表示なし。 */
  compact?: boolean;
  /** 操作できない（保存済みの評価の読み込み中など）。 */
  disabled?: boolean;
  /** 保存済みの評価を見せるだけ（ボタンは押せず、理由とコメントを文で出す）。 */
  readOnly?: boolean;
  /** コメントの欄の id（省略時は自動）。 */
  commentId?: string;
  /** 修正した回答の欄の id（省略時は自動）。 */
  correctedAnswerId?: string;
  className?: string;
  "data-testid"?: string;
}

function normalizeText(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

/** 保存済みの評価と同じか（同じなら送り直さない）。 */
export function isSameFeedback<R extends string>(
  value: FeedbackControlsValue<R> | null | undefined,
  submission: FeedbackControlsSubmission<R>
): boolean {
  if (!value) return false;
  return (
    value.rating === submission.rating &&
    (value.reason ?? null) === submission.reason &&
    normalizeText(value.comment) === submission.comment &&
    normalizeText(value.correctedAnswer) === submission.correctedAnswer
  );
}

/**
 * 回答・引用への評価（#805。RAG の `FeedbackControls` と Agent の `AnswerFeedback`（#774）を 1 つにした）。
 *
 * - 問いを 1 行、その下に文字つきの 2 つのボタン（👍 `labels.helpful` / 👎 `labels.notHelpful`）を出す。資料を選び直す評価
 *   （`AnswerFileReview`）と同じ並びと見た目にする（#5969）。`compact` だけアイコンだけのボタンにする。
 *   上の区切り線は部品が持たない（前の内容と区切る場所では、製品が `className` で付ける）。
 * - 「解決した」はすぐ保存する。「解決しなかった」は理由（必須）・コメント（任意）・修正した回答（任意）をその場で開いて保存する。
 *   付け直すと上書きする。保存済みと同じ内容なら送り直さず閉じる。
 * - 保存中は押したボタンだけが `loading`（アイコンがスピナー）になり、ほかは押せない。
 * - 失敗は部品の下に `role="alert"` の文言と「再試行」を出す（次の保存まで残す）。成功の Toast は製品が出す（messaging §4.2）。
 * - 保存の API・payload の形・権限は製品が持つ（`onSubmit`）。部品は業務の文言を持たない（`labels`）。
 */
export function FeedbackControls<R extends string = string>({
  value,
  reasons,
  onSubmit,
  onReloadLatest,
  labels,
  getErrorMessage,
  commentMaxLength = 1000,
  correctedAnswer: showCorrectedAnswer = false,
  correctedAnswerMaxLength = 20000,
  compact = false,
  disabled = false,
  readOnly = false,
  commentId,
  correctedAnswerId,
  className,
  "data-testid": testId,
}: FeedbackControlsProps<R>) {
  const autoId = useId();
  const [showReasons, setShowReasons] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<FeedbackRating | null>(null);
  const [lastSubmission, setLastSubmission] = useState<FeedbackControlsSubmission<R> | null>(null);
  // 理由の欄を開いたときの版。開いている間に評価が変わっても、開いたときの版で保存して断らせる。
  const [openedVersion, setOpenedVersion] = useState(value?.version);
  const [conflict, setConflict] = useState(false);
  const busy = pending !== null;
  const locked = disabled || readOnly || busy;
  const rated = (rating: FeedbackRating) => value?.rating === rating;

  async function send(submission: FeedbackControlsSubmission<R>) {
    setError("");
    setConflict(false);
    setLastSubmission(submission);
    setPending(submission.rating);
    try {
      await onSubmit(submission, showReasons ? openedVersion : value?.version);
      setShowReasons(false);
    } catch (caught) {
      setConflict(onReloadLatest !== undefined && isEditConflict(caught));
      setError(getErrorMessage?.(caught) || labels.saveError);
    } finally {
      setPending(null);
    }
  }

  function submit(submission: FeedbackControlsSubmission<R>) {
    if (isSameFeedback(value, submission)) {
      setShowReasons(false);
      return;
    }
    void send(submission);
  }

  function toggleReasons() {
    setError("");
    setOpenedVersion(value?.version);
    setShowReasons((open) => !open);
  }

  async function reloadLatest() {
    await onReloadLatest?.();
    setError("");
    setConflict(false);
    setShowReasons(false);
  }

  const savedReason = value?.reason ? reasons.find((item) => item.value === value.reason)?.label : undefined;

  // 評価のボタン。既定は資料を選び直す評価（`AnswerFileReview`）と同じ文字つきの `secondary`、`compact` はアイコンだけ。
  const ratingButton = (rating: FeedbackRating) => {
    const helpful = rating === "helpful";
    const label = helpful ? labels.helpful : labels.notHelpful;
    const pressed = rated(rating);
    return (
      <Button
        type="button"
        size="sm"
        icon={helpful ? ThumbsUp : ThumbsDown}
        aria-pressed={pressed}
        aria-expanded={helpful || readOnly ? undefined : showReasons}
        disabled={locked}
        loading={helpful ? pending === "helpful" : undefined}
        onClick={
          helpful
            ? () => submit({ rating: "helpful", reason: null, comment: null, correctedAnswer: null })
            : toggleReasons
        }
        {...(compact
          ? {
              variant: pressed ? ("secondary" as const) : ("ghost" as const),
              iconOnly: true,
              "aria-label": label,
              className: pressed ? (helpful ? "text-success-fg" : "text-danger-fg") : undefined,
            }
          : { variant: "secondary" as const, children: label })}
      />
    );
  };
  const ratingGroup = (
    <div className={cn("flex", compact ? "gap-text" : "flex-wrap gap-action")} role="group" aria-label={labels.question}>
      {ratingButton("helpful")}
      {ratingButton("not_helpful")}
    </div>
  );

  return (
    <div className={cn("min-w-0 space-y-action", className)} data-testid={testId}>
      {compact ? (
        <div className="flex items-center justify-end gap-action">
          <span className="sr-only">{labels.question}</span>
          {ratingGroup}
        </div>
      ) : (
        // 問いを 1 行、その下に文字つきのボタン（`AnswerFileReview` と同じ並び）。保存済みの表示はボタンの後ろ。
        <div className="space-y-action">
          <p className="text-sm">{labels.question}</p>
          <div className="flex flex-wrap items-center gap-action">
            {ratingGroup}
            {value && !readOnly ? (
              <span className="inline-flex items-center gap-text text-xs text-fg-muted" role="status">
                <CheckCircle2 size={14} className="text-success-fg" aria-hidden />
                {labels.savedInline}
              </span>
            ) : null}
          </div>
        </div>
      )}

      {readOnly && value?.rating === "not_helpful" && (savedReason || normalizeText(value.comment)) ? (
        <div className="space-y-text text-sm text-fg-muted">
          {savedReason ? <p>{`${labels.reasonLegend}: ${savedReason}`}</p> : null}
          {normalizeText(value.comment) ? (
            <p className="whitespace-pre-wrap break-words">{`${labels.commentLabel}: ${value.comment?.trim()}`}</p>
          ) : null}
        </div>
      ) : null}

      {showReasons && !readOnly ? (
        <FeedbackDetailsForm<R>
          reasons={reasons}
          value={value}
          labels={labels}
          disabled={busy}
          saving={pending === "not_helpful"}
          commentMaxLength={commentMaxLength}
          correctedAnswer={showCorrectedAnswer}
          correctedAnswerMaxLength={correctedAnswerMaxLength}
          commentId={commentId ?? `${autoId}-comment`}
          correctedAnswerId={correctedAnswerId ?? `${autoId}-corrected`}
          onSubmit={submit}
          onCancel={() => setShowReasons(false)}
        />
      ) : null}

      {error && conflict ? (
        <SaveErrorBanner message={error} onReloadLatest={reloadLatest} testId={testId && `${testId}-save-error`} />
      ) : error ? (
        <div className="flex flex-wrap items-center gap-action text-sm text-danger-fg" role="alert">
          <span><MessageText text={error} /></span>
          {lastSubmission ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => void send(lastSubmission)}
            >
              {labels.retry}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export type FeedbackDetailsFormLabels = Pick<
  FeedbackControlsLabels,
  | "reasonLegend"
  | "commentLabel"
  | "commentPlaceholder"
  | "commentCount"
  | "correctedAnswerLabel"
  | "correctedAnswerPlaceholder"
  | "correctedAnswerHelp"
  | "save"
  | "cancel"
>;

export interface FeedbackDetailsFormProps<R extends string = string> {
  reasons: readonly FeedbackReasonOption<R>[];
  /** 保存済みの評価（開いたときの初期値）。 */
  value?: FeedbackControlsValue<R> | null;
  labels: FeedbackDetailsFormLabels;
  onSubmit: (submission: FeedbackControlsSubmission<R>) => void;
  /** 渡したときだけ「キャンセル」を出す。 */
  onCancel?: () => void;
  /** 入力と保存を止める（保存中など）。 */
  disabled?: boolean;
  /** 保存のボタンを loading にする。 */
  saving?: boolean;
  commentMaxLength?: number;
  correctedAnswer?: boolean;
  correctedAnswerMaxLength?: number;
  commentId?: string;
  correctedAnswerId?: string;
  className?: string;
}

/**
 * 「解決しなかった」の理由（必須）・コメント（任意）・修正した回答（任意）の入力（#531・#5906）。
 * `FeedbackControls` の 👎 と、資料を選び直す評価（`AnswerFileReview`）の「解決しなかった」の後で同じものを使う。
 * 修正した回答は品質評価のケースと登録済み Q&A の元になる。
 */
export function FeedbackDetailsForm<R extends string = string>({
  reasons,
  value,
  labels,
  onSubmit,
  onCancel,
  disabled = false,
  saving = false,
  commentMaxLength = 1000,
  correctedAnswer: showCorrectedAnswer = false,
  correctedAnswerMaxLength = 20000,
  commentId,
  correctedAnswerId,
  className,
}: FeedbackDetailsFormProps<R>) {
  const autoId = useId();
  const [selectedReason, setSelectedReason] = useState<R | null>(value?.reason ?? null);
  const [comment, setComment] = useState(value?.comment ?? "");
  const [correctedAnswer, setCorrectedAnswer] = useState(value?.correctedAnswer ?? "");
  return (
    <fieldset className={cn("rounded-md border border-border bg-surface-sunken p-frame", className)}>
      {/* 解決しなかった理由は必須（未選択では保存できない）。コメントと修正した回答は任意なので何も付けない（#531）。 */}
      <FieldLegend required className="px-text text-xs font-medium">
        {labels.reasonLegend}
      </FieldLegend>
      <div className="space-y-block">
      <div className="flex flex-wrap gap-action" role="group" aria-label={labels.reasonLegend}>
        {reasons.map((reason) => (
          <ToggleChip
            key={reason.value}
            selected={selectedReason === reason.value}
            disabled={disabled}
            onClick={() => setSelectedReason(reason.value)}
          >
            {reason.label}
          </ToggleChip>
        ))}
      </div>
      <TextareaField
        id={commentId ?? `${autoId}-comment`}
        label={labels.commentLabel}
        value={comment}
        maxLength={commentMaxLength}
        rows={3}
        disabled={disabled}
        placeholder={labels.commentPlaceholder}
        showCount={labels.commentCount ? (count) => labels.commentCount!(count, commentMaxLength) : false}
        onChange={(event) => setComment(event.target.value)}
      />
      {showCorrectedAnswer ? (
        <TextareaField
          id={correctedAnswerId ?? `${autoId}-corrected`}
          label={labels.correctedAnswerLabel ?? ""}
          value={correctedAnswer}
          maxLength={correctedAnswerMaxLength}
          rows={3}
          disabled={disabled}
          placeholder={labels.correctedAnswerPlaceholder}
          helper={labels.correctedAnswerHelp}
          onChange={(event) => setCorrectedAnswer(event.target.value)}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-action border-t border-border pt-block">
        <Button
          type="button"
          size="md"
          icon={Save}
          loading={saving}
          disabled={!selectedReason || (disabled && !saving)}
          onClick={() =>
            selectedReason
              ? onSubmit({
                  rating: "not_helpful",
                  reason: selectedReason,
                  comment: normalizeText(comment),
                  correctedAnswer: showCorrectedAnswer ? normalizeText(correctedAnswer) : null,
                })
              : undefined
          }
        >
          {labels.save}
        </Button>
        {onCancel ? (
          <Button type="button" variant="ghost" size="md" onClick={onCancel}>
            {labels.cancel}
          </Button>
        ) : null}
      </div>
      </div>
    </fieldset>
  );
}
