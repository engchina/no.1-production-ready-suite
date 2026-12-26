import { useState } from "react";

import { SelectField } from "../ui/select-field";
import { ChatComposerOption } from "./chat-composer";

/** チャットで選べる回答のモデル（`GET /api/chat-models`）。 */
export interface ChatModelOption {
  model_id: string;
  display_name: string;
}

export interface ChatModelSelection {
  /** 次の質問に使うモデル。空は既定（検索・回答プロファイル / 業務 Agent / 既定のモデル）。 */
  modelId: string;
  setModelId: (modelId: string) => void;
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
  conversationId,
  models,
  lastModelId,
}: {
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
  // `carried` は、新しい会話で選んだ値を、その会話の ID が決まった後も使っている間（最初の質問の保存まで）。
  const [choice, setChoice] = useState<{
    conversationId: string | null;
    modelId: string;
    carried?: boolean;
  } | null>(null);
  const [previousId, setPreviousId] = useState(conversationId);
  if (previousId !== conversationId) {
    setPreviousId(conversationId);
    // 1 回だけ結び付け、次の新しい会話には使わない（新しい会話は「既定」から始める）。
    if (previousId === null && choice?.conversationId === null) {
      setChoice({ conversationId, modelId: choice.modelId, carried: true });
    }
  }
  const chosenHere =
    choice?.conversationId === conversationId && !(choice.carried && lastModelId !== undefined);
  const modelId = chosenHere ? choice.modelId : (lastModelId ?? "");
  return {
    modelId,
    setModelId: (next) => setChoice({ conversationId, modelId: next }),
    options: models ?? [],
    unavailable: Boolean(modelId && models && !models.some((model) => model.model_id === modelId)),
  };
}

/** 文言（3 製品で同じ）。 */
const LABEL = "回答するモデル";
const DEFAULT_OPTION = "既定";
const UNAVAILABLE = "前に選んだモデルは使えなくなりました。選び直してください。";

/**
 * 入力欄の上の「回答するモデル」（`ChatComposer` の `options`。3 製品共通。#7234）。
 *
 * 選べるモデルが 2 つ以上のときだけ出す。選んだモデルが使えなくなったときは、選び直せるよう 1 つ以下でも出す。
 */
export function ChatModelSelect({
  selection,
  disabled,
}: {
  selection: ChatModelSelection;
  disabled?: boolean;
}) {
  const { modelId, setModelId, options, unavailable } = selection;
  if (options.length < 2 && !unavailable) return null;
  return (
    <ChatComposerOption label={LABEL} labelDecorative testId="chat-model-row">
      <SelectField
        id="chat-model"
        label={LABEL}
        labelHidden
        size="sm"
        width="sm"
        value={modelId}
        disabled={disabled}
        error={unavailable ? UNAVAILABLE : undefined}
        onValueChange={setModelId}
        options={[
          { value: "", label: DEFAULT_OPTION },
          ...options.map((model) => ({ value: model.model_id, label: model.display_name })),
          ...(unavailable ? [{ value: modelId, label: modelId, disabled: true }] : []),
        ]}
      />
    </ChatComposerOption>
  );
}
