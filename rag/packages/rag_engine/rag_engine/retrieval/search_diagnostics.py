"""検索の実入出力を制限付きの工程詳細へ変換する。本文・ベクトル・認証設定は受け取らない。"""

import re
from collections.abc import Mapping, Sequence
from typing import Any

from rag_engine.retrieval.search_stages import HYBRID_SEARCH_STAGE, VECTOR_SEARCH_STAGE


def oracle_expression_terms(expression: str) -> list[str]:
    """実際に bind した重み付き ACCUM 式からエスケープ済みの語を読む。再分詞しない。"""
    return [value.replace("}}", "}") for value in re.findall(r"\{((?:[^}]|}})*)\}", expression)]


# 検索範囲の値だけを許可し、利用者や権限判定の内部情報は記録しない。
_SCOPE_KEYS = frozenset(
    {
        "document_id",
        "knowledge_base_id",
        "file_name",
        "page_ranges",
        "page_number_min",
        "page_number_max",
        "large_category",
        "middle_category",
        "small_category",
        "category_name",
        "section_title",
        "section_path",
        "retrieval_scope",
        "chunk_run_id",
        "classification",
        "metadata_filter",
    }
)


def vector_retrieval_text(retrieval: Mapping[str, Any]) -> str:
    """ベクトルの分岐の読み方と件数・不足の表示（検索の段と検索結果の統合の段。#4134・#4198）。"""
    method = {
        "exact_scope": "範囲の行を距離順に読む",
        # 不足のときだけ候補を広げて読み直す(#4097)。
        "native_index_retry": (
            f"原生索引の近似検索（取得 {retrieval.get('first_returned')} 件で不足したので、"
            f"候補を {retrieval.get('oversample_factor')} 倍にして読み直し、要求の件数に切った）"
        ),
    }.get(str(retrieval["method"]), "原生索引の近似検索")
    counts = (
        f"範囲のベクトル {retrieval['scope_vector_chunks']} 件（距離順に読む上限 {retrieval['exact_max_chunks']} 件）/ "
        f"要求 {retrieval['requested']} 件 / 範囲から返せる数 {retrieval['expected']} 件 / 取得 {retrieval['returned']} 件"
    )
    return f"{method} / {counts}" + (" / 候補不足" if retrieval["shortage"] else "")


def search_diagnostics(
    stage: str,
    *,
    branches: Sequence[Mapping[str, Any]],
    scope: Mapping[str, object],
    limit: int,
    metric: str,
) -> dict[str, Any]:
    """順位は DB の返却順。各分岐は実行済みの入力、原始件数、採用した結果だけを渡す。"""
    vector = stage == VECTOR_SEARCH_STAGE
    exact_scope = any((branch.get("vector_retrieval") or {}).get("method") == "exact_scope" for branch in branches)
    fields = [
        {
            "label": "目的",
            "value": "原質問の埋め込みと本文を使い、範囲の行の距離順と Oracle の全文検索を読み、順位で融合します。"
            if stage == HYBRID_SEARCH_STAGE and exact_scope
            else "原質問の埋め込みと本文を使い、Oracle の 1 回の呼び出しでベクトル・全文検索と WRRF の融合を行います。"
            if stage == HYBRID_SEARCH_STAGE
            else "検索文の埋め込みを使い、意味の近い文書の箇所を探します。"
            if vector
            else "作成した検索語と検索式を使い、Oracle Text で文書の箇所を探します。",
        },
        {
            "label": "検索範囲",
            "value": " / ".join(f"{key}: {value}" for key, value in scope.items() if key in _SCOPE_KEYS) or "指定された検索範囲",
        },
        {"label": "アクセス制御", "value": "呼び出し元が適用した権限と明示範囲を維持"},
        {"label": "候補数の上限", "value": f"各検索文 {limit} 件"},
        {"label": "指標", "value": f"{metric}。回答の正確さを表す指標ではありません。"},
    ]
    lines: list[str] = []
    result_lines: list[list[str]] = []
    identifiers: set[str] = set()
    raw_count = 0
    for index, branch in enumerate(branches, 1):
        rows = branch.get("results", ())
        raw = int(branch.get("raw_count", len(rows)))
        raw_count += raw
        input_value = str(branch.get("query") or "検索文は記録されていません（埋め込みを直接指定）")
        if not vector and not branch.get("native"):
            input_value += " / 検索語: " + (" / ".join(oracle_expression_terms(str(branch.get("expression") or ""))) or "なし")
        fields.append({"label": f"検索 {index} の入力", "value": input_value})
        retrieval = branch.get("vector_retrieval")
        if isinstance(retrieval, Mapping) and retrieval:
            fields.append({"label": f"ベクトルの読み方 {index}", "value": vector_retrieval_text(retrieval)})
        if int(branch.get("filter_batches", 1)) > 1:
            fields.append(
                {
                    "label": f"検索範囲の分割 {index}",
                    "value": f"範囲の条件が Oracle の上限を超えるので {branch['filter_batches']} 回に分けて検索し、点数順に合わせました。",
                }
            )
        threshold = branch.get("vector_threshold")
        if isinstance(threshold, Mapping) and threshold:
            fields.append({"label": "コサイン類似度の下限", "value": str(threshold["min_similarity"])})
            fields.append(
                {
                    "label": "類似度による選別",
                    "value": f"判定前 {threshold['raw_count']} 件 / 採用 {threshold['retained_count']} 件 / "
                    f"候補除外 {threshold['excluded_count']} 件 / ベクトル不採用 {threshold['rejected_vector_count']} 件 / "
                    f"全文命中で保持 {threshold['preserved_text_count']} 件 / 類似度未取得 {threshold['missing_similarity_count']} 件",
                }
            )
        if not vector and branch.get("native"):
            fields.append(
                {
                    "label": f"全文検索入力 {index}",
                    "value": "Oracle 原生 hybrid の search_text。内部の検索語・検索式は API から返されません。",
                }
            )
        elif not vector:
            fields.append({"label": f"Oracle Text 検索式 {index}", "value": str(branch.get("expression") or "なし（未実行）")})
        error = str(branch.get("error") or "")
        suffix = f"（失敗: {error}）" if error else "（該当なし）" if not rows else ""
        lines.append(f"検索 {index}: 取得件数（重複除去前） {raw} 件 / 重複除去後 {len(rows)} 件" + suffix)
        branch_lines: list[str] = []
        for rank, row in enumerate(rows, 1):
            identifiers.add(str(row["id"]))
            score = row.get("score")
            branch_lines.append(
                f"検索 {index}・順位 {rank}: {row.get('file') or '文書名の記録なし'} / ページ {row.get('page') or '記録なし'} / "
                f"{metric}: {score if score is not None else '記録なし'} / チャンク ID: {row['id']}"
            )
            if stage == HYBRID_SEARCH_STAGE:
                branch_lines.append(
                    f"チャンク ID: {row['id']} / ベクトル順位: {row.get('vector_rank') or '該当なし'} / "
                    f"全文順位: {row.get('text_rank') or '該当なし'}"
                )
                if row.get("native_wrrf_score") is not None:
                    branch_lines.append(
                        f"Oracle 原始 WRRF: {row['native_wrrf_score']} / "
                        f"有効ベクトル寄与: {row.get('vector_contribution', 0)} / "
                        f"有効全文寄与: {row.get('keyword_contribution', 0)}"
                    )
                elif "vector_contribution" in row:
                    branch_lines.append(
                        f"有効ベクトル寄与: {row.get('vector_contribution') or 0} / 有効全文寄与: {row.get('keyword_contribution') or 0}"
                    )
            if "cosine_similarity" in row:
                branch_lines.append(f"コサイン類似度: {row['cosine_similarity'] if row['cosine_similarity'] is not None else '未取得'}")
        result_lines.append(branch_lines)
    # 詳細の表示上限でも各検索文の件数と先頭結果を先に確認できるようにする。
    for rank in range(max((len(rows) for rows in result_lines), default=0)):
        lines.extend(rows[rank] for rows in result_lines if rank < len(rows))
    fields.insert(1, {"label": "結果", "value": f"取得件数（重複除去前） {raw_count} 件 / チャンク ID の重複除去後 {len(identifiers)} 件"})
    return {"fields": fields, "lines": lines}
