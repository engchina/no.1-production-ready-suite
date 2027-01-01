import {
  MessageText,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Fieldset,
  FormActionBar,
  FormGrid,
  FormStatus,
  SaveErrorBanner,
  SelectField,
  type SelectFieldOption,
  Skeleton,
  Switch,
  TimedLoadingState,
  TextField,
  useEditableForm,
} from "@production-ready/ui";
import { MessageSquareText, RotateCcw, Save } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode } from "react";

import { ApiErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import {
  api,
  ApiError,
  type AnsweringSettingsData,
} from "@/lib/api";
import { t } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";
import { useAnsweringSettings, useUpdateAnsweringSettings } from "@/lib/queries";
import { toast } from "@/lib/toast";

// 1〜5（backend の rag_neighbor_child_count と同じ範囲。#5168）。SelectField は文字列値を扱う。
const NEIGHBOR_OPTIONS: SelectFieldOption<string>[] = Array.from({ length: 5 }, (_, n) => ({
  value: String(n + 1),
  label: String(n + 1),
}));

// 回答生成の通しの上限の選択肢（秒。backend の RAG_ANSWER_TIMEOUT_CHOICES と同じ。#5280）。
const ANSWER_TIMEOUT_OPTIONS: SelectFieldOption<string>[] = [150, 300, 600, 1200].map((seconds) => ({
  value: String(seconds),
  label: t("settings.answering.answerTimeoutOption", { seconds: String(seconds) }),
}));

// 目次を渡す文書の数（起点の文書 #5324・参照先の文書 #5817。範囲は backend の rag_outline_selection_max_documents・
// rag_reference_outline_selection_max_documents と同じ）。
// 目次の字数と読む章節の大きさは回答モデルの入力上限の 1/2 で決め、設定は無い（2 つの目次の選択で同じ。#5816）。
// 番号で示した参照の節も同じ規則で読み、設定は無い（#5817）。
const OUTLINE_DOCUMENT_CHOICES = Array.from({ length: 10 }, (_, n) => n + 1);

// .env で選択肢の外の値を保存していれば、その値も選べるように足す。
function countOptions(choices: number[], current: number, label: (value: number) => string): SelectFieldOption<string>[] {
  return [...new Set([...choices, current])]
    .sort((left, right) => left - right)
    .map((value) => ({ value: String(value), label: label(value) }));
}

type AnsweringDraft = Omit<
  AnsweringSettingsData,
  "etag" | "config_source" | "runtime_terms_answer_enabled"
>;

function formFromSettings(settings: AnsweringSettingsData): AnsweringDraft {
  return {
    retrieval_query_limit: settings.retrieval_query_limit ?? 100,
    retrieval_max_candidates_per_document: settings.retrieval_max_candidates_per_document ?? 0,
    min_similarity: settings.min_similarity ?? 0.2,
    rerank_min_relevance_score: settings.rerank_min_relevance_score ?? 0.3,
    hybrid_search_backend: settings.hybrid_search_backend ?? "oracle_hybrid_index",
    rrf_method_ratio: settings.rrf_method_ratio ?? [7, 3],
    runtime_terms_search_enabled: settings.runtime_terms_search_enabled ?? false,
    neighbor_child_count: settings.neighbor_child_count,
    rerank_enabled: settings.rerank_enabled,
    entity_expansion_enabled: settings.entity_expansion_enabled,
    entity_expansion_max_chunks: settings.entity_expansion_max_chunks,
    reference_outline_selection_enabled: settings.reference_outline_selection_enabled ?? true,
    reference_outline_selection_max_documents: settings.reference_outline_selection_max_documents ?? 3,
    outline_selection_enabled: settings.outline_selection_enabled ?? true,
    outline_selection_max_documents: settings.outline_selection_max_documents ?? 3,
    section_expansion_enabled: settings.section_expansion_enabled,
    section_expansion_max_levels: settings.section_expansion_max_levels,
    answer_timeout_seconds: settings.answer_timeout_seconds,
  };
}

/**
 * 回答の検索と生成の全体既定（根拠の前後の数・rerank。#593）。
 * 検索・回答プロファイルでは上書きしない（プロファイルの `query` はこれらの欄を持たない）。検索・回答プロファイルを指定しない呼び出し(MCP など)もこの値を使う。
 */
/**
 * 見出しと枠のある設定の群（#4238）。``flush`` は切り替えの行を並べる群で、行ごとに区切りの線を引き、
 * 余白は各行が持つ。
 */
function SettingsGroup({ id, title, flush = false, children }: { id: string; title: string; flush?: boolean; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="divide-y divide-border rounded-md border border-border">
      <h3 id={id} className="p-frame text-sm font-medium text-fg">
        {title}
      </h3>
      <div className={flush ? "divide-y divide-border" : "space-y-block p-frame"}>{children}</div>
    </section>
  );
}

export function AnsweringSettingsCard() {
  const query = useAnsweringSettings();
  return (
    <Card data-testid="answering-settings-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-action">
          <MessageSquareText size={16} className="text-accent-fg" aria-hidden />
          {t("settings.answering.title")}
        </CardTitle>
        <CardDescription>{t("settings.answering.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        {/* ほかの読み込み中と同じく、先頭に文言と経過時間の行、その下に内容の形の Skeleton（#2510）。 */}
        {query.isPending ? (
          <TimedLoadingState
            label={t("settings.answering.loading")}
            operationKey="answering-settings-load"
            testId="answering-settings-loading"
          >
            <Skeleton className="h-48 w-full" />
          </TimedLoadingState>
        ) : null}
        {/* 裏の取り直しの失敗では、編集中の欄を片付けない。 */}
        {query.isError && !query.data ? (
          <ApiErrorState
            error={query.error}
            fallback={t("settings.answering.loadError")}
            onRetry={() => void query.refetch()}
          />
        ) : null}
        {query.data ? <AnsweringForm saved={query.data} /> : null}
      </CardContent>
    </Card>
  );
}

function AnsweringForm({ saved }: { saved: AnsweringSettingsData }) {
  const save = useUpdateAnsweringSettings();
  const queryClient = useQueryClient();
  // 入力の途中で届いた最新の値では上書きせず、保存のときに版で確かめる（D-7584・#7588）。
  const edit = useEditableForm({ saved: formFromSettings(saved), version: saved.etag });
  const { form, setForm, dirty } = edit;
  const reloadLatest = edit.reloadOnConflict(save.error, async () => {
    const latest = await api.getAnsweringSettings();
    queryClient.setQueryData(["settings", "answering"], latest);
    save.reset();
    return { saved: formFromSettings(latest), version: latest.etag };
  });
  const saveError = save.error instanceof ApiError ? save.error.message : t("settings.answering.saveError");
  // 保存中は離脱を止め、欄も変えられなくする（#1002）。
  useLeaveGuard(dirty, save.isPending);
  const disabled = save.isPending;
  const invalidThreshold = [form.min_similarity, form.rerank_min_relevance_score].some(
    (value) => value == null || !Number.isFinite(value) || value < 0 || value > 1
  );
  const invalidQueryLimit = !Number.isInteger(form.retrieval_query_limit) || (form.retrieval_query_limit ?? 0) < 5 || (form.retrieval_query_limit ?? 0) > 200;
  // 検索経路ごとの候補に 1 つの文書が占める数の上限（#5854。0 = 上限なし）。
  const invalidPerDocument = !Number.isInteger(form.retrieval_max_candidates_per_document) || (form.retrieval_max_candidates_per_document ?? 0) < 0 || (form.retrieval_max_candidates_per_document ?? 0) > 200;
  const invalidCount = invalidQueryLimit || invalidPerDocument;
  const invalidRatio = [form.rrf_method_ratio].some((ratio) => !ratio || ratio.some((v) => !Number.isFinite(v) || v < 0) || ratio[0] + ratio[1] <= 0);

  function update(patch: Partial<AnsweringDraft>) {
    save.reset();
    setForm((current) => ({ ...current, ...patch }));
  }

  function resetForm() {
    save.reset();
    edit.discard();
  }

  function submit() {
    if (save.isPending || invalidRatio || invalidThreshold || invalidCount) return;
    // 保存の成功は Toast、失敗は操作の行の FormStatus（messaging.md §10.2）。
    save.mutate({ version: edit.version, body: form }, {
      onSuccess: (data) => {
        edit.markSaved(formFromSettings(data), data.etag, form);
        toast.success(t("settings.answering.saved"));
      },
    });
  }

  return (
    <div className="space-y-block">
      {/* 長い選択肢の名前で 375px の横幅を押し広げないよう、各欄に min-w-0 を付ける。
          数は xs（#1891）。 */}
      <SettingsGroup id="search-expression-title" title={t("settings.answering.searchExpressionTitle")}>
      <FormGrid>
        <SwitchRow
          id="answering-runtime-terms-search"
          label={t("settings.answering.runtimeTermsSearch")}
          description={t("settings.answering.runtimeTermsSearchHint")}
          checked={form.runtime_terms_search_enabled ?? false}
          disabled={disabled}
          onChange={(checked) => update({ runtime_terms_search_enabled: checked })}
        />
      </FormGrid>
      </SettingsGroup>
      <SettingsGroup id="search-execution-title" title={t("settings.answering.searchExecutionTitle")}>
      <FormGrid className="@[57.5rem]:grid-cols-[var(--field-width-lg)_minmax(0,1fr)_minmax(0,1fr)]">
        <SelectField id="answering-hybrid-backend" width="lg" disabled={disabled}
          label={t("settings.answering.hybridBackend")}
          helper={t("settings.answering.hybridBackendHint")}
          value={form.hybrid_search_backend ?? "oracle_hybrid_index"}
          options={[{value:"oracle_hybrid_index", label:t("settings.answering.hybridBackend.hybridIndex")},
            {value:"oracle_separate_sql", label:t("settings.answering.hybridBackend.separateSql")}]}
          onValueChange={(value: "oracle_hybrid_index" | "oracle_separate_sql") => update({hybrid_search_backend:value})} />
        <TextField
          id="answering-min-similarity" type="number" min={0} max={1} step="any" width="sm"
          label={t("settings.answering.minSimilarity")}
          helper={t("settings.answering.minSimilarityHint")}
          value={Number.isFinite(form.min_similarity) ? String(form.min_similarity) : ""}
          error={form.min_similarity == null || !Number.isFinite(form.min_similarity) || form.min_similarity < 0 || form.min_similarity > 1 ? t("settings.answering.thresholdInvalid") : undefined}
          disabled={disabled}
          onChange={(event) => update({ min_similarity: event.target.value === "" ? Number.NaN : Number(event.target.value) })}
        />
        <TextField
          id="answering-retrieval-query-limit" type="number" min={5} max={200} step={1} width="sm"
          label={t("settings.answering.retrievalQueryLimit")}
          helper={t("settings.answering.retrievalQueryLimitHint")}
          value={Number.isFinite(form.retrieval_query_limit) ? String(form.retrieval_query_limit) : ""}
          error={invalidQueryLimit ? t("settings.answering.retrievalQueryLimitInvalid") : undefined}
          disabled={disabled}
          onChange={(event) => update({ retrieval_query_limit: event.target.value === "" ? Number.NaN : Number(event.target.value) })}
        />
        <TextField
          id="answering-retrieval-max-candidates-per-document" type="number" min={0} max={200} step={1} width="sm"
          label={t("settings.answering.retrievalMaxCandidatesPerDocument")}
          helper={t("settings.answering.retrievalMaxCandidatesPerDocumentHint")}
          value={Number.isFinite(form.retrieval_max_candidates_per_document) ? String(form.retrieval_max_candidates_per_document) : ""}
          error={invalidPerDocument ? t("settings.answering.retrievalMaxCandidatesPerDocumentInvalid") : undefined}
          disabled={disabled}
          onChange={(event) => update({ retrieval_max_candidates_per_document: event.target.value === "" ? Number.NaN : Number(event.target.value) })}
        />
      </FormGrid>
      </SettingsGroup>
      <SettingsGroup id="rrf-title" title={t("settings.answering.rrfTitle")}>
        <p className="text-sm text-fg-muted">{t("settings.answering.rrfHint")}</p>
        <FormStatus tone="info" message={t("settings.answering.rrfOfficialDescription")} />
        <div className="space-y-action">
          <p>
            <a href="https://docs.oracle.com/en/database/oracle/oracle-database/26/vecse/search.html" target="_blank" rel="noopener noreferrer" className="text-sm text-accent-fg underline underline-offset-2">
              {t("settings.answering.rrfOfficialDefaults")}
            </a>
          </p>
          <p>
            <a href="https://docs.oracle.com/en/database/oracle/oracle-database/26/vecse/understand-hybrid-search.html" target="_blank" rel="noopener noreferrer" className="text-sm text-accent-fg underline underline-offset-2">
              {t("settings.answering.rrfOfficialScoring")}
            </a>
          </p>
        </div>
        {(["rrf_method_ratio"] as const).map((key) => (
          // 比重の組の検証エラーは、群の直下に共有の Fieldset の error（FieldError）で出す（messaging.md §3.2。#6183）。
          <Fieldset
            key={key}
            id={key}
            legend={t(`settings.answering.${key}`)}
            error={invalidRatio ? t("settings.answering.rrfInvalid") : undefined}
          >
            <FormGrid>
              {([0, 1] as const).map((index) => <TextField
                key={index} id={`${key}-${index}`} width="xs" type="number" min={0} step="any"
                label={t(`settings.answering.${key}.${index}`)}
                value={String(form[key]?.[index] ?? [7,3][index])}
                // 群のエラーを各欄の説明にも結ぶ（欄にフォーカスしたときに読み上げる）。
                aria-describedby={invalidRatio ? `${key}-error` : undefined}
                disabled={disabled} onChange={(event) => {
                  const ratio: [number, number] = [...(form[key] ?? [0,0])];
                  ratio[index] = Number(event.target.value);
                  update({ [key]: ratio });
                }}
              />)}
            </FormGrid>
          </Fieldset>
        ))}
      </SettingsGroup>
      {/* 以下の群は回答の処理の順（rerank → 切った起点からの検索拡張 → 文脈の補完 → 生成。#5389）に並べる。 */}
      <SettingsGroup id="rerank-title" title={t("settings.answering.rerankTitle")} flush>
        <div data-testid="answering-rerank-block">
        <SwitchRow
          id="answering-rerank"
          label={t("settings.answering.rerank")}
          description={t("settings.answering.rerankHint")}
          checked={form.rerank_enabled}
          disabled={disabled}
          onChange={(checked) => update({ rerank_enabled: checked })}
        />
        <FormGrid className="px-frame pb-frame">
        <TextField
          id="answering-rerank-min-score" type="number" min={0} max={1} step="any" width="sm"
          label={t("settings.answering.rerankMinScore")}
          helper={t("settings.answering.rerankMinScoreHint")}
          value={Number.isFinite(form.rerank_min_relevance_score) ? String(form.rerank_min_relevance_score) : ""}
          error={form.rerank_min_relevance_score == null || !Number.isFinite(form.rerank_min_relevance_score) || form.rerank_min_relevance_score < 0 || form.rerank_min_relevance_score > 1 ? t("settings.answering.thresholdInvalid") : undefined}
          disabled={disabled || !form.rerank_enabled}
          onChange={(event) => update({ rerank_min_relevance_score: event.target.value === "" ? Number.NaN : Number(event.target.value) })}
        />
        </FormGrid>
        </div>
      </SettingsGroup>
      <SettingsGroup id="search-expansion-title" title={t("settings.answering.searchExpansionTitle")} flush>
        <div>
          <SwitchRow
            id="answering-reference-outline-selection"
            label={t("settings.answering.referenceOutlineSelection")}
            description={t("settings.answering.referenceOutlineSelectionHint")}
            checked={form.reference_outline_selection_enabled}
            disabled={disabled}
            onChange={(checked) => update({ reference_outline_selection_enabled: checked })}
          />
          {form.reference_outline_selection_enabled ? <FormGrid className="px-frame pb-frame">
            <SelectField id="answering-reference_outline_selection_max_documents" label={t("settings.answering.reference_outline_selection_max_documents")} width="xs"
              value={String(form.reference_outline_selection_max_documents)} disabled={disabled}
              options={countOptions(OUTLINE_DOCUMENT_CHOICES, form.reference_outline_selection_max_documents, String)}
              onValueChange={(value) => update({ reference_outline_selection_max_documents: Number(value) })} />
          </FormGrid> : null}
        </div>
        <div>
          <SwitchRow id="answering-outline-selection" label={t("settings.answering.outlineSelection")}
            description={t("settings.answering.outlineSelectionHint")} checked={form.outline_selection_enabled}
            disabled={disabled} onChange={(checked) => update({ outline_selection_enabled: checked })} />
          {form.outline_selection_enabled ? <FormGrid className="px-frame pb-frame">
            <SelectField id="answering-outline_selection_max_documents" label={t("settings.answering.outline_selection_max_documents")} width="xs"
              value={String(form.outline_selection_max_documents)} disabled={disabled}
              options={countOptions(OUTLINE_DOCUMENT_CHOICES, form.outline_selection_max_documents, String)}
              onValueChange={(value) => update({ outline_selection_max_documents: Number(value) })} />
          </FormGrid> : null}
        </div>
        <div>
          <SwitchRow id="answering-entity-expansion" label={t("settings.answering.entityExpansion")}
            description={t("settings.answering.entityExpansionHint")} checked={form.entity_expansion_enabled}
            disabled={disabled} onChange={(checked) => update({ entity_expansion_enabled: checked })} />
          {form.entity_expansion_enabled ? <FormGrid className="px-frame pb-frame">
            <SelectField id="answering-entity_expansion_max_chunks" label={t("settings.answering.entity_expansion_max_chunks")} width="xs"
              value={String(form.entity_expansion_max_chunks)} disabled={disabled} options={Array.from({ length: 10 }, (_, n) => { const value = n + 1; return { value: String(value), label: String(value) }; })}
              onValueChange={(value) => update({ entity_expansion_max_chunks: Number(value) })} />
          </FormGrid> : null}
        </div>
      </SettingsGroup>
      <SettingsGroup id="evidence-context-title" title={t("settings.answering.evidenceContextTitle")} flush>
        <div className="p-frame">
        <FormGrid>
        <SelectField
          id="answering-neighbor-child-count"
          className="min-w-0"
          disabled={disabled}
          label={t("settings.answering.neighborChildCount")}
          helper={t("settings.answering.neighborChildCountHint")}
          value={String(form.neighbor_child_count)}
          options={NEIGHBOR_OPTIONS}
          width="xs"
          onValueChange={(value) => update({ neighbor_child_count: Number(value) })}
        />
        </FormGrid>
        </div>
        <div>
          <SwitchRow id="answering-section-expansion" label={t("settings.answering.sectionExpansion")}
            description={t("settings.answering.sectionExpansionHint")} checked={form.section_expansion_enabled}
            disabled={disabled} onChange={(checked) => update({ section_expansion_enabled: checked })} />
          {form.section_expansion_enabled ? <FormGrid className="px-frame pb-frame">
            <SelectField id="answering-section_expansion_max_levels" label={t("settings.answering.section_expansion_max_levels")} width="xs"
              helper={t("settings.answering.section_expansion_max_levels_hint")}
              value={String(form.section_expansion_max_levels)} disabled={disabled} options={Array.from({ length: 3 }, (_, n) => { const value = n + 1; return { value: String(value), label: String(value) }; })}
              onValueChange={(value) => update({ section_expansion_max_levels: Number(value) })} />
          </FormGrid> : null}
        </div>
      </SettingsGroup>
      <SettingsGroup id="answer-generation-title" title={t("settings.answering.answerGenerationTitle")}>
      <FormGrid>
        <SelectField
          id="answering-answer-timeout"
          className="min-w-0"
          disabled={disabled}
          label={t("settings.answering.answerTimeout")}
          helper={t("settings.answering.answerTimeoutHint")}
          value={String(form.answer_timeout_seconds)}
          options={ANSWER_TIMEOUT_OPTIONS}
          width="xs"
          onValueChange={(value) => update({ answer_timeout_seconds: Number(value) })}
        />
      </FormGrid>
      </SettingsGroup>
      <SaveErrorBanner
        message={reloadLatest ? saveError : null}
        attemptKey={save.submittedAt}
        onReloadLatest={reloadLatest}
        testId="answering-settings-save-error"
      />
      <FormActionBar
        ariaLabel={t("settings.answering.actions.label")}
        primaryActions={[
          {
            id: "save",
            label: t("settings.answering.save"),
            icon: Save,
            loading: save.isPending,
            disabled: !dirty || invalidRatio || invalidThreshold || invalidCount,
            onClick: submit,
          },
        ]}
        secondaryActions={[
          {
            id: "reset",
            label: t("settings.retrieval.actions.reset"),
            icon: RotateCcw,
            disabled: !dirty || save.isPending,
            onClick: resetForm,
          },
        ]}
        status={
          save.isError && !reloadLatest ? (
            <FormStatus tone="danger" message={saveError} />
          ) : dirty ? (
            <FormStatus tone="warning" message={t("settings.retrieval.actions.unsaved")} />
          ) : null
        }
      />
    </div>
  );
}

function SwitchRow({
  id,
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const descriptionId = `${id}-description`;
  return (
    <div className="flex items-start justify-between gap-block p-frame">
      <div className="space-y-text min-w-0">
        <div className="text-sm font-medium text-fg">{label}</div>
        <p id={descriptionId} className="text-xs leading-relaxed text-fg-muted">
          <MessageText text={description} />
        </p>
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        aria-label={label}
        aria-describedby={descriptionId}
        onCheckedChange={onChange}
        className="shrink-0"
      />
    </div>
  );
}
