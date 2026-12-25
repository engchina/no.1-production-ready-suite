"""図の件数の共通の設定を RAG の Settings が受け取る（#7176）。"""

import pytest
from pydantic import ValidationError

from app.config import Settings


def test_graph_display_settings_read_the_shared_names(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("INITIAL", "EXPAND", "MAX"):
        monkeypatch.delenv(f"PLATFORM_GRAPH_DISPLAY_{name}_NODES", raising=False)
    fields = [f"graph_display_{name}_nodes" for name in ("initial", "expand", "max")]
    assert [Settings.model_fields[field].default for field in fields] == [300, 100, 1000]
    monkeypatch.setenv("PLATFORM_GRAPH_DISPLAY_MAX_NODES", "2000")
    assert Settings().graph_display_max_nodes == 2000
    for bad in ("0", "5001"):
        monkeypatch.setenv("PLATFORM_GRAPH_DISPLAY_MAX_NODES", bad)
        with pytest.raises(ValidationError):
            Settings()
