"""業務経路ごとの代表検査と、組み合わせて確認したい条件（#6966）。

repo 直下で python3 scripts/integration_paths.py を実行する。
追加の検査を導入したら、対象の行の参照先と次の確認条件を見直す。
"""

from typing import NamedTuple


class Evidence(NamedTuple):
    path: str
    check: str
    verifies: str
    follow_up: str


HTTP = "scripts/http_integration/test_http.py"

SETTINGS = "platform/packages/system_settings_backend/tests"
RAG = "rag/backend/tests"
SQL = "nl2sql/backend/tests"
AGENT = "agent/backend/tests"

PATHS = {
    "9.A": Evidence(
        "scripts/tests/test_test_pyramid.py",
        "LayerOfTest.test_comparison_uses_current_rules_and_ignores_deleted_files",
        "同一規則での定義数の比較",
        "実行件数は別に集計",
    ),
    "9.B": Evidence(
        HTTP,
        "test_mcp_protocol_and_error_recovery",
        "3製品の MCP の不正な要求と復旧",
        "通信中の切断",
    ),
    "9.C": Evidence(
        HTTP, "test_frontend_contracts", "API キーの発行・一覧と画面の契約", "権限管理の他の応答"
    ),
    "9.D": Evidence(
        "scripts/tests/test_integration_paths.py",
        "PathInventoryTest.test_references",
        "対応表の参照先の存在",
        "検査内容の変更はレビューで照合",
    ),
    "10.A": Evidence(
        HTTP,
        "test_disable_user_blocks_existing_session_and_mcp_key",
        "利用停止時の既存セッションと MCP キーの拒否",
        "複数端末での同時利用停止",
    ),
    "10.B": Evidence(
        f"{SETTINGS}/test_model_processes.py",
        "test_concurrent_saves_preserve_winning_revision",
        "複数プロセスでの設定保存競合",
        "保存中のプロセス強制終了",
    ),
    "10.C": Evidence(
        f"{SQL}/test_pool_recovery_oracle_live.py",
        "test_exhaustion_rollback_and_next_borrow",
        "接続枯渇後のロールバックと再貸出",
        "実 DB 再起動後の再接続",
    ),
    "10.D": Evidence(
        f"{SETTINGS}/test_ca_access_logging.py",
        "test_trust_changes_follow_admin_requests",
        "証明書の登録・削除と管理 API のアクセス記録",
        "複数台での信頼設定の反映",
    ),
    "11.A": Evidence(
        f"{RAG}/test_binary_ingest_oracle.py",
        "test_binary_upload_to_active_chunks",
        "Office 3 形式と PDF の取込・公開",
        "画像だけの文書の文字認識",
    ),
    "11.B": Evidence(
        f"{RAG}/test_ingestion_publish_retry_oracle.py",
        "test_reclaimed_job_rolls_back_failed_publication_and_retries",
        "中断した取込の再開・公開失敗後の旧版保護と再試行",
        "再試行中の文書削除",
    ),
    "11.C": Evidence(
        f"{RAG}/test_wiki_graph_visibility_oracle.py",
        "test_same_access_change_gates_wiki_results_and_whole_graph_build",
        "権限変更後の Wiki 検索と Graph 構築範囲",
        "検索結果の配信中の権限変更",
    ),
    "11.D": Evidence(
        f"{RAG}/test_answer_stream_history_oracle.py",
        "test_stream_and_normal_answers_share_persisted_sources",
        "通常回答と逐次配信の引用・履歴・原文の一致",
        "途中切断後の履歴",
    ),
    "12.A": Evidence(
        f"{SQL}/test_running_select_oracle_live.py",
        "test_running_select_releases_runtime_slot",
        "実行中の SELECT の中断と接続枠の解放",
        "複数利用者の同時取消",
    ),
    "12.B": Evidence(
        f"{SQL}/test_schema_cache_oracle_live.py",
        "test_permission_and_schema_changes_after_cache_warmup",
        "権限とスキーマ変更時のキャッシュ更新",
        "複数ワーカーへの反映",
    ),
    "12.C": Evidence(
        f"{SQL}/test_aggregate_accuracy_oracle_live.py",
        "test_aggregate_with_empty_group_and_duplicate_labels",
        "重複名と対象なしを含む集計結果",
        "実モデルの生成結果との比較",
    ),
    "12.D": Evidence(
        f"{SQL}/test_ontology_evaluation_history_oracle_live.py",
        "test_select_ai_evaluation_snapshots_across_publications",
        "公開版ごとの SQL 評価結果と履歴の保存",
        "公開切替中の評価実行",
    ),
    "13.A": Evidence(
        f"{AGENT}/test_approval_race_oracle_live.py",
        "test_opposite_decisions_have_one_effect",
        "同時に承認・却下した場合の決定の一意性",
        "承認中の通信切断",
    ),
    "13.B": Evidence(
        f"{AGENT}/test_thread_resume_oracle_live.py",
        "test_follow_up_uses_only_its_persisted_thread_after_each_reload",
        "複数ターンの会話の復元と分離",
        "同一会話への同時投稿",
    ),
    "13.C": Evidence(
        f"{AGENT}/http_boundary.py",
        "check",
        "Agent から RAG と NL2SQL への実 HTTP 連携",
        "両製品の同時停止",
    ),
    "13.D": Evidence(
        f"{AGENT}/test_partial_write_recovery_oracle_live.py",
        "test_reconcile_only_uncertain_operation",
        "一部の書込の応答消失と承認後の再試行",
        "複数操作の同時失敗",
    ),
    "14.A": Evidence(
        "scripts/browser_integration/browser.mjs",
        "",
        "実ブラウザーでの業務操作と権限失効",
        "複数タブでの同時編集",
    ),
    "14.B": Evidence(
        "scripts/live_integration/assess.py",
        "assess",
        "任意の週次実モデル検査の合格率と前回差",
        "通信失敗と誤答の区別",
    ),
    "14.C": Evidence(
        HTTP,
        "test_parallel_access_and_recovery",
        "継続的な並行負荷と実行資源の推移",
        "複数台での負荷分散",
    ),
    "14.D": Evidence(
        "scripts/integration_trend.py",
        "report",
        "主ブランチの所要時間と再実行後の成否",
        "検査ごとの失敗原因の分類",
    ),
}


if __name__ == "__main__":
    print("代表検査の一覧です。実行状況や網羅率は示しません。\n")
    print("| WBS | 確認内容 | 参照先 | 次の確認条件 |")
    print("| --- | --- | --- | --- |")
    for key, item in PATHS.items():
        target = item.path + ("::" + item.check if item.check else "")
        print(f"| {key} | {item.verifies} | `{target}` | {item.follow_up} |")
