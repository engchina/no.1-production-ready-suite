"use client";

import {
  MessageText,
  InfoChip,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Skeleton,
  TimedLoadingState,
  isEditConflict,
} from "@production-ready/ui";
import { useQueryClient } from "@tanstack/react-query";
import { CopyPlus, ListChecks } from "lucide-react";
import { useState } from "react";

import { ExtractionFieldsForm } from "@/components/settings/ExtractionFieldsEditor";
import { ApiErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import { ApiError, api, type ExtractionFieldDefinition } from "@/lib/api";
import { t } from "@/lib/i18n";
import {
  queryKeys,
  useKnowledgeBaseExtractionFields,
  useResetKnowledgeBaseExtractionFields,
  useUpdateKnowledgeBaseExtractionFields,
} from "@/lib/queries";
import { toast } from "@/lib/toast";

/**
 * ナレッジベースの「抽出する項目」（#548）。KB に定義が無ければ全体の既定を表示し、既定を写して
 * KB の定義を作れる。KB の定義は編集でき、「全体の既定に戻す」で全体の既定の項目を編集欄に入れ、「保存」で
 * KB の定義を消す（#5543）。アーカイブ済みは表示だけ。
 */
export function KnowledgeBaseExtractionFields({
  knowledgeBaseId,
  editable,
}: {
  knowledgeBaseId: string;
  editable: boolean;
}) {
  const query = useKnowledgeBaseExtractionFields(knowledgeBaseId);
  const save = useUpdateKnowledgeBaseExtractionFields(knowledgeBaseId);
  const reset = useResetKnowledgeBaseExtractionFields(knowledgeBaseId);
  const queryClient = useQueryClient();
  const [dirty, setDirty] = useState(false);
  const defineOwn = (version: string, fields: ExtractionFieldDefinition[]) => {
    save.mutate({ version, fields }, {
      onError: (error) => {
        toast.error(
          error instanceof ApiError ? error.message : t("settings.extractionFields.saveError")
        );
        // 先にほかの人が定義していたら、その定義を出す（消えて困る入力は無い。#7588）。
        if (isEditConflict(error)) {
          save.reset();
          void query.refetch();
        }
      },
    });
  };

  let body;
  if (query.isPending) {
    body = (
      <TimedLoadingState
        label={t("knowledgeBases.extractionFields.loading")}
        operationKey={`knowledge-base-extraction-fields-${knowledgeBaseId}`}
        testId="knowledge-base-extraction-fields-loading"
      >
        {/* 既定（全体の設定を引き継ぐ）は、説明の 1 行・項目のチップ・「独自に定義」のボタン（#7341）。 */}
        <Skeleton className="h-5 w-3/4" />
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-[var(--button-height-md)] w-full sm:w-40" />
      </TimedLoadingState>
    );
  } else if (!query.data) {
    // 裏の取り直しの失敗では、編集中の欄を片付けない。
    body = (
      <ApiErrorState
        error={query.error}
        fallback={t("settings.extractionFields.loadError")}
        onRetry={() => void query.refetch()}
      />
    );
  } else if ((query.data.inherits_default && !dirty) || !editable) {
    // 変更の途中なら、ほかの人が全体の既定に戻しても編集欄を残す（保存すると競合を知らせる。#7588）。
    const { etag, fields, inherits_default: inherits } = query.data;
    body = (
      <div className="space-y-block">
        <p className="text-sm text-fg-muted">
          <MessageText text={inherits
            ? t("knowledgeBases.extractionFields.inherited", { count: fields.length })
            : t("knowledgeBases.extractionFields.own", { count: fields.length })} />
        </p>
        {fields.length > 0 ? (
          <ul
            aria-label={t("knowledgeBases.extractionFields.title")}
            className="flex flex-wrap gap-action"
          >
            {fields.map((field) => (
              <InfoChip key={field.name} as="li" className="text-fg">
                {field.name}
                <span className="text-fg-muted">
                  {" "}
                  ({t(`settings.extractionFields.valueType.${field.value_type}`)})
                </span>
              </InfoChip>
            ))}
          </ul>
        ) : null}
        {editable ? (
          <Button
            type="button"
            variant="secondary"
            icon={CopyPlus}
            loading={save.isPending}
            onClick={() => defineOwn(etag, fields)}
            className="w-full sm:w-auto"
          >
            {t("knowledgeBases.extractionFields.defineOwn")}
          </Button>
        ) : null}
      </div>
    );
  } else {
    body = (
      <ExtractionFieldsForm
        saved={query.data.fields}
        version={query.data.etag}
        save={save}
        loadLatest={async () => {
          const latest = await api.getKnowledgeBaseExtractionFields(knowledgeBaseId);
          queryClient.setQueryData(queryKeys.knowledgeBaseExtractionFields(knowledgeBaseId), latest);
          return latest;
        }}
        description={t("knowledgeBases.extractionFields.ownDescription")}
        onDirtyChange={setDirty}
        testId="knowledge-base-extraction-fields-editor"
        restoreDefaults={{
          label: t("knowledgeBases.extractionFields.reset"),
          fields: query.data.default_fields,
          available: true,
          pendingMessage: t("knowledgeBases.extractionFields.reset.pending"),
          save: reset,
          onSaved: () => toast.success(t("knowledgeBases.extractionFields.reset.done")),
        }}
      />
    );
  }

  return (
    <Card data-testid="knowledge-base-extraction-fields">
      <CardHeader>
        <CardTitle className="flex items-center gap-action text-base">
          <ListChecks className="size-4 text-fg-muted" aria-hidden />
          {t("knowledgeBases.extractionFields.title")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-xs leading-relaxed text-fg-muted">
          {t("knowledgeBases.extractionFields.description")}
        </p>
        {body}
      </CardContent>
    </Card>
  );
}
