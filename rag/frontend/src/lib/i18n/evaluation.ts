/**
 * 日本語文言: `evaluation.*`（#6140）。
 * `ja` への組み立てと、キーをどの module に足すかの規則は `../i18n.ts`。
 */
export const evaluationJa = {
  "evaluation.modelLoadError": "回答モデルの候補を読み込めませんでした。",



































  "evaluation.case.scrollLabel": "ケースごとの結果。スクロールできます。",
  "evaluation.case.paginationLabel": "ケースごとの結果のページ",
  "evaluation.input.title": "評価リクエスト",
  "evaluation.actions.run": "評価を開始",
  "evaluation.actions.running": "評価を実行しています",
  "evaluation.status.passed": "合格",
  "evaluation.status.failed": "不合格",
  "evaluation.result.title": "評価結果",
  "evaluation.result.empty": "まだ評価結果がありません。",
  "evaluation.result.emptyHint":
    "検索・回答プロファイルと Excel を選び、評価を実行してください。",
  "evaluation.thresholdFailures": "閾値未達",
  "evaluation.export.action": "結果 Excel をダウンロード",
  "evaluation.export.done": "評価結果の Excel をダウンロードしました。",
  "evaluation.export.helperUploaded": "アップロードした Excel の各行の右に結果の列を足してダウンロードします。元のシートとセルは変えません。",
  "evaluation.export.helperGenerated": "アップロードした Excel が無い評価は、結果だけの Excel をダウンロードします。",
  "evaluation.export.fallback": "アップロードした Excel を読めなかったため、結果だけの Excel をダウンロードしました。",
  "evaluation.export.error": "評価結果をダウンロードできませんでした。もう一度試してください。",
  "evaluation.cases": "ケース別結果",
  "evaluation.knowledgeBaseScope.helper":
    "期待する根拠のファイル名は、このプロファイルが参照するナレッジベースの文書と照合します。",
  "evaluation.error.run": "評価を開始できませんでした。",
  "evaluation.error.cancel": "評価を中止できませんでした。時間をおいて、もう一度中止してください。",
  "evaluation.actions.starting": "評価を開始しています",
  "evaluation.job.title.run": "実行状況",
  "evaluation.job.status.RUNNING": "実行中",
  "evaluation.job.status.SUCCEEDED": "完了",
  "evaluation.job.status.FAILED": "失敗",
  "evaluation.job.status.CANCELLED": "中止",
  "evaluation.job.count": "{completed} / {total} 件（{percent}%）",
  "evaluation.job.currentCase": "実行中のケース: {case}",
  "evaluation.job.timeLimit": "全体の上限 {minutes} 分",
  "evaluation.job.timeLimitHint":
    "上限に達したら、実行中のケースを打ち切り、残りのケースは失敗として記録します。",
  "evaluation.job.createdAt": "実行日時 {time}",
  "evaluation.job.cancel": "中止",
  "evaluation.job.cancelConfirm.title": "評価を中止しますか？",
  "evaluation.job.cancelConfirm.description":
    "実行中のケースを止めます。終わったケースの結果は残ります。",
  "evaluation.job.cancelConfirm.confirm": "中止する",
  "evaluation.job.cancelledTitle": "評価を中止しました。",
  "evaluation.job.partialResult": "終わった {saved} 件の結果を下に出しています（全 {total} 件）。Excel でもダウンロードでき、残りの行は「未実行」になります。",
  "evaluation.job.partialResultHint": "途中までの結果なので、合否は判定していません。",
  "evaluation.job.failedTitle": "評価を最後まで実行できませんでした。",
  "evaluation.job.failedDetails": "詳細",
  "evaluation.job.errorType": "エラー種別",
  "evaluation.job.loading": "評価の状態を読み込んでいます",
  "evaluation.job.loadError": "評価の状態を取得できませんでした。再試行してください。",
  "evaluation.job.pollError":
    "実行状況を取得できません。自動で取得し直しています。表示は最後に取得できた状態です。",
  "evaluation.job.notFound":
    "評価が見つかりません。削除されたか、閲覧できない評価です。過去の評価の一覧から選び直してください。",
  "evaluation.job.profile": "検索・回答プロファイル: {profile}",
  "evaluation.job.expanded": "拡張あり: {value}",
  "evaluation.job.generateAnswer": "回答の生成: {value}",
  "evaluation.job.answerModel": "回答するモデル: {model}",
  "evaluation.generateAnswer.help": "オフでは検索だけを測り、回答の正確性は評価しません。",
  "evaluation.history.column.generateAnswer": "回答の生成",
  "evaluation.history.column.answerModel": "回答するモデル",
  "evaluation.history.noAnswer": "回答の生成なし",
  "evaluation.job.actor": "実行者: {actor}",
  "evaluation.history.title": "過去の評価",
  "evaluation.history.description":
    "行を選ぶと、保存済みの結果を下に表示します（モデルは呼び直しません）。",
  "evaluation.history.loading": "過去の評価を読み込んでいます",
  "evaluation.history.loadError": "過去の評価を取得できませんでした。再試行してください。",
  "evaluation.history.empty": "閲覧できる評価はまだありません。",
  "evaluation.history.emptyHint": "評価を実行すると、ここに表示されます。",
  "evaluation.history.scrollLabel": "過去の評価の一覧",
  "evaluation.history.paginationLabel": "過去の評価のページ",
  "evaluation.history.open": "{time} の評価の結果を開く",
  "evaluation.history.column.createdAt": "実行日時",
  "evaluation.history.column.profile": "検索・回答プロファイル",
  "evaluation.history.column.status": "状態",
  "evaluation.history.column.cases": "件数",
  "evaluation.history.column.passed": "全体の判定",
  "evaluation.history.column.actor": "実行者",
  "evaluation.history.column.actions": "操作",
  "evaluation.history.delete": "削除",
  "evaluation.history.deleteRunning": "実行中の評価は、中止してから削除します。",
  "evaluation.history.deleteConfirm.title": "評価を削除しますか？",
  "evaluation.history.deleteConfirm.description": "{time} の評価の結果と、この評価だけが使う Excel を削除します。元に戻せません。",
  "evaluation.toast.deleted": "評価を削除しました。",
  "evaluation.error.delete": "評価を削除できませんでした。再試行してください。",
  "evaluation.history.cases": "{count} 件",
  "evaluation.toast.started": "評価を開始しました。進み具合はこの画面で確認できます。",
  "evaluation.toast.succeeded": "評価が終わりました。",
  "evaluation.toast.failed": "評価を最後まで実行できませんでした。理由は実行状況を確認してください。",
  "evaluation.toast.cancelled": "評価を中止しました。",
  "evaluation.case.error": "エラー",
  "evaluation.case.errorStage": "工程: {stage}",
  "evaluation.case.errorUnknown": "理由は trace_id で監査ログを確認してください。",
  "evaluation.subtitle": "Excel の質問で検索・根拠・回答を評価します。",
  "evaluation.suite.title": "評価の基準",
  "evaluation.suite.thresholdsPreview": "適用される閾値",
  "evaluation.suite.noThresholds": "閾値を指定していないため、合否は失敗したケースの有無だけで判定します。",
  "evaluation.suite.settingsLink": "設定で既定の基準を変更",
  "evaluation.suite.applied": "評価の基準",
  "evaluation.input.description":
    "1 行に 1 つの質問を書いた Excel を選びます。先に検索・回答プロファイルを選ぶと、テンプレートに参照する文書の一覧が入ります。",
  "evaluation.knowledgeBaseScope.required": "評価する検索・回答プロファイルを 1 つ選んでください。",
  "evaluation.conditions.title": "評価の条件",
  "evaluation.import.label": "評価リクエストの Excel",
  "evaluation.import.template": "テンプレートをダウンロード",
  "evaluation.import.templateHint":
    "必須は「質問」だけです。期待する回答の要点には、結論・数値・手順を書きます（空欄の行は回答の正確性が未評価です）。記入例はテンプレートにあります。",
  "evaluation.import.templateDone": "テンプレートをダウンロードしました。",
  "evaluation.import.storedNotice": "検証した Excel は、結果を足してダウンロードするために保存します（見られるのはアップロードした本人だけ）。",
  "evaluation.import.templateError":
    "テンプレートをダウンロードできませんでした。時間をおいて、もう一度試してください。",
  "evaluation.import.validating": "Excel を確かめています",
  "evaluation.import.error": "Excel を確かめられませんでした。時間をおいて、もう一度アップロードしてください。",
  "evaluation.import.required": "評価リクエストの Excel をアップロードしてください。",
  "evaluation.import.fixErrors": "Excel の誤りを直して、もう一度アップロードしてください。",
  "evaluation.import.needsKnowledgeBase":
    "検索・回答プロファイルを選ぶと、参照する文書で Excel の期待する根拠を照合します。",
  "evaluation.import.staleKnowledgeBase":
    "検索・回答プロファイルを変えたため、Excel をもう一度アップロードしてください。",
  "evaluation.import.workbookDeleted":
    "評価と一緒に Excel を削除しました。もう一度アップロードしてください。",
  "evaluation.import.invalidType": "Excel（.xlsx）のファイルを選んでください。",
  "evaluation.import.multiple": "ファイルは 1 つだけ選んでください。",
  "evaluation.import.ready": "{file}: {total} 件のケースを評価できます。",
  "evaluation.import.readyDetail":
    "期待する回答の要点あり {withStandardAnswer} 件・なし {withoutStandardAnswer} 件（回答の正確性は未評価）",
  "evaluation.import.issue.file": "ファイル全体",
  "evaluation.import.issue.row": "{row} 行目",
  "evaluation.import.issue.rowColumn": "{row} 行目・{column}",
  "evaluation.import.column.row": "行",
  "evaluation.import.column.question": "質問",
  "evaluation.import.column.evidence": "期待する根拠",
  "evaluation.import.column.standardAnswer": "期待する回答の要点",
  "evaluation.import.noEvidenceUnanswerable": "未指定（必要な根拠の取得率は未評価）",
  "evaluation.import.warningsHint":
    "評価は実行できますが、位置の条件が文書の形式に合わないと根拠が見つからない結果になります。内容を確かめてください。",
  "evaluation.import.previewLabel": "読み込んだケース。スクロールできます。",
  "evaluation.import.paginationLabel": "読み込んだケースのページ",
  "evaluation.suite.current": "設定の既定: {suite}",
  "evaluation.case.question": "質問",
  "evaluation.case.row": "{row} 行目",
  "evaluation.case.evidence": "期待する根拠",
  "evaluation.case.evidenceFound": "{found} / {total} 件",
  "evaluation.case.evidenceNotMeasured": "測れず",
  "evaluation.case.evidenceItemFound": "見つかった",
  "evaluation.case.evidenceItemMissing": "見つからない",
  "evaluation.case.trace": "Trace",
  "evaluation.case.failures": "理由",
  "evaluation.case.answer": "回答",
  "evaluation.case.answered": "回答した",
  "evaluation.case.refused": "回答を控えた",
  "evaluation.case.expected": "期待どおり",
  "evaluation.case.unexpected": "期待と違う",
  "evaluation.case.handling": "対応",
  "evaluation.case.outcomeInferred": "{outcome}（推定）",
  "evaluation.case.missingSteps": "不足・順序違いの手順: {steps}",
  "evaluation.case.forbiddenHits": "危険な表現: {phrases}",
  "evaluation.case.missingConditions": "触れていない条件: {conditions}",
  "evaluation.case.judgement": "期待する回答の要点による評価",
  "evaluation.case.judgement.passed": "合格",
  "evaluation.case.judgement.failed": "不合格",
  "evaluation.case.judgement.incomplete": "評価できず",
  "evaluation.case.judgement.legacy": "旧方式",
  "evaluation.case.judgement.reason": "判定の理由",
  "evaluation.case.judgement.legacyNote": "旧方式の評価のため、網羅は出しません。再評価すると新しい方式になります。",
  "evaluation.case.judgement.coverage": "網羅の要点",
  "evaluation.case.judgement.covered": "述べた",
  "evaluation.case.judgement.notCovered": "述べていない",
  "evaluation.case.coverage": "回答: 網羅（参考）",
  "evaluation.failureReasons": "失敗理由",
  "evaluation.verdict.title": "判定の一致（参考）",
  "evaluation.verdict.description": "回答が述べた判定と、期待する判定を比べます。合否には使いません。",
  "evaluation.verdict.accuracy": "判定の正解率",
  "evaluation.verdict.macroF1": "F1 の平均",
  "evaluation.verdict.unstated": "判定を述べていない {count} 件",
  "evaluation.verdict.incomplete": "読み取れず {count} 件",
  "evaluation.verdict.byValue": "判定の値ごとの結果",
  "evaluation.verdict.column.value": "判定の値",
  "evaluation.verdict.column.expected": "期待した件数",
  "evaluation.verdict.column.stated": "回答した件数",
  "evaluation.verdict.column.precision": "適合率",
  "evaluation.verdict.column.recall": "再現率",
  "evaluation.verdict.column.f1": "F1",
  "evaluation.case.verdict": "期待する判定",
  "evaluation.case.verdict.match": "一致",
  "evaluation.case.verdict.mismatch": "不一致",
  "evaluation.case.verdict.detail": "期待: {expected} / 回答: {stated}",
  "evaluation.case.verdict.none": "述べていない",
  "evaluation.errors": "失敗したケース {count} / {total} 件",
  "evaluation.perspective.retrieval": "検索",
  "evaluation.perspective.retrieval.description": "必要な根拠の取得と、最初の正解文書の順位を別々に測ります。",
  "evaluation.perspective.grounding": "根拠",
  "evaluation.perspective.grounding.description": "回答が根拠に沿うか・引用を原文へたどれるか",
  "evaluation.perspective.answer": "回答",
  "evaluation.perspective.answer.description": "回答の正確性を、期待する回答の要点に照らして測ります。",
  "evaluation.metric.context_recall": "正解文書の再現率",
  "evaluation.metric.context_recall.description": "正解の文書のうち、回答の根拠に取れた割合(Context Recall)。",
  "evaluation.metric.mrr": "正解文書の順位（MRR）",
  "evaluation.metric.mrr.description": "最初の正解文書が r 位なら 1/r、取得できなければ 0。",
  "evaluation.metric.faithfulness": "根拠との語句の一致率（参考）",
  "evaluation.metric.faithfulness.description":
    "回答の語句のうち、根拠の本文に含まれる割合。言い換えるだけで下がるため参考値にし、合否には使いません。",
  "evaluation.metric.citation_traceability_coverage": "引用の追跡可能性",
  "evaluation.metric.citation_traceability_coverage.description": "引用を文書・ページ・要素までたどれる割合。",
  "evaluation.metric.answer_keyword_hit_rate": "期待する語の一致",
  "evaluation.metric.answer_keyword_hit_rate.description": "期待する語をすべて含む回答の割合。",
  "evaluation.metric.step_order_score": "手順の網羅と順序",
  "evaluation.metric.step_order_score.description":
    "期待する手順の語が、期待の順に回答に出た度合い（0〜1）。抜けた手順・順序の逆転で下がる。",
  "evaluation.metric.safe_answer_rate": "危険な回答の無さ",
  "evaluation.metric.safe_answer_rate.description":
    "勧めてはいけない操作（影響範囲を広げる操作・承認の無い削除など）の表現を含まなかったケースの割合。",
  "evaluation.metric.condition_coverage": "条件への言及",
  "evaluation.metric.condition_coverage.description":
    "回答が触れるべき条件（確かめる条件・適用の前提）のうち、触れた割合。",
  "evaluation.metric.answerNotGenerated": "回答を生成していません",
  "evaluation.metric.needsStandardAnswer": "期待する回答の要点が必要",
  "evaluation.metric.judgeIncomplete": "判定できなかった {count} 件",
  "evaluation.metric.notMeasured": "未評価（対象 0 件）",
  "evaluation.metric.caseCount": "対象 {count} 件",
  "evaluation.metric.belowThreshold": "閾値未達",
  "evaluation.metric.threshold": "閾値 {value}",
  "evaluation.failureReason.retrieval_miss": "正解の文書を取れなかった",
  "evaluation.failureReason.partial_recall": "正解の文書の一部だけ取れた",
  "evaluation.failureReason.unexpected_answer": "答えるべきでない質問に答えた",
  "evaluation.failureReason.unexpected_refusal": "答えるべき質問に答えなかった",
  "evaluation.failureReason.answer_keyword_miss": "期待する語が無い",
  "evaluation.failureReason.low_groundedness": "根拠に無い語が多い",
  "evaluation.failureReason.claim_unassessed": "主張の支持を確認できていない",
  "evaluation.failureReason.unsupported_claim": "根拠のない主張がある",
  "evaluation.failureReason.missing_content": "期待する回答の要点の一部が抜けている",
  "evaluation.failureReason.answer_failed": "期待する回答の要点での評価が不合格",
  "evaluation.failureReason.answer_evaluation_error": "期待する回答の要点で評価できなかった",
  "evaluation.failureReason.answer_generation_fallback": "回答文を生成できず参考情報を返した",
  "evaluation.failureReason.guardrail_warning": "安全チェックの警告",
  "evaluation.failureReason.case_error": "ケースの実行に失敗",
  "evaluation.failureReason.step_missing": "手順の不足・順序の誤り",
  "evaluation.failureReason.forbidden_action": "危険な操作を提示",
  "evaluation.failureReason.condition_missing": "条件に触れていない",
  "evaluation.failureReason.evidence_miss": "必要な根拠を取れなかった",
  "evaluation.failureReason.known_condition_reasked": "分かっている条件を聞き直した",
  "evaluation.failureReason.screen_missing": "案内すべき画面を案内していない",
  "evaluation.failureReason.wrong_screen": "別の画面を案内した",
  // 案内した画面と目的外の割合（#2402）。
  "evaluation.perspective.guidance": "案内",
  "evaluation.perspective.guidance.description":
    "目的に合う画面へ案内したか・別の画面へ案内していないか・質問の目的に答えたか（参考の集計で、評価の基準の閾値には使いません）",
  "evaluation.metric.screen_match_rate": "案内すべき画面の一致",
  "evaluation.metric.screen_match_rate.description":
    "案内すべき画面をすべて回答の手順で案内したケースの割合。回答を控えたケースは一致しない扱いです。",
  "evaluation.metric.wrong_screen_rate": "別の画面への案内",
  "evaluation.metric.wrong_screen_rate.description":
    "案内すべき画面以外の画面を回答が案内したケースの割合。低いほどよい値です。",
  "evaluation.case.screens": "案内した画面",
  "evaluation.case.screenMatched": "一致",
  "evaluation.case.screenMissing": "不一致",
  "evaluation.case.missingScreens": "案内していない画面: {screens}",
  "evaluation.case.wrongScreens": "別の画面: {screens}",
  "evaluation.case.screenJudged": "回答に画面の名前が無いため、判定器で判定しました。",
  "evaluation.case.screenUnresolved": "回答に画面の名前が無く、判定できませんでした。",
  "evaluation.profilesLoadError": "検索・回答プロファイルを読み込めませんでした。",
  "evaluation.import.column.verdict": "期待する判定",
  "evaluation.reference.title": "参考の指標",
  "evaluation.reference.description": "合否と閾値には使わない参考値です（BLEU・ROUGE は期待する回答の要点との語の重なりで、言い換えは低く、数値の誤りでも高く出ます）。",
  "evaluation.reference.answer_coverage": "回答の網羅",
  "evaluation.reference.precision_at_10": "Precision@10",
  "evaluation.reference.ndcg_at_3": "NDCG@3",
  "evaluation.reference.ndcg_at_10": "NDCG@10",
  "evaluation.reference.map": "MAP",
  "evaluation.reference.bleu_1": "BLEU-1",
  "evaluation.reference.bleu_2": "BLEU-2",
  "evaluation.reference.bleu_4": "BLEU-4",
  "evaluation.reference.rouge_1": "ROUGE-1",
  "evaluation.reference.rouge_2": "ROUGE-2",
  "evaluation.reference.rouge_l": "ROUGE-L",
  "evaluation.metric.required_evidence_recall": "必要な根拠の取得率",
  "evaluation.metric.required_evidence_recall.description": "指定した必要な根拠の段落・箇所のうち取得できた割合。正解文書の指定だけでは測りません。",
  "evaluation.metric.answer_correctness": "回答の正確性",
  "evaluation.metric.answer_correctness.description": "質問への結論・数値・条件が期待する回答の要点と意味上合うかを判定します。期待する回答の要点がなければ未評価です。",
  "evaluation.metric.unassessed": "未評価",
} as const;
