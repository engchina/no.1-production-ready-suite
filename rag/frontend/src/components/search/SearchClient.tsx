"use client";


import { useQueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { searchProcessSteps } from "@/lib/answer-process";
import {
  MessageText,
  InfoChip,
  AnswerFooter,
  Disclosure,
  PageBody,
  PageHeader,
  Banner,
  ChatModelSelect,
  CombinedBanner,
  type ChatModelSelection,
  type CombinedBannerItem,
  Button,
  FieldActionRow,
  FormGrid,
  TextareaField,
  Card,
  CardContent,
  ChatAnswerBody,
  ExcludedSources,
  fileScopeLabel,
  TextField,
  TimedLoadingState,
  Skeleton,
  StatusBadge,
  RunStopButton,
} from "@production-ready/ui";
import {
  FileSearch,
  Plus,
  SendHorizontal,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { CategoryFilterFields } from "@/components/search/CategoryFilter";
import { categoryFilterText } from "@/components/search/category-filter";
import { ExpandedSwitch, SearchOptionSwitch } from "@/components/search/ExpandedSwitch";
import { PersonalDocumentsSwitch } from "@/components/personal-documents/PersonalDocumentsSwitch";
import { SearchAnswerProfileSelect, SearchAnswerProfileSelectSkeleton } from "@/components/search-answer-profiles/SearchAnswerProfileSelect";
import { AnswerCitations, CitationList } from "./CitationList";
import {
  buildFeedbackContentSnapshot,
  FeedbackControls,
} from "@/components/feedback/FeedbackControls";
import { FileScopeContext, type FileScopeActions } from "@/components/feedback/file-scope";
import { ApiErrorState, EmptyState, ErrorState } from "@/components/StateViews";
import { useRequiredSearchInputs } from "@/components/search/useRequiredSearchInputs";
import {
  api,
  type RetrievedChunk,
  type SearchDiagnostics,
} from "@/lib/api";
import { streamSearch } from "@/lib/search-stream";
import { useRagTraceProgress } from "@/lib/trace-progress";
import { isSubmitEnter } from "@/lib/keyboard";
import { t } from "@/lib/i18n";
import { APP_ROUTES } from "@/lib/routes";
import {
  useAllSearchAnswerProfiles,
  useSearchAnswerModels,
  useSearchExtractionFields,
  queryKeys,
} from "@/lib/queries";
import { isNullableString, useWorkspaceState } from "@/lib/workspace-state";
import { AnswerNotices } from "./AnswerDetailsPanel";
import { AnswerProcess } from "./AnswerProcess";
import { answerAttachedImages, answerModelHeading, answerOtherResponseModels, parseAnswerDiagnostics, unreadSectionLinks } from "@/lib/answer-diagnostics";
import { canOpenDocumentDetail } from "@/lib/route-permissions";
import { useAuth } from "@/components/security/AuthProvider";
import { AnswerText } from "./AnswerText";
import { ExtractionFieldFilters } from "./ExtractionFieldFilters";
import {
  EXTRACTION_FIELD_FILTER_KEY,
  type ExtractionFieldFilterRow,
  extractionFieldConditionLabel,
  extractionFieldConditions,
  extractionFieldFilterValue,
  isActiveExtractionFieldFilterRow,
  isExtractionFieldFilterRows,
  parseExtractionFieldFilterValue,
} from "./extraction-field-filters";
import {
  CLASSIFICATION_FILTER_KEYS,
  type ClassificationFilterValues,
  EMPTY_CLASSIFICATION_FILTERS,
  hasSearchPrefillParams,
  SEARCH_PREFILL_KEYS,
  searchPrefillFromParams,
} from "./search-prefill";

type Phase = "idle" | "streaming" | "done" | "cancelled" | "error";

interface Meta {
  trace_id: string;
  elapsed_ms: number;
  guardrail_warnings: string[];
  diagnostics: Partial<SearchDiagnostics> | null;
  /** 回答の注意書き（#2405。無いときは null）。 */
  notice?: string | null;
}

interface SearchRun {
  /** この実行で回答を生成したか（実行後にスイッチを変えても表示は実行時のまま）。 */
  generateAnswer: boolean;
  startedAtMs: number;
  startedAtIso: string;
  endedAtMs: number | null;
  traceId: string | null;
  /** 実行の id（配信の `run`。処理の経過を実行の trace の API で読む。#3226）。届くまでは null。 */
  runId: string | null;
}

/**
 * 検索 1 回の条件。「検索」は入力欄・選択から作り、表示中の結果への操作（再試行）はこの条件で送り直す
 * （入力欄を書き換えていても前の質問を送る。#914）。
 */
interface SearchRequestSnapshot {
  query: string;
  searchAnswerProfileId: string;
  generateAnswer: boolean;
  /** 選んだ回答のモデル（空は「既定」）。 */
  modelId: string;
  /** 「拡張あり」で検索するか（#7456）。 */
  expanded: boolean;
  /** 自分の個人用の資料も検索するか（#7274）。 */
  includePersonal: boolean;
  filters: Record<string, string>;
  /** 資料を選んで検索し直したときの検索の範囲（#6053）。入力欄からの検索は持たない。 */
  scope?: SearchFileScope;
}

/** 資料を選んで検索し直す範囲。`include` は絞る資料、`required` は必ず根拠に渡す資料、`exclude` は外す資料。 */
interface SearchFileScope {
  method: "only" | "mix";
  include: string[];
  required: string[];
  exclude: string[];
  /** この検索し直しで新しく外した数（結果に出す印）。 */
  excludedCount: number;
  selectedCount: number;
  /** 資料を選んだ元の回答の trace_id（回答の記録を元の質問へ結び付ける。#6058）。 */
  resendOf?: string;
}

/**
 * RAG 検索画面。基本の RAG（検索 → 融合 → rerank → 親・前後の読取）で検索し、既定は検索結果までを表示する。
 * 「LLM で回答を生成する」をオンにしたときだけ回答まで行う（#649）。「拡張あり」をオンにしたときだけ、
 * 業務ガイドの照合と根拠の拡張も行う（#7456）。登録済みQ&Aの提示は MCP の `rag_chat` だけが行う（#5332）。
 */
export function SearchClient() {
  // 資料を選んで検索し直すときに外している資料（文書 ID → ファイル名。#6053）。この画面は会話を持たないので
  // 画面の状態で持ち、質問を打ち直して「検索」を押したら無くす。
  const [excluded, setExcluded] = useState<Record<string, string>>({});
  // 「回答に未反映の関連章節」の行から章節の原文を開くリンクは、文書の詳細を開ける利用者だけ（#2040・#303）。
  const canOpenSections = canOpenDocumentDetail(useAuth().hasPermission);
  // span の段の名前（段の名前・技術の span の名前）は root の文言で付ける（#3226）。
  // 入力中の質問・検索・回答プロファイル・詳細条件は、ページを行き来しても再読込しても残す（workspace-state.md）。
  // 回答・引用などの結果は保存せず、戻っただけで検索を送り直さない。
  // 実行の詳細の「RAG 検索で開く」（#3309）は URL で質問と条件を渡す。開いたときに一度だけ入力欄と条件へ入れ
  // （保存値より優先し、URL に無い条件は既定に戻す）、URL から外す。検索はしない（利用者が「検索」を押す）。
  const [searchParams, setSearchParams] = useSearchParams();
  const [prefill] = useState(() => searchPrefillFromParams(searchParams));
  const [query, setQuery] = useWorkspaceState("search.query", "", undefined, prefill?.question);
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [answer, setAnswer] = useState("");
  const [citations, setCitations] = useState<RetrievedChunk[]>([]);
  const [meta, setMeta] = useState<Meta | null>(null);
  // 検索の失敗（要約・次の操作・「詳細」の trace_id などを出す。#2023）。
  const queryClient = useQueryClient();
  const [searchError, setSearchError] = useState<unknown>(null);
  const [classification, setClassification] = useWorkspaceState<ClassificationFilterValues>(
    "search.classification",
    EMPTY_CLASSIFICATION_FILTERS,
    isClassificationFilterValues,
    prefill?.classification
  );
  const [classificationOpen, setClassificationOpen] = useState(() =>
    Boolean(prefill && Object.values(prefill.classification).some((value) => value))
  );
  // 抽出項目の値の条件（#549）。行は作業状態に残し、項目の型は選んだ検索・回答プロファイルの KB の定義から引く。
  const [extractionRows, setExtractionRows] = useWorkspaceState<ExtractionFieldFilterRow[]>(
    "search.extractionFields",
    [],
    isExtractionFieldFilterRows,
    prefill?.extractionRows
  );
  const [extractionOpen, setExtractionOpen] = useState(() => Boolean(prefill?.extractionRows.length));
  // URL で条件を入れたときは詳細条件を開き、入った条件を見せる。
  const [advancedOpen, setAdvancedOpen] = useWorkspaceState(
    "search.advancedOpen",
    false,
    undefined,
    prefill
      ? prefill.extractionRows.length > 0 ||
          Object.values(prefill.classification).some((value) => value)
      : undefined
  );
  // 回答の生成は既定でオフ（検索結果までを表示する。#649）。選んだ値は作業状態に残す。
  const [generateAnswer, setGenerateAnswer] = useWorkspaceState(
    "search.generateAnswer",
    false,
    undefined,
    prefill?.generateAnswer
  );
  const [expanded, setExpanded] = useWorkspaceState("search.expanded", false, undefined, prefill?.expanded);
  // 回答するモデル（空は「既定」）。チャットで選べるモデルから選ぶ（#7469）。
  const [modelId, setModelId] = useWorkspaceState("search.modelId", "", undefined, prefill?.modelId);
  const [includePersonal, setIncludePersonal] = useWorkspaceState("search.includePersonalDocuments", true);
  const [appliedFilters, setAppliedFilters] = useState<Record<string, string>>({});
  // 対象の検索・回答プロファイルは 1 つ（#635）。ID を 1 つだけ作業状態に残す。
  const [searchAnswerProfileId, setSearchAnswerProfileId] = useWorkspaceState<string | null>(
    "search.searchAnswerProfileId",
    null,
    isNullableString,
    prefill ? prefill.searchAnswerProfileId : undefined
  );
  // URL の初期値は一度だけ入れ、URL から外す（再読込・戻るで作業状態の値を上書きしない）。
  useEffect(() => {
    if (!hasSearchPrefillParams(searchParams)) return;
    const remaining = new URLSearchParams(searchParams);
    SEARCH_PREFILL_KEYS.forEach((key) => remaining.delete(key));
    setSearchParams(remaining, { replace: true });
  }, [searchParams, setSearchParams]);
  const [run, setRun] = useState<SearchRun | null>(null);
  // 表示中の回答を生成したときの検索・回答プロファイル。回答・引用の評価はこの検索・回答プロファイルへ送る。
  // 検索後に選択を変えても、表示中の回答の評価先は変えない（#285）。
  const [answerSearchAnswerProfileId, setAnswerSearchAnswerProfileId] = useState<string | null>(null);
  // 直前に送った検索の条件。再試行・「自動」の条件を外すはこれで送り直す（#914）。
  // 外した「自動」の条件（#652）もここに持ち、入力欄から新しく検索するたびに空に戻す。
  const [lastRequest, setLastRequest] = useState<SearchRequestSnapshot | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const navigate = useNavigate();
  const searchAnswerProfilesQuery = useAllSearchAnswerProfiles({ status: "ACTIVE" });
  const searchAnswerProfiles = searchAnswerProfilesQuery.data?.items ?? [];
  // 復元した検索・回答プロファイルがアーカイブ・削除されていたら選択を外す（別の対象へ置き換えない）。
  const searchAnswerProfileMissing =
    Boolean(searchAnswerProfileId) &&
    Boolean(searchAnswerProfilesQuery.data) &&
    !searchAnswerProfilesQuery.data?.has_next &&
    !searchAnswerProfiles.some((view) => view.id === searchAnswerProfileId);
  // 一覧で使えると分かった検索・回答プロファイル。分かるまでは項目・質問の候補を取りに行かない（使えない検索・回答
  // プロファイルの 404 を出さない。#3355）。
  const confirmedSearchAnswerProfileId =
    searchAnswerProfilesQuery.data && !searchAnswerProfileMissing ? searchAnswerProfileId : null;
  // 選んだ検索・回答プロファイルが参照 KB を持たないなら検索しない（利用者の全 KB を検索しない。#304）。
  // backend も 409 で理由を返すが、送信する前にこの場で理由を示す。
  const selectedSearchAnswerProfile = searchAnswerProfiles.find((view) => view.id === searchAnswerProfileId);
  const selectedWithoutKnowledgeBases = selectedSearchAnswerProfile?.knowledge_base_count === 0;
  // 画面を離れたら生成中の検索を止める（backend の pipeline と LLM を無駄に動かし続けない。#285）。
  useEffect(() => () => abortRef.current?.abort(), []);
  // 実行履歴の「RAG 検索で開く」で受け取った検索・回答プロファイルが使えない（削除・アーカイブ・権限なし）ときは、
  // 選択を空にして選び直しを案内する（黙って外さない。#3355）。
  const [prefillProfileUnavailable, setPrefillProfileUnavailable] = useState(false);
  if (
    searchAnswerProfileMissing &&
    !prefillProfileUnavailable &&
    Boolean(prefill?.searchAnswerProfileId) &&
    prefill?.searchAnswerProfileId === searchAnswerProfileId
  ) {
    setPrefillProfileUnavailable(true);
  }
  useEffect(() => {
    if (searchAnswerProfileMissing) setSearchAnswerProfileId(null);
  }, [searchAnswerProfileMissing, setSearchAnswerProfileId]);
  const hasClassificationFilters = Object.values(classification).some((value) => value.trim());
  const hasExtractionFieldFilters = extractionRows.some(isActiveExtractionFieldFilterRow);
  const extractionFieldsQuery = useSearchExtractionFields(
    confirmedSearchAnswerProfileId,
    extractionOpen || hasExtractionFieldFilters
  );
  const fieldFilter = extractionFieldConditions(
    extractionRows,
    extractionFieldsQuery.data?.fields
  );
  const hasFilters = hasClassificationFilters || hasExtractionFieldFilters;
  // 開閉は利用者の操作だけで決める。閉じていても条件は効くので、見出しに「設定中」を出す（#461）。
  const classificationVisible = classificationOpen;
  const hasAdvancedSettings = hasFilters;

  const answerModels = useSearchAnswerModels(confirmedSearchAnswerProfileId, generateAnswer);
  // プロファイルを替えた直後は、前のプロファイルの「既定」の名前を出さない。
  const defaultModelName = (!answerModels.isPlaceholderData && answerModels.data?.default_model_name) || undefined;
  const modelSelection: ChatModelSelection = {
    modelId,
    setModelId,
    modelIdOf: (choice) => choice.modelId,
    options: answerModels.data?.models ?? [],
    unavailable: Boolean(
      modelId && answerModels.data && !answerModels.data.models.some((model) => model.model_id === modelId)
    ),
  };

  const required = useRequiredSearchInputs({
    profileId: searchAnswerProfileId,
    profileInputId: SEARCH_ANSWER_PROFILE_SCOPE_INPUT_ID,
    question: query,
    questionInputId: "search-query",
  });

  /** 入力欄・選択から検索の条件を作って送る（「検索」ボタンと Enter）。 */
  const runSubmit = async () => {
    const trimmed = query.trim();
    if (phase === "streaming" || !required.check() || !searchAnswerProfileId) return;
    if (selectedWithoutKnowledgeBases) return;
    // 誤りのある項目の条件を黙って外して検索しない。条件を開いて最初の誤りへフォーカスする。
    const firstFieldError = extractionRows.find((row) => fieldFilter.errors[row.key]);
    if (firstFieldError) {
      setAdvancedOpen(true);
      setExtractionOpen(true);
      requestAnimationFrame(() => document.getElementById(`${firstFieldError.key}-name`)?.focus());
      return;
    }
    // 選んだモデルが使えなくなったら、別のモデルに切り替えず、選び直してもらう（#7469）。
    if (generateAnswer && modelSelection.unavailable) {
      document.getElementById("chat-model")?.focus();
      return;
    }
    // 入力欄からの検索は新しい質問。前の質問で外した資料は持ち越さない。
    setExcluded({});
    await runRequest({
      query: trimmed,
      searchAnswerProfileId,
      generateAnswer,
      modelId: generateAnswer ? modelId : "",
      expanded,
      includePersonal,
      filters: buildSearchFilters({
        classification,
        extractionFields: extractionFieldFilterValue(fieldFilter.conditions),
      }),
    });
  };

  /** 検索の条件で検索の stream を行う。押した時点で実行中にし、「停止」と進行を出す（#915）。 */
  const runRequest = async (request: SearchRequestSnapshot) => {
    if (phase === "streaming") return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const startedAtMs = runStartedAtMs();

    setLastRequest(request);
    setSubmittedQuery(request.query);
    setPhase("streaming");
    setAnswer("");
    setCitations([]);
    setMeta(null);
    setSearchError(null);
    setAnswerSearchAnswerProfileId(request.searchAnswerProfileId);
    setAppliedFilters(request.filters);
    setRun({
      generateAnswer: request.generateAnswer,
      startedAtMs,
      startedAtIso: new Date(startedAtMs).toISOString(),
      endedAtMs: null,
      traceId: null,
      runId: null,
    });

    try {
      await streamSearch(
        {
          query: request.query,
          search_answer_profile_id: request.searchAnswerProfileId,
          generate_answer: request.generateAnswer,
          ...(request.modelId ? { model_id: request.modelId } : {}),
          ...(request.expanded ? { expanded: true } : {}),
          ...(request.includePersonal ? {} : { include_personal_documents: false }),
          ...searchScopeBody(request),
        },
        {
          onRun: ({ trace_id }) =>
            setRun((current) => (current && current.runId === null ? { ...current, runId: trace_id } : current)),
          onMetadata: (m) => {
            setMeta({
              trace_id: m.trace_id,
              elapsed_ms: m.elapsed_ms,
              guardrail_warnings: m.guardrail_warnings,
              diagnostics: m.diagnostics ?? null,
              notice: m.notice ?? null,
            });
            setRun((current) =>
              current
                ? {
                    ...current,
                    traceId: current.traceId ?? m.trace_id,
                  }
                : current
            );
          },
          onDelta: (text) => setAnswer((prev) => prev + text),
          onReplace: (text) => setAnswer(text),
          onCitations: (list) => setCitations(list),
          onDone: () => {
            finishRun();
            setPhase("done");
            abortRef.current = null;
          },
        },
        controller.signal
      );
      setPhase((current) => (current === "streaming" ? "done" : current));
    } catch (error) {
      if (controller.signal.aborted) return;
      setSearchError(error);
      // 選んだモデルが使えなくなった失敗なら、選び直しを求める（チャットと同じ。#7469）。
      void queryClient.invalidateQueries({ queryKey: queryKeys.searchAnswerModels });
      finishRun();
      setPhase("error");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  };

  // pointerdown と click の両方から呼ばれる。送信を await する間も二重送信しないよう ref で守る。
  const submittingRef = useRef(false);
  const guardSubmit = async (run: () => Promise<void>) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    try {
      await run();
    } finally {
      submittingRef.current = false;
    }
  };
  const submit = () => guardSubmit(runSubmit);
  /** 表示中の結果（エラー）を出した検索を、同じ条件で送り直す。入力欄・選択を書き換えていても使わない（#914）。 */
  const resubmit = () =>
    guardSubmit(async () => {
      if (!lastRequest) return;
      // 送ったモデルが使えなくなっていたら、同じ条件のまま、今選んでいるモデルで送り直す（#7469）。
      const modelGone =
        lastRequest.modelId && !modelSelection.options.some((model) => model.model_id === lastRequest.modelId);
      if (modelGone && modelSelection.unavailable) {
        // 回答の生成をオフにした後でも、選択欄を出して選び直せるようにする。
        flushSync(() => setGenerateAnswer(true));
        document.getElementById("chat-model")?.focus();
        return;
      }
      await runRequest(modelGone ? { ...lastRequest, modelId } : lastRequest);
    });

  const cancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    finishRun();
    setPhase("cancelled");
    setSearchError(null);
  };
  const finishRun = () => {
    setRun((current) =>
      current && current.endedAtMs == null ? { ...current, endedAtMs: Date.now() } : current
    );
  };
  const clearFilters = () => {
    setClassification(EMPTY_CLASSIFICATION_FILTERS);
    setClassificationOpen(false);
    setExtractionRows([]);
    setExtractionOpen(false);
    setAdvancedOpen(false);
  };

  const answerOutcome = parseAnswerDiagnostics(meta?.diagnostics?.answer)?.outcome;
  // 回答を作ったモデル（根拠の画像を添付した回答は「（画像も参照）」。#3488）。
  const answerModel =
    phase === "done"
      ? answerModelHeading(
          parseAnswerDiagnostics(meta?.diagnostics?.answer)?.models.llm?.label,
          answerAttachedImages(meta?.diagnostics?.answer),
          answerOtherResponseModels(meta?.diagnostics?.answer)
        )
      : null;
  // 回答を作らない検索では確認の質問を出さないので、業務ガイドに足りない条件を案内する（#7456）。
  const searchGuide = parseAnswerDiagnostics(meta?.diagnostics?.answer)?.guide;
  const guideConditionsItem: CombinedBannerItem | null = searchGuide?.needsConditions
    ? {
        id: "guide-conditions",
        severity: "info",
        title: t("search.guideConditions.title"),
        testId: "search-guide-conditions",
        children: (
          <>
            <p><MessageText text={t("search.guideConditions.body")} /></p>
            <ul className="mt-1 list-disc pl-5">
              {searchGuide.unknown.map((item) => <li key={item.id}>{item.label}</li>)}
            </ul>
          </>
        ),
      }
    : null;
  const awaitingClarification = answerOutcome === "needs_clarification";
  const noResults = phase === "done" && citations.length === 0 && !awaitingClarification && answerOutcome !== "needs_human";
  const answerMode = run?.generateAnswer ?? false;
  // 安全チェックの注意（個人情報のマスクなど）。回答の案内と同じ枠に入れる（#5183）。
  const guardrailItem: CombinedBannerItem | null = meta?.guardrail_warnings.length
    ? {
        id: "guardrail",
        severity: "warning",
        testId: "search-guardrail-warning",
        children: (
          <>
            <span className="font-medium">{t("search.guardrail")}: </span>
            {meta.guardrail_warnings.join(" / ")}
          </>
        ),
      }
    : null;
  const isStreaming = phase === "streaming";
  // 資料を選んで検索し直す操作（#6053）。面を閉じて同じ質問を範囲つきで検索し直し、この画面の結果を置き換える。
  const fileScopeActions: FileScopeActions = {
    excluded,
    resend: (_question, body) => {
      if (!lastRequest || phase === "streaming") throw new Error(t("search.fileScope.unavailable"));
      const next = {
        ...excluded,
        ...Object.fromEntries(body.excluded.map((item) => [item.document_id, item.file_name])),
      };
      const selected = body.selected.map((item) => item.document_id);
      setExcluded(next);
      void runRequest({
        ...lastRequest,
        scope: {
          method: body.method,
          include: body.method === "only" ? selected : [],
          required: body.method === "mix" ? selected : [],
          exclude: Object.keys(next),
          excludedCount: body.excluded.length,
          selectedCount: selected.length,
          resendOf: body.source_trace_id,
        },
      });
    },
    restore: async (documentIds) => {
      const next = Object.fromEntries(Object.entries(excluded).filter(([id]) => !documentIds.includes(id)));
      setExcluded(next);
      return next;
    },
  };
  const excludedItems = Object.entries(excluded).map(([id, name]) => ({ id, name }));
  const feedbackSnapshot = buildFeedbackContentSnapshot(submittedQuery, answer, citations);
  // 処理の経過の行（共通の span の表の snapshot を実行の trace の API で読む。共通の組み立て。#3226）。
  // 実行中は読み直し、終わったら 1 回だけ読む。画面で止めた・失敗した実行は記録の終端が無いことがあるので、実行中の
  // 行を止めた・失敗した状態にする。
  const trace = useRagTraceProgress({
    key: run?.runId ?? null,
    bodyPath: run?.runId ? `/api/search/runs/${encodeURIComponent(run.runId)}/trace` : null,
    active: phase === "streaming",
    fetchSnapshot: (signal) => api.getSearchRunTrace(run?.runId ?? "", signal),
  });
  const processSteps = run ? searchProcessSteps(trace.steps, phase) : [];
  const processTraceId = run ? trace.traceId : undefined;
  // 処理の経過（#2096。AnswerProcess）。実行中も終わった後も回答・検索結果の上の同じ場所に 1 つ出す
  // （作成中の「N ステップ完了」が終わると「処理の経過」になり、完了したら一覧を閉じる。末尾に出し直さない。
  // #2115 / #2118）。「処理の詳細」（処理の経過の中の末尾。#2325）は回答の記録の詳細。
  const running = phase === "streaming";
  const processView = run ? (
    <AnswerProcess
      loadCallBody={trace.loadCallBody}
      // 最初の工程が届くまでは「検索の準備」を今の工程にする（止まって見えない。#1176）。
      steps={
        !running || processSteps.length > 0
          ? processSteps
          : [{ id: "prepare", label: t("answer.progress.preparing"), status: "running", startedAt: run.startedAtIso }]
      }
      progressKey={!running || processSteps.length > 0 ? "steps" : "prepare"}
      active={running}
      terminalStatus={phase === "done" ? "done" : phase === "error" ? "failed" : phase === "cancelled" ? "cancelled" : trace.terminal}
      startedAt={running ? run.startedAtMs : undefined}
      elapsedMs={
        running ? undefined : (meta?.elapsed_ms ?? (run.endedAtMs != null ? run.endedAtMs - run.startedAtMs : null))
      }
      traceId={running ? undefined : processTraceId}
      partial={trace.partial}
      readTruncated={trace.readTruncated}
      droppedSpans={trace.droppedSpans}
      diagnostics={running ? undefined : meta?.diagnostics?.answer}
      testId="search-run-progress"
    />
  ) : null;
  const conditionChips = <ActiveFilterChips filters={appliedFilters} />;

  const answerBody = (
    <AnswerText
      text={answer || (phase === "cancelled" ? t("search.cancelledHint") : "")}
      streaming={isStreaming}
      citations={citations}
      unreadSections={canOpenSections ? unreadSectionLinks(meta?.diagnostics?.answer) : []}
      diagnostics={phase === "done" ? meta?.diagnostics?.answer : null}
      cursor={
        isStreaming ? (
          <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-accent-emphasis align-middle" />
        ) : null
      }
    />
  );

  return (
    <div>
      <PageHeader wide title={t("nav.search")} subtitle={t("search.initial")} />
      <PageBody wide>
        <section className="space-y-6">
          {searchAnswerProfilesQuery.isLoading ? (
            <Card>
              <CardContent className="pt-5">
                <TimedLoadingState
                  label={t("search.searchAnswerProfileLoading")}
                  operationKey="search-search-answer-profiles-load"
                  testId="search-search-answer-profiles-loading"
                >
                  <SearchAnswerProfileSelectSkeleton compact />
                  <Skeleton className="h-[var(--button-height-md)] w-full" />
                </TimedLoadingState>
              </CardContent>
            </Card>
          ) : searchAnswerProfilesQuery.isError ? (
            <ErrorState
              message={t("search.searchAnswerProfileError")}
              onRetry={() => void searchAnswerProfilesQuery.refetch()}
            />
          ) : searchAnswerProfiles.length === 0 ? (
            <Card>
              <CardContent className="pt-5">
                <EmptyState
                  title={t("search.searchAnswerProfileRequired.title")}
                  hint={t("search.searchAnswerProfileRequired.hint")}
                  action={
                    <Button onClick={() => navigate(`${APP_ROUTES.searchAnswerProfiles}?id=new`)} icon={Plus}>
                      {t("search.searchAnswerProfileRequired.cta")}
                    </Button>
                  }
                />
              </CardContent>
            </Card>
          ) : (
            <>
          {/* 検索条件。プロファイル・詳細条件・入力欄の上の設定・質問の入力欄を 1 カードへ収める（#1778・#7469）。 */}
          <Card>
            <CardContent className="space-y-3 pt-4">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                  <div className="min-w-0 flex-1 basis-60">
                    <SearchAnswerProfileSelect
                      id={SEARCH_ANSWER_PROFILE_SCOPE_INPUT_ID}
                      compact
                      items={searchAnswerProfiles}
                      value={searchAnswerProfileId}
                      onChange={(next) => {
                        setSearchAnswerProfileId(next);
                        setPrefillProfileUnavailable(false);
                      }}
                      disabled={isStreaming}
                      error={
                        required.profileError ||
                        (selectedWithoutKnowledgeBases ? t("searchAnswerProfiles.scope.noKnowledgeBases") : "")
                      }
                    />
                  </div>
                </div>
              </div>
              {prefillProfileUnavailable && !searchAnswerProfileId ? (
                // 選択欄の直下に出す（NL2SQL の「SQL 生成で開く」と同じ。#3355）。
                <div data-testid="search-prefill-profile-unavailable">
                  <Banner severity="warning">{t("search.prefill.profileUnavailable")}</Banner>
                </div>
              ) : null}

              {/* 開閉は共有の Disclosure（#5522）。中身は開いているときだけ描く（閉じた詳細条件の候補を読まない）。 */}
              <Disclosure
                data-testid="search-advanced"
                summaryProps={{ "data-testid": "search-advanced-toggle" }}
                size="sm"
                surface="sunken"
                icon={SlidersHorizontal}
                summary={t("search.filters.advanced")}
                meta={
                  !advancedOpen && hasAdvancedSettings ? (
                    <StatusBadge variant="info" label={t("search.filters.active")} />
                  ) : undefined
                }
                open={advancedOpen}
                onOpenChange={setAdvancedOpen}
              >
                {advancedOpen ? (
                <fieldset id="search-advanced-conditions" className="space-y-4">
                  <legend className="sr-only">{t("search.filters.title")}</legend>
                  <div data-fieldset-body className="space-y-4">
                    <Disclosure
                      data-testid="search-classification"
                      summaryProps={{ "data-testid": "search-classification-toggle" }}
                      size="sm"
                      summary={t("search.filters.classificationGroup")}
                      meta={
                        !classificationVisible && hasClassificationFilters ? (
                          <StatusBadge variant="info" label={t("search.filters.active")} />
                        ) : undefined
                      }
                      open={classificationVisible}
                      onOpenChange={setClassificationOpen}
                      contentClassName="p-0"
                    >
                      {classificationVisible ? (
                        <div id="search-classification-filters" className="space-y-3 p-3">
                          <p className="text-xs leading-relaxed text-fg-muted">
                            {t("search.filters.classificationHelper")}
                          </p>
                          {/* 分類は「文書の分類」の一覧から選ぶ（どれも任意。#2131）。名前の段（md）、基準日は日付の段
                              （sm。#1891）。 */}
                          <FormGrid>
                            <CategoryFilterFields
                              idPrefix="search"
                              filters={classification}
                              onChange={(values) => setClassification((current) => ({ ...current, ...values }))}
                            />
                            <TextField
                              id="search-as_of"
                              width="sm"
                              type="date"
                              label={t("search.filters.as_of")}
                              value={classification.as_of}
                              onValueChange={(value) =>
                                setClassification((current) => ({ ...current, as_of: value }))
                              }
                            />
                          </FormGrid>
                        </div>
                      ) : null}
                    </Disclosure>

                    <Disclosure
                      data-testid="search-extraction"
                      summaryProps={{ "data-testid": "search-extraction-toggle" }}
                      size="sm"
                      summary={t("search.filters.fields.group")}
                      meta={
                        !extractionOpen && hasExtractionFieldFilters ? (
                          <StatusBadge variant="info" label={t("search.filters.active")} />
                        ) : undefined
                      }
                      open={extractionOpen}
                      onOpenChange={setExtractionOpen}
                      contentClassName="p-0"
                    >
                      {extractionOpen ? (
                        <div id="search-extraction-field-filters" className="space-y-3 p-3">
                          <p className="text-xs leading-relaxed text-fg-muted">
                            <MessageText text={t("search.filters.fields.helper")} />
                          </p>
                          {!searchAnswerProfileId ? (
                            <p className="text-sm text-fg-muted">{t("search.filters.fields.chooseScope")}</p>
                          ) : (
                            <ExtractionFieldFilters
                              fieldsState={
                                extractionFieldsQuery.isPending
                                  ? { status: "pending" }
                                  : extractionFieldsQuery.isError
                                    ? {
                                        status: "error",
                                        error: extractionFieldsQuery.error,
                                        retry: () => void extractionFieldsQuery.refetch(),
                                      }
                                    : { status: "ready", fields: extractionFieldsQuery.data.fields }
                              }
                              rows={extractionRows}
                              onRowsChange={setExtractionRows}
                              errors={fieldFilter.errors}
                              disabled={isStreaming}
                            />
                          )}
                        </div>
                      ) : null}
                    </Disclosure>

                    <div className="flex justify-end">
                      <Button
                        type="button"
                        variant="secondary"
                        size="md"
                        onClick={clearFilters}
                        disabled={!hasAdvancedSettings || isStreaming}
                        className="w-full sm:w-auto" icon={X}>
                        {t("search.filters.clear")}
                      </Button>
                    </div>
                  </div>
                </fieldset>
                ) : null}
              </Disclosure>

              {/* 質問と検索の行はフォームの最後（詳細条件の下。#413）。チャットの入力欄と同じく
                  複数行の入力欄と lg のボタンを FieldActionRow に置く（ボタンは入力欄の下端にそろい、
                  375px では下に全幅。#613）。検索と停止は同じボタンで、実行中は同じ位置で「停止」になる。
                  Enter で検索、Shift+Enter で改行（IME の変換を確定する Enter では検索しない。#459）。
                  実行中の Enter は submit が無視し、停止しない。 */}
              <div className="space-y-2 border-t border-border pt-3">
                {/* 入力欄の上の設定の行。並びと「回答するモデル」はチャットと同じ（#7469）。 */}
                <div className="flex flex-wrap items-start gap-x-4 gap-y-2" data-testid="search-options">
                  <ExpandedSwitch id="search-expanded" checked={expanded} onChange={setExpanded} disabled={isStreaming} />
                  <SearchOptionSwitch
                    id="search-generate-answer"
                    label={t("search.generateAnswer.label")}
                    help={t("search.generateAnswer.help")}
                    helpLabel={t("search.generateAnswer.helpLabel")}
                    checked={generateAnswer}
                    onChange={setGenerateAnswer}
                    disabled={isStreaming}
                  />
                  {generateAnswer ? (
                    <ChatModelSelect selection={modelSelection} defaultModelName={defaultModelName} disabled={isStreaming} />
                  ) : null}
                  <PersonalDocumentsSwitch checked={includePersonal} onChange={setIncludePersonal} disabled={isStreaming} testId="search-personal-documents-switch" />
                </div>
                <FieldActionRow
                  footer={required.questionError}
                  actions={
                    <RunStopButton
                      running={isStreaming}
                      onRun={() => void submit()}
                      onStop={cancel}
                      runLabel={t("search.send")}
                      stopLabel={t("search.cancel")}
                      runIcon={SendHorizontal}
                      size="lg"
                      testId="search-run-stop"
                    />
                  }
                >
                  <TextareaField
                    id="search-query"
                    width="full"
                    label={t("nav.search")}
                    labelHidden
                    {...required.questionProps}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (isSubmitEnter(event) && !event.shiftKey) {
                        event.preventDefault();
                        void submit();
                      }
                    }}
                    // 質問の入力欄は 3 製品で 3.5 行（チャット・NL2SQL の質問・Agent の実行の目標と同じ。#2008）。
                    rows={3.5}
                    placeholder={t("search.sendPlaceholder")}
                    // ラベルは読み上げだけ（sr-only）なので、欄の上に余白を空けない。
                    className="space-y-0"
                  />
                </FieldActionRow>
              </div>
            </CardContent>
          </Card>

          {/* 状態別表示 */}
          {phase === "idle" ? (
            <Card>
              <CardContent className="pt-5">
                <EmptyState title={t("search.sendPrompt")} />
              </CardContent>
            </Card>
          ) : phase === "error" ? (
            <ApiErrorState
              error={searchError}
              detailsDefaultOpen={answerMode}
              fallback={t("search.error.failed")}
              onRetry={() => void resubmit()}
            />
          ) : phase === "done" && meta?.diagnostics?.retrieval_strategy_adapter === "blocked" ? (
            <>
              {answerMode ? processView : null}
              <Banner severity="warning">
                <span data-testid="search-guardrail-warning">{meta.guardrail_warnings.join(" / ") || answer || t("search.guardrail")}</span>
              </Banner>
            </>
          ) : (
            <>
              {/* 安全チェックの注意。回答を出したときは回答の案内と同じ枠（回答のカードの中。messaging.md §3.4.3。#5183）。 */}
              {guardrailItem && !(answerMode && meta && phase === "done") ? <CombinedBanner items={[guardrailItem]} /> : null}

              {phase === "cancelled" ? (
                <div className="text-sm text-fg-muted" role="status">
                  {t("search.cancelled")}
                </div>
              ) : null}

              {/* 回答（スイッチがオンのときだけ。#649）。処理の経過 → 回答の本文 → 根拠の一覧（AI に渡した箇所）→ 評価 の
                  順（#2096 / #2097 / #2115）。処理の経過は実行中（工程の一覧が増え、今の工程に
                  Spinner と経過時間）も終わった後も同じ場所に出す。 */}
              {answerMode ? (
                <>
                {processView}
                <Card>
                  <CardContent className="space-y-3 pt-4">
                    {answerModel ? (
                      <h3
                        className="min-w-0 border-b border-border pb-2 text-sm font-semibold text-fg [overflow-wrap:anywhere]"
                        title={answerModel}
                        data-testid="search-answer-model-heading"
                      >
                        {answerModel}
                      </h3>
                    ) : null}
                    {conditionChips}
                    {/* 資料を選んで検索し直した結果には、検索の範囲の印を出す（#6053）。 */}
                    {lastRequest?.scope ? (
                      <p className="flex items-start gap-1 text-xs text-fg-muted" data-testid="search-file-scope">
                        <FileSearch size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                        <span>
                          {fileScopeLabel(t, {
                            method: lastRequest.scope.method,
                            selected: lastRequest.scope.selectedCount,
                            excluded: lastRequest.scope.excludedCount,
                          })}
                        </span>
                      </p>
                    ) : null}
                    {/* 外している資料は、質問を打ち直して検索するまで使わない。ここから戻せる（#6053）。 */}
                    <ExcludedSources
                      items={excludedItems}
                      labels={{
                        notice: t("fileReview.excludedNoticeSearch", { count: excludedItems.length }),
                        open: t("fileReview.excludedOpen"),
                        title: t("fileReview.excludedTitle", { count: excludedItems.length }),
                        help: t("search.fileScope.restoreHelp"),
                        restore: t("fileReview.restoreOne"),
                        restoreAll: t("fileReview.restoreAll"),
                        close: t("fileReview.close"),
                        error: t("fileReview.error"),
                      }}
                      onRestore={async (ids) => void (await fileScopeActions.restore(ids))}
                      disabled={isStreaming}
                      testId="search-excluded-sources"
                    />
                    {answer.trim() ? <ChatAnswerBody testId="search-answer-body">{answerBody}</ChatAnswerBody> : answerBody}
                    {/* 回答を読むときに要る案内（資料では決まらない値など）は回答の本文の直下（「詳細」に畳まない。#2096）。 */}
                    {meta && phase === "done" ? <AnswerNotices diagnostics={meta.diagnostics?.answer} extra={[guardrailItem]} /> : null}
                    {/*
                      回答の下は 3 製品のチャットと同じ共通の並び（#2707）: 回答の注意書き（#2405）→ 根拠の一覧 → 評価
                      （評価は回答の枠の最後。根拠を確かめてから評価できるよう、その後に置く。#1202 / #1420。
                      page-archetypes.md §6.1）。
                    */}
                    <AnswerFooter
                      notice={meta && phase === "done" ? meta.notice : null}
                      noticeLabel={t("answer.notice.label")}
                      evidence={
                        <AnswerCitations
                          citations={citations}
                          idPrefix="search"
                          className="border-t border-border pt-1"
                        />
                      }
                      feedback={
                        meta && phase === "done" ? (
                          <FileScopeContext.Provider value={fileScopeActions}>
                            <FeedbackControls
                              traceId={meta.trace_id}
                              searchAnswerProfileId={answerSearchAnswerProfileId}
                              question={submittedQuery}
                              citations={citations}
                              contentSnapshot={feedbackSnapshot}
                            />
                          </FileScopeContext.Provider>
                        ) : null
                      }
                    />

                  </CardContent>
                </Card>
                </>
              ) : run ? (
                // 回答を作らない検索: 処理の経過（実行中は今の工程と経過時間、終わった後は工程の一覧とその後ろの「処理の詳細」。
                // 同じ場所のまま切り替える。#2115）・検索の条件・検索できなかった理由（検索の準備が無いなど）。
                <>
                    {processView}
                    {conditionChips}
                    {phase === "done" ? <AnswerNotices diagnostics={meta?.diagnostics?.answer} extra={[guideConditionsItem]} /> : null}
                    {answer ? <Banner severity="warning">{answer}</Banner> : null}
                    {phase === "cancelled" ? <p className="text-sm text-fg-muted"><MessageText text={t("search.cancelledHint")} /></p> : null}
                </>
              ) : (
                // 実行の前（類似問の提示の間を含む）: 検索の条件だけ。
                <div className="space-y-3 empty:hidden">
                  {conditionChips}
                  {answer ? <Banner severity="warning">{answer}</Banner> : null}
                  {phase === "cancelled" ? <p className="text-sm text-fg-muted"><MessageText text={t("search.cancelledHint")} /></p> : null}
                </div>
              )}

              {/* 引用 / no-results */}
              {phase === "done" && awaitingClarification ? (
                <Banner severity="info">{t("search.clarificationHint")}</Banner>
              ) : noResults ? (
                <Card>
                  <CardContent className="pt-5">
                    <EmptyState title={t("search.noResults")} hint={t("search.noResultsHint")} />
                  </CardContent>
                </Card>
              ) : citations.length > 0 && !answerMode ? (
                // 回答を作らない検索は、検索結果が主な結果なので回答の枠の外に一覧で出す。
                <section>
                  <h2 className="mb-3 text-sm font-semibold text-fg">
                    {`${t("search.results")}（${citations.length}）`}
                  </h2>
                  <CitationList
                    citations={citations}
                    idPrefix="search-results"
                  />
                </section>
              ) : null}

            </>
          )}
            </>
          )}
        </section>
      </PageBody>
    </div>
  );
}

/**
 * 実行を始めた時刻。`runRequest` はイベントの処理（検索・再試行など）からだけ呼ばれるが、await の前で
 * 時刻を取るため、React Compiler の lint が描画中の呼び出しと見なさないよう関数に分ける。
 */
function runStartedAtMs(): number {
  return Date.now();
}

/** 検索の要求に載せる絞り込みと検索の範囲。範囲は、利用者が画面で入れた条件に足す（#6053）。 */
function searchScopeBody({ filters, scope }: SearchRequestSnapshot) {
  const merged = {
    ...filters,
    ...(scope?.include.length ? { include_document_ids: JSON.stringify(scope.include) } : {}),
    ...(scope?.exclude.length ? { exclude_document_ids: JSON.stringify(scope.exclude) } : {}),
  };
  return {
    ...(Object.keys(merged).length ? { filters: merged } : {}),
    ...(scope?.required.length ? { required_document_ids: scope.required } : {}),
    ...(scope?.resendOf ? { resend_of_trace_id: scope.resendOf } : {}),
  };
}

function ActiveFilterChips({ filters }: { filters: Record<string, string> }) {
  const chips = activeFilterChips(filters);
  if (!chips.length) return null;
  return (
    <div aria-label={t("search.filters.applied")} className="mb-3 space-y-1.5">
      <p className="text-xs font-medium text-fg-muted">{t("search.filters.applied")}</p>
      <div className="flex flex-wrap gap-1.5">
        {chips.map((chip) => (
          <InfoChip key={chip.key} size="sm" className="font-medium text-fg">
            {chip.label}
          </InfoChip>
        ))}
      </div>
    </div>
  );
}

function activeFilterChips(filters: Record<string, string>) {
  return [
    ...CLASSIFICATION_FILTER_KEYS.map((key) =>
      filters[key]
        ? {
            key,
            label: t("search.filters.appliedClassification", {
              label: t(`search.filters.${key}`),
              value: key === "as_of" ? filters[key] : categoryFilterText(filters[key]),
            }),
          }
        : null
    ),
    ...parseExtractionFieldFilterValue(filters[EXTRACTION_FIELD_FILTER_KEY]).map(
      (condition, index) => ({
        key: `${EXTRACTION_FIELD_FILTER_KEY}-${index}`,
        label: extractionFieldConditionLabel(condition),
      })
    ),
  ].flatMap((chip) => (chip ? [chip] : []));
}

function buildSearchFilters({
  classification,
  extractionFields,
}: {
  classification: ClassificationFilterValues;
  extractionFields: string;
}): Record<string, string> {
  const filters: Record<string, string> = {};
  for (const key of CLASSIFICATION_FILTER_KEYS) {
    if (classification[key].trim()) filters[key] = classification[key].trim();
  }
  if (extractionFields) filters[EXTRACTION_FIELD_FILTER_KEY] = extractionFields;
  return filters;
}

/** 質問の候補は分類だけで絞る（基準日は候補に関係しない）。 */

function isClassificationFilterValues(value: unknown): value is ClassificationFilterValues {
  return (
    typeof value === "object" &&
    value !== null &&
    CLASSIFICATION_FILTER_KEYS.every(
      (key) => typeof (value as Record<string, unknown>)[key] === "string"
    )
  );
}

const SEARCH_ANSWER_PROFILE_SCOPE_INPUT_ID = "search-search-answer-profile-scope";
