import { Card, CardContent, CardDescription, CardHeader, CardTitle, FormActionBar, FormStatus, Skeleton, Switch, TimedLoadingState } from "@production-ready/ui";
import { RotateCcw, Save } from "lucide-react";
import { useState } from "react";

import { ApiErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import { t } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";
import { operationErrorMessage } from "@/lib/operation-error";
import { useAnsweringSettings, useUpdateAnsweringSettings } from "@/lib/queries";
import { toast } from "@/lib/toast";

const field = "runtime_terms_answer_enabled";
const label = "runtimeTermsAnswer";

export function AnswerTermSettingsCard() {
  const query = useAnsweringSettings();
  return <Card data-testid="answer-term-settings-card">
    <CardHeader>
      <CardTitle>{t(`settings.answering.${label}`)}</CardTitle>
      <CardDescription>{t(`settings.answering.${label}Hint`)}</CardDescription>
    </CardHeader>
    <CardContent>
      {query.isPending ? <TimedLoadingState label={t("settings.answering.loading")} operationKey="answer-term-settings" testId="answer-term-settings-loading">
        {/* 切り替え 1 つと保存の行（#7341）。 */}
        <Skeleton className="h-6 w-11" />
        <Skeleton className="h-[var(--button-height-md)] w-48 max-w-full" />
      </TimedLoadingState> : null}
      {query.isError ? <ApiErrorState error={query.error} fallback={t("settings.answering.loadError")} onRetry={() => void query.refetch()} /> : null}
      {query.data ? <AnswerTermForm key={String(query.data[field] ?? false)} saved={query.data[field] ?? false} /> : null}
    </CardContent>
  </Card>;
}

function AnswerTermForm({ saved }: { saved: boolean }) {
  const [enabled, setEnabled] = useState(saved);
  const save = useUpdateAnsweringSettings();
  const dirty = enabled !== saved;
  useLeaveGuard(dirty, save.isPending);
  return <div className="space-y-block">
    <Switch id={field} aria-label={t(`settings.answering.${label}`)} checked={enabled} disabled={save.isPending} onCheckedChange={(value) => { save.reset(); setEnabled(value); }} />
    <FormActionBar ariaLabel={t(`settings.answering.${label}`)}
      primaryActions={[{ id: "save-answer-terms", label: t(`settings.answering.${label}Save`), icon: Save, loading: save.isPending, disabled: !dirty, onClick: () => save.mutate({ version: null, body: { [field]: enabled } }, { onSuccess: () => toast.success(t("settings.answering.saved")) }) }]}
      secondaryActions={[{ id: "reset-answer-terms", label: t(`settings.answering.${label}Reset`), icon: RotateCcw, disabled: !dirty || save.isPending, onClick: () => { setEnabled(saved); save.reset(); } }]}
      status={save.isError ? <FormStatus tone="danger" message={operationErrorMessage(save.error, t("settings.answering.saveError"))} /> : null} />
  </div>;
}
