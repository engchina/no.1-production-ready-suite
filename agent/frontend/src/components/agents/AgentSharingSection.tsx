import { Link } from "react-router-dom";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Send, ShieldCheck, X } from "lucide-react";
import {
  MessageText,
  Banner,
  ButtonLink,
  Button,
  EDIT_CONFLICT_CODE,
  Card,
  CardContent,
  FormGrid,
  FormStatus,
  RunFactList,
  Section,
  TextareaField,
  apiErrorMessage,
  toast,
  useConfirm,
} from "@production-ready/ui";

import { ApiError, agentApi, type AgentDataScopeConnection, type AgentProfile } from "@/lib/api";
import { DATA_SCOPE_CONNECTIONS } from "@/components/agents/AgentDataScopeSection";
import { t } from "@/lib/i18n";
import { APP_ROUTES } from "@/lib/routes";
import { MENU_PERMISSIONS } from "@/lib/permissions";
import { useAuth } from "@/components/security/AuthProvider";
import { formatDate } from "@/pages/shared/page-helpers";

/** 申請の一言・却下の理由の文字数の上限（backend の `AgentShareRequestInput` / `AgentShareRejectInput`）。 */
const MAX_NOTE_CHARS = 500;

function isConflict(error: unknown): boolean {
  return error instanceof ApiError && error.errorCode === EDIT_CONFLICT_CODE;
}

/**
 * 今の公開の版を申請していない申請か（申請の後に公開の版が変わった・版の記録が無い）。今の版で申請し直すまで
 * 承認できない。
 */
export function isShareRequestOutdated(agent: Pick<AgentProfile, "share_request" | "published_version">): boolean {
  const request = agent.share_request;
  return request?.status === "requested" && (request.published_version ?? null) !== agent.published_version;
}

/** 承認する版の内容のうち、画面のフォーム（下書き）と違う項目。承認する人が、承認する内容を読めるようにする。 */
function RequestedVersionDifferences({ agent }: { agent: AgentProfile }) {
  const version = agent.versions?.find((item) => item.version === agent.published_version);
  if (!version || !agent.draft_changed) return null;
  const scopeText = (connection: AgentDataScopeConnection) => {
    const scope = version.data_scopes?.[connection];
    if (!scope?.profile_ids.length) return t("agent.dataScope.mode.unset");
    const ids = scope.profile_ids.join("、");
    return scope.default_profile_id
      ? `${ids}（${t(`agent.dataScope.${connection}.default`)}: ${scope.default_profile_id}）`
      : ids;
  };
  const fields: { id: string; label: string; draft: unknown; published: unknown; value: string }[] = [
    { id: "name", label: t("agent.name"), draft: agent.name, published: version.name, value: version.name },
    { id: "description", label: t("agent.description"), draft: agent.description, published: version.description, value: version.description },
    { id: "instructions", label: t("agent.instructions"), draft: agent.instructions, published: version.instructions, value: version.instructions },
    { id: "model", label: t("agent.model"), draft: agent.model_id, published: version.model_id, value: version.model_id || t("agent.modelDefault") },
    {
      id: "skills",
      label: t("agent.skills"),
      draft: agent.skill_ids,
      published: version.skill_ids,
      value: version.skill_ids.map((id) => version.skills?.find((skill) => skill.id === id)?.name ?? id).join("、"),
    },
    {
      id: "skill_policy",
      label: t("agent.skillPolicy.label"),
      draft: agent.skill_policy,
      published: version.skill_policy,
      value: version.skill_policy ? t(`agent.skillPolicy.${version.skill_policy}`) : "",
    },
    ...DATA_SCOPE_CONNECTIONS.map((connection) => ({
      id: `data_scope_${connection}`,
      label: `${t("agent.dataScope.title")}: ${t(`agent.dataScope.${connection}.title`)}`,
      draft: agent.data_scopes?.[connection],
      published: version.data_scopes?.[connection],
      value: scopeText(connection),
    })),
    {
      id: "output_fields",
      label: t("agent.output.title"),
      draft: agent.output_fields,
      published: version.output_fields,
      value: (version.output_fields ?? [])
        .map((field) =>
          [
            `${field.label}（${field.key}）`,
            t(`agent.output.type.${field.type}`),
            ...(field.required ? [t("agent.output.required")] : []),
            t(`agent.output.match.${field.match ?? "exact"}`),
            ...(field.description ? [field.description] : []),
          ].join("・"),
        )
        .join("\n"),
    },
    {
      id: "output_contract",
      label: t("agent.share.outputContract"),
      draft: agent.output_contract,
      published: version.output_contract,
      value: version.output_contract ? JSON.stringify(version.output_contract, null, 2) : "",
    },
    {
      id: "clarification_policy",
      label: t("agent.clarification.policy"),
      draft: agent.clarification_policy,
      published: version.clarification_policy,
      value: version.clarification_policy ? t(`agent.clarification.policy.${version.clarification_policy}`) : "",
    },
    {
      id: "clarification_max_rounds",
      label: t("agent.clarification.maxRounds"),
      draft: agent.clarification_max_rounds,
      published: version.clarification_max_rounds,
      value: t("agent.clarification.maxRounds.value", { count: version.clarification_max_rounds ?? 0 }),
    },
    {
      id: "ungrounded_answer_policy",
      label: t("agent.ungroundedAnswer.title"),
      draft: agent.ungrounded_answer_policy,
      published: version.ungrounded_answer_policy,
      value: version.ungrounded_answer_policy ? t(`agent.ungroundedAnswer.policy.${version.ungrounded_answer_policy}`) : "",
    },
  ];
  return (
    <div className="grid min-w-0 gap-block" data-testid="agent-share-version-differences">
      <Banner severity="info">{t("agent.share.reviewDraftDiffers", { version: version.version })}</Banner>
      <RunFactList
        facts={fields
          .filter((field) => JSON.stringify(field.draft ?? null) !== JSON.stringify(field.published ?? null))
          .map(({ id, label, value }) => ({
            id,
            label,
            wide: true,
            value: <span className="whitespace-pre-wrap">{value || "-"}</span>,
          }))}
      />
    </div>
  );
}

/**
 * 個人の業務 Agent の共有（#2523）。持ち主は Agent 管理に共有を申請し、Agent 管理は申請を承認・却下する。
 * 承認すると組織の業務 Agent（持ち主なし）になり、権限管理でロールに割り当てて共有する。
 */
export function AgentSharingSection({
  agent,
  mode,
  ownerName,
}: {
  agent: AgentProfile;
  /** owner = 持ち主の申請、admin = Agent 管理の承認・却下。 */
  mode: "owner" | "admin";
  ownerName: string;
}) {
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const confirm = useConfirm();
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["agents"] });
  // 失敗は操作ごとに、押したボタンの直下の FormStatus に出す（入力を直して押し直す操作なので Toast にしない。
  // messaging.md §3.3・§4.2。#6214）。次に同じ操作を始めるまで残る（mutation の error）。
  const failure = (
    error: unknown,
    key: "agent.share.requestFailed" | "agent.share.approveFailed" | "agent.share.rejectFailed",
  ) => (error && !isConflict(error) ? t(key, { reason: apiErrorMessage(error, t("common.error.retryLater")) }) : null);
  // 見ていない内容は承認・却下しない。最新を読み直し、確かめてから判断し直してもらう（D-7584）。読み直すと申請の
  // 区画ごと消えることがあるので、公開の競合と同じく通知で知らせる。
  const onDecisionError = (error: unknown) => {
    if (!isConflict(error)) return;
    refresh();
    toast.error(t("agent.share.decisionConflict"));
  };
  const requestShare = useMutation({
    mutationFn: () => agentApi.requestAgentShare(agent.id, note.trim()),
    onSuccess: () => {
      toast.success(t("agent.share.requested"));
      setNote("");
      refresh();
    },
  });
  const approve = useMutation({
    mutationFn: (version: string) => agentApi.approveAgentShare(agent.id, version),
    onSuccess: () => {
      toast.success(t("agent.share.approved"));
      refresh();
    },
    onError: onDecisionError,
  });
  const reject = useMutation({
    mutationFn: () => agentApi.rejectAgentShare(agent.id, agent.share_etag, reason.trim()),
    onSuccess: () => {
      toast.success(t("agent.share.rejected"));
      setReason("");
      refresh();
    },
    onError: onDecisionError,
  });
  const request = agent.share_request ?? null;
  const requested = request?.status === "requested";
  const outdated = isShareRequestOutdated(agent);

  async function confirmApprove() {
    // 確認を開いている間に読み直しが届いても、確認を開いたときに見ていた版で送る。
    const version = agent.share_etag;
    const ok = await confirm({
      title: t("agent.share.approveTitle", { name: agent.name }),
      description: t("agent.share.approveMessage"),
      confirmLabel: t("agent.share.approve"),
      cancelLabel: t("common.cancel"),
    });
    if (ok) approve.mutate(version);
  }

  function submitReject() {
    if (!reason.trim()) {
      setReasonError(t("agent.share.reasonRequired"));
      return;
    }
    setReasonError(null);
    reject.mutate();
  }

  if (mode === "admin") {
    if (request?.status === "approved") return (
      <div data-testid="agent-share-approved-admin"><Banner severity="info">
        <div className="grid gap-block">
          <p><MessageText text={t("agent.share.approvedNeedsAssignment")} /></p>
          {hasPermission(MENU_PERMISSIONS.securityPermissions) && (
            <ButtonLink to={APP_ROUTES.securityPermissions} linkComponent={Link} icon={ShieldCheck}>
              {t("agent.share.assignRoles")}
            </ButtonLink>
          )}
        </div>
      </Banner></div>
    );
    if (!requested || !request) return null;
    return (
      <Section title={t("agent.share.reviewTitle")} description={t("agent.share.reviewDescription")}>
        <Card className="min-w-0">
          <CardContent data-testid="agent-share-review">
            <p className="text-sm text-fg">
              {t("agent.share.reviewRequested", { name: ownerName, date: formatDate(request.requested_at) })}
            </p>
            {request.note ? (
              <p className="whitespace-pre-wrap break-words rounded-md bg-surface-sunken px-frame py-action text-sm text-fg">
                {request.note}
              </p>
            ) : null}
            {outdated ? (
              <div data-testid="agent-share-outdated">
                <Banner severity="warning">
                  {t(request?.published_version ? "agent.share.reviewOutdated" : "agent.share.reviewNoVersion")}
                </Banner>
              </div>
            ) : null}
            {outdated ? null : <RequestedVersionDifferences agent={agent} />}
            <div className="grid justify-items-start gap-action">
              <Button icon={Check} loading={approve.isPending} disabled={outdated} onClick={() => void confirmApprove()} data-testid="agent-share-approve">
                {t("agent.share.approve")}
              </Button>
              <FormStatus tone="danger" message={failure(approve.error, "agent.share.approveFailed")} />
            </div>
            {/* 却下の理由は普通の欄なので、フォームの最大幅（60rem）で止める（#1891・#5851）。 */}
            <FormGrid columns={1}>
              <TextareaField
                id={`${agent.id}-share-reject-reason`}
                label={t("agent.share.reason")}
                helper={t("agent.share.reasonHelper")}
                width="full"
                rows={2}
                maxLength={MAX_NOTE_CHARS}
                value={reason}
                error={reasonError ?? undefined}
                onValueChange={(value) => {
                  setReason(value);
                  setReasonError(null);
                }}
              />
            </FormGrid>
            <div className="grid justify-items-start gap-action">
              <Button
                variant="secondary"
                icon={X}
                loading={reject.isPending}
                onClick={submitReject}
                data-testid="agent-share-reject"
              >
                {t("agent.share.reject")}
              </Button>
              <FormStatus tone="danger" message={failure(reject.error, "agent.share.rejectFailed")} />
            </div>
          </CardContent>
        </Card>
      </Section>
    );
  }

  const unpublished = agent.published_version === null;
  return (
    <Section title={t("agent.share.title")} description={t("agent.share.description")}>
      <Card className="min-w-0">
        <CardContent data-testid="agent-share">
          {requested && !outdated ? (
            <Banner severity="info">{t("agent.share.pending", { date: formatDate(request.requested_at) })}</Banner>
          ) : (
            <>
              {outdated ? (
                <div data-testid="agent-share-request-outdated">
                  <Banner severity="warning">{t("agent.share.requestOutdated")}</Banner>
                </div>
              ) : null}
              {request?.status === "rejected" ? (
                <div data-testid="agent-share-rejected">
                  <Banner severity="warning" title={t("agent.share.rejectedTitle")}>
                    <span className="whitespace-pre-wrap break-words">{request.reason}</span>
                  </Banner>
                </div>
              ) : null}
              {/* 申請の一言は普通の欄なので、フォームの最大幅（60rem）で止める（#1891・#5851）。 */}
              <FormGrid columns={1}>
                <TextareaField
                  id={`${agent.id}-share-note`}
                  label={t("agent.share.note")}
                  helper={unpublished ? t("agent.share.publishFirst") : t("agent.share.noteHelper")}
                  width="full"
                  rows={2}
                  maxLength={MAX_NOTE_CHARS}
                  value={note}
                  disabled={unpublished}
                  onValueChange={setNote}
                />
              </FormGrid>
              <div className="grid justify-items-start gap-action">
                <Button
                  icon={Send}
                  loading={requestShare.isPending}
                  disabled={unpublished}
                  onClick={() => requestShare.mutate()}
                  data-testid="agent-share-request"
                >
                  {t("agent.share.request")}
                </Button>
                <FormStatus tone="danger" message={failure(requestShare.error, "agent.share.requestFailed")} />
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </Section>
  );
}
