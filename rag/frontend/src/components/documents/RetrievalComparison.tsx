import { Play } from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  Button,
  FieldActionRow,
  FormGrid,
  FormStatus,
  INFORMATION_CARD_LIST_SCROLL_CLASS,
  INFORMATION_TABLE_FOCUS_CLASS,
  SelectField,
  TextareaField,
} from "@production-ready/ui";

import { CitationCard } from "@production-ready/system-settings/rag-screens/search/CitationCard";
import { EmptyState } from "@production-ready/system-settings/rag-screens/StateViews";
import { ApiError, api, type SearchResponse } from "@/lib/api";
import { t } from "@/lib/i18n";

/** 比べる対象。同じ質問を、この chunk_set だけを対象に検索する。 */
export interface RetrievalComparisonTarget {
  id: string;
  label: string;
  /** 名前の後に添える今の状態。検索の結果には残さず、表示のときの値を使う。 */
  note?: string;
  chunkSetId: string;
}

/** 2 つの索引（処理レシピどうし・同じレシピの版どうし）を選び、同じ質問の検索結果を横に並べる。 */
export function RetrievalComparison({
  idPrefix,
  documentId,
  targets,
  leftLabel,
  rightLabel,
  initialLeftId,
  initialRightId,
  children,
}: {
  idPrefix: string;
  documentId: string;
  targets: RetrievalComparisonTarget[];
  leftLabel: string;
  rightLabel: string;
  initialLeftId?: string;
  initialRightId?: string;
  /** 選んだ 2 つの対象について、質問の欄の前に出す内容。 */
  children?: (leftId: string, rightId: string) => ReactNode;
}) {
  const [leftId, setLeftId] = useState(initialLeftId ?? targets[0]?.id ?? "");
  const [rightId, setRightId] = useState(initialRightId ?? targets[1]?.id ?? "");
  const [query, setQuery] = useState("");
  // 見出しは検索したときの対象。結果を出した後に選び直しても、別の対象の結果として見せない。
  const [results, setResults] = useState<
    { id: string; label: string; result: SearchResponse }[] | null
  >(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  const noteOf = (id: string) => targets.find((target) => target.id === id)?.note ?? "";
  const options = targets.map((target) => ({
    value: target.id,
    label: `${target.label}${target.note ?? ""}`,
  }));
  const left = targets.find((target) => target.id === leftId) ?? targets[0];
  const right = targets.find((target) => target.id === rightId) ?? targets[1] ?? targets[0];

  const run = async () => {
    if (pending || !left || !right || !query.trim()) return;
    setPending(true);
    setError("");
    setResults(null);
    try {
      // 引用の候補を比べるので、回答は作らずに検索だけを行う（LLM を呼ばない。#593）。
      setResults(
        await Promise.all(
          [left, right].map(async (target) => ({
            id: target.id,
            label: target.label,
            result: await api.search({
              query: query.trim(),
              top_k: 5,
              retrieval_only: true,
              filters: { document_id: documentId, chunk_set_id: target.chunkSetId },
            }),
          }))
        )
      );
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : t("documents.experiment.compare.error"));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="space-y-block">
      {/* 比べる 2 つの対象は選択のペア（lg。#1891）。 */}
      <FormGrid>
        <SelectField
          id={`${idPrefix}-left-${documentId}`}
          width="lg"
          label={leftLabel}
          value={left?.id ?? ""}
          options={options}
          onValueChange={setLeftId}
        />
        <SelectField
          id={`${idPrefix}-right-${documentId}`}
          width="lg"
          label={rightLabel}
          value={right?.id ?? ""}
          options={options}
          onValueChange={setRightId}
        />
      </FormGrid>
      {left && right ? children?.(left.id, right.id) : null}
      {/* 質問の欄とその実行は FieldActionRow（操作は欄の下端にそろえ、375px では欄の下に全幅。#1891）。 */}
      <FieldActionRow
        actions={
          <Button
            type="button"
            icon={Play}
            onClick={() => void run()}
            loading={pending}
            disabled={!query.trim() || left?.id === right?.id}
          >
            {t("documents.experiment.compare.run")}
          </Button>
        }
      >
        <TextareaField
          id={`${idPrefix}-query`}
          rows={3}
          width="full"
          label={t("documents.experiment.compare.queryLabel")}
          required
          value={query}
          onValueChange={setQuery}
          placeholder={t("documents.experiment.compare.placeholder")}
        />
      </FieldActionRow>
      {error ? <FormStatus tone="danger" message={error} /> : null}
      {results ? (
        <div className="grid gap-block lg:grid-cols-2">
          {results.map(({ id, label, result }) => (
            <ComparisonColumn key={id} title={`${label}${noteOf(id)}`} result={result} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ComparisonColumn({ title, result }: { title: string; result: SearchResponse }) {
  const chunks = result.citations;
  return (
    <section className="space-y-action min-w-0">
      <h4 className="text-sm font-semibold text-fg">{title}</h4>
      {chunks.length ? (
        <ol
          aria-label={title}
          tabIndex={0}
          className={`space-y-action ${INFORMATION_CARD_LIST_SCROLL_CLASS} ${INFORMATION_TABLE_FOCUS_CLASS}`}
        >
          {chunks.map((chunk, index) => (
            <CitationCard
              key={`${chunk.chunk_id}-${index}`}
              chunk={chunk}
              index={index}
            />
          ))}
        </ol>
      ) : (
        <div aria-live="polite">
          <EmptyState
            title={t("search.noResults")}
            hint={result.answer || t("search.noResultsHint")}
          />
        </div>
      )}
    </section>
  );
}
