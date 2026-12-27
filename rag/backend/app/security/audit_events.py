"""RAG の API ごとの、監査ログに残す操作の名前（#7231）。

3 製品で同じ API の分は `pr_system_settings.audit_log.events`。更新系の API を足したら、ここに
操作の名前か、状態を変えない API の `NOT_RECORDED` を足す（`tests/test_audit_events.py` が確認）。
画面の名前は左のナビと同じにする。
"""

from __future__ import annotations

from pr_system_settings.audit_log.events import (
    NOT_RECORDED,
    AuditEvents,
    audit_events,
    download,
    operation,
)

_CHAT = "チャット"
_SEARCH = "RAG 検索"
_WIKI = "Wiki 検索"
_GRAPH = "Graph 検索"
_PERSONAL = "個人用の資料"
_UPLOAD = "文書アップロード"
_DOCUMENTS = "文書インデックス"
_CATEGORIES = "文書の分類"
_KB = "ナレッジベース"
_PROFILES = "検索・回答プロファイル"
_EVALUATION = "品質評価"
_FEEDBACK = "フィードバック"
_LANGUAGE = "言語資源"
_PARSING = "文書解析"
_RETRIEVAL = "検索方法"
_PROMPTS = "回答プロンプト"
_CREDENTIAL = "Graph Credential"
_SERVICES = "サービス"
_ACCOUNT = "アカウント"
_MODEL = "モデル"

_DOCUMENT = "/documents/{document_id}"
_RECIPE = f"{_DOCUMENT}/recipes/{{recipe_id}}"
_KB_ITEM = "/knowledge-bases/{knowledge_base_id}"
_PROFILE = "/search-answer-profiles/{search_answer_profile_id}"
_GUIDES = f"{_PROFILE}/support-guides"
_GUIDE = f"{_GUIDES}/{{guide_id}}"

_PRODUCT_EVENTS: AuditEvents = {
    # ---- AI 活用 ----
    ("POST", "/chat-attachments"): operation(_CHAT, "ファイルを添付"),
    ("DELETE", "/chat-attachments/{attachment_id}"): operation(_CHAT, "添付を削除"),
    # 会話の行を用意するだけ（質問の送信のときに自動で作る）。
    ("POST", "/chat/conversations"): NOT_RECORDED,
    ("POST", "/chat/conversations/search"): NOT_RECORDED,
    ("PATCH", "/chat/conversations/{conversation_id}"): operation(_CHAT, "会話の名前を変更"),
    ("DELETE", "/chat/conversations/{conversation_id}"): operation(_CHAT, "会話を削除"),
    # 会話の名前・本文は残さない（#7302）。
    ("GET", "/chat/conversations/{conversation_id}/export"): operation(_CHAT, "会話をダウンロード"),
    (
        "GET",
        "/chat/conversations/{conversation_id}/messages/{assistant_message_id}/export",
    ): operation(_CHAT, "回答をダウンロード"),
    ("POST", "/chat/conversations/{conversation_id}/excluded-documents/restore"): operation(
        _CHAT, "外した資料を戻す"
    ),
    # 表示する分岐を選ぶだけ（質問・回答は変えない）。
    ("POST", "/chat/conversations/{conversation_id}/branch"): NOT_RECORDED,
    ("POST", "/chat/conversations/{conversation_id}/messages/stream"): operation(
        _CHAT, "質問を送信"
    ),
    ("POST", "/chat/conversations/{conversation_id}/messages/{message_id}/cancel"): operation(
        _CHAT, "回答の作成を停止"
    ),
    ("POST", "/search"): operation(_SEARCH, "検索を実行"),
    ("POST", "/search/stream"): operation(_SEARCH, "検索を実行"),
    # 個人用の資料（ファイル名は残さない。#7274）。
    ("POST", "/personal-documents"): operation(_PERSONAL, "資料を登録"),
    ("POST", "/personal-documents/{document_id}/ingestion"): operation(
        _PERSONAL, "資料をもう一度取り込む"
    ),
    ("DELETE", "/personal-documents/{document_id}"): operation(_PERSONAL, "資料を削除"),
    ("POST", "/feedback"): operation(_CHAT, "回答を評価"),
    # 本人の回答の書き方（内容は残さない。#7304）。
    ("PUT", "/account/answer-style/enabled"): operation(_ACCOUNT, "回答の書き方を使うかを変更"),
    ("PUT", "/account/answer-style"): operation(_ACCOUNT, "回答の書き方を保存"),
    ("POST", "/account/answer-style/auto"): operation(_ACCOUNT, "回答の書き方を自動に戻す"),
    ("DELETE", "/account/answer-style"): operation(_ACCOUNT, "回答の書き方を消す"),
    ("PUT", "/settings/answer-style"): operation(_MODEL, "利用者に合わせた回答の設定を保存"),
    ("POST", "/wiki-search/profiles/{scope_id}/search/stream"): operation(_WIKI, "検索を実行"),
    # ページ送りと、図に出す隣・関係の読み出し。
    ("POST", "/wiki-search/profiles/{scope_id}/search"): NOT_RECORDED,
    ("POST", "/wiki-search/profiles/{scope_id}/connections"): NOT_RECORDED,
    ("POST", "/wiki-search/profiles/{scope_id}/neighborhood"): NOT_RECORDED,
    ("POST", "/graph/search"): operation(_GRAPH, "検索を実行"),
    ("POST", "/graph/neighbors"): NOT_RECORDED,
    ("POST", "/graph/paths"): NOT_RECORDED,
    # ---- ナレッジ構築: 文書 ----
    ("POST", "/documents/upload"): operation(_UPLOAD, "文書をアップロード"),
    ("POST", "/documents/batch-upload"): operation(_UPLOAD, "文書をまとめてアップロード"),
    ("GET", f"{_DOCUMENT}/content"): download(_DOCUMENTS, "文書のファイルを取得"),
    ("GET", f"{_RECIPE}/content"): download(_DOCUMENTS, "文書のファイルを取得"),
    # Agent の画面の、根拠の原文のダウンロード（署名つき URL）。
    ("GET", "/source-previews/{token}/content"): download(_DOCUMENTS, "文書のファイルを取得"),
    # 業務 Agent・外部の MCP クライアントの、文書の原本の取得（署名つき URL。#7268）。
    ("GET", "/mcp"): download(_DOCUMENTS, "文書のファイルを取得"),
    ("GET", f"{_RECIPE}/extraction-export"): download(_DOCUMENTS, "抽出の結果を出力"),
    ("DELETE", _DOCUMENT): operation(_DOCUMENTS, "文書を削除"),
    ("PUT", f"{_DOCUMENT}/classification"): operation(_DOCUMENTS, "分類と有効期間を保存"),
    ("POST", "/documents/classifications/bulk"): operation(_DOCUMENTS, "分類をまとめて変更"),
    ("PUT", f"{_DOCUMENT}/superseded-by"): operation(_DOCUMENTS, "新しい版の文書を設定"),
    ("PUT", f"{_DOCUMENT}/knowledge-bases"): operation(_DOCUMENTS, "所属ナレッジベースを変更"),
    ("POST", f"{_DOCUMENT}/summary"): operation(_DOCUMENTS, "要約を作り直す"),
    ("PUT", f"{_DOCUMENT}/sections"): operation(_DOCUMENTS, "章節を保存"),
    ("DELETE", f"{_DOCUMENT}/sections"): operation(_DOCUMENTS, "章節の修正を取り消す"),
    ("POST", f"{_DOCUMENT}/sections/revisions/{{revision_no}}/restore"): operation(
        _DOCUMENTS, "章節の前の版を復元"
    ),
    ("POST", f"{_DOCUMENT}/text-window"): NOT_RECORDED,
    ("POST", f"{_DOCUMENT}/ingestion-jobs"): operation(_DOCUMENTS, "取込を開始"),
    ("POST", f"{_DOCUMENT}/ingestion-segments/retry"): operation(_DOCUMENTS, "取込をやり直す"),
    ("POST", "/documents/ingestion-jobs/bulk"): operation(_DOCUMENTS, "取込をまとめて開始"),
    ("POST", "/documents/ingestion-jobs/drain"): operation(_UPLOAD, "待機中の取込を再開"),
    ("POST", "/documents/ingestion-jobs/{job_id}/cancel"): operation(_DOCUMENTS, "取込を中止"),
    ("POST", "/documents/ingestion-jobs/{job_id}/retry"): operation(_DOCUMENTS, "取込をやり直す"),
    ("POST", f"{_DOCUMENT}/recipes"): operation(_DOCUMENTS, "処理レシピを追加"),
    ("PUT", _RECIPE): operation(_DOCUMENTS, "処理レシピを保存"),
    ("DELETE", _RECIPE): operation(_DOCUMENTS, "処理レシピを削除"),
    ("POST", f"{_RECIPE}/approve"): operation(_DOCUMENTS, "工程を承認"),
    ("POST", f"{_RECIPE}/chunk-preview"): NOT_RECORDED,
    ("POST", f"{_RECIPE}/text-window"): NOT_RECORDED,
    ("PATCH", f"{_RECIPE}/review-edits"): operation(_DOCUMENTS, "抽出の修正を保存"),
    ("POST", f"{_RECIPE}/extraction-revisions/{{revision_no}}/restore"): operation(
        _DOCUMENTS, "抽出の前の版を復元"
    ),
    ("POST", f"{_RECIPE}/ingestion-jobs"): operation(_DOCUMENTS, "取込を開始"),
    ("POST", f"{_RECIPE}/versions/{{chunk_set_id}}/activate"): operation(
        _DOCUMENTS, "検索に使う版を切り替え"
    ),
    ("DELETE", f"{_RECIPE}/versions/{{chunk_set_id}}"): operation(_DOCUMENTS, "確認待ちの版を破棄"),
    # ---- ナレッジ構築: 分類・ナレッジベース・プロファイル ----
    ("POST", "/document-categories"): operation(_CATEGORIES, "分類を登録"),
    # 図の文書のうち、選んだ分類の外のものの読み出し。
    ("POST", "/document-categories/outside"): NOT_RECORDED,
    ("PATCH", "/document-categories/{category_id}"): operation(_CATEGORIES, "分類の名前を変更"),
    ("DELETE", "/document-categories/{category_id}"): operation(_CATEGORIES, "分類を削除"),
    ("POST", "/document-categories/{category_id}/move"): operation(_CATEGORIES, "分類の並びを変更"),
    ("POST", "/knowledge-bases"): operation(_KB, "ナレッジベースを登録"),
    ("PATCH", _KB_ITEM): operation(_KB, "ナレッジベースを更新"),
    ("POST", f"{_KB_ITEM}/archive"): operation(_KB, "ナレッジベースをアーカイブ"),
    ("POST", f"{_KB_ITEM}/documents"): operation(_KB, "文書を追加"),
    ("DELETE", f"{_KB_ITEM}/documents/{{document_id}}"): operation(_KB, "文書を外す"),
    ("PUT", f"{_KB_ITEM}/extraction-fields"): operation(_KB, "項目抽出の定義を保存"),
    ("PUT", f"{_KB_ITEM}/graph/config"): operation(_KB, "Graph の設定を保存"),
    ("POST", f"{_KB_ITEM}/graph/builds"): operation(_KB, "Graph の構築を開始"),
    ("POST", f"{_KB_ITEM}/graph/builds/{{build_id}}/cancel"): operation(_KB, "Graph の構築を中止"),
    ("DELETE", f"{_KB_ITEM}/graph"): operation(_KB, "Graph を削除"),
    ("POST", f"{_KB_ITEM}/graph/estimates"): NOT_RECORDED,
    ("POST", f"{_KB_ITEM}/graph/find"): NOT_RECORDED,
    ("POST", f"{_KB_ITEM}/graph/neighbors"): NOT_RECORDED,
    ("POST", f"{_KB_ITEM}/graph/paths"): NOT_RECORDED,
    ("POST", f"{_KB_ITEM}/graph/search"): NOT_RECORDED,
    ("POST", f"{_KB_ITEM}/wiki/build"): operation(_KB, "Wiki の構築を開始"),
    ("POST", f"{_KB_ITEM}/wiki/documents/{{document_id}}/build"): operation(
        _KB, "文書の Wiki の構築を開始"
    ),
    ("POST", "/knowledge-bases/{scope_id}/wiki/explore/connections"): NOT_RECORDED,
    ("POST", "/knowledge-bases/{scope_id}/wiki/explore/neighborhood"): NOT_RECORDED,
    ("POST", "/knowledge-bases/{scope_id}/wiki/explore/search"): NOT_RECORDED,
    ("POST", "/knowledge-bases/{scope_id}/wiki/explore/search/stream"): NOT_RECORDED,
    ("POST", "/search-answer-profiles"): operation(_PROFILES, "プロファイルを登録"),
    ("PATCH", _PROFILE): operation(_PROFILES, "プロファイルを更新"),
    ("POST", f"{_PROFILE}/archive"): operation(_PROFILES, "プロファイルをアーカイブ"),
    ("POST", f"{_PROFILE}/approved-faq"): operation(_PROFILES, "登録済み Q&A を追加"),
    ("POST", f"{_PROFILE}/approved-faq/delete"): operation(_PROFILES, "登録済み Q&A を削除"),
    ("POST", f"{_PROFILE}/approved-faq/import"): operation(_PROFILES, "登録済み Q&A を取り込み"),
    ("POST", f"{_PROFILE}/approved-faq/import/preview"): NOT_RECORDED,
    ("PUT", f"{_PROFILE}/approved-faq/settings"): operation(_PROFILES, "登録済み Q&A の設定を保存"),
    ("POST", f"{_PROFILE}/approved-faq/suggest"): NOT_RECORDED,
    ("POST", f"{_PROFILE}/clarifications/suggest"): NOT_RECORDED,
    ("POST", f"{_PROFILE}/runtime-knowledge/edit"): operation(_PROFILES, "用語・同義語を変更"),
    ("POST", _GUIDES): operation(_PROFILES, "業務ガイドを登録"),
    ("PUT", _GUIDE): operation(_PROFILES, "業務ガイドを更新"),
    ("DELETE", _GUIDE): operation(_PROFILES, "業務ガイドを削除"),
    ("POST", f"{_GUIDE}/publish"): operation(_PROFILES, "業務ガイドを公開"),
    ("POST", f"{_GUIDE}/rollback"): operation(_PROFILES, "業務ガイドを前の版に戻す"),
    ("POST", f"{_GUIDE}/try"): NOT_RECORDED,
    # ---- 改善・運用 ----
    ("POST", "/evaluation/cases/import"): NOT_RECORDED,
    ("POST", "/evaluation/jobs/run"): operation(_EVALUATION, "評価を開始"),
    ("POST", "/evaluation/run"): operation(_EVALUATION, "評価を実行"),
    ("POST", "/evaluation/jobs/{job_id}/cancel"): operation(_EVALUATION, "評価を中止"),
    ("POST", "/evaluation/jobs/{job_id}/results.xlsx"): operation(_EVALUATION, "評価の結果を出力"),
    ("POST", "/evaluation/testsets"): operation(_EVALUATION, "評価セットの下書きを作成"),
    ("POST", "/evaluation/testsets/import"): operation(_EVALUATION, "評価セットを取り込み"),
    ("POST", "/evaluation/testsets/sources/items"): NOT_RECORDED,
    ("PUT", "/evaluation/testsets/{draft_id}"): operation(_EVALUATION, "評価セットを保存"),
    ("POST", "/evaluation/testsets/{draft_id}/prepare"): operation(_EVALUATION, "評価セットを準備"),
    ("GET", "/evaluation/testsets/{draft_id}/export.xlsx"): operation(
        _EVALUATION, "評価セットを出力"
    ),
    ("GET", "/feedback/{feedback_id}/evaluation-case"): operation(_FEEDBACK, "評価ケースを出力"),
    ("POST", "/feedback/{feedback_id}/approved-faq"): operation(_FEEDBACK, "登録済み Q&A に登録"),
    # ---- 権限と設定 ----
    ("PUT", "/security/roles/{role_id}/access"): operation("権限管理", "ロールの権限を保存"),
    ("POST", "/documents/language-pack/reprocessing-jobs"): operation(
        _LANGUAGE, "文書の再処理を開始"
    ),
    ("POST", "/documents/language-pack/reprocessing-targets"): NOT_RECORDED,
    ("PUT", "/settings/language-pack/draft"): operation(_LANGUAGE, "下書きを保存"),
    ("POST", "/settings/language-pack/preview"): NOT_RECORDED,
    ("POST", "/settings/language-pack/publish"): operation(_LANGUAGE, "公開"),
    ("POST", "/settings/language-pack/releases/{release_id}/restore"): operation(
        _LANGUAGE, "前の版を復元"
    ),
    ("PATCH", "/settings/pipeline"): operation("設定の概要", "工程の自動進行を保存"),
    ("PATCH", "/settings/preprocess"): operation("ファイル準備", "設定を保存"),
    ("PATCH", "/settings/parser-adapters"): operation(_PARSING, "設定を保存"),
    ("PATCH", "/settings/extraction-fields"): operation(_PARSING, "項目抽出の定義を保存"),
    ("DELETE", "/settings/extraction-fields"): operation(_PARSING, "項目抽出の定義を標準に戻す"),
    ("PATCH", "/settings/section-rules"): operation(_PARSING, "章節の抽出規則を保存"),
    ("PATCH", "/settings/chunking"): operation("文書分割", "設定を保存"),
    ("PATCH", "/settings/file-type-defaults"): operation("形式別の既定", "設定を保存"),
    ("PATCH", "/settings/vector-index"): operation("検索インデックス", "設定を保存"),
    ("PATCH", "/settings/entity-index"): operation("実体・別名索引", "設定を保存"),
    ("PATCH", "/settings/graph-policy"): operation("Graph の構築", "設定を保存"),
    ("PATCH", "/settings/answering"): operation(_RETRIEVAL, "設定を保存"),
    ("PATCH", "/settings/answer-records"): operation(_RETRIEVAL, "回答の記録の保持日数を保存"),
    ("PUT", "/settings/answer-prompts/{key}"): operation(_PROMPTS, "プロンプトを保存"),
    ("DELETE", "/settings/answer-prompts/{key}"): operation(_PROMPTS, "プロンプトを既定に戻す"),
    ("PATCH", "/settings/evaluation-suite"): operation("評価の基準", "設定を保存"),
    ("POST", "/settings/database/system-tables/orphaned-rows/delete"): operation(
        "システムテーブル", "参照先の無い行を削除"
    ),
    ("POST", "/settings/graph-credential"): operation(_CREDENTIAL, "資格証明を登録"),
    ("POST", "/settings/graph-credential/check"): operation(_CREDENTIAL, "資格証明を確認"),
    ("POST", "/services/{service_id}/start"): operation(_SERVICES, "サービスを起動"),
    ("POST", "/services/{service_id}/stop"): operation(_SERVICES, "サービスを停止"),
    ("POST", "/services/{service_id}/restart"): operation(_SERVICES, "サービスを再起動"),
}

AUDIT_EVENTS = audit_events(_PRODUCT_EVENTS)
