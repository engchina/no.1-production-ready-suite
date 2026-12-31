import { PageBody, PageHeader, Skeleton } from "@production-ready/ui";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";

import { EditorTargetState } from "@production-ready/system-settings/rag-screens/layout/EntityLayout";
import { useAuth } from "@/components/security/AuthProvider";
import { StatusBadge } from "@production-ready/system-settings/rag-screens/StatusBadge";
import { formatBytes, formatDateTime } from "@production-ready/system-settings/rag-screens/lib/format";
import { t } from "@/lib/i18n";
import { recipeQueueWait } from "@production-ready/system-settings/rag-screens/lib/ingestion-queue";
import { confirmPendingLeave } from "@/lib/leave-guard";
import { useDocument, useDocumentRecipes } from "@/lib/queries";
import { canUseDocumentWorkspace } from "@/lib/route-permissions";
import { APP_ROUTES } from "@/lib/routes";
import { DocumentReadOnlyView } from "@production-ready/system-settings/rag-screens/documents/DocumentReadOnlyView";
import { DocumentWorkspace } from "./DocumentWorkspace";
import { documentDisplayStatus } from "./DocumentWorkspace.logic";
import { selectDocumentRecipe } from "@production-ready/system-settings/rag-screens/documents/select-document-recipe";

/**
 * 文書詳細（`/documents/:id`）。見出しはナレッジベース・検索・回答プロファイルの詳細と同じ構成にする（#581）:
 * `PageHeader`（パンくず「文書インデックス › ファイル名」・状態のバッジ・基本情報の meta・「一覧へ戻る」）→ `PageBody` の本文
 * （`DocumentWorkspace`。処理レシピ・処理の開始 / 承認 / 再試行・プレビューなどは本文のまま）。
 *
 * - 読み込み中・見つからない・取得の失敗は、KB・検索・回答プロファイルと共有の `EditorTargetState` で、同じ見出しを
 *   先に出して本文だけを切り替える。取得済みの文書があれば、ポーリング中の一時的な失敗で本文を置き換えない
 *   （本文の `DocumentWorkspace` と同じ。#281）。
 * - 状態は本文と同じく、URL の `?recipe=` で選んだレシピの状態（無ければ文書の状態）。工程の job が
 *   順番待ちなら「〈工程〉の順番待ち」（#2026）。
 * - 「一覧へ戻る」は `navigate()` で移るため、抽出確認の未保存の編集があれば先に同じ確認を通す
 *   （パンくずのリンクは共有の離脱ガードが確認する）。
 * - 「文書の閲覧」だけの利用者には、本文を読み取りだけの `DocumentReadOnlyView` にする（#7272）。
 */
export function DocumentDetailPage({ documentId }: { documentId: string }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const query = useDocument(documentId);
  const recipesQuery = useDocumentRecipes(documentId);
  const canEdit = canUseDocumentWorkspace(useAuth().hasPermission);
  const listLabel = t("nav.fileList");
  const backToList = async () => {
    if (await confirmPendingLeave()) navigate(APP_ROUTES.fileList);
  };

  // 処理レシピの最初の取得が終わるまで本文を出さない。先に出すと、レシピの欄が伸びて下のタブが動き、押したタブが
  // 選ばれないことがある（#7089）。失敗の後の再試行（isPending に戻る）では、本文の未保存の入力を残すため isFetched で見る。
  if (!query.data || !recipesQuery.isFetched) {
    return (
      <EditorTargetState
        id={documentId}
        listLabel={listLabel}
        error={!query.data && query.isError ? query.error : null}
        loadingLabel={t("documents.detail.loading")}
        loadingTestId="document-detail-loading"
        errorFallback={t("workspace.notFound")}
        skeleton={<Skeleton className="h-80 w-full rounded-lg" />}
        onBack={() => void backToList()}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const doc = query.data;
  // 個人用の資料（#7274）は、読み取りだけの詳細へ移す（処理レシピの操作は使えない）。
  if (doc.personal) return <Navigate to={`${APP_ROUTES.personalDocuments}/${encodeURIComponent(documentId)}`} replace />;
  const selectedRecipe = selectDocumentRecipe(recipesQuery.data, searchParams.get("recipe"));
  const status = documentDisplayStatus(selectedRecipe, doc.status);
  // 次の工程の job が worker の空きを待っている間は「確認待ち」でなく「〈工程〉の順番待ち」（#2026）。
  const queuedPhase = recipeQueueWait(selectedRecipe)?.phase ?? null;

  return (
    <div>
      <PageHeader
        title={doc.file_name}
        status={<StatusBadge status={status} queuedPhase={queuedPhase} />}
        // 基本情報はナレッジベースなどの詳細と同じく見出しの下の meta の行に出す（#5462）。索引の前は索引日時を出さない。
        meta={
          <span className="tnum flex flex-wrap gap-x-block gap-y-text" data-testid="document-meta">
            <span>{formatBytes(doc.file_size_bytes)}</span>
            <span>{t("documents.detail.meta.uploaded", { date: formatDateTime(doc.uploaded_at) })}</span>
            {doc.indexed_at ? (
              <span>{t("documents.detail.meta.indexed", { date: formatDateTime(doc.indexed_at) })}</span>
            ) : null}
          </span>
        }
        // 一覧へ戻るは左上（#618）。
        back={{
          label: t("common.backToList"),
          ariaLabel: t("editor.backToListOf", { list: listLabel }),
          onClick: () => void backToList(),
          testId: "editor-back",
        }}
      />
      <PageBody>
        {canEdit ? (
          <DocumentWorkspace documentId={documentId} showTitle={false} />
        ) : (
          <DocumentReadOnlyView
            document={doc}
            recipe={selectedRecipe}
            recipesQuery={recipesQuery}
            focusPage={Number(searchParams.get("page")) || null}
          />
        )}
      </PageBody>
    </div>
  );
}
