"""Graph の再分割片を、構築時に記録した原文と現在読める原文に照合する。

隔離した表の 1 行は既存の原文 chunk 1 件。表の作り直しや別の構築で同じ行番号を
使うことがある。呼び出し側は構築の記録から範囲を取り、現在の権限・所属・版で
原文を引き直す。モデルの記述や別の行の同文から出所を補わない。
"""

from collections.abc import Mapping
from dataclasses import dataclass
from hashlib import sha256

from rag_engine.retrieval.character_forms import fold_text
from rag_parser_core.extraction import is_derived_content

from app.schemas.document import DocumentChunkView


@dataclass(frozen=True, slots=True)
class GraphSourceScope:
    # テナント指定のない KB の NULL は他のテナントと一致しない。
    tenant_id_hash: str | None
    knowledge_base_id: str
    build_id: str
    owner: str
    source: str
    source_id: int

    def __post_init__(self) -> None:
        if (
            (self.tenant_id_hash is not None and not self.tenant_id_hash.strip())
            or not all(
                item.strip()
                for item in (
                    self.knowledge_base_id,
                    self.build_id,
                    self.owner,
                    self.source,
                )
            )
            or type(self.source_id) is not int
            or self.source_id <= 0
        ):
            raise ValueError("構築の範囲と原文表の識別子が必要です。")

    def row_id(self, doc_key: object) -> int | None:
        """Oracle の JSON を復号した DOC_KEY を受け取る。複合キーは対象外。"""
        if not isinstance(doc_key, Mapping):
            return None
        key = doc_key.get("KEY")
        if (
            doc_key.get("OWNER") != self.owner
            or doc_key.get("SOURCE") != self.source
            or type(doc_key.get("SOURCE_ID")) is not int
            or doc_key["SOURCE_ID"] != self.source_id
            or not isinstance(key, Mapping)
            or set(key) != {"ID"}
        ):
            return None
        value = key["ID"]
        return value if type(value) is int and value > 0 else None


def graph_text(text: str) -> str:
    """Oracle に渡す写しの本文。全角・半角などの表記だけが違う名前を、1 つのエンティティにする。

    検索の索引と同じ形にそろえる（D-7423）。原文・hash・根拠の表示は変えない。
    """
    folded = fold_text(text)
    return folded if folded.strip() else text


@dataclass(frozen=True, slots=True)
class GraphSourceRow:
    scope: GraphSourceScope
    row_id: int
    document_id: str
    chunk_set_id: str
    chunk_id: str
    element_ids: tuple[str, ...]
    text_sha256: str

    @classmethod
    def capture(
        cls, scope: GraphSourceScope, row_id: int, chunk_set_id: str, chunk: DocumentChunkView
    ) -> "GraphSourceRow":
        """原文表に書く直前の版と本文を記録する。派生情報は入力にしない。"""
        metadata_kind = chunk.metadata.get("content_kind")
        if (
            type(row_id) is not int
            or row_id <= 0
            or not all(
                v.strip() for v in (chunk.document_id, chunk_set_id, chunk.chunk_id, chunk.text)
            )
            or chunk.metadata.get("chunk_set_id", chunk_set_id) != chunk_set_id
            or is_derived_content(chunk.content_kind, chunk.metadata)
            or (metadata_kind is not None and not isinstance(metadata_kind, str))
            or is_derived_content(metadata_kind, chunk.metadata)
        ):
            raise ValueError("版と本文を確認できる原文が必要です。")
        return cls(
            scope,
            row_id,
            chunk.document_id,
            chunk_set_id,
            chunk.chunk_id,
            tuple(chunk.element_ids),
            sha256(chunk.text.encode("utf-8")).hexdigest(),
        )


@dataclass(frozen=True, slots=True)
class GraphSourceEvidence:
    source: GraphSourceRow
    # 断片を見つけた本文（`graph_text` か、以前の構築では原文）の中の文字位置。
    # 先頭は 0、終端を含まない。文書全体の位置ではない。
    span: tuple[int, int] | None


def verify_graph_fragment(
    *,
    scope: GraphSourceScope,
    doc_key: object,
    fragment: str,
    source: GraphSourceRow,
    current_chunk_set_id: str,
    current: DocumentChunkView | None,
) -> GraphSourceEvidence | None:
    """照合不能なら除外。同じ行で位置だけが曖昧なら親の原文までに留める。"""
    if current is None or not fragment.strip() or source.scope != scope:
        return None
    row_id = scope.row_id(doc_key)
    if row_id is None or row_id != source.row_id:
        return None
    try:
        actual = GraphSourceRow.capture(scope, row_id, current_chunk_set_id, current)
    except ValueError:
        return None
    if actual != source:
        return None
    # 表記をそろえる前に構築した Graph は、原文のままの断片を持つ。
    text = next((t for t in (graph_text(current.text), current.text) if fragment in t), None)
    if text is None:
        return None
    start = text.find(fragment)
    # 重なった一致も数える。片の通番や並びだけで位置を推定しない。
    if text.find(fragment, start + 1) >= 0:
        return GraphSourceEvidence(source, None)
    return GraphSourceEvidence(source, (start, start + len(fragment)))
