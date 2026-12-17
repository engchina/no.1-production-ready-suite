"""照合が一意でない場合は、適用可能な訂正と区別して現行版の確認先だけを返す。"""

from collections import defaultdict
from typing import Literal

from pydantic import BaseModel

from app.clients.graph_authorized import AuthorizedGraph
from app.rag.graph_search import _id
from app.schemas.graph_governance import GraphEdit

type Key = tuple[str, int]
type Reason = Literal["MISSING", "AMBIGUOUS", "CONFIG_CHANGED", "MANUAL_REVIEW", "REVALIDATE"]


class Candidate(BaseModel):
    item_id: str
    label: str
    has_revision: bool


class Conflict(BaseModel):
    kind: Literal["node", "edge"]
    label: str
    reason: Reason
    candidates: list[Candidate]


def labels(graph: AuthorizedGraph) -> dict[Key, str]:
    names = {n.item_id: n.title for n in graph.nodes}
    result: dict[Key, str] = {("n", key): title for key, title in names.items()}
    for e in graph.edges:
        result["e", e.item_id] = f"{names[e.source_id]} ／ {names[e.target_id]}"
    return result


def conflicts(
    old: AuthorizedGraph,
    now: AuthorizedGraph,
    edited: dict[Key, GraphEdit],
    existing: dict[Key, GraphEdit],
    matches: dict[Key, Key],
    *,
    changed: bool,
) -> tuple[list[Conflict], bool]:
    # 前版の ID、訂正の値、識別子、読めない統合先の存在は渡さない。
    prior = labels(old)
    current = labels(now)
    visible = {_id(n, "n", n.item_id) for n in old.nodes}
    ids = {("n", n.item_id): _id(n, "n", n.item_id) for n in now.nodes}
    ids.update({("e", e.item_id): _id(e, "e", e.item_id) for e in now.edges})
    manual = {e.item_id: e for e in now.edges if e.manual}
    old_manual = {e.item_id: e for e in old.edges if e.manual}
    by_name: dict[tuple[str, str], list[Key]] = defaultdict(list)
    for key, label in current.items():
        by_name[key[0], label].append(key)
    result: list[Conflict] = []
    limited = False
    for key, label in prior.items():
        edit = edited.get(key)
        if not edit or (edit.merge_into and edit.merge_into not in visible):
            continue
        target = matches.get(key)
        if target and (target in existing or not (changed or edit.merge_into or edit.identifier)):
            continue
        if key[0] == "e" and key[1] in old_manual:
            edge = old_manual[key[1]]
            same = manual.get(key[1])
            if edit.hidden or (
                same
                and key in existing
                and existing[key] == edit
                and ("n", same.source_id) == matches.get(("n", edge.source_id))
                and ("n", same.target_id) == matches.get(("n", edge.target_id))
            ):
                continue
        # 同名というだけでは修正を移さない。現在の出典を開いて手動で確認する。
        # 同名の別項目に訂正があっても、この競合が解決されたとは限らない。
        choices = [target] if target else by_name[key[0], label]
        reason: Reason
        if changed:
            reason = "CONFIG_CHANGED"
        elif target:
            reason = "MANUAL_REVIEW"
        elif not choices:
            reason = "MISSING"
        elif len(choices) > 1:
            reason = "AMBIGUOUS"
        else:
            reason = "REVALIDATE"
        if len(result) >= 100:
            limited = True
            break
        limited |= len(choices) > 10
        result.append(
            Conflict(
                kind="node" if key[0] == "n" else "edge",
                label=label[:256],
                reason=reason,
                candidates=[
                    Candidate(item_id=ids[k], label=current[k][:256], has_revision=k in existing)
                    for k in choices[:10]
                ],
            )
        )
    return result, limited
