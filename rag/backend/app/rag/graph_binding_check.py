"""配備管理者用。指定した属性グラフと現行の公開表の番号・向きだけを照合する。"""

from contextlib import closing

from app.clients.oracle import OracleClient, OracleConnectionProtocol, _fetch_one
from app.config import get_settings
from app.rag.graph_select_ai import SelectAIPolicy, _ready, parse_policy


def matches_publication(connection: OracleConnectionProtocol, policy: SelectAIPolicy) -> bool:
    # GRAPH_TABLE の識別子はバインドできない。管理設定を再検証し英大文字・数字・下線に限定する。
    p = SelectAIPolicy.model_validate(policy.model_dump())
    if not _ready(connection, p):
        return False
    graph = f'"{p.owner}"."{p.graph}"'
    # 向きが同じ辺が複数ある場合も件数まで比較する。本文、題名、利用者の入力は読まない。
    sql = f"""WITH vertices AS (
      SELECT node_key FROM GRAPH_TABLE ({graph}
        MATCH (v IS "{p.vertex_label}") COLUMNS (v."{p.id_column}" AS node_key))
    ), links AS (
      SELECT src_key,dst_key FROM GRAPH_TABLE ({graph}
        MATCH (s IS "{p.vertex_label}")-[r IS "{p.edge_label}"]->(t IS "{p.vertex_label}")
        COLUMNS (s."{p.id_column}" AS src_key,t."{p.id_column}" AS dst_key))
    ), expected_nodes AS (
      SELECT node_id FROM rag_kb_graph_nodes
      WHERE knowledge_base_id=:kb AND build_id=:job
    ), expected_edges AS (
      SELECT source_id,target_id FROM rag_kb_graph_edges
      WHERE knowledge_base_id=:kb AND build_id=:job
    ), delta AS (
      SELECT node_key a, NULL b, 1 n FROM vertices
      UNION ALL SELECT node_id, NULL, -1 FROM expected_nodes
      UNION ALL SELECT src_key, dst_key, 1 FROM links
      UNION ALL SELECT source_id,target_id,-1 FROM expected_edges
    )
    SELECT 1 AS matched FROM rag_kb_graph_heads h
    JOIN rag_knowledge_bases k ON k.knowledge_base_id=h.knowledge_base_id
    WHERE h.knowledge_base_id=:kb AND h.build_id=:job AND k.status='ACTIVE'
      AND EXISTS (SELECT 1 FROM expected_nodes)
      AND EXISTS (SELECT 1 FROM expected_edges)
      AND NOT EXISTS (SELECT 1 FROM delta GROUP BY a,b HAVING SUM(n)<>0)"""
    return _fetch_one(connection, sql, {"kb": p.knowledge_base_id, "job": p.build_id}) is not None


def main() -> int:
    try:
        policy = parse_policy(get_settings().graph_select_ai_policy_json or "")
        with closing(OracleClient().open_dedicated_connection()) as conn:
            if matches_publication(conn, policy):
                if policy.binding is None:
                    print("元の表・ビュー名と端点の列名は未指定のため照合していません。")
                print("公開表と属性グラフの頂点番号・辺の向き・件数が一致しました。")
                return 0
    except Exception:
        # 管理設定や DB の例外に含まれる接続先・識別子を出力しない。
        print("照合できません。設定と接続を確認してください。")
        return 2
    print("属性グラフの設定または公開表との対応を確認できません。")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
