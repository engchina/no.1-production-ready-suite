import { toast } from "@production-ready/ui";
import { confirmUnsavedChanges } from "@production-ready/system-settings";
import {
  mergeBatchUploadResults,
  totalUploadBytes,
  type UploadProgress,
} from "@production-ready/system-settings/rag-screens/lib/upload-requests";
import { EMPTY_CLASSIFICATION } from "@production-ready/system-settings/rag-screens/documents/DocumentClassificationFields";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import type { BatchUploadResult, DocumentClassification, UploadResult } from "@/lib/api";
import { t } from "@/lib/i18n";
import { isUploadCancelled, useBatchUploadDocuments, useUploadDocument } from "@/lib/queries";
import { APP_ROUTES } from "@/lib/routes";

/**
 * 文書アップロードの 1 回分の入力と送信（#7975）。送信は画面を離れても続くので、状態を画面ではなくアプリの側に
 * 置く。送信中に戻れば続きの進み具合が、終わっていれば結果が出る。ほかの画面にいる間に終わったら通知する。
 */
function useUploadRunState() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const onUploadPage = pathname === APP_ROUTES.upload;
  // 送る前に選んだファイル（#701）。送り終えるまで残し、失敗したファイルは選び直せる。
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [knowledgeBaseIds, setKnowledgeBaseIds] = useState<string[]>([]);
  // この回のすべてのファイルに設定する分類と有効期間（保存ボタンは無く、開始の時に一緒に送る。#5464）。
  const [classification, setClassification] = useState<DocumentClassification>(EMPTY_CLASSIFICATION);
  const [sentFiles, setSentFiles] = useState<File[]>([]);
  // 送るファイル（送る順。上限を超えて送らないファイルは除く）。ファイルごとの進み具合に使う（#306）。
  const [sendingFiles, setSendingFiles] = useState<File[]>([]);
  // 送信済み / 合計のバイト数（#306）。送信を始めるたびに 0 から数え直す。
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [result, setResult] = useState<BatchUploadResult | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const upload = useUploadDocument();
  const batchUpload = useBatchUploadDocuments();
  const isBusy = upload.isPending || batchUpload.isPending;
  const latest = useRef({ isBusy, onUploadPage });
  useLayoutEffect(() => {
    latest.current = { isBusy, onUploadPage };
  });

  const clearOutcome = () => {
    setResult(null);
    upload.reset();
    batchUpload.reset();
  };
  const reset = () => {
    setSelectedFiles([]);
    clearOutcome();
  };

  useEffect(() => {
    if (!onUploadPage) return;
    return () => {
      // 送信していないときに離れたら、これまでと同じく空の画面に戻す。
      if (latest.current.isBusy) return;
      reset();
      setKnowledgeBaseIds([]);
      setClassification(EMPTY_CLASSIFICATION);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 画面を離れたときだけ動かす（reset は state の setter だけを呼ぶ）。
  }, [onUploadPage]);

  // タブを閉じる・再読み込み・ほかの製品への移動は送信を止めるので、ブラウザーの確認を出す。
  useEffect(() => {
    if (!isBusy) return;
    const confirmUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Safari 等の旧仕様向け。文言はブラウザ側が決めるため i18n 対象外。
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", confirmUnload);
    return () => window.removeEventListener("beforeunload", confirmUnload);
  }, [isBusy]);

  /** ほかの画面にいる間に終わったら、件数を通知し、結果の画面を開けるようにする。 */
  const notifyIfAway = (items: UploadResult[], failedCount: number) => {
    if (latest.current.onUploadPage) return;
    const duplicates = items.filter((item) => item.duplicate_of_document_id).length;
    const options = {
      description: t("upload.away.counts", { saved: items.length, duplicates, failed: failedCount }),
      action: {
        label: t("upload.away.open"),
        onClick: () => void confirmUnsavedChanges().then((confirmed) => confirmed && navigate(APP_ROUTES.upload)),
      },
    };
    if (failedCount > 0) toast.error(t("upload.away.failed", { count: failedCount }), options);
    else if (duplicates > 0) toast.warning(t("upload.away.done", { count: items.length }), options);
    else toast.success(t("upload.away.done", { count: items.length }), options);
  };

  const finish = (next: BatchUploadResult) => {
    setResult(next);
    // 1 件も保存できなかったときは、1 ファイルの失敗と同じく選択を残し、そのまま送り直せるようにする
    // （結果の画面へ移らないので、選択を消すと選び直す手段が無くなる。#931）。
    if (next.items.length > 0) setSelectedFiles([]);
    notifyIfAway(next.items, next.failed_count);
  };

  const start = (files: File[], maxUploadBytes: number) => {
    setSentFiles(files);
    clearOutcome();
    // 上限を超えて送らないファイルは数えない（hook の最初の通知と同じ合計）。一括アップロードは
    // 選んだ順を保ったまとまりに分けて順に送るため、この順がそのまま送る順になる。
    const sendable = files.filter((file) => file.size <= maxUploadBytes);
    setSendingFiles(sendable);
    setProgress({ sentBytes: 0, totalBytes: totalUploadBytes(sendable) });
    setCancelling(false);
    controller.current = new AbortController();
    const common = { knowledgeBaseIds, classification, onProgress: setProgress, signal: controller.current.signal };
    const onError = (error: unknown) => {
      if (!isUploadCancelled(error)) notifyIfAway([], files.length);
    };
    // 上限を超える 1 ファイルは、一括アップロードの経路で送らずに失敗として示す。
    if (files.length === 1 && sendable.length === 1) {
      upload.mutate(
        { file: files[0], ...common },
        {
          onSuccess: (item) =>
            finish(mergeBatchUploadResults([{ items: [item], failed_items: [], total_count: 1, uploaded_count: 1, failed_count: 0 }])),
          onError,
        },
      );
      return;
    }
    batchUpload.mutate({ files, maxUploadBytes, ...common }, { onSuccess: finish, onError });
  };

  /** 送信を中止する（#7985）。送り終えたまとまりがあれば、その保存の結果を待ってから終わる。 */
  const cancel = () => {
    setCancelling(true);
    controller.current?.abort();
  };

  return {
    selectedFiles,
    setSelectedFiles,
    knowledgeBaseIds,
    setKnowledgeBaseIds,
    classification,
    setClassification,
    sentFiles,
    sendingFiles,
    progress,
    result,
    error: upload.error ?? batchUpload.error,
    isBusy,
    cancelling,
    start,
    cancel,
    reset,
  };
}

const UploadRunContext = createContext<ReturnType<typeof useUploadRunState> | null>(null);

export function UploadRunProvider({ children }: { children: ReactNode }) {
  return <UploadRunContext.Provider value={useUploadRunState()}>{children}</UploadRunContext.Provider>;
}

export function useUploadRun() {
  const run = useContext(UploadRunContext);
  if (!run) throw new Error("UploadRunProvider is missing");
  return run;
}
