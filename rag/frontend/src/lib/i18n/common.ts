/**
 * 日本語文言: 専用の module が無い名前空間のキー（#6140）。
 * `ja` への組み立てと、キーをどの module に足すかの規則は `../i18n.ts`。
 */
export const commonJa = {
  "app.title": "Production Ready RAG",
  "app.sidebarTitle.line1": "Production Ready",
  "app.sidebarTitle.line2": "RAG",

  // 共通メッセージ機構・ボタン（docs/frontend-messaging-spec.md / frontend-button-spec.md）
  "common.confirm": "実行",
  "common.cancel": "キャンセル",
  "common.dismiss": "閉じる",
  "common.notifications": "通知",
  "common.apiError": "APIエラー ({status})",
  "common.clearSearch": "検索語をクリア",
  // 一覧の絞り込みの件数の読み上げ（SearchField の resultCountLabel。#535）。
  "common.searchResultCount": "{count} 件が一致しました",
  "common.dataLoad.timeout":
    "読み取りがタイムアウトしました。データベースが混み合っている可能性があります。データは失われていません。少し待ってから再試行してください。",
  "common.dataLoad.unavailable":
    "データベースに接続できません。データは失われていません。データベースの起動状態と接続の設定を確かめてから、再試行してください。",
  "common.dataLoad.unavailableRestricted":
    "データベースに接続できません。データは失われていません。少し待ってから再試行し、続くときはシステム管理者に連絡してください。",
  "common.dataLoad.staleTitle": "{time} 時点の内容を表示しています",
  "common.dataLoad.staleOther": "最新の内容を読み取れませんでした。データは失われていません。再試行してください。",
  // DB ゲート（3製品共通の部品。#325）。既定の文言は platform が持ち、製品名の入る文言だけを上書きする（#820）。
  "dbGate.notConfigured.message":
    "RAG 機能(取込・検索・索引)を使うには、まずデータベースの接続情報を設定してください。設定が完了すると、この画面は自動的に利用できるようになります。",
  "dbGate.setupRequired.message":
    "データベースには接続できています。RAG に必要なテーブル・索引が不足しているか、未適用の更新があります。運用設定の「システムテーブル」で「作成・更新」を実行してから、再試行してください。",
  "dbGate.setupRequired.settingsHint":
    "OCI 認証・アップロード保存先・モデル・データベース・システムテーブル・外観と証明書の各設定ページは引き続き利用できます。",
  "common.delete": "削除",
  "common.retry": "再試行",
  "common.listScrollLabel": "{list}。スクロールできます。",
  "common.skipToMain": "本文へスキップ",
  // 対象オブジェクトの操作（platform ux-contracts/buttons.md §5.1。RowActionMenu / ObjectActionBar）
  "common.objectActions.aria": "{name} の操作",
  "common.objectActions.more": "その他の操作",
  // A 型のエディタと B 型の分割ペイン（platform ux-contracts/page-archetypes.md）
  "common.backToList": "一覧へ戻る",
  "common.breadcrumbs": "パンくず",
  "editor.notFoundTitle": "対象が見つかりません",
  "editor.notFoundHint": "「{id}」は削除されたか、存在しません。一覧から選び直してください。",
  // A 型のエディタの下書きと離脱の確認（検索・回答プロファイル・ナレッジベースで共通。#555）
  "editor.leaveGuard.title": "保存していない変更があります",
  "editor.leaveGuard.confirm": "移動する",
  "editor.draftRestored": "保存していない下書きを復元しました。保存すると反映されます。",
  // 詳細・作成・編集の画面の操作の文言は 3 製品でそろえる（一覧へ戻る / 保存 / 作成 / 変更を破棄。#618）
  "editor.actions.discard": "変更を破棄",
  // 詳細・作成・編集の画面のフォームの末尾の確定の行（作成・保存と変更を破棄。#1786）の読み上げ名。
  "editor.actions.formLabel": "確定の操作",
  "editor.backToListOf": "{list}の一覧へ戻る",
  "editor.actions.openDraft": "下書きを開く",
  "editor.meta.updated": "更新 {date}",
  // 一覧 + 詳細（共有 ListDetailLayout。#2281・#2283）の分割線と「前へ / 次へ」。
  "listDetail.previous": "前へ",
  "listDetail.next": "次へ",
  "listDetail.resize": "一覧の幅",
  "listDetail.resizeHint": "ドラッグ・左右の矢印キーで一覧の幅を変更・ダブルクリックか Home で既定の幅に戻す",
  // 未保存変更の離脱ガード（platform ux-contracts/workspace-state.md）
  "common.leaveGuard.title": "変更を破棄しますか",
  "common.leaveGuard.description":
    "保存されていない変更があります。移動すると編集内容は破棄されます。",
  "common.leaveGuard.confirm": "破棄して移動",
  "common.required": "必須",
  "security.permissions.subtitle":
    "ロールごとに、使える画面（機能権限）と利用できる検索・回答プロファイル・ナレッジベースを設定します。ロールの作成・名称変更・アーカイブはロール管理で行います。",
  "security.permissions.listHint":
    "ロールを選ぶと、付与している機能権限の件数と利用できる検索・回答プロファイル・ナレッジベースを確認できます。",
  // 一覧の列（既定 20rem）の検索欄に収まる長さ（#1891 / #2282）。検索の対象の説明は listHint にある。共通の既定と同じ文言。
  "security.permissions.searchPlaceholder": "ロール・権限・対象で絞り込み",
  "security.permissions.formHint":
    "機能権限と、利用できる検索・回答プロファイル・ナレッジベースを設定します。保存すると、このロールのユーザーへ次回リクエストから反映されます。",
  "security.permissions.permissionsHint":
    "メニュー権限は画面表示を許可します。管理権限は、関連する画面のメニュー権限を自動的に付与します。",
  "security.permissions.targetArchived": "アーカイブ済み",
  "security.permissions.searchAnswerProfiles": "利用できる検索・回答プロファイル",
  "security.permissions.searchAnswerProfilesHint":
    "このロールの利用者が検索・チャット・品質評価・フィードバックで使える検索・回答プロファイルを選択します。何も選ばない場合、このロールでは検索・回答プロファイルを利用できません。",
  "security.permissions.searchAnswerProfilesAll": "すべての検索・回答プロファイル",
  "security.permissions.searchAnswerProfilesSearch": "検索・回答プロファイルを検索",
  "security.permissions.searchAnswerProfilesSearchPlaceholder": "検索・回答プロファイル名・説明で絞り込み",
  "security.permissions.searchAnswerProfilesEmpty":
    "利用範囲を設定できる検索・回答プロファイルがありません。先に検索・回答プロファイルを作成してください。",
  "security.permissions.searchAnswerProfilesNoResults": "条件に一致する検索・回答プロファイルがありません。",
  "security.permissions.searchAnswerProfilesLoadWarning":
    "検索・回答プロファイルの候補を読み込めませんでした。ロール一覧は表示できます。詳細: {message}",
  "security.permissions.searchAnswerProfilesManagedAll":
    "検索・回答プロファイル管理の権限により、すべての検索・回答プロファイルを利用できます。個別選択は不要です。",
  "security.permissions.searchAnswerProfilesSystemAdmin":
    "SYSTEM_ADMIN はすべての検索・回答プロファイルを自動的に利用できます。個別設定は不要です。",
  "security.permissions.knowledgeBases": "利用できるナレッジベース",
  "security.permissions.knowledgeBasesHint":
    "このロールの利用者が文書の登録・検索・回答で使えるナレッジベースを選択します。何も選ばない場合、このロールではナレッジベースを利用できません。",
  "security.permissions.knowledgeBasesAll": "すべてのナレッジベース",
  "security.permissions.knowledgeBasesSearch": "ナレッジベースを検索",
  "security.permissions.knowledgeBasesSearchPlaceholder": "ナレッジベース名・説明で絞り込み",
  "security.permissions.knowledgeBasesEmpty":
    "利用範囲を設定できるナレッジベースがありません。先にナレッジベースを作成してください。",
  "security.permissions.knowledgeBasesNoResults": "条件に一致するナレッジベースがありません。",
  "security.permissions.knowledgeBasesLoadWarning":
    "ナレッジベースの候補を読み込めませんでした。ロール一覧は表示できます。詳細: {message}",
  "security.permissions.knowledgeBasesManagedAll":
    "ナレッジベース管理の権限により、すべてのナレッジベースを利用できます。個別選択は不要です。",
  "security.permissions.knowledgeBasesSystemAdmin":
    "SYSTEM_ADMIN はすべてのナレッジベースを自動的に利用できます。個別設定は不要です。",
  "appearance.theme.label": "配色テーマ",
  "appearance.theme.hint": "画面全体の配色を切り替えます。「自動」は OS の設定に追従します。",
  "appearance.theme.light": "ライト",
  "appearance.theme.dark": "ダーク",
  "appearance.theme.system": "自動（OS 設定）",
  "imagePurpose.label": "画像の用途",
  "imagePurpose.record": "実データ・記録",
  "imagePurpose.example": "画面例・説明用",
  "imagePurpose.hint": "画像の値や状態を実際の記録として読み取るか、説明用の例として読み取るかを指定します。変更は再解析で反映されます。過去の解析版の用途は変わりません。読み取りの正確さや質問への適用を保証しません。",
  "common.action.refreshed": "最新の状態に更新しました。",
  "pager.prev": "前へ",
  "pager.next": "次へ",
  "pager.range": "{start}–{end} / {total} 件",
  "pager.page": "{page} / {total} ページ",
  "pager.label": "ページ送り",
  "pager.pageCount": "/ {total} ページ",
  "pager.cursorPage": "{page} ページ目",
  "pager.pageInput": "ページ番号",
  "pager.outOfRange": "1〜{total} のページ番号を入力してください",
  "pager.first": "最初のページ",
  "pager.last": "最後のページ",
  "pager.pageSize": "表示件数",
  "pager.pageSizeOption": "{count} 件",
  "listCount.total": "全 {total} 件",
  "listCount.filtered": "{matched} 件（全 {total} 件）",
  "listToolbar.clearFilters": "条件をクリア",
  "listToolbar.filters": "絞り込み",
  "listToolbar.filtersActive": "絞り込み（{count}）",
  "listToolbar.filtersSheetClose": "絞り込みを閉じる",
  "listToolbar.showResults": "{count} 件を表示",
  "listToolbar.showResultsUnknown": "結果を表示",
  // 検索して選ぶ選択欄（SearchableSelectField・FilterSelect の searchable）の文言。3 製品と system-settings で同じ文（#5266）。
  "searchableSelect.searchPlaceholder": "検索して選ぶ…",
  "searchableSelect.searchLabel": "{label}を検索",
  "searchableSelect.clearSearch": "検索語をクリア",
  "searchableSelect.count": "{shown} / {total} 件",
  "searchableSelect.noMatch": "「{query}」に一致する候補がありません。",
  "searchableSelect.empty": "候補がありません。",
  "searchableSelect.searching": "検索しています…",
  "searchableSelect.loadMore": "さらに表示",
  // 大量の候補から複数を選ぶ一覧（共通の ListPicker。#600）。
  "listPicker.resultCount": "{visible} / {total} 件を表示、選択 {selected} 件",
  "listPicker.refreshing": "候補を更新しています",
  "listPicker.loadMore": "さらに読み込む",
  "listPicker.showSelected": "選択中だけ表示（{count}）",
  "listPicker.selectedEmpty": "選択している候補はありません。",
  "listPicker.selectVisible": "表示中をすべて選択",
  "listPicker.clearSelection": "選択をすべて解除",
  "listPicker.keyboardHint": "上下の矢印キーで移動し、Space キーで選択を切り替えます。",
  "searchAnswerProfileSelect.placeholder": "未選択",
  "searchAnswerProfileSelect.searchPlaceholder": "検索・回答プロファイルの名前・説明で検索…",
  "searchAnswerProfileSelect.count": "{shown} / {total} 件",
  "searchAnswerProfileSelect.knowledgeBaseCount": "参照 KB {count} 件",
  "searchAnswerProfileSelect.noMatch": "「{query}」に一致する検索・回答プロファイルがありません。",
  "searchAnswerProfileSelect.emptyList": "検索・回答プロファイルがありません。",
  // 文書を選んで追加するシート（ナレッジベースの「文書を追加」と業務ガイドの資料で共通。DocumentPickerSheet。#600・#2749・#5279）。
  "documentPicker.listLabel": "追加する文書の候補",
  "documentPicker.actions": "文書の追加",
  "documentPicker.noOptions": "追加できる文書がありません。",
  "documentPicker.noOptionsHint": "文書をアップロードすると、ここから追加できます。",
  "documentPicker.noOptionsInKnowledgeBasesHint":
    "このプロファイルのナレッジベースに文書を追加すると、ここから選べます。",
  "documentPicker.noResults": "検索に一致する文書がありません。",
  "documentPicker.noResultsHint": "文書名を変えるか、検索語をクリアしてください。",
  "documentPicker.loading": "追加できる文書を読み込んでいます",
  "documentPicker.search": "追加する文書を検索",
  "documentPicker.searchPlaceholder": "文書名で検索",
  "documentPicker.alreadyAdded": "追加済み",
  "documentPicker.limitReached": "選べるのは {count} 件までです",
  "documentPicker.submit": "{count} 件を追加",
  "documentPicker.cancel": "キャンセル",
  "documentPicker.close": "閉じる",
  "knowledgeBaseScope.label": "ナレッジベース",
  "knowledgeBaseScope.helper": "未選択の場合は、利用できるすべてのナレッジベースを対象にします。",
  "knowledgeBaseScope.loading": "ナレッジベースを読み込んでいます",
  "knowledgeBaseScope.loadError": "ナレッジベースの候補を読み込めませんでした。",
  "knowledgeBaseScope.documentCount": "{count} 文書",
  "knowledgeBaseScope.selected": "{count} 件選択中",
  "knowledgeBaseScope.all": "利用できるすべてのナレッジベースを対象にします。",
  "knowledgeBaseScope.empty": "有効なナレッジベースがありません。",
  "knowledgeBasePicker.selectAllVisible": "表示中をすべて選択",
  "knowledgeBasePicker.clear": "クリア",
  "knowledgeBasePicker.done": "完了",
  "knowledgeBasePicker.count": "{shown} / {total} 件",
  "knowledgeBasePicker.documentCount": "{count} 文書",
  "knowledgeBasePicker.noMatch": "「{query}」に一致するナレッジベースがありません。",
  "knowledgeBasePicker.addPlaceholder": "ナレッジベースを検索して追加…",
  "knowledgeBasePicker.noneSelected": "未選択",
  "knowledgeBasePicker.summaryRest": "他 {count} 件",
  "knowledgeBasePicker.summarySeparator": "、",
  "knowledgeBasePicker.removeChip": "{name} を選択から外す",
  "knowledgeBasePicker.selectedList": "選択中のナレッジベース",
  "knowledgeBasePicker.searchLabel": "ナレッジベースを検索",
  "knowledgeBasePicker.searchPlaceholder": "名前・説明で検索…",
  "knowledgeBasePicker.mostDocs": "最多",
  "knowledgeBasePicker.selectedCount": "{count} 件選択中",
  "knowledgeBasePicker.emptyList": "ナレッジベースがありません。",
  "knowledgeBasePicker.loadMore": "さらに表示",
  "knowledgeBasePicker.searching": "ナレッジベースを検索しています…",
  "knowledgeBasePicker.archivedBadge": "アーカイブ済み",
  "knowledgeBasePicker.missingBadge": "見つかりません",
  "knowledgeBasePicker.missingName": "不明なナレッジベース（{id}）",
  "provenance.title": "変換の記録",
  "provenance.converted": "変換あり",
  "provenance.passthrough": "変換なし",
  "provenance.original": "原本(そのまま保存)",
  "provenance.canonical": "処理後ファイル",
  "provenance.pageMap": "ページ対応",

  "workspace.notFound": "ドキュメントが見つかりません。",

  "action.enqueueIngestion": "ファイル準備を実行",
  "action.enqueueDuplicateIngestion": "重複を無視してファイル準備",
  // 窓口の継承と有効な窓口（#2683。プロファイルと業務ガイドで共通の文言）
  "contactInheritance.placeholder": "未設定（{contact} を継承）",
  "contactInheritance.placeholderNone": "未設定（窓口の案内なし）",
  "contactInheritance.loadError": "継承するシステム設定の窓口を読み込めませんでした。",
  "answerModel.text": "{name}（テキスト）",
  "answerModel.vision": "{name}（画像対応）",
  "answerModel.text_vision": "{name}（テキスト・画像対応）",

  // 入力欄の検証の共通の文言（UX 契約 messaging.md §3.2.1。{field} は欄のラベル。#541）
  "validation.required": "{field}を入力してください。",
  "validation.integerRange": "{field}は {min} 以上 {max} 以下の整数を入力してください。",
  "validation.numberRange": "{field}は {min} 以上 {max} 以下の数値を入力してください。",
  "validation.lessThan": "{field}は{other}より小さい数値を入力してください。",
  "validation.notLessThan": "{field}は{other}以上の数値を入力してください。",

  "status.UPLOADED": "ファイル準備待ち",
  "status.PREPROCESSING": "ファイル準備中",
  "status.PREPROCESSED": "ファイル準備確認待ち",
  "status.INGESTING": "解析（抽出）中",
  "status.REVIEW": "抽出確認待ち",
  "status.CHUNKING": "Chunk 作成中",
  "status.CHUNKED": "Chunk 確認待ち",
  "status.INDEXING": "Embedding / 索引中",
  "status.INDEXED": "索引済み",
  "status.ERROR": "エラー",
  // 取込の job の順番待ち（worker の空きを待っている。人の確認待ちと分ける。#2026）。
  "ingestionQueue.status": "{step}の順番待ち",
  "ingestionQueue.ahead": "前に {count} 件",
  "ingestionQueue.next": "次に処理します",
  "ingestionQueue.reason": "同時に処理できる数（{concurrency}）の空きを待っています",
  "ingestionQueue.elapsed": "経過 {elapsed}",
} as const;
