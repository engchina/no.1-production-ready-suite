/**
 * 日本語文言: `knowledgeBases.*`（#6140）。
 * `ja` への組み立てと、キーをどの module に足すかの規則は `../i18n.ts`。
 */
export const knowledgeBasesJa = {
  "knowledgeBases.paginationLabel": "ナレッジベース一覧のページ",
  "knowledgeBases.documents.paginationLabel": "所属文書のページ",
  "knowledgeBases.subtitle": "文書の所属先を管理し、検索スコープごとに整理します。",
  "knowledgeBases.create.title": "ナレッジベースを作成",
  // 一覧 → 作成 / 詳細の構成を検索・回答プロファイルにそろえる（#555）
  "knowledgeBases.form.title": "基本情報",
  "knowledgeBases.actions.newKnowledgeBase": "新規作成",
  "knowledgeBases.actions.createFirst": "最初のナレッジベースを作成",
  "knowledgeBases.leaveGuard.description":
    "移動しても、このタブでナレッジベースに戻れば下書きから再開できます。保存するまで名前・説明は変わりません。",
  "knowledgeBases.draftPending": "作成中のナレッジベースに保存していない下書きがあります。",
  "knowledgeBases.archivedReadonly":
    "アーカイブ済みのナレッジベースは、名前・説明の変更と文書の追加・解除ができません。",
  "knowledgeBases.meta.documents": "文書 {count} 件",
  "knowledgeBases.meta.indexed": "索引済み {count} 件",
  "knowledgeBases.meta.errors": "エラー {count} 件",
  "knowledgeBases.list.aria": "ナレッジベース一覧",
  "knowledgeBases.field.name": "名前",
  "knowledgeBases.field.description": "説明",
  "knowledgeBases.field.descriptionPlaceholder": "例: 就業規則と社内規程の文書",
  "knowledgeBases.field.descriptionHelper":
    "ナレッジベースの一覧・権限管理・検索・回答プロファイルの選択で、用途を見分けるために表示します。",
  "knowledgeBases.actions.create": "作成",
  "knowledgeBases.actions.archive": "アーカイブ",
  "knowledgeBases.actions.save": "保存",
  "knowledgeBases.actions.assign": "追加",
  "knowledgeBases.actions.remove": "外す",
  "knowledgeBases.filter.aria": "ナレッジベース状態フィルター",
  "knowledgeBases.filter.all": "すべて",
  "knowledgeBases.status.ACTIVE": "有効",
  "knowledgeBases.status.ARCHIVED": "アーカイブ済み",
  "knowledgeBases.search.placeholder": "名前・説明で検索",
  "knowledgeBases.search.noResultsTitle": "検索に一致するナレッジベースがありません。",
  "knowledgeBases.search.noResultsHint": "検索語を変えるか、検索語をクリアしてください。",
  "knowledgeBases.col.name": "名前",
  "knowledgeBases.col.status": "状態",
  "knowledgeBases.col.documents": "文書",
  "knowledgeBases.col.indexed": "索引済み",
  "knowledgeBases.col.updated": "更新日時",
  "knowledgeBases.col.actions": "操作",
  "knowledgeBases.detail.archivedHint":
    "アーカイブ済みのナレッジベースは文書の追加・解除を行えません。",
  // 「文書を追加」: 数千〜数万件の文書から、検索して複数を選んで追加する（共通の ListPicker。#600）。
  "knowledgeBases.assignment.title": "文書を追加",
  "knowledgeBases.documents.title": "所属文書",
  "knowledgeBases.documents.search": "所属文書を検索",
  "knowledgeBases.documents.searchPlaceholder": "所属文書を検索",
  "knowledgeBases.documents.noResults.title": "検索に一致する所属文書がありません。",
  "knowledgeBases.documents.noResults.hint": "文書名を変えるか、検索語をクリアしてください。",
  // ナレッジベースの「抽出する項目」（#548）。
  "knowledgeBases.extractionFields.title": "抽出する項目",
  "knowledgeBases.extractionFields.description":
    "このナレッジベースの文書から項目抽出で取り出す項目です。複数のナレッジベースに属する文書は、それぞれの項目を合わせて抽出します。変更は次の取込から効きます。",
  "knowledgeBases.extractionFields.loading": "抽出する項目を読み込んでいます",
  "knowledgeBases.extractionFields.inherited":
    "全体の既定の項目（{count} 件）を使っています。既定は「取込・検索・回答設定 › 文書解析」で変更できます。",
  "knowledgeBases.extractionFields.own": "このナレッジベースの項目（{count} 件）を使っています。",
  "knowledgeBases.extractionFields.ownDescription":
    "このナレッジベースの項目です。全体の既定は使いません。項目を 0 件にすると、このナレッジベースでは項目を抽出しません。",
  "knowledgeBases.extractionFields.defineOwn": "既定をもとに項目を定義",
  "knowledgeBases.extractionFields.reset": "全体の既定に戻す",
  "knowledgeBases.extractionFields.reset.pending":
    "全体の既定の項目を入れました。「保存」でこのナレッジベースの定義を消し、全体の既定を使います。",
  "knowledgeBases.extractionFields.reset.done": "全体の既定の項目に戻しました。",
  "knowledgeBases.documents.loading": "所属文書を読み込んでいます",
  "knowledgeBases.documents.empty.title": "所属文書がありません。",
  "knowledgeBases.documents.empty.hint": "「文書を追加」から既存の文書を追加してください。",
  "knowledgeBases.variant.layer.metadata": "項目抽出",
  "knowledgeBases.variant.layer.navigation": "ナビ",
  "knowledgeBases.variant.layerStatus.not_requested": "未使用",
  "knowledgeBases.variant.layerStatus.planned_only": "計画のみ",
  "knowledgeBases.variant.layerStatus.materialized": "構築済み",
  "knowledgeBases.variant.layerStatus.needs_reingest": "再取込",
  "knowledgeBases.variant.layerStatus.error": "エラー",
  "knowledgeBases.empty.title": "ナレッジベースがありません。",
  "knowledgeBases.empty.hint": "文書をまとめる最初のナレッジベースを作成しましょう。",
  "knowledgeBases.empty.restrictedHint":
    "利用できるナレッジベースがありません。必要な場合は管理者に利用権限を依頼してください。",
  "knowledgeBases.validation.nameRequired": "名前を入力してください。",
  "knowledgeBases.validation.nameReserved": "DEFAULT は予約名のため使用できません。",
  "knowledgeBases.validation.descriptionRequired": "説明を入力してください。",
  "knowledgeBases.default.archiveDisabled": "DEFAULT はアーカイブできません",
  "knowledgeBases.confirm.archive.title": "ナレッジベースをアーカイブしますか？",
  "knowledgeBases.confirm.archive.description":
    "「{name}」は検索対象の選択肢から外れ、参照している検索・回答プロファイルでも検索されなくなります（検索・回答プロファイルの画面に警告が出ます）。文書とチャンクは削除されません。",
  "knowledgeBases.confirm.remove.title": "所属から外しますか？",
  "knowledgeBases.confirm.remove.description":
    "「{fileName}」を「{name}」から外します。文書自体は削除されません。ほかのナレッジベースに所属していない文書は DEFAULT へ移ります。",
  "knowledgeBases.toast.created": "ナレッジベースを作成しました。",
  "knowledgeBases.toast.archived": "ナレッジベースをアーカイブしました。",
  "knowledgeBases.toast.updated": "ナレッジベースを更新しました。",
  "knowledgeBases.toast.assigned": "{count} 件を追加しました。",
  "knowledgeBases.toast.removed": "文書をナレッジベースから外しました。",
  "knowledgeBases.error.load":
    "ナレッジベース一覧の取得に失敗しました。接続状態を確認して再試行してください。",
  "knowledgeBases.error.create":
    "ナレッジベースの作成に失敗しました。名前を確認して再試行してください。",
  "knowledgeBases.error.archive":
    "ナレッジベースのアーカイブに失敗しました。状態を確認して再試行してください。",
  "knowledgeBases.error.update":
    "ナレッジベースの更新に失敗しました。名前を確認して再試行してください。",
  "knowledgeBases.edit.defaultNameFixed": "DEFAULT の名前は変更できません。説明だけを編集できます。",
  "knowledgeBases.error.assign":
    "文書の追加に失敗しました。文書とナレッジベースの状態を確認してください。",
  "knowledgeBases.error.assignPartial":
    "{total} 件のうち {assigned} 件を追加しました。残りの {remaining} 件は追加できませんでした。",
  "knowledgeBases.error.assignFailedDocuments": "追加できなかった文書: {names}。",
  "knowledgeBases.error.assignFailedDocumentsMore": "追加できなかった文書: {names} ほか {count} 件。",
  "knowledgeBases.error.remove":
    "文書の所属解除に失敗しました。ナレッジベースの状態を確認してください。",
  "knowledgeBases.error.documents":
    "文書一覧の取得に失敗しました。接続状態を確認して再試行してください。",

  "knowledgeBases.adapter.field.preprocessProfile": "ファイル準備",
  "knowledgeBases.adapter.field.parserBackend": "文書解析",
  "knowledgeBases.adapter.field.chunkingStrategy": "文書分割",
  "knowledgeBases.adapter.field.fieldExtraction": "メタデータ/項目抽出",
  "knowledgeBases.adapter.field.vision": "図・画像を AI で読み取る",
  "knowledgeBases.adapter.field.vision.hint":
    "解析の後に、図や画像を含む表を既定の画像対応モデルで説明し、検索できる本文にします。どの解析エンジンでも使えます。画像 1 枚ごとに画像対応モデルの呼び出しと時間がかかります。",
  "knowledgeBases.adapter.field.navigationSummary": "章節の要約",
  "knowledgeBases.adapter.field.headingLevels": "見出しの階層の推定（AI）",
  "knowledgeBases.adapter.field.headingLevels.hint":
    "Docling の解析結果で、しおりの階層を使えず、番号から階層を決められない見出しの割合と見出し数が設定の条件を満たす場合に、見出しの文字列を OCI Enterprise AI にまとめて送り、階層を推定します。通常は文書ごとに 1 回で、再試行する場合があります。変えると解析からやり直します。",
  "knowledgeBases.adapter.field.entityIndex": "実体・別名索引",
  "knowledgeBases.adapter.field.entityIndex.hint": "実体（文書中の対象）の名称・ID・別名と、根拠となる文書の断片の関連を、表の行や本文の定義から記録します。AI は使いません。全体の既定は有効です。文書レシピで上書きできます。表の名前・属性の列を個別に指定でき、未指定なら列名で決めます。検索で利用するかは、検索方法の「実体・別名による検索拡張」で設定します（全体の設定）。変えると索引から作り直します。",
  "knowledgeBases.adapter.field.autoParseAfterPreprocess": "ファイル準備後に抽出へ進む",
  "knowledgeBases.adapter.field.autoChunkAfterExtract": "抽出後に Chunk 作成へ進む",
  "knowledgeBases.adapter.field.autoIndexAfterChunk": "Chunk 後に Embedding / 索引へ進む",
  "knowledgeBases.adapter.bool.enabled": "有効",
  "knowledgeBases.adapter.bool.disabled": "無効",
  "knowledgeBases.adapter.field.vectorIndexProfile": "検索インデックス",
  "knowledgeBases.adapter.field.evaluationSuite": "品質評価",
  "knowledgeBases.adapter.inherit": "グローバルを継承",
  "knowledgeBases.adapter.override": "上書き",
  "knowledgeBases.adapter.inheritResolved": "グローバル設定に従う: {value}",
  "knowledgeBases.adapter.openGlobalSettings": "グローバル設定を開く",
  "knowledgeBases.adapter.openGlobalSettingsAria": "{name} のグローバル設定を開く",
  "knowledgeBases.adapter.overrideCount": "個別設定 {count} / {total} 項目",
  "knowledgeBases.adapter.overrideNone": "すべてグローバル継承",
  "knowledgeBases.adapter.ribbon.overrideBadge": "上書き",
  "knowledgeBases.adapter.actions.save": "構築設定を保存",
  "knowledgeBases.adapter.actions.reset": "変更を取り消す",
  "knowledgeBases.detail.loading": "ナレッジベース詳細を読み込んでいます",
  "knowledgeBases.loading": "ナレッジベースを読み込んでいます",
  "knowledgeBases.scrollLabel": "ナレッジベース一覧。スクロールできます。",
} as const;
