import { Eye, EyeOff } from "lucide-react";
import { type ReactNode, type Ref, useState } from "react";

import { StatusBadge } from "../data/status-badge";
import { cn } from "../../lib/utils";

import { useFieldWidthScope } from "./field-width-scope";
import { Button } from "./button";
import { FieldError } from "./field-error";
import { FormStatus } from "./form-status";
import { DEFAULT_REQUIRED_LABEL, RequiredBadge } from "./required-badge";
import {
  CONTROL_MIN_HEIGHT_CLASS,
  SECRET_FIELD_TOGGLE_PADDING_CLASS,
  type ControlSize,
  FIELD_ROW_UNEXTENDED_CLASS,
  type FieldWidth,
  type FieldWidthScope,
  fieldControlClass,
  labeledFieldWidthClasses,
} from "./control-size";
import { MessageText } from "./message-text";

/**
 * 保存済みのとき helper の末尾に出す、空欄で保存したときの扱い。3 製品の secret の欄で同じ文にそろえるため
 * `packages/ui` が持つ（`DEFAULT_REQUIRED_LABEL` と同じ扱い。#6255）。
 */
export const SECRET_KEEP_HINT = "空欄のまま保存すると、保存済みの値を保持します。";

/**
 * ラベルの行（ラベル・必須の印・状態のバッジ）の幅。段の幅の欄は「入力欄の段の幅」と「行の中身の 1 行の幅」の
 * 広いほうにし、状態のバッジを入力欄の右端の上に置く。補足（`helper`・保存済みの `SECRET_KEEP_HINT`）があると外枠は
 * 置き場所の幅まで広がる（`FIELD_BOX_TEXT_WIDTH_CLASS`）が、ラベルの行は広げない（補足の有無・保存済みかどうかで
 * バッジの位置を変えない。秘密鍵・Wallet のファイルの欄のバッジも入力欄の右端。#6315）。
 */
const LABEL_ROW_WIDTH_CLASS: Record<FieldWidthScope, Record<FieldWidth, string | undefined>> = {
  viewport: {
    xs: "sm:w-fit sm:min-w-[min(var(--field-width-xs),100%)] sm:max-w-full",
    sm: "sm:w-fit sm:min-w-[min(var(--field-width-sm),100%)] sm:max-w-full",
    md: "sm:w-fit sm:min-w-[min(var(--field-width-md),100%)] sm:max-w-full",
    lg: "sm:w-fit sm:min-w-[min(var(--field-width-lg),100%)] sm:max-w-full",
    full: undefined,
  },
  container: {
    xs: "@md:w-fit @md:min-w-[min(var(--field-width-xs),100%)] @md:max-w-full",
    sm: "@md:w-fit @md:min-w-[min(var(--field-width-sm),100%)] @md:max-w-full",
    md: "@md:w-fit @md:min-w-[min(var(--field-width-md),100%)] @md:max-w-full",
    lg: "@md:w-fit @md:min-w-[min(var(--field-width-lg),100%)] @md:max-w-full",
    full: undefined,
  },
};

/** 保存済みの値を削除する指定（保存済みの値があるときだけ表示する）。 */
export interface SecretFieldClearOption {
  /** 翻訳済みの文言（例:「保存済みパスワードを削除する」）。 */
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

export interface SecretFieldProps {
  id: string;
  /** 翻訳済みラベル。 */
  label: string;
  /** 入力中の新しい値。保存済みの値は画面に出さないので、通常は空文字から始める。 */
  value: string;
  onValueChange: (value: string) => void;
  /** サーバーに保存済みの値があるか。バッジ・削除の指定の表示に使う。 */
  hasSavedSecret: boolean;
  /** 保存済みのバッジの文言（例:「保存済み」）。 */
  savedLabel: string;
  /** 未設定のバッジの文言（例:「未設定」）。 */
  notSetLabel: string;
  /** 表示の切り替えボタンの aria-label（隠れているとき。例:「API key を表示」）。 */
  showLabel: string;
  /** 表示の切り替えボタンの aria-label（表示しているとき。例:「API key を隠す」）。 */
  hideLabel: string;
  /** 表示するか（制御する場合）。省略すると内部の状態で切り替える。 */
  visible?: boolean;
  /** 表示の切り替えが押されたとき。引数は切り替え後の値。 */
  onVisibleChange?: (visible: boolean) => void;
  /** 保存済みの値をサーバーから取り出している間 true。切り替えボタンがスピナーになり押せなくなる。 */
  revealPending?: boolean;
  /** revealPending 中の切り替えボタンの aria-label（例:「DB パスワードを取得中」）。 */
  revealPendingLabel?: string;
  /** 保存済みの値を取り出せなかったときの文言。 */
  revealError?: string | null;
  /** 翻訳済みの補足（用途など。保存済みかどうかで変えない）。保存済みのときは末尾に `SECRET_KEEP_HINT` が続く。 */
  helper?: ReactNode;
  /** 翻訳済みのエラー。指定時は aria-invalid と枠線の色が変わる。 */
  error?: string;
  placeholder?: string;
  /** 必須であることを aria-required と RequiredBadge で伝える（ネイティブの required 検証も付ける）。 */
  required?: boolean;
  /** 必須バッジの文言。既定「必須」。条件付きの必須だけ上書きする。 */
  requiredLabel?: string;
  disabled?: boolean;
  /** 保存済みの値を削除する指定。hasSavedSecret のときだけ入力欄の下に出し、指定中は入力欄を無効にする。 */
  clearOption?: SecretFieldClearOption;
  autoComplete?: string;
  /**
   * 空欄で保存すると保存済みの値を保持する欄か（既定 true）。空欄では保存できない画面（保存ボタンが空欄で押せない）は
   * false にし、`SECRET_KEEP_HINT` を出さない（#6255）。
   */
  keepsSavedOnBlank?: boolean;
  /** 入力できる最大の文字数（input の maxLength）。 */
  maxLength?: number;
  /** 高さ（既定 md = 36px）。同じ行の Button と同じ size にする（#613）。 */
  size?: ControlSize;
  /** 幅（既定は親の幅いっぱい）。sm（640px）未満は全幅（#613）。 */
  width?: FieldWidth;
  className?: string;
  ref?: Ref<HTMLInputElement>;
}

/**
 * 保存済みの値を表示しない secret の入力欄（API key・パスワード・token）。
 *
 * - ラベルの行に「保存済み / 未設定」を StatusBadge（アイコン付き。色だけに頼らない）で出す。
 * - 入力欄は TextField と同じ高さ・枠線・フォーカス表示で、既定はマスクする。右端の表示の切り替えは共有 Button。
 * - 保存済みの値の削除は、入力欄の直下のチェックボックスで指定する（指定中は入力欄と切り替えを無効にする）。
 * - 削除の指定や保存済みの値の取り出しは呼び出し側が持つ（このコンポーネントは API を知らない）。
 */
export function SecretField({
  id,
  label,
  value,
  onValueChange,
  hasSavedSecret,
  savedLabel,
  notSetLabel,
  showLabel,
  hideLabel,
  visible: visibleProp,
  onVisibleChange,
  revealPending = false,
  revealPendingLabel,
  revealError,
  helper,
  error,
  placeholder,
  required = false,
  requiredLabel = DEFAULT_REQUIRED_LABEL,
  disabled = false,
  clearOption,
  autoComplete = "off",
  keepsSavedOnBlank = true,
  maxLength,
  size = "md",
  width,
  className,
  ref,
}: SecretFieldProps) {
  const widthScope = useFieldWidthScope();
  const [visibleState, setVisibleState] = useState(false);
  const visible = visibleProp ?? visibleState;
  const clearing = hasSavedSecret && Boolean(clearOption?.checked);
  const inputDisabled = disabled || clearing;
  // 空欄で保存したときの扱いは部品が書く（呼び出し側は書かない）。削除の指定中は保持しないので出さない（#6255）。
  const keepHint = keepsSavedOnBlank && hasSavedSecret && !clearing;
  const hasHint = Boolean(helper) || keepHint;

  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const revealErrorId = `${id}-reveal-error`;
  const describedBy =
    [hasHint ? hintId : "", error ? errorId : "", revealError ? revealErrorId : ""]
      .filter(Boolean)
      .join(" ") || undefined;

  const toggleLabel = revealPending
    ? (revealPendingLabel ?? showLabel)
    : visible
      ? hideLabel
      : showLabel;

  function toggleVisible() {
    const next = !visible;
    if (visibleProp === undefined) setVisibleState(next);
    onVisibleChange?.(next);
  }

  const widthClasses = labeledFieldWidthClasses(width, widthScope, hasHint || Boolean(error || revealError));

  return (
    // 段の幅（width）は入力欄に付け、ラベルと必須の印は入力欄の幅で折り返さない（#1746）。
    <div className={cn("min-w-0 space-y-action", widthClasses.box, className)}>
      {/* 隣の TextField とラベル行の高さ（20px）をそろえ、2 列の入力欄の上端を一致させる。 */}
      {/* 外枠を行の幅まで広げた欄（FormGrid の行に 1 つの欄。#5817）でも、状態は広げる前の右端に残す。 */}
      <div
        className={cn(
          "flex min-h-5 flex-wrap items-center justify-between gap-action",
          FIELD_ROW_UNEXTENDED_CLASS,
          width ? LABEL_ROW_WIDTH_CLASS[widthScope][width] : undefined
        )}
        data-secret-field-label-row=""
      >
        <label htmlFor={id} className="flex items-center gap-action text-sm font-medium text-fg">
          {label}
          {required && requiredLabel ? <RequiredBadge label={requiredLabel} aria-hidden /> : null}
        </label>
        <StatusBadge
          className="py-0"
          variant={hasSavedSecret ? "success" : "neutral"}
          label={hasSavedSecret ? savedLabel : notSetLabel}
        />
      </div>
      <div className={cn("relative", widthClasses.control)}>
        <input
          ref={ref}
          id={id}
          data-secret-input=""
          type={visible ? "text" : "password"}
          value={value}
          disabled={inputDisabled}
          required={required || undefined}
          aria-required={required || undefined}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy}
          autoComplete={autoComplete}
          spellCheck={false}
          placeholder={placeholder}
          maxLength={maxLength}
          onChange={(event) => onValueChange(event.target.value)}
          className={cn(fieldControlClass, CONTROL_MIN_HEIGHT_CLASS[size], SECRET_FIELD_TOGGLE_PADDING_CLASS, error ? "border-danger-fg" : "border-border-control")}
        />
        {/* 入力欄の直後に置く（`#id + button` で引ける）。高さは入力欄に合わせる。
            無効時の地と枠は入力欄が示すので、ボタン側では重ねない（loading 中の aria-disabled も同じ）。 */}
        <Button
          type="button"
          variant="ghost"
          iconOnly
          icon={visible ? EyeOff : Eye}
          loading={revealPending}
          // 保存済みの値の取得中（revealPending）は、呼び出し側が欄を disabled にしても切り替えボタンは
          // ネイティブの disabled にしない（loading の aria-disabled でフォーカスを保つ。#355 / #835）。
          disabled={inputDisabled && !revealPending}
          aria-label={toggleLabel}
          onClick={toggleVisible}
          className="absolute inset-y-0 right-0 h-full min-h-0 rounded-l-none disabled:border-transparent disabled:bg-transparent aria-disabled:border-transparent aria-disabled:bg-transparent"
        />
      </div>
      {hasHint ? (
        <p id={hintId} className={cn("text-xs leading-relaxed text-fg-muted", widthClasses.text)}>
          <MessageText text={helper} />
          {keepHint ? SECRET_KEEP_HINT : null}
        </p>
      ) : null}
      <FieldError id={errorId} message={error} className={widthClasses.text} />
      {revealError ? (
        <div id={revealErrorId} className={widthClasses.text}>
          <FormStatus tone="danger" size="xs" message={revealError} />
        </div>
      ) : null}
      {hasSavedSecret && clearOption ? (
        <label
          htmlFor={`${id}-clear`}
          className={cn(
            "flex items-start gap-action rounded-md border border-border bg-surface-sunken px-frame py-frame text-sm transition-colors",
            widthClasses.text,
            FIELD_ROW_UNEXTENDED_CLASS,
            disabled ? "cursor-not-allowed text-fg-disabled" : "cursor-pointer text-fg hover:bg-info-subtle"
          )}
        >
          {/* 印の縦の中心を名前の 1 行目にそろえる（#2371）。 */}
          <span className="pr-icon-line">
            <input
              id={`${id}-clear`}
              type="checkbox"
              checked={clearOption.checked}
              disabled={disabled}
              onChange={(event) => clearOption.onCheckedChange(event.target.checked)}
              className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--color-accent-emphasis)] disabled:cursor-not-allowed"
            />
          </span>
          <span>{clearOption.label}</span>
        </label>
      ) : null}
    </div>
  );
}
