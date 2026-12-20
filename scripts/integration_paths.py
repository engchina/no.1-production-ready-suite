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
AUTH = "agent/backend/tests/test_auth_platform_oracle_live.py"
SETTINGS = "platform/packages/system_settings_backend/tests"
RAG = "rag/backend/tests"
SQL = "nl2sql/backend/tests"
RUNTIME = f"{SQL}/test_nl2sql_runtime_oracle_live.py"
DISPATCH = "agent/backend/tests/test_runtime_dispatch_oracle_live.py"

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
        AUTH,
        "test_revocation_visible_to_worker_and_after_restart",
        "別プロセスへのキー失効の反映",
        "既存セッションの製品横断の権限変更",
    ),
    "10.B": Evidence(
        f"{SETTINGS}/test_model.py",
        "test_other_worker_picks_up_saved_key_and_settings",
        "設定インスタンス間の保存と再読込",
        "複数プロセスでの競合・書込失敗",
    ),
    "10.C": Evidence(
        RUNTIME,
        "test_state_pool_rolls_back_before_reuse",
        "実 DB 接続の再利用前のロールバック",
        "プール枯渇・移行中断後の復旧",
    ),
    "10.D": Evidence(
        f"{SETTINGS}/test_trusted_ca.py",
        "test_registered_ca_is_trusted_without_restart",
        "CA 登録・削除と HTTPS",
        "管理 API 経由での変更と監査記録",
    ),
    "11.A": Evidence(
        f"{RAG}/test_document_lifecycle_oracle.py",
        "test_reingestion_invalidates_wiki_and_deletion_removes_rebuilt_pages",
        "文書取込・再取込・削除と Wiki",
        "複数形式の実解析",
    ),
    "11.B": Evidence(
        f"{RAG}/test_reingest_keeps_served_output_oracle.py",
        "test_candidate_stays_hidden_until_switch_and_old_extraction_is_collected",
        "索引切替前後の公開範囲",
        "キュー停止後の再開",
    ),
    "11.C": Evidence(
        f"{RAG}/test_document_lifecycle_oracle.py",
        "test_graph_worker_rechecks_document_access_and_manifest_after_claim",
        "Graph 作業取得後の権限と入力の再確認",
        "複数ナレッジベースと Wiki の権限",
    ),
    "11.D": Evidence(
        f"{RAG}/test_run_history_oracle.py",
        "test_wiki_search_run_is_saved_and_filtered_on_real_oracle",
        "Wiki 検索履歴の保存と絞り込み",
        "回答・引用・原文との一致",
    ),
    "12.A": Evidence(
        RUNTIME,
        "test_runtime_pool_separates_actors_and_restores_session_after_error",
        "実行接続の利用者分離と復旧",
        "実行中の SQL の取消",
    ),
    "12.B": Evidence(
        RUNTIME,
        "test_reader_loses_access_after_revoke_on_reused_connection",
        "権限取消後の別スキーマ読取拒否",
        "メタデータの更新とキャッシュ",
    ),
    "12.C": Evidence(
        "scripts/live_integration/nl2sql.py",
        "run",
        "手動の実 Select AI 生成と集計値",
        "結合・精度・日付の正解比較",
    ),
    "12.D": Evidence(
        f"{SQL}/test_nl2sql_profile_delete_oracle_live.py",
        "test_profile_delete_removes_its_ontology_artifacts_on_oracle",
        "プロファイル削除時のオントロジー削除",
        "更新後の生成・履歴と評価",
    ),
    "13.A": Evidence(
        DISPATCH,
        "test_timeout_after_write_requires_persisted_approval_for_retry",
        "書込後の再試行の承認",
        "承認競合・承認前の失権",
    ),
    "13.B": Evidence(
        DISPATCH,
        "test_resume_after_reload_does_not_repeat_the_write",
        "再開時の書込重複防止",
        "複数ターンの中断と復元",
    ),
    "13.C": Evidence(
        HTTP, "test_product", "Agent からの実 HTTP 連携と取消", "片方の製品だけが失敗する場合"
    ),
    "13.D": Evidence(
        "agent/backend/tests/test_mcp_fault_recovery_oracle_live.py",
        "test_recovery_across_commit_boundary",
        "MCP 障害と確定後の未再送",
        "部分成功からの再開",
    ),
    "14.A": Evidence(
        "scripts/browser_integration/browser.mjs",
        "",
        "実ブラウザーの認証と権限失効",
        "長い業務操作での画面遷移",
    ),
    "14.B": Evidence(
        f"{RAG}/live_rag.py", "run", "手動の実モデルによる検索と根拠の確認", "定期評価・費用管理"
    ),
    "14.C": Evidence(
        HTTP, "test_parallel_access_and_recovery", "短時間の並行負荷と資源増加", "長時間の推移"
    ),
    "14.D": Evidence(
        "scripts/tests/test_integration_summary.py",
        "SummaryTest.test_both_shards_required",
        "分割実行の実績欠落の検出",
        "所要時間と不安定な検査の推移",
    ),
}


if __name__ == "__main__":
    print("代表検査の一覧です。実行状況や網羅率は示しません。\n")
    print("| WBS | 確認内容 | 参照先 | 次の確認条件 |")
    print("| --- | --- | --- | --- |")
    for key, item in PATHS.items():
        target = item.path + ("::" + item.check if item.check else "")
        print(f"| {key} | {item.verifies} | `{target}` | {item.follow_up} |")
