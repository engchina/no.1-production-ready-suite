import { useState, type Dispatch, type SetStateAction } from "react";

import { SelectField } from "../ui/select-field";
import { ChatComposerOption } from "./chat-composer";

/** チャットで選べる回答のモデル（`GET /api/chat-models`）。 */
export interface ChatModelOption {
  model_id: string;
  display_name: string;
}

/**
 * 選んで、まだ質問と一緒に保存されていないモデル。各製品の作業状態（下書きと同じ所）に置く。画面を離れたり
 * 再読込したりしても、送る前の確認・登録済み Q&A の候補の後に、送ったときと同じモデルで回答する。
 */
export interface ChatModelChoice {
  /** 選んだ会話。新しい会話は空。 */
  conversationId: string;
  modelId: string;
  /** 新しい会話で選んだ値を、その会話の ID が決まった後も使っている間（最初の質問の保存まで）。 */
  carried: boolean;
}

/** 選んでいない状態。別の会話・新しい会話に移る操作で、これに戻す。 */
export const NO_CHAT_MODEL_CHOICE: ChatModelChoice = { conversationId: "", modelId: "", carried: false };

export function isChatModelChoice(value: unknown): value is ChatModelChoice {
  if (typeof value !== "object" || value === null) return false;
  const choice = value as Partial<ChatModelChoice>;
  return (
    typeof choice.conversationId === "string" &&
    typeof choice.modelId === "string" &&
    typeof choice.carried === "boolean"
  );
}

export interface ChatModelSelection {
  /** 次の質問に使うモデル。空は既定（検索・回答プロファイル / 業務 Agent / 既定のモデル）。 */
  modelId: string;
  setModelId: (modelId: string) => void;
  /** 別の選択（過去の質問の編集を始める前など）で使うモデル。 */
  modelIdOf: (choice: ChatModelChoice) => string;
  options: readonly ChatModelOption[];
  /** 選んだモデルが選べなくなった。別のモデルに切り替えず、選び直すまで送信を止める。 */
  unavailable: boolean;
}

/**
 * 会話で使う回答のモデル（3 製品共通。#7234）。
 *
 * 質問ごとに変えられ、選び直すまでは会話の最後の質問と同じモデルを使う（`lastModelId`。選択は質問と一緒に保存される）。
 */
export function useChatModelSelection({
  choice,
  setChoice,
  conversationId: openId,
  models,
  lastModelId,
}: {
  choice: ChatModelChoice;
  setChoice: Dispatch<SetStateAction<ChatModelChoice>>;
  /** 開いている会話。新しい会話は null。 */
  conversationId: string | null;
  /** 選択肢。読み込み中・取得の失敗は undefined（選択を出さず、使えるかは backend が確かめる）。 */
  models: readonly ChatModelOption[] | undefined;
  /**
   * 会話の最後の質問で選んだモデル（選ばなかった質問は null）。質問がまだ無い・読んでいない間は undefined で、
   * 新しい会話で選んだモデルを、最初の質問が保存されるまで出し続ける。
   */
  lastModelId?: string | null;
}): ChatModelSelection {
  const conversationId = openId ?? "";
  const [previousId, setPreviousId] = useState(conversationId);
  if (previousId !== conversationId) {
    setPreviousId(conversationId);
    // 1 回だけ結び付け、次の新しい会話には使わない（新しい会話は「既定」から始める）。
    if (!previousId && !choice.conversationId && choice.modelId) {
      setChoice({ conversationId, modelId: choice.modelId, carried: true });
    }
  }
  const modelIdOf = (item: ChatModelChoice) =>
    item.conversationId === conversationId && !(item.carried && lastModelId !== undefined)
      ? item.modelId
      : (lastModelId ?? "");
  const modelId = modelIdOf(choice);
  return {
    modelId,
    modelIdOf,
    setModelId: (next) => setChoice({ conversationId, modelId: next, carried: false }),
    options: models ?? [],
    unavailable: Boolean(modelId && models && !models.some((model) => model.model_id === modelId)),
  };
}

/** 文言（3 製品で同じ）。 */
const LABEL = "回答するモデル";
const DEFAULT_OPTION = "既定";
const UNAVAILABLE = "前に選んだモデルは使えなくなりました。選び直してください。";

/** 畳んだ「設定」に出す今のモデルの名前（`ChatComposer` の `settings.summary`。#7676）。選べるモデルが無ければ無し。 */
export function chatModelSummary(selection: ChatModelSelection, defaultModelName?: string): string | undefined {
  const { modelId, options } = selection;
  if (options.length === 0) return undefined;
  return options.find((model) => model.model_id === modelId)?.display_name ?? (modelId ? undefined : (defaultModelName ?? DEFAULT_OPTION));
}

/**
 * 入力欄の上の「回答するモデル」（`ChatComposer` の `options`。3 製品共通。#7234）。
 *
 * 選べるモデルが 1 つ以上のときに出す（#7432）。選んだモデルが使えなくなったときは、選び直せるよう 0 でも出す。
 */
export function ChatModelSelect({
  selection,
  defaultModelName,
  disabled,
}: {
  selection: ChatModelSelection;
  /** 「既定」で実際に使うモデルの表示名。分からない間は渡さない（「既定」とだけ出す）。 */
  defaultModelName?: string;
  disabled?: boolean;
}) {
  const { modelId, setModelId, options, unavailable } = selection;
  if (options.length === 0 && !unavailable) return null;
  return (
    <ChatComposerOption label={LABEL} labelDecorative testId="chat-model-row">
      <SelectField
        id="chat-model"
        label={LABEL}
        labelHidden
        size="sm"
        // 「既定（モデルの名前）」が切れない幅。
        width="md"
        value={modelId}
        disabled={disabled}
        error={unavailable ? UNAVAILABLE : undefined}
        onValueChange={setModelId}
        options={[
          { value: "", label: defaultModelName ? `${DEFAULT_OPTION}（${defaultModelName}）` : DEFAULT_OPTION },
          ...options.map((model) => ({ value: model.model_id, label: model.display_name })),
          ...(unavailable ? [{ value: modelId, label: modelId, disabled: true }] : []),
        ]}
      />
    </ChatComposerOption>
  );
}
