"""DeepSec を有効にした後は、共有行を材料にした構築物を再利用しない（D-904）。"""

from app.settings import get_settings

_SHARED = (
    "ontology_markdown_snapshot_shared_",
    "ontology_markdown_preparation_shared_",
    "ontology_build_shared_",
)


def shared_output_hidden(identity: str) -> bool:
    legacy_snapshot = identity.startswith(
        "ontology_markdown_snapshot_"
    ) and not identity.startswith("ontology_markdown_snapshot_split_")
    return (
        legacy_snapshot or identity.startswith(_SHARED)
    ) and get_settings().oracle_deepsec_enabled


def require_visible_output(identity: str) -> None:
    if shared_output_hidden(identity):
        from .ontology_service import OntologyNotFoundError

        raise OntologyNotFoundError(
            "ONTOLOGY_REBUILD_REQUIRED", "DeepSec を有効にした後、意味層を再構築してください。"
        )
