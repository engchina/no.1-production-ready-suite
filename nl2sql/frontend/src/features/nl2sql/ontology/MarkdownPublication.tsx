import { RefreshCw, ShieldCheck, Upload } from "lucide-react";
import {
  MessageText,
  Banner,
  Button,
  Disclosure,
  StatusBadge,
  TextareaField,
  useConfirm,
  ContentActionBar,
  ProcessingIndicator,
} from "@production-ready/ui";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, apiGet, apiPost } from "@/lib/api";
import { t } from "@/lib/i18n";
import { randomUuid } from "@production-ready/system-settings/sql-screens/lib/randomUuid";
import { useWorkspaceState, useResetExecutionConsent } from "@production-ready/system-settings/sql-screens/components/WorkspaceState";
import { OperationErrorBanner } from "@production-ready/system-settings/sql-screens/components/page-notice";
import type { OntologyFinding, OntologyMarkdownState, OntologyPublishJob } from "@production-ready/system-settings/sql-screens/ontology/types";
import { OntologyFindings } from "./OntologyFindings";
import { PublicationGraphSummary } from "./PublicationGraphSummary";
import { PublicationChanges } from "./PublicationChanges";
import { ImprovementSuggestionPanel } from "./ImprovementSuggestionPanel";
import { conceptDisplayNames, type ImprovementSuggestion, type PublicationDifference } from "./publicationSummary";
import { DefinitionFields, TechnicalDetails } from "@production-ready/system-settings/sql-screens/ontology/ontologyResultPresentation";

const MARKDOWN_BUSY = "markdown-check";

type Definition = Record<string, unknown>;
interface Preparation {
  id: string; status: string; draft_etag: string; expected_head: string; display_version: number;
  error_message_ja: string;
  findings: OntologyFinding[];
  definitions?: Definition[];
  differences?: PublicationDifference[];
  suggestions?: ImprovementSuggestion[];
  data_report?: Record<string, unknown>;
}

export function MarkdownPublication({ profileId, profileLabel, signature, disabled, save, onPublished, onBusyChange, businessText = "", onAppendBusinessText }: {
  profileId: string; profileLabel: string; signature: string; disabled: boolean;
  /** 「業務説明（自然言語）」の今の値（改善案が重ねて言わないため）と、利用者が押したときの追記。 */
  businessText?: string;
  onAppendBusinessText?: (text: string) => void;
  save: () => Promise<OntologyMarkdownState | null | undefined>;
  onPublished: (job: OntologyPublishJob) => void;
  onBusyChange: Dispatch<SetStateAction<string>>;
}) {
  const endpoint = `/api/nl2sql/profiles/${encodeURIComponent(profileId)}/semantic-layer`;
  const [preparationId, setPreparationId] = useWorkspaceState(`markdown:${profileId}:preparation`, "");
  const [execution, setExecution] = useWorkspaceState(`markdown:${profileId}:publication-recovery`, { key: "" });
  const [acceptance, setAcceptance] = useWorkspaceState(`markdown:${profileId}:acceptance`, "");
  // 失敗は操作ごとに持ち、押したボタンの直下に、その操作の文で出す（1 つの state・1 つの汎用の文にまとめない。
  // messaging.md §3.3・§10.1。#6213）。
  const [prepareError, setPrepareError] = useState<unknown>(null);
  const [publishError, setPublishError] = useState<unknown>(null);
  const [recoverError, setRecoverError] = useState<unknown>(null);
  const [dataError, setDataError] = useState<unknown>(null);
  // 「結果を確認」の結果（公開されていなかった）。失敗ではなく確認の結果なので、確認のボタンのあった位置に出す。
  const [notPublished, setNotPublished] = useState(false);
  const [acceptanceError, setAcceptanceError] = useState("");
  const [busy, setBusy] = useState("");
  const generation = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current += 1; };
  }, []);
  useResetExecutionConsent(() => { generation.current += 1; }, `${profileId}:${signature}`);
  const lastSignature = useRef(signature);
  useEffect(() => {
    if (signature !== lastSignature.current) {
      lastSignature.current = signature;
      setPreparationId("");
    }
  }, [signature, setPreparationId]);
  const confirm = useConfirm();
  const preparation = useQuery({
    queryKey: ["markdown-preparation", profileId, preparationId],
    queryFn: ({signal}) => apiGet<Preparation>(`${endpoint}/preparations/${encodeURIComponent(preparationId)}`, {signal}),
    enabled: Boolean(preparationId),
    refetchInterval: query => ["queued", "running"].includes(query.state.data?.status ?? "") ? 1000 : false,
  });
  const value = preparation.data;
  const findings = [...(value?.findings ?? []), ...(value?.error_message_ja ? [{ severity: "error", message_ja: value.error_message_ja }] : [])];
  const hasErrors = findings.some(finding => finding.severity === "error");
  const hasWarnings = findings.some(finding => finding.severity === "warning");
  const dataValidationFailed = Number(value?.data_report?.errors ?? 0) > 0;
  const running = Boolean(value && ["queued", "running"].includes(value.status));
  const ownBusy = Boolean(busy) || running;
  useEffect(() => {
    if (!ownBusy) return;
    onBusyChange(MARKDOWN_BUSY);
    // 親の busy は他の操作(構築開始・中止など)と共有するため、自分が立てた値だけを戻す。
    // 再マウント時に無条件で "" にすると、実行中の操作のボタンが再び押せてしまう。
    return () => onBusyChange(current => current === MARKDOWN_BUSY ? "" : current);
  }, [ownBusy, onBusyChange]);
  const headers = (key: string) => ({ headers: { "Idempotency-Key": key } });
  async function prepare() {
    // 準備し直すと確認の対象が変わるので、前の確認に対する操作の結果も消す。
    setBusy("prepare"); setPrepareError(null); setPublishError(null); setRecoverError(null); setDataError(null); setNotPublished(false);
    try {
      const state = await save();
      if (!state?.draft_etag) return;
      const result = await apiPost<Preparation>(`${endpoint}/prepare`, { draft_etag: state.draft_etag }, headers(randomUuid()));
      if (!mounted.current) return;
      setPreparationId(result.id);
    } catch (e) { setPrepareError(e); }
    finally { setBusy(""); }
  }
  async function publish() {
    if (!value || value.status !== "ready" || preparation.isError || hasErrors || dataValidationFailed) return;
    const consent = generation.current;
    if (!(await confirm({title:t("profiles.ontologyBuild.publish"), description:t("markdownOntology.confirm", {profile:profileLabel,version:String(value.display_version)}),confirmLabel:t("profiles.ontologyBuild.publish"),tone:"info"}))) return;
    if (consent !== generation.current) return;
    setBusy("publish"); setPublishError(null); setRecoverError(null); setNotPublished(false);
    const body = { preparation_id: value.id, draft_etag: value.draft_etag, expected_head: value.expected_head, confirmed: true };
    try {
      const key = randomUuid();
      setExecution({key});
      const result = await apiPost<{job:OntologyPublishJob}>(`${endpoint}/publish`, body, headers(key));
      if (!mounted.current) return;
      setExecution({key:""}); setPreparationId(""); onPublished(result.job);
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) setExecution({key:""});
      setPublishError(e);
    }
    finally { setBusy(""); }
  }
  async function recover() {
    setBusy("recover"); setRecoverError(null); setPublishError(null); setNotPublished(false);
    try {
      const result = await apiGet<{job:OntologyPublishJob | null}>(`${endpoint}/publication-outcome?key=${encodeURIComponent(execution.key)}`);
      if (!mounted.current) return;
      // publish は同期・atomic のため、結果がなければ公開されていない。key を捨てて再公開できるようにする。
      setExecution({key:""});
      if (result.job) onPublished(result.job);
      else setNotPublished(true);
    } catch(e) { setRecoverError(e); }
    finally { setBusy(""); }
  }
  async function dataValidation() {
    let cases: unknown;
    try { cases = acceptance.trim() ? JSON.parse(acceptance) : []; if (!Array.isArray(cases)) throw new Error(); }
    catch {setAcceptanceError(t("ontologyUi.jsonError")); return;}
    setAcceptanceError("");
    setBusy("data"); setDataError(null);
    try { await apiPost(`${endpoint}/preparations/${value?.id}/validate-data`, { confirmed: true, acceptance_cases: cases }); await preparation.refetch(); }
    catch(e) {setDataError(e);}
    finally {setBusy("");}
  }
  return <div className="grid min-w-0 gap-3 border-t border-border pt-4" data-testid="ontology-publish-actions">
    <ContentActionBar ariaLabel={t("markdownOntology.actions")}>
      <Button icon={Upload} type="button" variant="primary" size="lg" disabled={disabled || Boolean(busy) || running || Boolean(execution.key)} loading={busy === "prepare" || running} onClick={() => void prepare()}>{t("profiles.ontologyBuild.publish")}</Button>
    </ContentActionBar>
    {/* 公開の準備（下書きの保存・差分と検査）は数十秒かかる。スピナーはボタンの loading が担う（messaging.md §3.7）。 */}
    {(busy === "prepare" || running) && <ProcessingIndicator active label={t("markdownOntology.progress.preparing")} operationKey="markdown-prepare" placement="action" activityIcon="none" testId="markdown-prepare-processing" />}
    <OperationErrorBanner error={prepareError} operation={t("markdownOntology.error.prepare")} testId="markdown-prepare-error" />
    {preparation.isError && !prepareError && <Banner severity="danger">{t("markdownOntology.refreshFailed")}</Banner>}
    {execution.key && <Button icon={RefreshCw} type="button" size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => void recover()}>{t("markdownOntology.checkOutcome")}</Button>}
    <OperationErrorBanner error={recoverError} operation={t("markdownOntology.error.recover")} testId="markdown-recover-error" />
    {notPublished && <Banner severity="danger">{t("markdownOntology.notPublished")}</Banner>}
    {value && <section className="grid min-w-0 gap-3" aria-label={t("markdownOntology.check")}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <h3 className="text-sm font-semibold">{t("markdownOntology.check")}</h3>
      <StatusBadge variant={hasErrors || dataValidationFailed || value.status === "failed" ? "danger" : value.status === "ready" ? hasWarnings ? "warning" : "success" : "info"} label={t(`markdownOntology.status.${hasErrors || dataValidationFailed ? "failed" : value.status}`)} />
      </div>
      {hasErrors ? <Banner severity="danger">{t("markdownOntology.errorsBlockPublish")}</Banner> :
        value.status === "ready" && hasWarnings && !dataValidationFailed && <Banner severity="warning">{t("markdownOntology.warningsPublishable")}</Banner>}
      {/* 残ったエラー・警告を解くための、業務説明に追記する改善案（#1729）。エラー・警告が無ければ出さない。 */}
      {(hasErrors || hasWarnings) && <ImprovementSuggestionPanel suggestions={value.suggestions ?? []} businessText={businessText} onAppend={onAppendBusinessText} />}
      <OntologyFindings findings={findings} label={t("markdownOntology.findings")} names={conceptDisplayNames(value.definitions ?? [])} />
      {value.status !== "queued" && value.status !== "running" && <>
        <PublicationGraphSummary definitions={value.definitions ?? []} />
        <PublicationChanges differences={value.differences ?? []} findings={findings} definitions={value.definitions ?? []} />
      </>}
      {value.status === "ready" && <>
        <Disclosure data-testid="ontology-publication-data-validation" summary={t("markdownOntology.dataValidation")} icon={ShieldCheck}
          summaryClassName="px-4 py-3 font-medium" contentClassName="space-y-4 p-4">
            <TextareaField id="markdown-acceptance" label={t("markdownOntology.acceptance")} width="full" rows={5} monospace value={acceptance} helper={t("markdownOntology.acceptanceHint")} error={acceptanceError || undefined} onChange={e=>{setAcceptance(e.target.value);setAcceptanceError("");}} />
            <ContentActionBar ariaLabel={t("markdownOntology.dataValidation")}>
              <Button icon={ShieldCheck} type="button" variant="secondary" size="md" disabled={Boolean(busy)} loading={busy === "data"} onClick={()=>void dataValidation()}>{t("markdownOntology.dataValidation")}</Button>
            </ContentActionBar>
            {busy === "data" && <ProcessingIndicator active label={t("markdownOntology.progress.validatingData")} operationKey="markdown-data-validation" placement="action" activityIcon="none" testId="markdown-data-validation-processing" />}
            <OperationErrorBanner error={dataError} operation={t("markdownOntology.error.dataValidation")} testId="markdown-data-validation-error" />
            {value.data_report && <div className="grid min-w-0 gap-3 border-t border-border pt-4">
              <DefinitionFields definition={Object.fromEntries(["checked_at", "sample_limit", "instance_count", "errors", "acceptance_cases"].filter(key => key in value.data_report!).map(key => [key, value.data_report![key]]))} />
              <p className="text-xs leading-relaxed text-fg-muted"><MessageText text={t("markdownOntology.sampledOnly")} /></p>
              <TechnicalDetails value={value.data_report} />
            </div>}
          </Disclosure>
        {dataValidationFailed && <Banner severity="danger">{t("markdownOntology.dataValidationFailed")}</Banner>}
        <ContentActionBar ariaLabel={t("markdownOntology.actions")}><Button icon={Upload} type="button" variant="primary" size="lg" disabled={Boolean(busy) || Boolean(execution.key) || preparation.isError || hasErrors || dataValidationFailed} loading={busy === "publish"} onClick={()=>void publish()}>{t("markdownOntology.confirmPublish")}</Button></ContentActionBar>
        {busy === "publish" && <ProcessingIndicator active label={t("markdownOntology.progress.publishing")} operationKey="markdown-publish" placement="action" activityIcon="none" testId="markdown-publish-processing" />}
        <OperationErrorBanner error={publishError} operation={t("markdownOntology.error.publish")} testId="markdown-publish-error" />
      </>}
    </section>}
  </div>;
}
