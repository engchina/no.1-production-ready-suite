import { useEffect, useRef, useState } from "react";
import { CheckSquare, Download, KeyRound, X } from "lucide-react";
import {
  Banner,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  MessageText,
  ProcessingIndicator,
  useConfirm,
} from "@production-ready/ui";

import { useUnsavedChangesGuard } from "../guards/useUnsavedChangesGuard";
import { csvBlob, saveCsv } from "../lists/csv";
import { auditCount } from "../audit-log/format";
import { t } from "./messages";
import { SecurityActionErrorBanner, securityActionError, type SecurityActionError } from "./shared";
import type { IssuedUserPassword, SecurityUser, UserImportApi } from "./types";

/** 1 回の API で発行できる人数（backend の `PasswordIssueRequest` の上限）。 */
const ISSUE_CHUNK_SIZE = 50;

/** まとめて発行できるか。自分のパスワードに変えた人・無効な人・初期管理者には発行しない。 */
export function canIssuePassword(user: SecurityUser) {
  return user.status === "ACTIVE" && user.force_password_change && !user.is_bootstrap_admin;
}

/** 一時パスワードの一括発行（#7233）。発行した値はこの hook だけが持ち、1 回のダウンロードで消す。 */
export function usePasswordIssue({
  api,
  users,
  onIssued,
}: {
  api: UserImportApi;
  users: readonly SecurityUser[];
  onIssued: () => void;
}) {
  const confirm = useConfirm();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [issued, setIssued] = useState<ReadonlyMap<string, IssuedUserPassword>>(new Map());
  const [skipped, setSkipped] = useState(0);
  const [error, setError] = useState<SecurityActionError | null>(null);
  const holding = issued.size > 0;
  // DB の不通などで画面が外れたら、受け取れない人へ発行を続けない。
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const targets = users
    .filter((user) => selected.has(user.user_uuid) && canIssuePassword(user))
    .map((user) => user.user_uuid);

  /** ダウンロードしていない一時パスワードがあれば確かめ、移動するなら捨てる。 */
  const confirmDiscard = async () => {
    if (!holding) return true;
    const accepted = await confirm({
      title: t("security.passwordIssue.leaveTitle"),
      description: t("security.passwordIssue.leaveHint"),
      confirmLabel: t("security.passwordIssue.leaveConfirm"),
      tone: "danger",
      dismissOnOverlay: false,
    });
    if (accepted) setIssued(new Map());
    return accepted;
  };
  useUnsavedChangesGuard(holding && !progress, confirmDiscard);

  const issue = async () => {
    if (progress || targets.length === 0) return;
    const accepted = await confirm({
      title: t("security.passwordIssue.title"),
      description: t("security.passwordIssue.confirm", { count: auditCount(targets.length) }),
      tone: "warning",
    });
    if (!accepted) return;
    setError(null);
    setSkipped(0);
    let done = 0;
    let missing = 0;
    try {
      while (mounted.current && done < targets.length) {
        setProgress({ done, total: targets.length });
        const chunk = targets.slice(done, done + ISSUE_CHUNK_SIZE);
        // 応答だけを失うと、前の一時パスワードはもう使えない。古い値を一覧に残さない。
        setIssued((current) => new Map([...current].filter(([userUuid]) => !chunk.includes(userUuid))));
        const { issued: rows } = await api.issuePasswords(chunk);
        done += chunk.length;
        missing += chunk.length - rows.length;
        // 途中で失敗しても、発行した分はダウンロードできる。
        setIssued((current) => new Map([...current, ...rows.map((row) => [row.user_uuid, row] as const)]));
        setSelected((current) => new Set([...current].filter((userUuid) => !chunk.includes(userUuid))));
      }
    } catch (cause) {
      setError(
        securityActionError(
          cause,
          t("security.passwordIssue.issueError", { count: auditCount(targets.length - done) }),
          t("security.userImport.retryHint"),
        ),
      );
    } finally {
      setProgress(null);
      setSkipped(missing);
      if (mounted.current) onIssued();
    }
  };

  const download = () => {
    const header = [
      t("security.users.loginUserId"),
      t("security.users.displayName"),
      t("security.users.department"),
      t("security.users.groupName"),
      t("security.passwordIssue.password"),
    ];
    const rows = [...issued.values()].map((row) => [
      row.login_user_id,
      row.display_name,
      row.department,
      row.group_name,
      row.temporary_password,
    ]);
    saveCsv(csvBlob([header, ...rows]), "temporary-passwords.csv");
    setIssued(new Map());
  };

  return { selected, setSelected, targets, progress, issuedCount: issued.size, skipped, error, confirmDiscard, issue, download };
}

/** 一覧の直上の一括操作の行と、その結果（形は RAG の文書一覧と同じ。buttons.md §5.1）。 */
export function PasswordIssueBar({
  issue,
  pageIds,
  matchingIds,
  canIssue,
  disabled,
}: {
  issue: ReturnType<typeof usePasswordIssue>;
  /** 表示中のページの、発行できるユーザー。 */
  pageIds: readonly string[];
  /** 検索と絞り込みに一致する、発行できるユーザー（全ページ）。 */
  matchingIds: readonly string[];
  /** 発行できる人が一覧に居るか。 */
  canIssue: boolean;
  disabled: boolean;
}) {
  const { selected, setSelected, targets, progress } = issue;
  // 発行・ダウンロードのボタンは押した後に消えるので、フォーカスを次の操作へ移す（buttons.md §8）。
  // 処理中に利用者がほかへ移っていたら動かさない（同 §4.1）。
  const barRef = useRef<HTMLDivElement>(null);
  const downloadRef = useRef<HTMLButtonElement>(null);
  const issuing = progress !== null;
  const wasIssuing = useRef(false);
  useEffect(() => {
    if (wasIssuing.current && !issuing && document.activeElement === document.body)
      (downloadRef.current ?? barRef.current)?.focus();
    wasIssuing.current = issuing;
  }, [issuing]);
  const canSelectAllMatching =
    matchingIds.length > pageIds.length &&
    pageIds.every((id) => selected.has(id)) &&
    !matchingIds.every((id) => selected.has(id));
  return (
    <>
      {targets.length > 0 || progress ? (
        <div
          ref={barRef}
          tabIndex={-1}
          className="flex flex-wrap items-center justify-between gap-action"
          data-testid="password-issue-bar"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-action">
            <span className="text-sm font-medium text-fg" role="status">
              {t("security.passwordIssue.selected", { count: auditCount(targets.length) })}
            </span>
            {canSelectAllMatching && !progress ? (
              <Button
                variant="secondary"
                size="sm"
                icon={CheckSquare}
                disabled={disabled}
                data-testid="password-issue-select-matching"
                onClick={() => setSelected(new Set(matchingIds))}
              >
                {t("security.passwordIssue.selectMatching", { count: auditCount(matchingIds.length) })}
              </Button>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-action">
            <Button
              size="sm"
              icon={KeyRound}
              loading={progress !== null}
              disabled={disabled && !progress}
              data-testid="password-issue-submit"
              onClick={() => void issue.issue()}
            >
              {t("security.passwordIssue.issue", { count: auditCount(targets.length) })}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={X}
              disabled={disabled || progress !== null}
              onClick={() => setSelected(new Set())}
            >
              {t("security.passwordIssue.clearSelection")}
            </Button>
          </div>
        </div>
      ) : (
        // 行を選んでも表の位置が動かないよう、操作のボタンの 1 行と同じ高さにする。
        <div
          ref={barRef}
          tabIndex={-1}
          className="flex min-h-[var(--button-height-sm)] min-w-0 items-center"
          data-testid="password-issue-bar"
        >
          <span className="text-xs text-fg-muted">
            {canIssue ? <MessageText text={t("security.passwordIssue.selectionHint")} /> : null}
          </span>
        </div>
      )}
      {progress ? (
        <ProcessingIndicator
          active
          label={t("security.passwordIssue.issuing", {
            done: auditCount(progress.done),
            total: auditCount(progress.total),
          })}
          operationKey="password-issue"
          activityIcon="none"
          testId="password-issue-progress"
        />
      ) : null}
      <SecurityActionErrorBanner error={issue.error} testId="password-issue-error" />
      {issue.skipped > 0 ? (
        <Banner severity="warning">
          {t("security.passwordIssue.skipped", { count: auditCount(issue.skipped) })}
        </Banner>
      ) : null}
      {issue.issuedCount > 0 && !progress ? (
        <Card data-testid="password-issue-result">
          {/* 結果のダウンロードは、3 製品の評価の結果と同じく見出しの右（buttons.md §5.2）。 */}
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-block">
            <div className="grid min-w-0 gap-text" role="status">
              <CardTitle>{t("security.passwordIssue.ready", { count: auditCount(issue.issuedCount) })}</CardTitle>
              <CardDescription>{t("security.passwordIssue.readyHint")}</CardDescription>
            </div>
            <Button
              size="sm"
              variant="secondary"
              icon={Download}
              ref={downloadRef}
              data-testid="password-issue-download"
              onClick={() => {
                issue.download();
                barRef.current?.focus();
              }}
            >
              {t("security.passwordIssue.download")}
            </Button>
          </CardHeader>
        </Card>
      ) : null}
    </>
  );
}
