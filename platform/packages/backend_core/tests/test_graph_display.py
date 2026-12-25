"""図の件数の共通の設定（#7176）。"""

from pr_backend_core.config import PLATFORM_SETTING_FIELDS, platform_env_name
from pr_backend_core.graph_display import (
    GRAPH_DISPLAY_DEFAULT_EXPAND_NODES,
    GRAPH_DISPLAY_DEFAULT_INITIAL_NODES,
    GRAPH_DISPLAY_DEFAULT_MAX_NODES,
    GRAPH_DISPLAY_NODES_LIMIT,
    GRAPH_DISPLAY_NODES_MIN,
)


def test_defaults_and_shared_setting_names() -> None:
    """最初 300・続き 100・上限 1,000 で、共通の設定（PLATFORM_）で変える。"""
    defaults = (
        GRAPH_DISPLAY_DEFAULT_EXPAND_NODES,
        GRAPH_DISPLAY_DEFAULT_INITIAL_NODES,
        GRAPH_DISPLAY_DEFAULT_MAX_NODES,
    )
    assert defaults == (100, 300, 1000)
    assert all(GRAPH_DISPLAY_NODES_MIN <= n <= GRAPH_DISPLAY_NODES_LIMIT for n in defaults)
    for name in ("initial", "expand", "max"):
        field = f"graph_display_{name}_nodes"
        assert field in PLATFORM_SETTING_FIELDS
        assert platform_env_name(field) == f"PLATFORM_GRAPH_DISPLAY_{name.upper()}_NODES"
