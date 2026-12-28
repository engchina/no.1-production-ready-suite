"""Agent の API ごとの、監査ログに残す操作の名前（#7231）。

3 製品で同じ API の分は `pr_system_settings.audit_log.events`。更新系の API を足したら、ここに
操作の名前か、状態を変えない API の `NOT_RECORDED` を足す（`tests/test_audit_events.py` が確認）。
画面の名前は左のナビと同じにする。
"""

from __future__ import annotations

from pr_system_settings.audit_log.events import NOT_RECORDED, AuditEvents, audit_events, operation

_CHAT = "チャット"
_APPROVALS = "承認"
_RUNS = "実行履歴"
_AGENTS = "業務 Agent"
_SKILLS = "スキル"
_AUTOMATIONS = "自動実行"
_EVALUATION = "品質評価"
_FEEDBACK = "フィードバック"
_CONNECTIONS = "外部接続"
_RUNTIME = "実行環境"
_TRACE_RECORDS = "軌跡の記録"

_AGENT = "/agents/{agent_id}"
_RUN = "/runs/{run_id}"

_PRODUCT_EVENTS: AuditEvents = {
    # ---- AI 活用 ----
    ("POST", "/chat-shares/{conversation_id}/users"): operation(_CHAT, "会話を共有"),
    ("POST", "/chat-shares/{conversation_id}/refresh"): operation(_CHAT, "会話の共有を更新"),
    ("DELETE", "/chat-shares/{conversation_id}/users/{user_uuid}"): operation(
        _CHAT, "会話の共有を取り消し"
    ),
    ("POST", "/chat-attachments"): operation(_CHAT, "ファイルを添付"),
    ("DELETE", "/chat-attachments/{attachment_id}"): operation(_CHAT, "添付を削除"),
    ("PATCH", "/threads/{thread_id}"): operation(_CHAT, "会話の名前を変更"),
    ("POST", "/threads/{thread_id}/branch"): NOT_RECORDED,
    ("POST", "/threads/search"): NOT_RECORDED,
    ("DELETE", "/threads/{thread_id}"): operation(_CHAT, "会話を削除"),
    # 会話の名前・本文は残さない（#7302）。
    ("GET", "/threads/{thread_id}/export"): operation(_CHAT, "会話をダウンロード"),
    ("GET", "/threads/{thread_id}/runs/{run_id}/export"): operation(_CHAT, "回答をダウンロード"),
    ("POST", "/threads/{thread_id}/excluded-documents/restore"): operation(
        _CHAT, "外した資料を戻す"
    ),
    ("POST", "/runs"): operation(_CHAT, "質問を送信"),
    ("POST", f"{_RUN}/cancel"): operation(_CHAT, "実行を停止"),
    ("POST", f"{_RUN}/confirmations/{{confirmation_id}}"): operation(_CHAT, "確認に回答"),
    ("PUT", f"{_RUN}/feedback"): operation(_CHAT, "回答を評価"),
    ("POST", f"{_RUN}/replay"): operation(_RUNS, "実行をやり直す"),
    ("POST", f"{_RUN}/resume"): operation(_RUNS, "実行を再開"),
    # MCP の利用者が、発行された URL で Run のファイルを取るとき。
    ("GET", "/mcp"): operation(_RUNS, "成果物を取得"),
    ("GET", f"{_RUN}/artifacts/{{artifact_id}}/download"): operation(_RUNS, "成果物を取得"),
    ("POST", "/approvals/{approval_id}/decision"): operation(_APPROVALS, "承認・却下"),
    ("POST", "/tools/invoke"): operation(_RUNS, "ツールを実行"),
    ("PUT", "/settings/chat-attachments"): operation("チャットの添付", "設定を保存"),
    # ---- 業務 Agent・スキル・自動実行 ----
    ("POST", "/agents"): operation(_AGENTS, "業務 Agent を登録"),
    ("POST", "/agents/draft-suggestion"): NOT_RECORDED,
    ("PATCH", _AGENT): operation(_AGENTS, "業務 Agent を更新"),
    ("DELETE", _AGENT): operation(_AGENTS, "業務 Agent を削除"),
    ("POST", f"{_AGENT}/publish"): operation(_AGENTS, "業務 Agent を公開"),
    ("POST", f"{_AGENT}/versions/{{version}}/restore"): operation(_AGENTS, "前の版を復元"),
    ("POST", f"{_AGENT}/share-request"): operation(_AGENTS, "共有を申請"),
    ("POST", f"{_AGENT}/share-request/approve"): operation(_AGENTS, "共有の申請を承認"),
    ("POST", f"{_AGENT}/share-request/reject"): operation(_AGENTS, "共有の申請を却下"),
    ("POST", "/agent-skill-updates/publish"): operation(_AGENTS, "スキルの更新をまとめて公開"),
    ("POST", "/agent-skill-updates/rollback"): operation(_AGENTS, "まとめての公開を取り消す"),
    ("POST", "/skills"): operation(_SKILLS, "スキルを登録"),
    ("PATCH", "/skills/{skill_id}"): operation(_SKILLS, "スキルを更新"),
    ("DELETE", "/skills/{skill_id}"): operation(_SKILLS, "スキルを削除"),
    ("POST", "/skills/reload"): operation(_SKILLS, "スキルを再読み込み"),
    ("GET", "/skills/{skill_id}/export"): operation(_SKILLS, "スキルを出力"),
    ("POST", "/automations"): operation(_AUTOMATIONS, "自動実行を登録"),
    ("PUT", "/automations/{automation_id}"): operation(_AUTOMATIONS, "自動実行を更新"),
    ("DELETE", "/automations/{automation_id}"): operation(_AUTOMATIONS, "自動実行を削除"),
    ("POST", "/automations/{automation_id}/run"): operation(_AUTOMATIONS, "今すぐ実行"),
    # ---- 改善・運用 ----
    ("POST", "/evaluation-sets"): operation(_EVALUATION, "評価セットを登録"),
    ("POST", "/evaluation-sets/from-template"): operation(
        _EVALUATION, "テンプレートから評価セットを登録"
    ),
    ("POST", "/evaluation-sets/parse-xlsx"): NOT_RECORDED,
    ("PUT", "/evaluation-sets/{set_id}"): operation(_EVALUATION, "評価セットを更新"),
    ("DELETE", "/evaluation-sets/{set_id}"): operation(_EVALUATION, "評価セットを削除"),
    ("POST", "/evaluation-sets/{set_id}/cases"): operation(_EVALUATION, "評価ケースを追加"),
    ("GET", "/evaluation-sets/{set_id}/cases.xlsx"): operation(_EVALUATION, "評価ケースを出力"),
    ("POST", "/evaluations"): operation(_EVALUATION, "評価を開始"),
    ("DELETE", "/evaluations/{job_id}"): operation(_EVALUATION, "評価を削除"),
    ("POST", "/evaluations/{job_id}/cancel"): operation(_EVALUATION, "評価を中止"),
    ("GET", "/evaluations/{job_id}/results.xlsx"): operation(_EVALUATION, "評価の結果を出力"),
    ("PUT", f"{_RUN}/admin-review"): operation(_FEEDBACK, "管理者の評価を保存"),
    ("POST", "/observability/export-retry/flush"): operation(
        _TRACE_RECORDS, "送信待ちの記録を再送"
    ),
    # ---- 権限と設定 ----
    ("PUT", "/security/roles/{role_id}/access"): operation("権限管理", "ロールの権限を保存"),
    ("PUT", "/runtime/sandbox"): operation(_RUNTIME, "Sandbox の設定を保存"),
    ("PATCH", "/settings/tool-policy"): operation(_RUNTIME, "ツールの権限を保存"),
    ("PATCH", "/settings/trace-policy"): operation(_TRACE_RECORDS, "記録の設定を保存"),
    ("POST", "/settings/mcp-connections"): operation(_CONNECTIONS, "接続を登録"),
    ("PATCH", "/settings/mcp-connections/{server_id}"): operation(_CONNECTIONS, "接続を更新"),
    ("DELETE", "/settings/mcp-connections/{server_id}"): operation(_CONNECTIONS, "接続を削除"),
}

AUDIT_EVENTS = audit_events(_PRODUCT_EVENTS)
