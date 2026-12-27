"""NL2SQL の API ごとの、監査ログに残す操作の名前（#7231）。

3 製品で同じ API の分は `pr_system_settings.audit_log.events`。更新系の API を足したら、ここに
操作の名前か、状態を変えない API の `NOT_RECORDED` を足す（`tests/test_audit_events.py` が確認）。
画面の名前は左のナビと同じにする。SQL と質問の本文は残さない。
"""

from __future__ import annotations

from pr_system_settings.audit_log.events import NOT_RECORDED, AuditEvents, audit_events, operation

_CHAT = "チャット"
_QUERY = "SQL 生成"
_DIRECT = "SELECT SQL を実行"
_REVERSE = "SQL から質問を生成"
_DB_CHAT = "DB 管理チャット"
_ADMIN_SQL = "管理 SQL を実行"
_TABLES = "テーブルの管理"
_VIEWS = "ビューの管理"
_DATA = "データの管理"
_COMMENTS = "コメント管理"
_ANNOTATIONS = "アノテーション管理"
_TERMS = "用語・同義語"
_RULES = "共通ルール"
_SAMPLE = "サンプルデータ管理"
_EVALUATION = "SQL 生成評価"
_FEEDBACK = "フィードバック管理"
_PROFILES = "業務プロファイル"
_ONTOLOGY = "オントロジー構築"
_CLASSIFIER = "質問分類モデル管理"
_DEEPSEC = "Deep Data Security"
_SYSTEM_TABLES = "システムテーブル"

_SESSION = "/nl2sql/query-sessions/{session_id}"
_DB_CHAT_ITEM = "/nl2sql/db-admin-chat/conversations/{conversation_id}"
_PROFILE = "/nl2sql/profiles/{profile_id}"
_DB_PROFILE = "/nl2sql/select-ai/db-profiles/{profile_name}"

_PRODUCT_EVENTS: AuditEvents = {
    # ---- AI 活用 ----
    ("POST", "/chat-attachments"): operation(_CHAT, "ファイルを添付"),
    ("DELETE", "/chat-attachments/{attachment_id}"): operation(_CHAT, "添付を削除"),
    ("PATCH", "/nl2sql/chats/{conversation_id}"): operation(_CHAT, "会話の名前を変更"),
    ("DELETE", "/nl2sql/chats/{conversation_id}"): operation(_CHAT, "会話を削除"),
    # 会話の名前・本文は残さない（#7302）。
    ("GET", "/nl2sql/chats/{conversation_id}/export"): operation(_CHAT, "会話をダウンロード"),
    ("GET", "/nl2sql/chats/{conversation_id}/turns/{job_id}/export"): operation(
        _CHAT, "回答をダウンロード"
    ),
    # 表示する分岐を選ぶだけ（質問・回答は変えない）。
    ("POST", "/nl2sql/chats/{conversation_id}/branch"): NOT_RECORDED,
    ("POST", "/nl2sql/chats/search"): NOT_RECORDED,
    ("POST", "/nl2sql/db-admin-chat/conversations/search"): NOT_RECORDED,
    ("POST", "/nl2sql/jobs"): operation(_QUERY, "質問を送信"),
    ("POST", "/nl2sql/jobs/{job_id}/cancel"): operation(_QUERY, "SQL の生成・実行を中止"),
    ("POST", "/nl2sql/jobs/{job_id}/execute"): operation(_CHAT, "生成した SQL を実行"),
    # 実行した結果の受け取り（実行は上の 1 件）。
    ("POST", "/nl2sql/jobs/{job_id}/execution-result"): NOT_RECORDED,
    ("POST", "/nl2sql/preview"): operation(_QUERY, "SQL を生成"),
    ("POST", "/nl2sql/execute"): operation(_DIRECT, "SQL を実行"),
    ("POST", "/nl2sql/analyze"): NOT_RECORDED,
    ("POST", "/nl2sql/rewrite"): NOT_RECORDED,
    ("POST", "/nl2sql/recommend-profile"): NOT_RECORDED,
    ("POST", "/nl2sql/similar-history"): NOT_RECORDED,
    ("POST", "/nl2sql/ontology/profile-recommendations"): NOT_RECORDED,
    ("POST", "/nl2sql/ontology/profile-recommendations/{recommendation_id}/confirm"): NOT_RECORDED,
    ("POST", "/nl2sql/query-sessions"): operation(_QUERY, "質問を送信"),
    ("POST", f"{_SESSION}/apply"): NOT_RECORDED,
    ("POST", f"{_SESSION}/cancel"): operation(_QUERY, "SQL の生成・実行を中止"),
    ("POST", f"{_SESSION}/clarification-answers"): operation(_QUERY, "確認に回答"),
    ("POST", f"{_SESSION}/confirm-sql"): operation(_QUERY, "SQL を確定"),
    ("POST", f"{_SESSION}/execute"): operation(_QUERY, "生成した SQL を実行"),
    ("POST", f"{_SESSION}/generate-sql"): operation(_QUERY, "SQL を生成"),
    ("POST", f"{_SESSION}/improvement-proposal"): operation(_QUERY, "改善の提案を作成"),
    ("PATCH", f"{_SESSION}/intent"): operation(_QUERY, "質問の解釈を修正"),
    ("POST", "/nl2sql/feedback"): operation(_QUERY, "回答を評価"),
    ("DELETE", "/nl2sql/feedback/{history_id}"): operation(_QUERY, "回答の評価を取り消す"),
    ("POST", "/nl2sql/reverse"): operation(_REVERSE, "説明を生成"),
    ("POST", "/nl2sql/reverse/deep"): operation(_REVERSE, "説明を生成"),
    ("POST", "/nl2sql/reverse/sql"): operation(_REVERSE, "SQL を生成"),
    ("POST", "/nl2sql/reverse/question-sql"): operation(_REVERSE, "SQL を生成"),
    # ---- データ準備 ----
    ("PATCH", _DB_CHAT_ITEM): operation(_DB_CHAT, "会話の名前を変更"),
    ("DELETE", _DB_CHAT_ITEM): operation(_DB_CHAT, "会話を削除"),
    ("GET", f"{_DB_CHAT_ITEM}/export"): operation(_DB_CHAT, "会話をダウンロード"),
    ("GET", f"{_DB_CHAT_ITEM}/turns/{{turn_id}}/export"): operation(_DB_CHAT, "回答をダウンロード"),
    ("POST", "/nl2sql/db-admin-chat/generate"): operation(_DB_CHAT, "質問を送信"),
    ("POST", "/nl2sql/db-admin-chat/execute"): operation(_DB_CHAT, "SQL を実行"),
    ("PUT", f"{_DB_CHAT_ITEM}/turns/{{turn_id}}/plan"): operation(_DB_CHAT, "SQL を修正"),
    ("POST", f"{_DB_CHAT_ITEM}/turns/{{turn_id}}/analyze-error"): NOT_RECORDED,
    ("POST", "/nl2sql/db-admin/execute"): operation(_ADMIN_SQL, "管理 SQL を実行"),
    # 6 つの画面が共有する、定義・データの変更の実行。
    ("POST", "/nl2sql/db-admin/statements"): operation(_ADMIN_SQL, "定義・データの SQL を実行"),
    ("POST", "/nl2sql/db-admin/analyze-error"): NOT_RECORDED,
    ("POST", "/nl2sql/db-admin/extract-join-where"): NOT_RECORDED,
    ("POST", "/nl2sql/db-admin/preview-data"): NOT_RECORDED,
    ("POST", "/nl2sql/db-admin/preview-data/export.xlsx"): operation(_DATA, "データを出力"),
    ("GET", "/nl2sql/db-admin/tables/{table_name}/export.xlsx"): operation(
        _TABLES, "テーブルの定義を出力"
    ),
    ("GET", "/nl2sql/db-admin/views/{view_name}/export.xlsx"): operation(
        _VIEWS, "ビューの定義を出力"
    ),
    ("POST", "/nl2sql/db-admin/drop-table"): operation(_TABLES, "テーブルを削除"),
    ("POST", "/nl2sql/db-admin/drop-view"): operation(_VIEWS, "ビューを削除"),
    ("POST", "/nl2sql/db-admin/truncate-table"): operation(_DATA, "テーブルのデータを全削除"),
    ("POST", "/nl2sql/db-admin/import-tabular"): operation(_DATA, "データを取り込み"),
    ("POST", "/nl2sql/db-admin/upload-csv"): operation(_DATA, "データを取り込み"),
    ("POST", "/nl2sql/comments/apply"): operation(_COMMENTS, "コメントを適用"),
    ("POST", "/nl2sql/comments/generate-sql"): NOT_RECORDED,
    ("POST", "/nl2sql/comments/suggest"): NOT_RECORDED,
    ("POST", "/nl2sql/annotations/apply"): operation(_ANNOTATIONS, "アノテーションを適用"),
    ("POST", "/nl2sql/annotations/generate"): NOT_RECORDED,
    ("POST", "/nl2sql/annotations/generate-sql"): NOT_RECORDED,
    ("POST", "/nl2sql/domains/generate-sql"): NOT_RECORDED,
    ("POST", "/nl2sql/domains/inventory"): NOT_RECORDED,
    ("POST", "/nl2sql/metadata-inputs"): operation(_COMMENTS, "表の情報を取得"),
    ("PUT", "/nl2sql/metadata-inputs/sampling-rules"): operation(_COMMENTS, "値の採取の設定を保存"),
    ("POST", "/nl2sql/legacy-learning-material/terms/import"): operation(_TERMS, "取り込み"),
    ("GET", "/nl2sql/legacy-learning-material/terms/export.xlsx"): operation(_TERMS, "出力"),
    ("POST", "/nl2sql/legacy-learning-material/rules/import"): operation(_RULES, "取り込み"),
    ("GET", "/nl2sql/legacy-learning-material/rules/export.xlsx"): operation(_RULES, "出力"),
    ("POST", "/nl2sql/sample-data/import"): operation(_SAMPLE, "サンプルデータを作成"),
    ("POST", "/nl2sql/sample-data/delete"): operation(_SAMPLE, "サンプルデータを削除"),
    ("POST", "/nl2sql/synthetic-data/generate"): operation(_SAMPLE, "合成データの生成を開始"),
    ("POST", "/nl2sql/synthetic-data/runs"): operation(_SAMPLE, "合成データの生成を開始"),
    ("POST", "/nl2sql/synthetic-data/runs/{run_id}/apply"): operation(_SAMPLE, "合成データを反映"),
    ("POST", "/nl2sql/synthetic-data/runs/{run_id}/discard"): operation(
        _SAMPLE, "合成データを破棄"
    ),
    ("POST", "/schema/refresh-jobs"): operation(_TABLES, "スキーマの情報を更新"),
    # ---- 改善・運用 ----
    ("POST", "/nl2sql/quality-evaluations"): operation(_EVALUATION, "評価を開始"),
    ("DELETE", "/nl2sql/quality-evaluations/{job_id}"): operation(_EVALUATION, "評価を削除"),
    ("POST", "/nl2sql/quality-evaluations/{job_id}/cancel"): operation(_EVALUATION, "評価を中止"),
    ("GET", "/nl2sql/quality-evaluations/{job_id}/results.xlsx"): operation(
        _EVALUATION, "評価の結果を出力"
    ),
    ("POST", "/nl2sql/feedback/admin-review"): operation(_FEEDBACK, "管理者の評価を保存"),
    ("PATCH", "/nl2sql/feedback-config"): operation(_FEEDBACK, "設定を保存"),
    ("POST", "/nl2sql/feedback-entries/delete"): operation(_FEEDBACK, "フィードバックを削除"),
    ("POST", "/nl2sql/feedback-index/clear"): operation(_FEEDBACK, "索引を消去"),
    ("POST", "/nl2sql/feedback-index/rebuild"): operation(_FEEDBACK, "索引を再構築"),
    ("POST", "/nl2sql/demo/learning"): operation(_FEEDBACK, "検証用のデータを登録"),
    ("POST", "/nl2sql/profiles"): operation(_PROFILES, "業務プロファイルを登録"),
    ("PATCH", _PROFILE): operation(_PROFILES, "業務プロファイルを更新"),
    ("DELETE", _PROFILE): operation(_PROFILES, "業務プロファイルを削除"),
    ("POST", f"{_PROFILE}/archive"): operation(_PROFILES, "業務プロファイルをアーカイブ"),
    ("POST", f"{_PROFILE}/restore"): operation(_PROFILES, "業務プロファイルを復元"),
    ("POST", f"{_PROFILE}/learning-material/import"): operation(_PROFILES, "学習素材を取り込み"),
    ("GET", f"{_PROFILE}/learning-material/export.xlsx"): operation(_PROFILES, "学習素材を出力"),
    ("POST", f"{_PROFILE}/select-ai-profile"): operation(_PROFILES, "Select AI Profile を作成"),
    ("POST", f"{_PROFILE}/oracle-sync-jobs"): operation(_PROFILES, "Oracle への反映を開始"),
    ("POST", "/nl2sql/oracle-sync-jobs/{job_id}/retry"): operation(
        _PROFILES, "Oracle への反映をやり直す"
    ),
    ("PATCH", f"{_PROFILE}/semantic-layer/draft"): operation(_PROFILES, "意味の定義を保存"),
    ("POST", f"{_PROFILE}/semantic-layer/prepare"): operation(_PROFILES, "意味の定義を準備"),
    (
        "POST",
        f"{_PROFILE}/semantic-layer/preparations/{{preparation_id}}/validate-data",
    ): operation(_PROFILES, "意味の定義をデータで確認"),
    ("POST", f"{_PROFILE}/semantic-layer/publish"): operation(_PROFILES, "意味の定義を公開"),
    ("POST", f"{_PROFILE}/ontology-context/search"): NOT_RECORDED,
    ("PATCH", f"{_PROFILE}/ontology-view"): operation(_ONTOLOGY, "表示する範囲を保存"),
    ("POST", f"{_PROFILE}/ontology-view/materialize"): operation(_ONTOLOGY, "範囲を反映"),
    ("POST", f"{_PROFILE}/ontology-build"): operation(_ONTOLOGY, "構築を開始"),
    ("DELETE", f"{_PROFILE}/ontology-source-documents/{{source_document_id}}"): operation(
        _ONTOLOGY, "資料を削除"
    ),
    ("POST", "/nl2sql/ontology-build/{job_id}/cancel"): operation(_ONTOLOGY, "構築を中止"),
    ("POST", "/nl2sql/ontology-build/{job_id}/retry"): operation(_ONTOLOGY, "構築をやり直す"),
    ("POST", "/nl2sql/ontology/proposals/batch-accept"): operation(_ONTOLOGY, "提案をまとめて承認"),
    ("POST", "/nl2sql/ontology/proposals/{proposal_id}/accept"): operation(_ONTOLOGY, "提案を承認"),
    ("POST", "/nl2sql/ontology/proposals/{proposal_id}/reject"): operation(_ONTOLOGY, "提案を却下"),
    ("POST", "/nl2sql/ontology/revisions/{revision_id}/drafts"): operation(
        _ONTOLOGY, "下書きを作成"
    ),
    ("POST", "/nl2sql/classifier/predict"): NOT_RECORDED,
    ("POST", "/nl2sql/classifier/train"): operation(_CLASSIFIER, "モデルを学習"),
    ("POST", "/nl2sql/classifier/model/import"): operation(_CLASSIFIER, "モデルを取り込み"),
    ("POST", "/nl2sql/classifier/models/import"): operation(_CLASSIFIER, "モデルを取り込み"),
    ("POST", "/nl2sql/classifier/training-data/import"): operation(
        _CLASSIFIER, "学習データを取り込み"
    ),
    ("POST", "/nl2sql/classifier/training-data/from-feedback"): operation(
        _CLASSIFIER, "フィードバックを学習データに追加"
    ),
    ("GET", "/nl2sql/classifier/training-data/export.xlsx"): operation(
        _CLASSIFIER, "学習データを出力"
    ),
    ("PATCH", "/nl2sql/classifier/training-data/{example_id}"): operation(
        _CLASSIFIER, "学習データを更新"
    ),
    ("DELETE", "/nl2sql/classifier/training-data/{example_id}"): operation(
        _CLASSIFIER, "学習データを削除"
    ),
    # ---- Select AI の資産 ----
    ("POST", "/nl2sql/select-ai/profiles/refresh"): operation(_PROFILES, "Select AI を更新"),
    ("POST", "/nl2sql/select-ai/profiles/import-json"): operation(
        _PROFILES, "Select AI Profile を取り込み"
    ),
    ("GET", "/nl2sql/select-ai/profiles/export.json"): operation(
        _PROFILES, "Select AI Profile を出力"
    ),
    ("POST", "/nl2sql/select-ai/assets/cleanup"): operation(_PROFILES, "Select AI の資産を削除"),
    ("POST", "/nl2sql/select-ai/db-profiles"): operation(_PROFILES, "Select AI Profile を登録"),
    ("PATCH", _DB_PROFILE): operation(_PROFILES, "Select AI Profile を更新"),
    ("POST", f"{_DB_PROFILE}/drop"): operation(_PROFILES, "Select AI Profile を削除"),
    ("POST", "/nl2sql/select-ai/db-profiles/refresh-jobs"): operation(
        _PROFILES, "Select AI Profile の一覧を再取得"
    ),
    ("POST", "/nl2sql/select-ai/feedback/add"): operation(
        _FEEDBACK, "Select AI のフィードバックを追加"
    ),
    ("POST", "/nl2sql/select-ai/feedback/delete"): operation(
        _FEEDBACK, "Select AI のフィードバックを削除"
    ),
    ("POST", "/nl2sql/select-ai/feedback/vector-index"): operation(
        _FEEDBACK, "Select AI の索引の設定を保存"
    ),
    ("POST", "/nl2sql/select-ai-agent/assets/refresh"): operation(
        _PROFILES, "Select AI Agent を更新"
    ),
    ("POST", "/nl2sql/select-ai-agent/assets/cleanup"): operation(
        _PROFILES, "Select AI Agent の資産を削除"
    ),
    ("POST", "/nl2sql/select-ai-agent/conversations/create"): operation(
        _PROFILES, "Select AI Agent の会話を作成"
    ),
    ("POST", "/nl2sql/select-ai-agent/run-team"): operation(_PROFILES, "Select AI Agent を実行"),
    ("POST", "/nl2sql/select-ai-agent/run-tool"): operation(
        _PROFILES, "Select AI Agent のツールを実行"
    ),
    # ---- 権限と設定 ----
    ("PUT", "/security/roles/{role_id}/permissions"): operation("権限管理", "ロールの権限を保存"),
    ("PATCH", "/security/deepsec/config"): operation(_DEEPSEC, "設定を保存"),
    ("POST", "/security/deepsec/config/sync-password"): operation(_DEEPSEC, "パスワードを同期"),
    ("PATCH", "/security/deepsec/data-entitlements/{role_id}"): operation(
        _DEEPSEC, "データの権限を保存"
    ),
    ("POST", "/security/deepsec/data-entitlements/{role_id}/apply"): operation(
        _DEEPSEC, "データの権限を適用"
    ),
    ("POST", "/security/deepsec/data-entitlements/{role_id}/preview"): NOT_RECORDED,
    ("POST", "/security/deepsec/plan/{version}/reset"): operation(_DEEPSEC, "構成をやり直す"),
    ("POST", "/security/deepsec/plan/{version}/steps/{step_no}/apply"): operation(
        _DEEPSEC, "構成の手順を適用"
    ),
    ("POST", "/security/deepsec/verify"): operation(_DEEPSEC, "構成を確認"),
    ("POST", "/nl2sql/persistence/recover"): operation(_SYSTEM_TABLES, "保存先を復旧"),
    ("POST", "/settings/database/password/reveal"): operation("データベース", "パスワードを表示"),
    ("POST", "/settings/database/select-ai-credential"): operation(
        "Select AI Credential", "資格証明を登録"
    ),
}

AUDIT_EVENTS = audit_events(_PRODUCT_EVENTS)
