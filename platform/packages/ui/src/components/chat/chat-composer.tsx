import { SendHorizontal, SlidersHorizontal } from "lucide-react";
import { useState, type ReactNode, type Ref } from "react";

import { isSubmitEnter } from "../../lib/keyboard";
import { cn } from "../../lib/utils";
import { Disclosure } from "../ui/disclosure";
import { FieldActionRow } from "../ui/field-action-row";
import { InfoTip, type InfoTipProps } from "../ui/info-tip";
import { RunStopButton } from "../ui/run-stop-button";
import { TextareaField } from "../ui/textarea-field";
import { ChatComposerAttachmentArea, type ChatComposerAttachments } from "./chat-attachments";
import { CHAT_HISTORY_INLINE_QUERY, useMediaQuery } from "./use-chat-history-panel";

export interface ChatComposerProps {
  /** 入力欄の id。 */
  id: string;
  /** 下書き（製品の作業状態に残す。workspace-state.md）。 */
  value: string;
  onValueChange: (value: string) => void;
  /** 送信（ボタン・Enter）。入力が空・送れない間は呼ばない。 */
  onSubmit: () => void;
  /** 停止（ボタンだけ。実行中の Enter では呼ばない。buttons.md §3.1）。 */
  onStop: () => void;
  /** 送信の要求中・回答の作成中か。true の間は同じボタンが「停止」になる。 */
  running: boolean;
  /** 入力が空のほかに送れない条件（対象が無い・選択待ち・承認待ちなど）。 */
  submitBlocked?: boolean;
  /**
   * 入力欄を書けない間（対象の一覧の読み込み中。messaging.md §11.7、#1153）。書いた文字は値に残す。送信もできない。
   * 会話の内容の読み込み中・回答の作成中は書けるので、ここには入れない（会話の内容の読み込み中は `submitBlocked`。
   * 書いている途中で無効にするとフォーカスが外れ、打った文字が入らない。#1188）。
   */
  disabled?: boolean;
  /** 入力欄の名前（翻訳済み。例:「質問」）。画面には出さず読み上げだけにする。 */
  label: string;
  /** 入力欄の placeholder（翻訳済み。例:「質問を入力（Enter で送信、Shift+Enter で改行）」）。 */
  placeholder?: string;
  /** lg 未満の 1 行の欄に収まる短い placeholder（翻訳済み。例:「質問を入力」。#7676）。既定は `placeholder`。 */
  narrowPlaceholder?: string;
  /** 「送信」「停止」（翻訳済み）。 */
  sendLabel: string;
  stopLabel: string;
  /** 入力欄の要素（新しい会話のあとにフォーカスを移す）。 */
  textareaRef?: Ref<HTMLTextAreaElement>;
  /** 入力の上限（文字数）。 */
  maxLength?: number;
  /** 入力欄の最小の行数（lg 以上。既定 3.5。#2008）。入力の量に合わせてここから伸びる。lg 未満は 1 行から（#7676）。 */
  rows?: number;
  /** 質問の送り方の設定。lg 以上は行のまま、lg 未満は「設定」1 つに畳む（`ChatComposerSettings`。#7676）。 */
  settings?: ChatComposerSettingsValue | null;
  /** 設定の下に常に見せる行（選んだファイルなど、送る前に分かる必要があるもの。畳まない）。 */
  options?: ReactNode;
  /**
   * 送信の前に知らせる案内（送ると失敗しうる・送れない条件。#5412）。入力欄の領域の先頭（設定の行・添付・入力欄の
   * 上）に出し、送信のボタンより前に読ませる。
   */
  notices?: ReactNode;
  /** 操作の後の通知（停止の失敗・会話の件数の上限など）。送信 / 停止のボタンの直下（入力欄の下）に出す。 */
  footer?: ReactNode;
  /**
   * 会話の添付（#2517）。渡すと「ファイルを添付」の行と添付の一覧を入力欄の上に出し、入力欄の領域への
   * ドロップと、入力欄への貼り付け（ファイル）で添付する。アップロード中の添付がある間は送れない。
   * 状態は `useChatAttachments` が持つ。
   */
  attachments?: ChatComposerAttachments;
  /** 送信 / 停止のボタンの testid。 */
  sendTestId?: string;
}

export interface ChatComposerSettingsValue {
  /** 設定の中身（質問テンプレート・回答するモデル・個人用の資料など）。 */
  content: ReactNode;
  /** 畳んだ行に短く出す今の値（翻訳済み。選んでいるモデルの名前）。 */
  summary?: string;
  /** 直さないと送れない設定がある（選んだモデルが使えないなど）。true になったら開いて理由を見せる。 */
  attention?: boolean;
}

/** 文言（3 製品で同じ）。 */
const SETTINGS_LABEL = "設定";

/**
 * 入力欄の上の「設定」（#7676）。lg 以上は中身をそのまま並べ、lg 未満は 1 行に畳んで、会話を読む高さを残す。
 * その場で開く（中の質問テンプレートは自分の `SideSheet` を開くので、シートに入れると二重になる）。
 */
export function ChatComposerSettings({ content, summary, attention = false }: ChatComposerSettingsValue) {
  const wide = useMediaQuery(CHAT_HISTORY_INLINE_QUERY);
  const [open, setOpen] = useState(attention);
  const [previousAttention, setPreviousAttention] = useState(attention);
  if (previousAttention !== attention) {
    setPreviousAttention(attention);
    if (attention) setOpen(true);
  }
  if (wide) return content;
  return (
    <Disclosure
      variant="plain"
      icon={SlidersHorizontal}
      open={open}
      onOpenChange={setOpen}
      summary={
        <span className="flex min-w-0 gap-action">
          <span className="shrink-0">{SETTINGS_LABEL}</span>
          {summary ? <span className="min-w-0 truncate font-normal text-fg-muted">{summary}</span> : null}
        </span>
      }
      summaryProps={{ "data-testid": "chat-settings-toggle" }}
      data-testid="chat-settings"
    >
      {content}
    </Disclosure>
  );
}

/**
 * 自動で伸びる上限（#7299）: 10 行と、画面の高さから決めた値の小さい方。最小の行数は下回らない。会話の欄は残りの
 * 高さなので、低い画面・拡大では伸びを抑えて会話を読めるように残す。lg 以上は画面の高さの 1/4。lg 未満は会話の欄に
 * 画面の 4 割（`ChatLayout`）を残すので、残りの 6 割から、画面の見出し・会話の上端の行・「設定」の行などの固定の高さ
 * （タッチ端末で約 23rem）を引いた値にし、それより低い画面でも 2.5 行は見せる（#7676）。
 * 1rem + 2px は欄の上下の余白と枠線（`TextareaField` の高さの式と同じ）。
 */
const COMPOSER_MAX_HEIGHT_CLASS = "max-h-[max(var(--textarea-rows)*1lh+1rem+2px,min(10lh+1rem+2px,25dvh))]";
/** lg 未満の欄。1 行のときに送信のボタンと同じ高さにする（上下の余白を行の高さから求める）。 */
const COMPOSER_NARROW_CLASS =
  "py-[calc((var(--control-height-lg)-1lh-2px)/2)] max-h-[max(2.5lh+1rem+2px,min(10lh+1rem+2px,60dvh-23rem))]";

/**
 * チャットの入力欄の領域（3 製品共通。UX 契約 page-archetypes.md §6、#1161）。
 *
 * - 入力欄（`TextareaField`、3.5 行から入力の量に合わせて伸びる。#2008・#7299。lg 未満は 1 行から。#7676）と送信 / 停止
 *   （`RunStopButton`、lg）を `FieldActionRow` で並べる。送信は幅に関係なく入力欄の右に置き、下端にそろえる。
 * - 送り方の設定（`settings`）は、lg 未満では「設定」1 つに畳む（#7676）。
 * - Enter で送信、Shift+Enter で改行。IME の変換を確定する Enter では送らない（`isSubmitEnter`。#459）。
 *   実行中の Enter では停止しない。停止はボタンだけ（buttons.md §3.1）。
 * - 入力欄は回答の作成中も書ける（次の質問を書ける。messaging.md §11.1）。
 * - 送れない間（入力が空・`submitBlocked`）のボタンは `aria-disabled`（フォーカスを受ける）。
 * - 閲覧だけの会話（他の利用者の会話。#3244）では、この部品の代わりに `ChatReadOnlyNotice` を置く。
 * - 添付（`attachments`）は「ファイルを添付」の行と一覧を入力欄の上に出す（#2517）。
 * - 送信の前の案内は `notices`（入力欄の領域の先頭）、操作の後の通知は `footer`（ボタンの直下）。案内は起点の
 *   操作の前に読ませる（#5412）。
 */
export function ChatComposer({
  id,
  value,
  onValueChange,
  onSubmit,
  onStop,
  running,
  submitBlocked = false,
  disabled = false,
  label,
  placeholder,
  narrowPlaceholder = placeholder,
  sendLabel,
  stopLabel,
  textareaRef,
  maxLength,
  rows = 3.5,
  settings,
  options,
  notices,
  footer,
  sendTestId,
  attachments,
}: ChatComposerProps) {
  const wide = useMediaQuery(CHAT_HISTORY_INLINE_QUERY);
  const attachmentsUploading = attachments?.items.some((item) => item.status === "uploading") ?? false;
  const blocked = submitBlocked || attachmentsUploading;
  const input = (
    <>
      <FieldActionRow
        inline
        actions={
          // 主な問い合わせの入力の行なので lg（README §4「操作部品の高さと幅」）。
          <RunStopButton
            running={running}
            onRun={onSubmit}
            onStop={onStop}
            runLabel={sendLabel}
            stopLabel={stopLabel}
            runIcon={SendHorizontal}
            runDisabled={value.trim().length === 0 || blocked || disabled}
            size="lg"
            testId={sendTestId}
          />
        }
      >
        <TextareaField
          ref={textareaRef}
          id={id}
          label={label}
          labelHidden
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
          onKeyDown={(event) => {
            if (isSubmitEnter(event) && !event.shiftKey) {
              event.preventDefault();
              // 実行中・送れない間の Enter は何もしない（停止もしない）。
              if (!running && !blocked && !disabled && value.trim().length > 0) onSubmit();
            }
          }}
          onPaste={
            attachments && !attachments.disabled
              ? (event) => {
                  // ファイル（画面のキャプチャなど）の貼り付けは添付にする。文字の貼り付けはそのまま。
                  const files = Array.from(event.clipboardData?.files ?? []);
                  if (files.length === 0) return;
                  event.preventDefault();
                  attachments.onAddFiles(files);
                }
              : undefined
          }
          rows={wide ? rows : 1}
          autoGrow
          textareaClassName={wide ? COMPOSER_MAX_HEIGHT_CLASS : COMPOSER_NARROW_CLASS}
          maxLength={maxLength}
          placeholder={wide ? placeholder : narrowPlaceholder}
          disabled={disabled}
          // ラベルは読み上げだけ（sr-only）なので、欄の上に余白を空けない。
          className="space-y-0"
        />
      </FieldActionRow>
    </>
  );
  return (
    <>
      {notices}
      {settings ? <ChatComposerSettings {...settings} /> : null}
      {options}
      {attachments ? <ChatComposerAttachmentArea attachments={attachments}>{input}</ChatComposerAttachmentArea> : input}
      {footer}
    </>
  );
}

export interface ChatComposerOptionProps {
  /** 設定の名前（翻訳済み。例:「回答するモデル」「生成方法」）。 */
  label: string;
  /**
   * 名前を読み上げから外す（中の選択欄が同じ名前を `labelHidden` で持つとき。二重に読ませない）。
   * チップの並びのように中に名前が無いときは false のまま。
   */
  labelDecorative?: boolean;
  /** 名前の横の info アイコン（補足の説明は常設しない。#901）。 */
  info?: Pick<InfoTipProps, "label" | "content" | "contentId" | "contentTestId"> & { testId?: string };
  /** 選択の部品（`SelectField size="sm"`・`ToggleChip` の並びなど）。 */
  children: ReactNode;
  className?: string;
  testId?: string;
}

/** 入力欄の直上の設定の行（「ラベル・説明のアイコン・選択」。#890 / #901）。 */
export function ChatComposerOption({
  label,
  labelDecorative = false,
  info,
  children,
  className,
  testId,
}: ChatComposerOptionProps) {
  return (
    <div className={cn("flex flex-wrap items-center gap-action", className)} data-testid={testId}>
      <span className="inline-flex items-center gap-0.5">
        <span className="text-xs font-medium text-fg-muted" aria-hidden={labelDecorative || undefined}>
          {label}
        </span>
        {info ? (
          <InfoTip
            label={info.label}
            content={info.content}
            contentId={info.contentId}
            contentTestId={info.contentTestId}
            data-testid={info.testId}
          />
        ) : null}
      </span>
      {children}
    </div>
  );
}
