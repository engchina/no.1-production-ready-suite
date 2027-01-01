import {
  MessageText,
  CombinedBanner,
  Disclosure,
  FormActionBar,
  FormStatus,
  SearchableSelectField,
  type SearchableSelectOption,
} from "@production-ready/ui";
import { History, Save, Undo2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { documentVersionOptions, savedVersionOption } from "./DocumentVersionEditor.logic";
import { DataLoadFailure } from "@production-ready/system-settings/rag-screens/DataLoadStates";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { ApiError, type DocumentDetail } from "@/lib/api";
import { formatDateTime } from "@production-ready/system-settings/rag-screens/lib/format";
import { t } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";
import { ALL_DOCUMENT_CANDIDATES, useDocument, useDocumentCandidates, useSaveDocumentSupersededBy } from "@/lib/queries";
import { useValuesChanged } from "@/lib/render-sync";
import { APP_ROUTES } from "@/lib/routes";

const DOCUMENT_VERSION_PICKER_ID = "document-version-picker";

/**
 * 文書の版（#1248）。この文書を置き換えた新しい版の文書を選んで保存すると、この文書は旧版になり、
 * 既定では回答の検索の対象から外れる。置き換えの記録は文書の属性で、所属ナレッジベースは変えない。
 */
export function DocumentVersionEditor({ document: doc }: { document: DocumentDetail }) {
  const confirm = useConfirm();
  const save = useSaveDocumentSupersededBy();
  const savedId = doc.superseded_by_document_id ?? "";
  const [selectedId, setSelectedId] = useState(savedId);
  const [selectedCandidate, setSelectedCandidate] = useState<SearchableSelectOption | null>(null);
  // 文書詳細は処理中に定期的に再取得される。保存値が実際に変わったときだけ選択を入れ替える。
  if (useValuesChanged([savedId])) setSelectedId(savedId);
  const [lastAction, setLastAction] = useState<"set" | "clear" | null>(null);

  // 候補は欄に触れたときに初めて読む（文書詳細を開くたびに文書の一覧を読まない）。
  const [pickerActive, setPickerActive] = useState(false);
  const [query, setQuery] = useState("");
  const documents = useDocumentCandidates(ALL_DOCUMENT_CANDIDATES, query || undefined, { enabled: pickerActive });
  const candidates = [
    ...new Map(
      (documents.data?.pages ?? [])
        .flatMap((page) => page.items)
        .map((item) => [item.id, item]),
    ).values(),
  ];
  // 候補を 1 件も読み取れないまま失敗したら、候補なしと見せずに失敗と再試行を出す（#4222）。
  const candidatesFailed = documents.isError && documents.data === undefined;
  const options = documentVersionOptions(candidates, doc.id, {
    superseded: t("documents.version.superseded"),
  });
  const saved = savedVersionOption(savedId, doc.superseded_by_file_name, (id) =>
    t("documents.version.unknownDocument", { id }),
  );
  const selected =
    options.find((option) => option.value === selectedId) ??
    (selectedCandidate?.value === selectedId ? selectedCandidate : null) ??
    (saved && saved.value === selectedId ? saved : null);

  const isDirty = selectedId !== savedId;
  useLeaveGuard(isDirty);
  const superseded = Boolean(doc.superseded_by_document_id);

  const submit = (supersededById: string | null) => {
    setLastAction(supersededById ? "set" : "clear");
    save.mutate({ id: doc.id, payload: { superseded_by_document_id: supersededById } });
  };

  const clear = async () => {
    if (await confirm({
      title: t("documents.version.clearTitle"),
      description: t("documents.version.clearDescription"),
      confirmLabel: t("documents.version.clear"),
      tone: "warning",
    })) submit(null);
  };

  return (
    <Disclosure
      surface="sunken"
      icon={History}
      summary={t("documents.version.title")}
      description={superseded
        ? t("documents.version.replaced", { name: doc.superseded_by_file_name || t("documents.version.hidden") })
        : t("documents.version.current")}
      data-testid="document-version"
    >
      <p className="text-sm text-fg-muted"><MessageText text={t("documents.version.description")} /></p>
      {superseded ? (
        <p className="break-words text-sm text-fg" data-testid="document-version-superseded-by">
          {t("documents.version.replacedBy")}{" "}
          {doc.superseded_by_file_name ? (
            <Link
              to={`${APP_ROUTES.documents}/${encodeURIComponent(savedId)}`}
              className="font-medium text-accent-fg hover:underline"
            >
              {doc.superseded_by_file_name}
            </Link>
          ) : (
            <span className="font-medium">
              {t("documents.version.unknownDocument", { id: savedId })}
            </span>
          )}
          {doc.superseded_at ? (
            <span className="tnum text-fg-muted">
              {" "}
              {t("documents.version.replacedAt", { date: formatDateTime(doc.superseded_at) })}
            </span>
          ) : null}
        </p>
      ) : null}

      <div className="space-y-action"
        id={DOCUMENT_VERSION_PICKER_ID}
        onFocusCapture={() => setPickerActive(true)}
        onPointerDownCapture={() => setPickerActive(true)}
      >
        <SearchableSelectField
          id="document-version-superseded-by"
          label={t("documents.version.pickerLabel")}
          placeholder={t("documents.version.pickerPlaceholder")}
          value={selectedId}
          options={options}
          selectedOption={selected}
          onValueChange={(value) => {
            setSelectedId(value);
            setSelectedCandidate(options.find((option) => option.value === value) ?? null);
            setLastAction(null);
            save.reset();
          }}
          onQueryChange={setQuery}
          remote={{
            total: documents.data?.pages.at(-1)?.total ?? options.length,
            hasMore: documents.hasNextPage,
            loadingMore: documents.isFetchingNextPage,
            searching: documents.isFetching && !documents.isFetchingNextPage,
            onLoadMore: () => void documents.fetchNextPage(),
          }}
          // 失敗の間は開いたパネルでも「候補がありません」と言わない。
          labels={
            candidatesFailed
              ? {
                  empty: t("documents.version.candidatesLoadError"),
                  noMatch: () => t("documents.version.candidatesLoadError"),
                }
              : undefined
          }
          disabled={save.isPending}
          width="lg"
        />
        {candidatesFailed ? (
          <div className="min-w-0">
            <DataLoadFailure
              error={documents.error}
              fallback={t("documents.version.candidatesLoadError")}
              onRetry={() => void documents.refetch()}
              layout="field"
              testId="document-version-candidates-load-failed"
            />
          </div>
        ) : null}
      </div>

      {isDirty && selectedId ? (
        <ReplacementImpact document={doc} replacementId={selectedId} />
      ) : null}

      {/* 確定の行は共有の FormActionBar（保存 → 置き換えを解除。間隔・375px の縦積みは部品に任せる。#5522）。 */}
      <FormActionBar
        ariaLabel={t("documents.version.actions")}
        primaryActions={[
          {
            id: "save",
            label: t("documents.version.save"),
            icon: Save,
            onClick: () => submit(selectedId || null),
            loading: save.isPending && lastAction === "set",
            disabled: !isDirty || !selectedId || save.isPending,
          },
        ]}
        secondaryActions={
          superseded
            ? [
                {
                  id: "clear",
                  label: t("documents.version.clear"),
                  icon: Undo2,
                  onClick: () => void clear(),
                  loading: save.isPending && lastAction === "clear",
                  disabled: save.isPending,
                },
              ]
            : []
        }
        status={
          save.isError ? (
            <FormStatus
              tone="danger"
              message={
                save.error instanceof ApiError
                  ? save.error.message
                  : t("documents.version.saveError")
              }
            />
          ) : save.isSuccess && !isDirty && lastAction ? (
            <FormStatus
              tone="success"
              message={
                lastAction === "set" ? t("documents.version.saved") : t("documents.version.cleared")
              }
            />
          ) : null
        }
      />
    </Disclosure>
  );
}

// 所属先は文書詳細 API が閲覧権限で絞ったものだけを使う。照合できなくても保存は妨げない。
function ReplacementImpact({ document, replacementId }: { document: DocumentDetail; replacementId: string }) {
  const detail = useDocument(replacementId);
  const replacement = detail.isError ? undefined : detail.data;
  const memberIds = new Set(replacement?.knowledge_bases.map((kb) => kb.id));
  const affected = document.knowledge_bases;
  return (
    <div className="space-y-action text-sm text-fg" data-testid="document-replacement-impact">
      <h4 className="font-semibold">{t("documents.version.affected")}</h4>
      {affected.length ? (
        <ul className="space-y-text">
          {affected.map((kb) => (
            <li key={kb.id} className="flex flex-wrap items-baseline gap-x-block gap-y-text">
              <span className="min-w-0 break-words font-medium">{kb.name}</span>
              <span className="text-fg-muted">
                <MessageText text={!replacement
                  ? t(detail.isError ? "documents.version.unknown" : "documents.version.checking")
                  : t(memberIds.has(kb.id) ? "documents.version.member" : "documents.version.missing")} />
              </span>
            </li>
          ))}
        </ul>
      ) : <p>{t("documents.version.noVisible")}</p>}
      {detail.isError ? (
        <DataLoadFailure
          error={detail.error}
          fallback={t("documents.version.checkFailed")}
          onRetry={() => void detail.refetch()}
          layout="field"
          testId="document-replacement-load-failed"
        />
      ) : null}
      <CombinedBanner
        items={[
          replacement && affected.some((kb) => !memberIds.has(kb.id)) &&
            { id: "membership", severity: "warning", children: t("documents.version.membershipWarning") },
          replacement && replacement.status !== "INDEXED" &&
            { id: "not-indexed", severity: "warning", children: t("documents.version.notIndexed") },
          replacement && Boolean(replacement.is_superseded || replacement.superseded_by_document_id) &&
            { id: "old", severity: "warning", children: t("documents.version.alreadyOld") },
        ]}
      />
    </div>
  );
}
