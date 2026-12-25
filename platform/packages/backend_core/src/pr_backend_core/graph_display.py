"""図に出すノードの数の既定と範囲（3 製品共通。#7176）。

値は共通の設定（`platform/.env` の `PLATFORM_GRAPH_DISPLAY_*`。属性は `graph_display_*`）。
最初に `initial` 件を出し、続きと隣の展開で `expand` 件ずつ足し、図には同時に `max` 件まで出す。
"""

from typing import Final

# 既定（`platform/.env.example` と製品の Settings の既定）。
GRAPH_DISPLAY_DEFAULT_INITIAL_NODES: Final = 300
GRAPH_DISPLAY_DEFAULT_EXPAND_NODES: Final = 100
GRAPH_DISPLAY_DEFAULT_MAX_NODES: Final = 1000
# 設定で許す範囲（3 つとも同じ。Settings の `ge` / `le`）。
GRAPH_DISPLAY_NODES_MIN: Final = 1
GRAPH_DISPLAY_NODES_LIMIT: Final = 5000
