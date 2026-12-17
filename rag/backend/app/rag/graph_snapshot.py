"""ページ移動と起点の再指定で、認可済みのグラフ・検索条件・結果を一緒に照合する。"""

import hmac
import json
from hashlib import sha256
from itertools import chain

from fastapi.encoders import jsonable_encoder

from app.rag.graph_search import AuthorizedGraph
from app.schemas.graph_search import GraphSearchResult


def snapshot_digest(
    key: bytes, graph: AuthorizedGraph, payload: object, result: GraphSearchResult
) -> str:
    signature = hmac.new(key, digestmod=sha256)

    def update(value: object) -> None:
        signature.update(
            json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode()
        )
        signature.update(b"\n")

    update(payload)
    # 全件の原文を一つの JSON に複製せず、認可後の各項目を順に処理する。
    for item in chain(graph.nodes, graph.edges):
        update(jsonable_encoder(item))
    update(result.model_dump())
    return signature.hexdigest()
