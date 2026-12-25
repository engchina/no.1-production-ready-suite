"""図に出すノードの数を、共通の設定から図の応答へ載せる（#7178、決定 D-7178）。"""

import pytest
from pydantic import ValidationError

from app.features.nl2sql.models import Nl2SqlOntologyGraphSnapshot
from app.features.nl2sql.ontology_models import OntologyRevision
from app.features.nl2sql.ontology_router import OntologyGraphData
from app.settings import Settings, get_settings


def test_settings_read_the_shared_names(monkeypatch: pytest.MonkeyPatch) -> None:
    fields = [f"graph_display_{name}_nodes" for name in ("initial", "expand", "max")]
    assert [Settings.model_fields[field].default for field in fields] == [300, 100, 1000]
    monkeypatch.setenv("PLATFORM_GRAPH_DISPLAY_MAX_NODES", "2000")
    assert Settings().graph_display_max_nodes == 2000
    monkeypatch.setenv("PLATFORM_GRAPH_DISPLAY_MAX_NODES", "0")
    with pytest.raises(ValidationError):
        Settings()


def test_graph_responses_carry_the_current_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    """保存した SQL 生成の結果も、保存した時の数ではなく今の設定の数を返す。"""
    settings = get_settings()
    for name, value in (("initial", 30), ("expand", 10), ("max", 90)):
        monkeypatch.setattr(settings, f"graph_display_{name}_nodes", value)
    saved = Nl2SqlOntologyGraphSnapshot(generation_projection=True).model_dump(mode="json")
    assert saved["display_limits"] == {"initial": 30, "expand": 10, "max": 90}
    monkeypatch.setattr(settings, "graph_display_max_nodes", 120)
    loaded = Nl2SqlOntologyGraphSnapshot.model_validate(saved).model_dump(mode="json")
    assert loaded["display_limits"]["max"] == 120
    # SQL の実行の応答は、dump した内容を検証し直して作る（未知の項目は拒否する契約のまま）。
    graph = OntologyGraphData(revision=OntologyRevision(id="r", version=1))
    again = OntologyGraphData.model_validate(graph.model_dump())
    assert again.display_limits.model_dump() == {"initial": 30, "expand": 10, "max": 120}
