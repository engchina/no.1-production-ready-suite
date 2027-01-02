import {
  Banner,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ErrorState,
  FormActionBar,
  FormSkeleton,
  MessageText,
  PageBody,
  SaveErrorBanner,
  Switch,
  TimedLoadingState,
  type FormActionDescriptor,
} from "@production-ready/ui";
import { RefreshCw, Save, type LucideIcon } from "lucide-react";
import { useId, type ReactNode } from "react";

import { discardChangesAction, settingsFormStatus } from "./formActions";
import type { SettingForm } from "./useSettingForm";

/** 骨格が使う文言（画面ごとの `messages.ts` が持つ）。 */
export interface SettingFormPageMessages {
  loading: string;
  loadError: string;
  refetchError: string;
  saveError: string;
  retry: string;
  settingsTitle: string;
  settingsDescription: string;
  save: string;
  saved: string;
  actionsLabel: string;
}

/**
 * 設定を 1 つだけ保存する画面の骨格（#7784）: 読み込み中・読み込みの失敗・再取得の失敗の警告・フォームのカード・確定の行。
 * 画面は欄（`children`）と文言だけを渡す。区画が複数ある画面と、`.env` の値を見せる安全チェックには使わない。
 */
export function SettingFormPage<Data, Form>({
  setting,
  name,
  icon: Icon,
  messages: m,
  errorMessage,
  validate,
  onDiscard,
  restoreDefaultsAction,
  after,
  children,
}: {
  setting: SettingForm<Data, Form>;
  /** 設定の名前（`trace-recording` など）。読み込みと保存の失敗の testid に使う。 */
  name: string;
  icon: LucideIcon;
  messages: SettingFormPageMessages;
  /** API エラーから画面に出すメッセージを取り出す。undefined なら既定の文言。 */
  errorMessage?: (error: unknown) => string | undefined;
  /** 保存の前の検証。false なら保存しない（欄のエラーとフォーカスは画面が出す）。 */
  validate?: () => boolean;
  /** 「変更を破棄」で、画面が持つ欄のエラーを消す。 */
  onDiscard?: () => void;
  restoreDefaultsAction?: FormActionDescriptor;
  /** フォームの後に続けるカード。 */
  after?: ReactNode;
  children: ReactNode;
}) {
  const { query, dirty, saving, reloadLatest } = setting;

  if (query.isPending) {
    return (
      <PageBody>
        <TimedLoadingState label={m.loading} operationKey={`${name}-settings`} testId={`settings-${name}-loading`}>
          <FormSkeleton fields={2} />
        </TimedLoadingState>
      </PageBody>
    );
  }

  if (query.isError && !query.data) {
    return (
      <PageBody>
        <ErrorState
          message={errorMessage?.(query.error) ?? m.loadError}
          onRetry={() => void query.refetch()}
          retryLabel={m.retry}
        />
      </PageBody>
    );
  }

  const saveError = setting.saveError ? errorMessage?.(setting.saveError) || m.saveError : null;

  return (
    <PageBody>
      {query.isError ? (
        <Banner
          severity="warning"
          action={
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={RefreshCw}
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {m.retry}
            </Button>
          }
        >
          {m.refetchError}
        </Banner>
      ) : null}
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!validate || validate()) setting.save(m.saved);
        }}
      >
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-action">
              <Icon size={16} className="text-accent-fg" aria-hidden />
              {m.settingsTitle}
            </CardTitle>
            <CardDescription>{m.settingsDescription}</CardDescription>
          </CardHeader>
          <CardContent>
            {/* 保存中は入力欄だけを fieldset で無効にし、操作の行は外に置く（押した保存がネイティブの disabled になると
                フォーカスが body へ外れる。buttons.md §8・#6313）。 */}
            <fieldset disabled={saving} aria-busy={saving} className="min-w-0">
              <div data-fieldset-body className="space-y-block">
                {children}
              </div>
            </fieldset>
            <SaveErrorBanner
              message={reloadLatest ? saveError : null}
              attemptKey={setting.attemptKey}
              onReloadLatest={reloadLatest}
              testId={`${name}-save-error`}
            />
            <FormActionBar
              ariaLabel={m.actionsLabel}
              // 設定のカードのフォームは、変更が無いと保存と変更を破棄を押せない（#6312・#6313）。
              primaryActions={[{ id: "save", type: "submit", label: m.save, icon: Save, loading: saving, disabled: !dirty }]}
              secondaryActions={[
                discardChangesAction({
                  dirty,
                  busy: saving,
                  onDiscard: () => {
                    onDiscard?.();
                    setting.discard();
                  },
                }),
              ]}
              restoreDefaultsAction={restoreDefaultsAction}
              status={settingsFormStatus({ dirty, error: reloadLatest ? null : saveError })}
            />
          </CardContent>
        </Card>
      </form>
      {after}
    </PageBody>
  );
}

/** 有効 / 無効のスイッチの欄（左に見出しと説明、右にスイッチ）。 */
export function SettingSwitchField({
  label,
  hint,
  checked,
  onCheckedChange,
  testId,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  testId: string;
}) {
  const labelId = useId();
  const hintId = useId();
  return (
    <div className="flex items-start justify-between gap-block">
      <div className="min-w-0 space-y-text">
        <p id={labelId} className="text-sm font-medium text-fg">
          {label}
        </p>
        <p id={hintId} className="text-xs leading-relaxed text-fg-muted">
          <MessageText text={hint} />
        </p>
      </div>
      <Switch
        checked={checked}
        aria-labelledby={labelId}
        aria-describedby={hintId}
        onCheckedChange={onCheckedChange}
        data-testid={testId}
      />
    </div>
  );
}

/** この画面では変えない値の一覧（見出し・説明・名前と値の組）。 */
export function SettingFacts({
  title,
  description,
  items,
  testId,
}: {
  title: string;
  description?: string;
  items: readonly { label: string; value: string }[];
  testId: string;
}) {
  const titleId = `${testId}-title`;
  return (
    <section className="space-y-action" aria-labelledby={titleId}>
      <div className="space-y-text">
        <h3 id={titleId} className="text-sm font-semibold text-fg">
          {title}
        </h3>
        {description ? <p className="text-xs text-fg-muted">{description}</p> : null}
      </div>
      <dl
        className="grid grid-cols-[minmax(0,1fr)] gap-x-section gap-y-action text-sm sm:grid-cols-[auto_minmax(0,1fr)] [&_dd]:min-w-0 [&_dd]:[overflow-wrap:anywhere]"
        data-testid={testId}
      >
        {items.map((item) => (
          <div key={item.label} className="contents">
            <dt className="text-fg-muted">{item.label}</dt>
            <dd className="text-fg">{item.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
