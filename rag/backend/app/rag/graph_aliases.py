"""実体の別名を指定箇所の原文で照合し、版の違う出典キーを持ち越さない。"""

from app.rag.graph_search import Evidence, Item, _id
from app.schemas.graph_governance import GraphEdit


def _key(node: Item, source: Evidence) -> str:
    return _id(node, "s", source.document_id, source.chunk_set_id, source.chunk_id)


def verified(node: Item, edit: GraphEdit) -> dict[str, str]:
    sources = {_key(node, r): r for r in node.evidence}
    result: dict[str, str] = {}
    for proof in edit.alias_proofs:
        ref = sources.get(proof.source_id)
        if (
            not ref
            or proof.value not in edit.aliases
            or proof.value in result
            or ref.text[proof.start : proof.start + len(proof.value)] != proof.value
        ):
            raise ValueError("別名の範囲と原文の位置を確認してください。")
        result[proof.value] = ref.document_id
    return result


def for_save(node: Item, edit: GraphEdit, previous: GraphEdit | None) -> GraphEdit:
    # 旧形式を編集中でも、登録済みの根拠を落としたり別名を無断で広げたりしない。
    unverified = set()
    if previous:
        if "aliases" not in edit.model_fields_set:
            edit = edit.model_copy(update={"aliases": previous.aliases})
        unverified = set(previous.aliases) - {p.value for p in previous.alias_proofs}
        if "alias_proofs" not in edit.model_fields_set:
            edit = edit.model_copy(
                update={
                    "alias_proofs": [p for p in previous.alias_proofs if p.value in edit.aliases]
                }
            )
    if set(edit.aliases) - verified(node, edit).keys() - unverified:
        raise ValueError("新しい別名に出典がありません。")
    return edit


def rebind(before: Item, after: Item, edit: GraphEdit) -> GraphEdit:
    """呼出元で前後の全出典と実体の一意性を確認した後に限る。"""
    verified(before, edit)
    keys = {_key(before, r): _key(after, r) for r in before.evidence}
    result = edit.model_copy(
        update={
            "alias_proofs": [
                p.model_copy(update={"source_id": keys[p.source_id]}) for p in edit.alias_proofs
            ]
        }
    )
    verified(after, result)
    return result
