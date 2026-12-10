"""DB から情報を取る共通の処理（#6355。D-6347）。

auto-ontology（NVIDIA/auto-ontology を写したもの。出典と license は同じディレクトリの NOTICE と
LICENSE）の取り方で、表・列の値を採取し（`profiling`）、個人情報の列を規則で判定し
（`pii_rules`・`pii_detector`）、コメントの無い列の説明を書かせる（`column_descriptions`）。
カタログの読み込み・DB 構造の再取得・データ準備（コメント・アノテーション・ドメイン）・ontology の
構築は、すべてこの処理を通す。
"""
