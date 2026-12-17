"""型の提案は人が選ぶ例を伴う。原文との対応と端点を検証し、保存は行わない。"""

import json
from pathlib import Path
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field

from app.clients.graph_trial_inputs import TrialInputs
from app.clients.oracle import OracleConnectionProtocol, _fetch_one
from app.schemas.graph_trials import EntityPreview, RelationPreview, Source, TrialResult

_Name = Annotated[str, Field(min_length=1, max_length=80)]
_Index = Annotated[int, Field(ge=1)]
_PROMPT = (Path(__file__).with_name("templates") / "graph_suggestions.txt").read_text(
    encoding="utf-8"
)


class _Fact(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    ref: _Index
    type_name: _Name


class _Entity(_Fact):
    title: Annotated[str, Field(min_length=1, max_length=256)]


class _Relation(_Fact):
    source: _Index
    target: _Index


class Suggestions(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    entities: list[_Entity] = Field(max_length=30)
    relations: list[_Relation] = Field(max_length=30)

    def verify(self, trial_id: str, sample: TrialInputs) -> TrialResult:
        sources = [
            Source(id=i, document_id=c.document_id, chunk_id=c.chunk_id, text=c.text)
            for i, c in enumerate(sample.inputs.chunks, 1)
        ]
        texts = {s.id: s.text for s in sources}
        nodes = {
            i: EntityPreview(id=i, title=n.title, type_name=n.type_name, refs=[n.ref], allowed=True)
            for i, n in enumerate(self.entities, 1)
            if n.title in texts.get(n.ref, "")
        }
        edges = []
        for i, r in enumerate(self.relations, 1):
            text = texts.get(r.ref, "")
            if all(k in nodes and nodes[k].title in text for k in (r.source, r.target)):
                edges.append(
                    RelationPreview(
                        id=i,
                        type_name=r.type_name,
                        source=r.source,
                        target=r.target,
                        refs=[r.ref],
                        allowed=True,
                    )
                )
        return TrialResult(
            trial_id=trial_id,
            estimate=sample.estimate,
            entities=list(nodes.values()),
            relations=edges,
            sources=sources,
            truncated=len(nodes) != len(self.entities) or len(edges) != len(self.relations),
        )


def suggest_types(
    conn: OracleConnectionProtocol, trial_id: str, sample: TrialInputs
) -> TrialResult:
    data = [{"ref": i, "text": c.text} for i, c in enumerate(sample.inputs.chunks, 1)]
    prompt = _PROMPT.format(
        schema=json.dumps(Suggestions.model_json_schema(), ensure_ascii=False),
        sources=json.dumps(data, ensure_ascii=False),
    )
    row = _fetch_one(
        conn,
        """SELECT dbms_vector_chain.utl_to_generate_text(
        :prompt,json(:params)) AS proposal FROM dual""",
        {"prompt": prompt, "params": json.dumps(sample.policy.generation)},
    )
    if not row or not isinstance(row["proposal"], str):
        raise ValueError("提案を取得できませんでした。")
    return Suggestions.model_validate_json(row["proposal"]).verify(trial_id, sample)
