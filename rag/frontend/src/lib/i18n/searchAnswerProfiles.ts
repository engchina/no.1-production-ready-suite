/**
 * 日本語文言: `searchAnswerProfiles.*`（#6140）。
 * `ja` への組み立てと、キーをどの module に足すかの規則は `../i18n.ts`。
 */
export const searchAnswerProfilesJa = {
  "searchAnswerProfiles.knowledge.loading": "ナレッジの設定を読み込んでいます",
  "searchAnswerProfiles.paginationLabel": "検索・回答プロファイル一覧のページ",
  "searchAnswerProfiles.faq.paginationLabel": "登録済みQ&Aのページ",
  "searchAnswerProfiles.runtime.termsPaginationLabel": "用語のページ",

  "searchAnswerProfiles.field.neighborChildCount": "根拠の前後から加える数",
  "searchAnswerProfiles.field.answerOptions": "回答の検索のオプション",
  "searchAnswerProfiles.field.rerank": "Rerank で検索候補を並べ替える",
  "searchAnswerProfiles.languagePack.title": "言語資源の上書き",
  "searchAnswerProfiles.languagePack.helper": "このプロファイルの検索・回答で使う高度な言語資源を上書きします。変えない項目は全体の値を使います。",
  "searchAnswerProfiles.languagePack.count": "上書き {count} 項目",
  "searchAnswerProfiles.languagePack.changed": "全体の値から変更",
  "searchAnswerProfiles.languagePack.reset": "全体の値に戻す",
  "searchAnswerProfiles.languagePack.loadError": "言語資源の上書きの欄を読み込めませんでした。",
  "searchAnswerProfiles.field.guideEnabled": "業務ガイドを使用する",
  "searchAnswerProfiles.field.guideEnabledHelper":
    "既定値は OFF です。ON にすると、チャット・品質評価・MCP で質問に合う業務ガイドを選び、その条件と手順に沿って回答します。OFF のときは業務ガイドを使用しません。RAG 検索では業務ガイドを使用しません。",
  "searchAnswerProfiles.field.wikiSearch": "Wiki を使用する",
  "searchAnswerProfiles.field.wikiSearchHelper":
    "既定値は OFF です。ON にすると、RAG チャット、品質評価の「チャット」、rag_chat が公開済み Wiki の索引とリンクを使い、関連する原文を回答の根拠に加えます。Wiki の検索でファイルや章節を選ぶ生成モデルの呼び出しは 0 回です。Wiki を利用できないときは通常検索の根拠を使います。RAG 検索と rag_search は ON の場合も通常検索だけを使います。",
  "searchAnswerProfiles.field.guideStepRetrieval": "業務ガイドの手順ごとに探す",
  "searchAnswerProfiles.field.guideStepRetrievalHelper":
    "質問に業務ガイドが当たったとき、ガイドの手順ごとに検索の手がかりで探し、手順が参照する資料の頁の根拠を回答の材料に加えます。AI の呼び出しは増えませんが、手順ごとに数秒かかります。継承時は検索方法の現在の設定を使います。RAG チャットと品質評価（と MCP）だけに適用し、RAG 検索では使いません。",
  "searchAnswerProfiles.field.answerModelLoadError": "回答モデルの候補を読み込めませんでした。",
  "searchAnswerProfiles.field.answerModel": "回答モデル",
  "searchAnswerProfiles.field.answerModelHelper": "この回答設定で使うモデルです。質問でモデルを選んだ場合は、その選択を優先します。",
  "searchAnswerProfiles.field.unavailableModel": "{model}（登録を確認できません）",
  "searchAnswerProfiles.faq.title": "登録済みQ&A",
  "searchAnswerProfiles.faq.enabled.label": "回答の前に関連するQ&Aを提示する",
  "searchAnswerProfiles.faq.enabled.help":
    "チャット（MCP を含む）で、質問に近い登録済みQ&A（一致度 {min}% 以上・最大 {count} 件）を回答の前に提示します。選んだQ&Aの回答をそのまま返し、資料の検索と回答の生成はしません。当てはまるQ&Aが無ければ候補を出さずに回答します。オフにするとQ&Aを使いません。RAG 検索では提示しません。",
  "searchAnswerProfiles.faq.enabled.helpLoading":
    "チャット（MCP を含む）で、質問に近い登録済みQ&Aを回答の前に提示します。選んだQ&Aの回答をそのまま返し、資料の検索と回答の生成はしません。オフにするとQ&Aを使いません。RAG 検索では提示しません。",
  // 見える範囲（#5107）。プロファイルの権限だけで判定し、ナレッジベースの権限では見せ分けない。
  "searchAnswerProfiles.faq.visibility":
    "この検索・回答プロファイルの権限を持つ人は、全員ここのQ&Aを見られます（ナレッジベースの権限では判定しません）。ナレッジベースの権限で見せ分けたい内容は、ここに入れないでください。Q&Aの Excel は、文書としてナレッジベースに登録することもできます。",
  "searchAnswerProfiles.faq.enabled.error": "Q&A の提示の設定を保存できませんでした。",
  "searchAnswerProfiles.faq.question": "質問（QUESTION）",
  "searchAnswerProfiles.faq.answer": "回答（ANSWER）",
  "searchAnswerProfiles.faq.error.questionRequired": "質問を入力してください。",
  "searchAnswerProfiles.faq.error.answerRequired": "回答を入力してください。",
  "searchAnswerProfiles.faq.actions": "操作",
  "searchAnswerProfiles.faq.delete": "削除",
  "searchAnswerProfiles.faq.deleted": "Q&A を削除しました。",
  "searchAnswerProfiles.faq.deleteConfirm.title": "この Q&A を削除しますか？",
  "searchAnswerProfiles.faq.deleteConfirm.description":
    "「{question}」を登録済みQ&Aから削除します。チャットの候補に出なくなります。",
  "searchAnswerProfiles.faq.add": "追加",
  "searchAnswerProfiles.faq.added": "Q&A を追加しました。",
  "searchAnswerProfiles.faq.addTitle": "Q&A を追加",
  "searchAnswerProfiles.faq.addError": "Q&A を追加できませんでした。",
  "searchAnswerProfiles.faq.deleteError": "Q&A を削除できませんでした。",
  "searchAnswerProfiles.faq.importError": "Q&A を取り込めませんでした。",
  "searchAnswerProfiles.faq.empty": "登録済みQ&Aはまだありません",
  "searchAnswerProfiles.faq.emptyHint":
    "追加または Excel 取込で登録すると、チャット（MCP を含む）で回答の前に候補として提示されます。",
  "searchAnswerProfiles.faq.importTitle": "Excel 取込",
  "searchAnswerProfiles.faq.importHelp":
    "1 行目に QUESTION と ANSWER の列を持つ Excel（.xlsx / .xls）を選ぶと、先頭 10 件をプレビューします。読み込むのは QUESTION 列と ANSWER 列だけで、ほかの列は無視します。",
  "searchAnswerProfiles.faq.template": "テンプレートをダウンロード",
  "searchAnswerProfiles.faq.templateHint": "QUESTION・ANSWER の 2 列だけの Excel です。",
  "searchAnswerProfiles.faq.templateDone": "テンプレートをダウンロードしました。",
  "searchAnswerProfiles.faq.templateError":
    "テンプレートをダウンロードできませんでした。時間をおいて、もう一度試してください。",
  "searchAnswerProfiles.faq.importFile": "取込む Excel ファイル",
  "searchAnswerProfiles.faq.importModeLabel": "取込モード",
  "searchAnswerProfiles.faq.importMode.INSERT": "追加（同じ質問はスキップ）",
  "searchAnswerProfiles.faq.importMode.DELETE_THEN_INSERT": "置き換え（同じ質問は上書き）",
  "searchAnswerProfiles.faq.previewCount": "取込対象 {count} 件（先頭 10 件を表示）",
  "searchAnswerProfiles.faq.previewError": "Excel を読み込めませんでした。",
  "searchAnswerProfiles.faq.import": "取込",
  "searchAnswerProfiles.faq.importing": "Q&A を取り込んでいます",
  "searchAnswerProfiles.faq.imported": "取込みました（追加 {inserted} 件 / 置換で削除 {deleted} 件）",
  "searchAnswerProfiles.runtime.kind.terms": "用語・同義語",
  "searchAnswerProfiles.runtime.terms.hint":
    "質問に用語か同義語が含まれると、同義語を全文検索の文に足して検索を広げ、用語の説明を回答の生成に渡します。意味の近さの検索は質問のまま行います。",
  "searchAnswerProfiles.runtime.term": "用語",
  "searchAnswerProfiles.runtime.aliases": "同義語",
  "searchAnswerProfiles.runtime.aliasesInput": "同義語（1 行に 1 つ）",
  "searchAnswerProfiles.runtime.description": "説明",
  "searchAnswerProfiles.runtime.error.termRequired": "用語を入力してください。",
  "searchAnswerProfiles.runtime.status": "状態",
  "searchAnswerProfiles.runtime.enabled": "有効",
  "searchAnswerProfiles.runtime.disabled": "無効",
  "searchAnswerProfiles.runtime.enabledLabel": "回答で使う",
  "searchAnswerProfiles.runtime.editNamed": "{name} を編集",
  "searchAnswerProfiles.runtime.deleteConfirm.title": "この{kind}を削除しますか？",
  "searchAnswerProfiles.runtime.deleteConfirm.description":
    "「{name}」を削除します。回答で使われなくなり、元に戻せません。",
  "searchAnswerProfiles.runtime.save": "保存",
  "searchAnswerProfiles.runtime.cancel": "編集をやめる",
  "searchAnswerProfiles.runtime.saved": "{kind}を保存しました。",
  "searchAnswerProfiles.runtime.deleted": "{kind}を削除しました。",
  "searchAnswerProfiles.runtime.saveError": "{kind}を保存できませんでした。",
  "searchAnswerProfiles.runtime.deleteError": "{kind}を削除できませんでした。",
  "searchAnswerProfiles.runtime.empty": "登録はまだありません",
  "searchAnswerProfiles.runtime.addTitle": "{kind}を追加",
  "searchAnswerProfiles.runtime.editTitle": "編集中: {name}",
  "searchAnswerProfiles.runtime.previewTitle": "照合テスト",
  "searchAnswerProfiles.runtime.previewHelp.terms":
    "質問を入力すると、一致する用語と、同義語で広げた全文検索の文を確認できます。",
  "searchAnswerProfiles.runtime.previewQuestion": "テストする質問",
  "searchAnswerProfiles.runtime.previewRun": "照合する",
  "searchAnswerProfiles.runtime.previewError": "照合できませんでした。",
  "searchAnswerProfiles.runtime.matchedTerms": "一致した用語",
  "searchAnswerProfiles.runtime.expanded": "全文検索の文（追加した語つき）",
  "searchAnswerProfiles.knowledge.title": "プロファイルの知識",
  "searchAnswerProfiles.knowledge.description":
    "このプロファイルの知識を、主な利用段階に沿って並べています。選んだ回答経路により省略・再利用する機能があります。ナレッジベースや文書の取込には影響しません。",
  "searchAnswerProfiles.domainKeywords.title": "ドメインキーワード",
  "searchAnswerProfiles.domainKeywords.editorLabel": "登録キーワード（1 行に 1 語）",
  "searchAnswerProfiles.domainKeywords.help":
    "質問に含まれる登録キーワードを、分割せず 1 語として全文検索で優先します。登録数を増やすだけで検索精度が上がるとは限りません。",
  "searchAnswerProfiles.domainKeywords.placeholder": "伝票区分\n受注番号\nORA-01555",
  "searchAnswerProfiles.domainKeywords.save": "保存",
  "searchAnswerProfiles.domainKeywords.saved": "ドメインキーワードを保存しました（{count} 件）",
  "searchAnswerProfiles.domainKeywords.saveError": "ドメインキーワードを保存できませんでした。",
  "searchAnswerProfiles.domainKeywords.count": "{count} 件",
  "searchAnswerProfiles.domainKeywords.importHelp":
    "先頭シートの 1 行目に KEYWORD 列を持つ Excel（.xlsx / .xls）を選ぶと、先頭 10 件をプレビューします。1 行に 1 語、1 語 120 文字・重複を除いて 1,000 件まで（10MB・データ 10,000 行まで）。",
  "searchAnswerProfiles.domainKeywords.importMode.INSERT": "追加（重複はスキップ）",
  "searchAnswerProfiles.domainKeywords.importMode.REPLACE": "全置換（Excel の語のみ）",
  "searchAnswerProfiles.domainKeywords.insertHelp": "登録済みのキーワードを残し、Excel の語を追加します。同じ語は追加しません。",
  "searchAnswerProfiles.domainKeywords.replaceTitle": "登録キーワードを全置換しますか？",
  "searchAnswerProfiles.domainKeywords.replaceHelp":
    "登録済みのキーワードを削除し、Excel のキーワードだけを保存します。",
  "searchAnswerProfiles.domainKeywords.imported": "キーワードを取り込みました（全 {count} 件 / 新規 {inserted} 件）",
  "searchAnswerProfiles.domainKeywords.importing": "キーワードを取り込んでいます",
  "searchAnswerProfiles.domainKeywords.previewing": "Excel のキーワードを確認しています",
  "searchAnswerProfiles.domainKeywords.previewCount": "有効なキーワード {count} 件（先頭 10 件を表示）",
  "searchAnswerProfiles.domainKeywords.dirtyImportHelp": "左の変更を保存してから取り込んでください。",
  "searchAnswerProfiles.domainKeywords.importError": "キーワードを取り込めませんでした。",
  "searchAnswerProfiles.domainKeywords.previewError": "Excel のキーワードを確認できませんでした。",
  "searchAnswerProfiles.leaveGuard.description":
    "移動しても、このタブで検索・回答プロファイルに戻れば下書きから再開できます。保存するまで検索・回答には反映されません。",
  "searchAnswerProfiles.draftPending": "作成中の検索・回答プロファイルに保存していない下書きがあります。",
  "searchAnswerProfiles.archivedReadonly": "アーカイブ済みの検索・回答プロファイルは編集・保存できません。",
  "searchAnswerProfiles.knowledgeBaseIssues.title": "参照するナレッジベースの一部が検索対象になっていません",
  "searchAnswerProfiles.knowledgeBaseIssues.archived":
    "アーカイブ済み（{count} 件）: {names}",
  "searchAnswerProfiles.knowledgeBaseIssues.missing":
    "見つからない（{count} 件。削除済みか、参照できないナレッジベース）: {names}",
  "searchAnswerProfiles.knowledgeBaseIssues.hint":
    "これらのナレッジベースは検索されません。選択から外して保存するか、別のナレッジベースを選んでください。",
  "searchAnswerProfiles.knowledgeBaseIssues.allUnavailable":
    "参照するすべてのナレッジベースが検索対象外のため、この検索・回答プロファイルの検索・回答は結果が 0 件になります。",
  "searchAnswerProfiles.knowledgeBaseIssues.listTitle":
    "参照するナレッジベースにアーカイブ済み・見つからないものがある検索・回答プロファイルがあります",
  "searchAnswerProfiles.knowledgeBaseIssues.listHint":
    "「参照 KB」列に「要確認」が付いた検索・回答プロファイルを開き、参照するナレッジベースを見直してください。",
  "searchAnswerProfiles.knowledgeBaseIssues.badge": "要確認",
  "searchAnswerProfiles.knowledgeBaseIssues.more": " ほか {count} 件",
  "searchAnswerProfiles.knowledgeBaseIssues.badgeAria":
    "参照 KB {total} 件のうち、アーカイブ済み {archived} 件・見つからない {missing} 件",
  "searchAnswerProfiles.form.title": "基本情報と検索・回答設定",
  "searchAnswerProfiles.subtitle":
    "複数のナレッジベースを業務視点で束ね、業務ごとに検索・回答方針を設定します。",
  "searchAnswerProfiles.create.title": "検索・回答プロファイルを作成",
  "searchAnswerProfiles.meta.knowledgeBases": "参照 KB {count} 件",
  "searchAnswerProfiles.actions.createFirst": "最初の検索・回答プロファイルを作成",
  "searchAnswerProfiles.field.name": "名前",
  "searchAnswerProfiles.field.namePlaceholder": "例: 経理規程ビュー",
  "searchAnswerProfiles.field.description": "説明",
  "searchAnswerProfiles.field.descriptionPlaceholder": "例: 経理規程の問い合わせに回答します",
  "searchAnswerProfiles.field.descriptionHelper":
    "検索・回答プロファイルの一覧・権限管理・RAG 検索で、用途を見分けるために表示します。",
  "searchAnswerProfiles.field.knowledgeBases": "参照するナレッジベース",
  "searchAnswerProfiles.field.knowledgeBasesHelper":
    "この検索・回答プロファイルへの質問が検索対象とするナレッジベースを選びます(1 件以上)。",
  "searchAnswerProfiles.query.title": "検索・回答設定",
  "searchAnswerProfiles.query.helper":
    "検索・回答プロファイルで上書きできる項目です。上書きしない項目は全体の既定（回答の検索と生成は「検索方法」、安全チェックは「安全チェック」の画面）を使います。",
  "searchAnswerProfiles.inherit": "グローバル既定を継承",
  "searchAnswerProfiles.override": "検索・回答プロファイルで上書き",
  "searchAnswerProfiles.actions.create": "作成",
  "searchAnswerProfiles.actions.save": "保存",
  "searchAnswerProfiles.actions.editNamed": "{name} を編集",
  "searchAnswerProfiles.actions.archive": "アーカイブ",
  "searchAnswerProfiles.actions.newView": "新規作成",
  "searchAnswerProfiles.list.aria": "検索・回答プロファイルの一覧",
  "searchAnswerProfiles.faq.loading": "登録済みQ&Aを読み込んでいます",
  // 知識の読み込みの失敗（応答に理由が無いとき）。空（0 件）と見せずに再試行を出す。
  "searchAnswerProfiles.faq.loadError": "登録済みQ&Aを読み込めませんでした。再試行してください。",
  "searchAnswerProfiles.faq.listAria": "登録済みQ&Aの一覧",
  "searchAnswerProfiles.faq.scrollLabel": "登録済みQ&Aの一覧。スクロールできます。",
  "searchAnswerProfiles.runtime.loading": "用語・同義語を読み込んでいます",
  "searchAnswerProfiles.runtime.loadError":
    "用語・同義語を読み込めませんでした。再試行してください。",
  "searchAnswerProfiles.domainKeywords.loadError":
    "ドメインキーワードを読み込めませんでした。再試行してください。",
  "searchAnswerProfiles.runtime.termsScrollLabel": "用語・同義語の一覧。スクロールできます。",
  "searchAnswerProfiles.list.scrollLabel": "検索・回答プロファイル一覧。スクロールできます。",
  "searchAnswerProfiles.loading": "検索・回答プロファイルを読み込んでいます",
  "searchAnswerProfiles.detail.loading": "検索・回答プロファイルを読み込んでいます",
  "searchAnswerProfiles.col.name": "名前",
  "searchAnswerProfiles.col.status": "状態",
  "searchAnswerProfiles.col.knowledgeBases": "参照 KB",
  "searchAnswerProfiles.col.updated": "更新日時",
  "searchAnswerProfiles.col.actions": "操作",
  "searchAnswerProfiles.filter.aria": "検索・回答プロファイルの状態で絞り込み",
  "searchAnswerProfiles.filter.all": "すべて",
  "searchAnswerProfiles.filter.active": "有効",
  "searchAnswerProfiles.filter.archived": "アーカイブ済み",
  "searchAnswerProfiles.search.placeholder": "名前・説明で検索",
  "searchAnswerProfiles.search.noResultsTitle": "検索に一致する検索・回答プロファイルがありません",
  "searchAnswerProfiles.search.noResultsHint": "検索語を変えるか、検索語をクリアしてください。",
  "searchAnswerProfiles.status.ACTIVE": "有効",
  "searchAnswerProfiles.status.ARCHIVED": "アーカイブ済み",
  "searchAnswerProfiles.empty.title": "検索・回答プロファイルがありません",
  "searchAnswerProfiles.empty.description": "ナレッジベースを束ねた検索・回答プロファイルを作成しましょう。",
  "searchAnswerProfiles.empty.restrictedDescription":
    "利用できる検索・回答プロファイルがありません。必要な場合は管理者に利用権限を依頼してください。",
  "searchAnswerProfiles.error.title": "検索・回答プロファイルを読み込めません",
  "searchAnswerProfiles.nameRequired": "名前を入力してください。",
  "searchAnswerProfiles.descriptionRequired": "説明を入力してください。",
  "searchAnswerProfiles.nameReserved": "DEFAULT は予約名のため使用できません。",
  "searchAnswerProfiles.knowledgeBasesRequired": "参照するナレッジベースを 1 件以上選んでください。",
  "searchAnswerProfiles.default.nameFixed": "DEFAULT の名前は変更できません。",
  "searchAnswerProfiles.default.knowledgeBaseFixed":
    "DEFAULT は DEFAULT ナレッジベースだけを参照します。追加・削除はできません。",
  "searchAnswerProfiles.default.archiveDisabled": "DEFAULT はアーカイブできません",
  "searchAnswerProfiles.toast.created": "検索・回答プロファイルを作成しました。",
  "searchAnswerProfiles.toast.updated": "検索・回答プロファイルを更新しました。",
  "searchAnswerProfiles.toast.archived": "検索・回答プロファイルをアーカイブしました。",
  "searchAnswerProfiles.error.create": "検索・回答プロファイルの作成に失敗しました。",
  "searchAnswerProfiles.error.update": "検索・回答プロファイルの更新に失敗しました。",
  "searchAnswerProfiles.error.archive": "検索・回答プロファイルのアーカイブに失敗しました。",
  "searchAnswerProfiles.confirm.archive.title": "検索・回答プロファイルをアーカイブしますか?",
  "searchAnswerProfiles.confirm.archive.description":
    "「{name}」をアーカイブします。参照先のナレッジベース・文書は削除されません。",
  "searchAnswerProfiles.scope.label": "検索・回答プロファイル",
  "searchAnswerProfiles.scope.required": "対象の検索・回答プロファイルを選択してください。",
  "searchAnswerProfiles.scope.noKnowledgeBases":
    "この検索・回答プロファイルには参照するナレッジベースがありません。検索・回答プロファイルの設定でナレッジベースを追加してください。",
  // 回答の末尾の窓口の案内（#2400）
  "searchAnswerProfiles.contact.title": "回答の末尾の窓口の案内",
  "searchAnswerProfiles.contact.helper":
    "回答の注意書き（システム設定）の窓口を、このプロファイルの回答だけ変えます。案内は「解決しない場合は、〈窓口〉へお問い合わせください。」で統一します。業務ガイドの「人への引き継ぎ」の窓口があれば、そちらを優先します。",
  "searchAnswerProfiles.contact.override": "窓口の上書き",
  "searchAnswerProfiles.contact.overrideHelper":
    "このプロファイルの業務の窓口の名前と連絡の方法（電話・URL など）を 1 行で書きます。空ならシステム設定の窓口を継承します。",
  "searchAnswerProfiles.contact.effective": "有効な窓口: {contact}（{source}）",
  "searchAnswerProfiles.contact.effectiveNone":
    "有効な窓口: なし（システム設定で回答の注意書きが無効のため、窓口の案内を出しません）",
  "searchAnswerProfiles.contact.source.profile": "このプロファイルの上書き",
  "searchAnswerProfiles.contact.source.system": "システム設定の窓口を継承",
  "searchAnswerProfiles.contact.sameAsSystem":
    "システム設定と同じ窓口です。空にすると、システム設定の窓口を継承します。",
  // 追加の指示（#5848）
  "searchAnswerProfiles.extraInstructions.title": "追加の指示",
  "searchAnswerProfiles.extraInstructions.helper":
    "このプロファイルの質問と回答に足す文を書きます。空の欄は何も足しません。",
  "searchAnswerProfiles.extraInstructions.questionSuffix": "質問に足す文",
  "searchAnswerProfiles.extraInstructions.questionSuffixPlaceholder": "例: 根拠の章の番号も答えてください。",
  "searchAnswerProfiles.extraInstructions.questionSuffixHelper":
    "この文をすべての質問の末尾に足して、検索と回答に使います。",
  "searchAnswerProfiles.extraInstructions.answerInstruction": "回答の指示に足す文",
  "searchAnswerProfiles.extraInstructions.answerInstructionPlaceholder": "例: 箇条書きで答えてください。",
  "searchAnswerProfiles.extraInstructions.answerInstructionHelper":
    "この文を回答の書き方の指示に足します。検索には使いません。",
  "searchAnswerProfiles.extraInstructions.tooLong":
    "{label}は {max} 文字以内で入力してください（現在 {count} 文字）。",
  "searchAnswerProfiles.clarification.title": "回答前の確認",
  "searchAnswerProfiles.clarification.helper":
    "チャットで曖昧な質問に回答する前に、業務ガイドの条件の確認事項を利用者に確かめるかを決めます。",
  "searchAnswerProfiles.clarification.policy": "曖昧な質問の扱い",
  "searchAnswerProfiles.clarification.policy.confirm": "確認してから回答する",
  "searchAnswerProfiles.clarification.policy.assume": "前提を示して回答する",
  "searchAnswerProfiles.clarification.policyHelper":
    "前提を示すときは確認事項を出さず、決まらない点を前提として示して回答します。",
} as const;
