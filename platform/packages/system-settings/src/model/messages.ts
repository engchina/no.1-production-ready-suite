import type { SearchableSelectLabels } from "@production-ready/ui";

/**
 * モデル設定画面の既定の文言（NL2SQL の文言。#103）。
 * key は NL2SQL の i18n key と同じにして、移設したコードをそのまま使えるようにしている。
 */
export const MODEL_MESSAGES = {
  "common.delete": "削除",
  "settings.model.connection.add": "{connection}を設定",
  "settings.model.connection.error.apiKeyRequired": "API key を入力してください。",
  "settings.model.connection.error.endpointRequired":
    "Endpoint URL を入力してください。",
  "settings.model.connection.error.missing":
    "「{model}」の接続がありません。登録済みの接続を選び直してください。",
  "settings.model.connection.error.unsaved":
    "{connection} はまだ保存されていません。「OCI Enterprise AI」の区画で接続を保存してから、登録モデルを保存してください。",
  "settings.model.connection.primary": "プライマリ接続",
  "settings.model.connection.primaryDescription":
    "登録モデルで接続を選ばなければ、プライマリ接続を使います。",
  "settings.model.connection.remove": "{connection}を削除",
  "settings.model.connection.removeConfirm.description":
    "{connection}の入力内容を削除します。保存するまで確定しません。",
  "settings.model.connection.removeConfirm.descriptionInUse":
    "{connection}を使っている登録モデルがあります（{models}）。削除すると、これらのモデルはプライマリ接続を使います。保存するまで確定しません。",
  "settings.model.connection.removeConfirm.moveAndRemove":
    "プライマリ接続に移して削除",
  "settings.model.connection.removeConfirm.title":
    "{connection}を削除しますか？",
  "settings.model.connection.quaternary": "クォータナリ接続",
  "settings.model.connection.quaternaryDescription": "Anthropic Claude（Messages API）のモデルに使います。",
  "settings.model.connection.quaternaryEmpty.hint":
    "Anthropic Claude（Messages API）のモデルを使うときに設定します。",
  "settings.model.connection.quaternaryEmpty.title":
    "クォータナリ接続は設定されていません。",
  "settings.model.connection.secondary": "セカンダリ接続",
  "settings.model.connection.secondaryDescription": "別のリージョンや Project にあるモデルに使います。",
  "settings.model.connection.secondaryEmpty.hint": "別のリージョンや Project にあるモデルを使うときに設定します。",
  "settings.model.connection.secondaryEmpty.title":
    "セカンダリ接続は設定されていません。",
  "settings.model.connection.tabs": "OCI Enterprise AI の接続",
  "settings.model.connection.tertiary": "ターシャリ接続",
  "settings.model.connection.tertiaryDescription": "OpenAI や OpenAI 互換 API のモデルにも使えます。",
  "settings.model.connection.tertiaryEmpty.hint":
    "OpenAI や OpenAI 互換 API（OCI Enterprise AI も可）のモデルを使うときに設定します。",
  "settings.model.connection.tertiaryEmpty.title":
    "ターシャリ接続は設定されていません。",
  "settings.model.connection.unsaved": "未保存",
  "settings.model.defaults.error.judgeRemoved":
    "「{model}」は未登録です。登録済みのモデルを選んでください。",
  "settings.model.defaults.error.noVisionModel":
    "画像入力に対応したモデルがありません。登録モデルの 1 つ以上で「画像入力に対応」をオンにしてください。",
  "settings.model.defaults.error.textRemoved":
    "「{model}」は未登録です。登録済みのモデルを選んでください。",
  "settings.model.defaults.error.textRequired":
    "既定のテキストモデルを選択してください。",
  "settings.model.defaults.error.visionNotCapable":
    "「{model}」は画像入力に対応していません。対応をオンにするか、別のモデルを選んでください。",
  "settings.model.defaults.error.visionRemoved":
    "「{model}」は未登録です。登録済みのモデルを選んでください。",
  "settings.model.defaults.error.visionRequired":
    "既定の画像対応モデルを選択してください。",
  "settings.model.defaults.judge": "既定の判定モデル",
  "settings.model.defaults.judgeDefaultText": "既定のテキストモデル",
  "settings.model.defaults.judgeHelp":
    "RAG の品質評価の判定に使います。自分の回答は高く判定されやすいため、モデルの比較では別のモデルに固定してください。",
  "settings.model.defaults.judgeSameAsAnswer": "回答と同じモデル",
  "settings.model.defaults.placeholder": "モデルを選んでください",
  "settings.model.defaults.text": "既定のテキストモデル",
  "settings.model.defaults.textHelp":
    "画像を扱わない処理（回答生成・要約・SQL 生成など）で使います。",
  "settings.model.defaults.title": "既定のモデル",
  "settings.model.defaults.vision": "既定の画像対応モデル",
  "settings.model.defaults.visionHelp": "画像を読み取る処理（文書解析の図・画像の読み取りなど）で使います。",
  "settings.model.actions.label": "{section} の操作",
  "settings.model.enterprise.addModel": "追加",
  "settings.model.enterprise.apiKey": "API key",
  "settings.model.enterprise.apiKeyHelpQuaternary": "保存済みの key を消すときは、クォータナリ接続を削除します。",
  "settings.model.enterprise.apiKeyHide": "API key を隠す",
  "settings.model.enterprise.apiKeyNotSet": "未設定",
  "settings.model.enterprise.apiKeySaved": "保存済み",
  "settings.model.enterprise.apiKeyShow": "API key を表示",
  "settings.model.enterprise.clearApiKey": "保存済み API key を削除する",
  "settings.model.enterprise.connection": "接続",
  "settings.model.enterprise.connectionOfModel": "モデル {number} の接続",
  "settings.model.enterprise.description": "回答生成と画像・OCR の解析に使うモデルの接続を設定します。",
  "settings.model.enterprise.displayName": "表示名",
  "settings.model.enterprise.endpoint": "Endpoint URL",
  "settings.model.enterprise.endpointDocs":
    "公式ドキュメント（新しいタブで開く）",
  "settings.model.enterprise.endpointHelp":
    "公式 docs の OpenAI-compatible base URL を /openai/v1 まで入力します。",
  "settings.model.enterprise.endpointHelpQuaternary":
    "空なら Anthropic の公式の API（{url}）を使います。/v1/messages は含めません。",
  "settings.model.enterprise.endpointHelpTertiary":
    "API の base URL を path まで入力します（OpenAI は https://api.openai.com/v1、OpenAI 互換 API は https://api.deepseek.com/v1 など、OCI Enterprise AI は …/openai/v1）。",
  "settings.model.enterprise.modelId": "モデル ID",
  "settings.model.enterprise.modelIdDuplicate":
    "モデル ID「{model}」はすでに登録されています。同じモデルは 1 行にまとめてください。",
  "settings.model.enterprise.models": "登録モデル",
  "settings.model.enterprise.modelsDescription":
    "回答生成と画像の読み取りに使うモデルを登録します（画像入力に対応したモデルを「画像対応モデル（Vision 対応のモデル）」と呼びます）。",
  "settings.model.enterprise.modelsSaved": "登録モデルを保存しました。",
  "settings.model.enterprise.project": "Project OCID",
  "settings.model.enterprise.projectHelpTertiary": "OCI Enterprise AI を使うときだけ入力します。",
  "settings.model.enterprise.parameterHelp": "推論の量・入力と出力の上限・画像 1 枚の入力・チャットで選べるモデル・サポート終了日について",
  "settings.model.enterprise.modelDocs": "Oracle 公式: モデルの仕様",
  "settings.model.enterprise.apiDocs": "Oracle 公式: API の仕様",
  "settings.model.enterprise.reasoningEffort": "推論の量",
  "settings.model.enterprise.reasoningEffortOfModel": "モデル {number} の推論の量",
  "settings.model.enterprise.reasoningEffortHelp":
    "推論に対応するモデルへ、回答の生成に使う推論の程度を指定します。none は指定を送らず、モデルの既定を使います。NL2SQL の Select AI・Select AI Agent には送りません。",
  "settings.model.enterprise.reasoningEffort.none": "none（送らない）",
  "settings.model.enterprise.maxInputTokens": "入力の上限（tokens）",
  "settings.model.enterprise.maxInputTokensOfModel": "モデル {number} の入力の上限（tokens）",
  "settings.model.enterprise.maxInputTokensHelp":
    "入力と出力を合わせたコンテキスト長の、このシステムでの上限です（出力の上限は別の設定です）。選択したモデルのコンテキスト上限以下にしてください。",
  "settings.model.enterprise.maxInputTokensInvalid":
    "入力の上限は 4096〜2000000 の整数で入力してください。",
  "settings.model.enterprise.maxOutputTokens": "出力の上限（tokens）",
  "settings.model.enterprise.maxOutputTokensOfModel": "モデル {number} の出力の上限（tokens）",
  "settings.model.enterprise.maxOutputTokensHelp":
    "1 回の呼び出しで生成する token 数の上限です（モデルによっては推論の token を含みます）。小さすぎると回答が途中で終わります。",
  "settings.model.enterprise.maxOutputTokensInvalid":
    "出力の上限は 1〜2000000 の整数で入力してください。",
  "settings.model.enterprise.maxOutputTokensOverInput":
    "出力の上限は入力の上限（{max}）以下にしてください。",
  "settings.model.enterprise.imageInputTokens": "画像 1 枚の入力（tokens）",
  "settings.model.enterprise.imageInputTokensOfModel": "モデル {number} の画像 1 枚の入力（tokens）",
  "settings.model.enterprise.imageInputTokensHelp":
    "入力の上限の判定で、画像 1 枚を数える token 数です。選択したモデルの公式の文書にある、画像 1 枚の最大の token 数を入れてください。",
  "settings.model.enterprise.imageInputTokensDefaultHelp":
    "未入力のときは {value} を使います（OCI Generative AI の公式の文書にある、xAI Grok の画像 1 枚の上限）。",
  "settings.model.enterprise.imageInputTokensSourceDocs": "Oracle 公式: 画像 1 枚の token（xAI Grok）",
  "settings.model.enterprise.imageInputTokensInvalid":
    "画像 1 枚の入力は 1〜2000000 の整数で入力してください。",
  "settings.model.enterprise.removeConfirm.description":
    "モデル「{model}」を一覧から削除します。保存するまで確定しません。",
  "settings.model.enterprise.removeConfirm.descriptionUnnamed":
    "このモデルを一覧から削除します。保存するまで確定しません。",
  "settings.model.enterprise.removeConfirm.title": "このモデルを削除しますか？",
  "settings.model.enterprise.removeModel": "モデルを削除",
  "settings.model.enterprise.saved":
    "OCI Enterprise AI 接続設定を保存しました。",
  "settings.model.enterprise.title": "OCI Enterprise AI",
  "settings.model.enterprise.vision": "画像入力に対応",
  "settings.model.enterprise.chatSelectable": "チャットで選べる",
  "settings.model.enterprise.chatSelectableHelp":
    "「チャットで選べる」がオンのモデルが 2 つ以上あると、利用者がチャットで回答するモデルを選べます。",
  "settings.model.endOfSupport.date": "サポート終了日 {number}",
  "settings.model.endOfSupport.help":
    "「サポート終了日」の 90 日前から警告します。過ぎても自動では止めません。",
  "settings.model.endOfSupport.remaining": "終了まで {days} 日",
  "settings.model.endOfSupport.today": "今日で終了",
  "settings.model.endOfSupport.expired": "期限切れ",
  "settings.model.usage.open": "使っている所",
  "settings.model.usage.openAria": "{model} を使っている所",
  "settings.model.usage.title": "{model} を使っている所",
  "settings.model.usage.close": "閉じる",
  "settings.model.usage.otherProducts":
    "ほかの製品で使っている所は、その製品の「モデル設定」で確認してください。",
  "settings.model.usage.restricted":
    "{kinds}は、管理する権限がないため表示していません。",
  "settings.model.usage.loading": "使っている所を読み込んでいます",
  "settings.model.usage.loadError": "使っている所を読み込めませんでした。",
  "settings.model.usage.empty": "使っている所はありません。",
  "settings.model.usage.batchTitle": "まとめて切り替える",
  "settings.model.usage.selected": "{total} 件中 {count} 件を選択",
  "settings.model.usage.manualTitle": "手動で変更する",
  "settings.model.usage.search": "名前で検索",
  "settings.model.usage.noMatch": "一致する所がありません。",
  "settings.model.usage.selectAll": "すべて選択",
  "settings.model.usage.selectOne": "{name} を選択",
  "settings.model.usage.columnName": "名前",
  "settings.model.usage.columnKind": "種類",
  "settings.model.usage.columnState": "状態",
  "settings.model.usage.unregistered": "登録に無いモデル",
  "settings.model.usage.switched": "切り替え済み",
  "settings.model.usage.failed": "失敗",
  "settings.model.usage.successor": "後継のモデル",
  "settings.model.usage.successorPlaceholder": "選択してください",
  "settings.model.usage.successorText": "{model}（テキスト）",
  "settings.model.usage.successorVision": "{model}（画像対応）",
  "settings.model.usage.successorExpired": "{model}・期限切れ",
  "settings.model.usage.submit": "{count} 件を切り替え",
  "settings.model.usage.actions": "切り替えの操作",
  "settings.model.usage.unsaved":
    "モデル設定に未保存の変更があります。保存するか破棄してから切り替えてください。",
  "settings.model.usage.confirmTitle": "{count} 件を「{model}」に切り替えますか？",
  "settings.model.usage.confirmNotes": "{notes}されます。",
  "settings.model.usage.confirmNoVision": "回答で画像を読まなくなります。",
  "settings.model.usage.confirmAction": "切り替え",
  "settings.model.usage.done": "{count} 件を切り替えました。",
  "settings.model.usage.partial":
    "{count} 件を切り替えました。{failed} 件は切り替えられませんでした。",
  "settings.model.usage.switchError": "切り替えられませんでした。もう一度お試しください。",
  "settings.model.genai.description":
    "埋め込みとリランクのみ Generative AI の Cohere モデルを使います。",
  "settings.model.genai.embeddingDim": "Embedding 次元",
  "settings.model.genai.regionReselect":
    "保存済みのリージョンは選べません。ap-osaka-1 か us-chicago-1 を選び直して保存してください。",
  "settings.model.genai.embeddingRegion": "埋め込みモデルのリージョン",
  "settings.model.genai.rerankRegion": "リランクモデルのリージョン",
  "settings.model.genai.embeddingModel": "埋め込みモデル ID",
  "settings.model.genai.rerankModel": "リランクモデル ID",
  "settings.model.genai.saved": "OCI Generative AI 設定を保存しました。",
  "settings.model.genai.title": "OCI Generative AI",
  "settings.model.legacySecret.description":
    "この画面で保存すると、API Key を .env へ移して JSON から削除します。保存の後に接続テストを実行してください。",
  "settings.model.legacySecret.title": "旧 JSON に API Key が残っています",
  "settings.model.loadError": "モデル設定の取得に失敗しました。",
  "settings.model.loading": "モデル設定を読み込んでいます",
  "settings.model.placeholder.apiKey": "sk-xxxxxxxxxxxxxxxx",
  "settings.model.placeholder.displayName": "業務 NL2SQL 標準",
  "settings.model.placeholder.embeddingModel": "cohere.embed-v4.0",
  // placeholder は 375px の欄にも収まる短い例（形は補足の endpointHelp。#1891）。
  "settings.model.placeholder.endpoint": "https://…oraclecloud.com/openai/v1",
  "settings.model.placeholder.endpointTertiary": "https://api.openai.com/v1",
  "settings.model.placeholder.modelId": "enterprise-llm",
  "settings.model.placeholder.project": "ocid1.generativeaiproject.oc1.…",
  "settings.model.placeholder.rerankModel": "cohere.rerank-v4.0-fast",
  "settings.model.requiredInOci": "OCI 運用時必須",
  "settings.model.save": "保存",
  "settings.model.conflict.message":
    "モデル設定は、この画面を開いた後にほかの画面（別の製品を含む）で更新されました。最新の設定を読み込んでから、保存し直してください。",
  "settings.model.conflict.reload": "最新の設定を読み込む",
  "settings.model.conflict.confirm.title": "最新の設定を読み込みますか？",
  "settings.model.conflict.confirm.description":
    "保存していない入力は破棄され、保存済みの最新のモデル設定を表示します。",
  "settings.model.conflict.confirm.action": "読み込む",
  "settings.model.conflict.reloaded": "最新のモデル設定を読み込みました。",
  "settings.model.saveError":
    "モデル設定を保存できません。入力内容とサーバーへの接続を確認してください。",
  "settings.model.test.action": "テスト",
  "settings.model.test.apiFailed":
    "モデルのテストを開始できません。通信状況とサーバーログを確認してください。",
  "settings.model.test.aria": "{model} をテスト",
  "settings.model.test.failed":
    "モデルテストに失敗しました。入力値とバックエンド接続を確認してください。",
  "settings.model.test.running": "{model} をテストしています",
  // 検索して選ぶ選択欄の文言。3 製品の i18n の `searchableSelect.*` と同じ文（#5266）。
  "searchableSelect.searchPlaceholder": "検索して選ぶ…",
  "searchableSelect.searchLabel": "{label}を検索",
  "searchableSelect.clearSearch": "検索語をクリア",
  "searchableSelect.count": "{shown} / {total} 件",
  "searchableSelect.noMatch": "「{query}」に一致する候補がありません。",
  "searchableSelect.empty": "候補がありません。",
  "searchableSelect.searching": "検索しています…",
  "searchableSelect.loadMore": "さらに表示",
} as const;

export type ModelMessageKey = keyof typeof MODEL_MESSAGES;

/** `{name}` を params の値で置き換える。 */
export function t(
  key: ModelMessageKey,
  params?: Record<string, string | number>,
): string {
  let value: string = MODEL_MESSAGES[key] ?? key;
  if (params) {
    for (const [name, replacement] of Object.entries(params)) {
      value = value.replace(
        new RegExp(`\\{${name}\\}`, "g"),
        String(replacement),
      );
    }
  }
  return value;
}

/** 共有の `SearchableSelectField` に渡す文言（3 製品の `searchableSelectLabels()` と同じ文。#5266）。 */
export function searchableSelectLabels(): SearchableSelectLabels {
  return {
    searchPlaceholder: t("searchableSelect.searchPlaceholder"),
    searchLabel: (label) => t("searchableSelect.searchLabel", { label }),
    clearSearch: t("searchableSelect.clearSearch"),
    count: (shown, total) => t("searchableSelect.count", { shown, total }),
    noMatch: (query) => t("searchableSelect.noMatch", { query }),
    empty: t("searchableSelect.empty"),
    searching: t("searchableSelect.searching"),
    loadMore: t("searchableSelect.loadMore"),
  };
}
