"""解析済みレイアウトを Small-to-Big の親子チャンクへ変換する。

実装は責務ごとの submodule（constants / records / headings / layout / tables / evidence / search_text /
metadata / builder）にあり、ここでは公開 API とテスト・兄弟モジュールが使う名前を再 export する (#891)。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from rag_engine.chunking.builder import (
    _apply_contextual_child_search_text,
    _build_child_chunks_for_engine,
    _build_parent_chunks_for_engine,
    _child_chunk,
    _engine_labels,
    _metadata_by_page,
    _normalize_chunk_metadata,
    _parent_chunk,
    _parent_should_flush,
    _records_by_engine,
    _split_long_text_record,
)
from rag_engine.chunking.builder import (
    _chunk_from_payload as _chunk_from_payload,
)
from rag_engine.chunking.builder import (
    _chunking_config_from_payload as _chunking_config_from_payload,
)
from rag_engine.chunking.builder import (
    _config_hash as _config_hash,
)
from rag_engine.chunking.builder import (
    _create_chunk_run_id as _create_chunk_run_id,
)
from rag_engine.chunking.builder import (
    _effective_engine_ids as _effective_engine_ids,
)
from rag_engine.chunking.builder import (
    _payload_classification as _payload_classification,
)
from rag_engine.chunking.builder import (
    _source_page_count as _source_page_count,
)
from rag_engine.chunking.builder import (
    audit_chunk_retrieval_text as audit_chunk_retrieval_text,
)
from rag_engine.chunking.builder import (
    build_small_to_big_chunks as build_small_to_big_chunks,
)
from rag_engine.chunking.builder import (
    validate_run_id as validate_run_id,
)
from rag_engine.chunking.constants import (
    ANNOTATION_CATEGORIES,
    ATOMIC_CATEGORIES,
    CAPTION_TARGET_CATEGORIES,
    CHILD_SEARCH_TEXT_CHARS_RANGE,
    CHILD_TARGET_CHARS_RANGE,
    CHUNK_TABLE_HEADERS,
    DEFAULT_CHILD_SEARCH_TEXT_MAX_CHARS,
    DEFAULT_CHILD_TARGET_CHARS,
    DEFAULT_CONTEXTUAL_SEARCH_TEXT_ENABLED,
    DEFAULT_PARENT_MAX_CHILDREN,
    DEFAULT_PARENT_MAX_PAGES,
    DEFAULT_PARENT_TARGET_CHARS,
    DEFAULT_SEARCH_TEXT_CONTEXT_MAX_CHARS,
    DEFAULT_TABLE_CHILD_TARGET_CHARS,
    FOOTNOTE_TARGET_CATEGORIES,
    FORM_FIELD_RAW_KEYS,
    FORM_LIKE_CATEGORIES,
    FORM_LIKE_RAW_TYPES,
    FORM_VISUAL_RAW_TYPES,
    HEADING_SOURCES,
    METADATA_ONLY_CATEGORIES,
    NEIGHBOR_CHILD_COUNT_RANGE,
    PARENT_MAX_CHILDREN_RANGE,
    PARENT_MAX_PAGES_RANGE,
    PARENT_TARGET_CHARS_RANGE,
    PROMOTED_TEXT_HEADING_SOURCE,
    RETRIEVAL_TOP_K_RANGE,
    ROUTE_CAPTION_HEADING_SOURCE,
    RUNNING_HEAD_HEADING_SOURCE,
    SEARCH_TEXT_CONTEXT_CHARS_RANGE,
    SECTION_CATEGORIES,
    SECTION_HEADER_HEADING_SOURCE,
    SOURCE_TABLE_CROP_RELATIONSHIP,
    TABLE_CHILD_TARGET_CHARS_RANGE,
    TITLE_HEADING_SOURCE,
    _boilerplate_text_key,
    _checked_bool,
    _checked_int,
    _clean_search_text,
    _compact_json_text,
    _context_preview,
    _int_value,
    _metadata_classification,
    _ordered_nonempty,
    _page_number_footer_pattern,
    _seq_ranges,
    _text_sha256,
    _token_estimate,
    _trim_search_text,
    _unique_refs,
)
from rag_engine.chunking.constants import (
    CHILD_CHUNK_LEVEL as CHILD_CHUNK_LEVEL,
)
from rag_engine.chunking.constants import (
    CHUNK_METADATA_SCHEMA_VERSION as CHUNK_METADATA_SCHEMA_VERSION,
)
from rag_engine.chunking.constants import (
    CHUNK_SCHEMA_VERSION as CHUNK_SCHEMA_VERSION,
)
from rag_engine.chunking.constants import (
    CHUNK_STRATEGY as CHUNK_STRATEGY,
)
from rag_engine.chunking.constants import (
    CHUNKS_DIRECTORY as CHUNKS_DIRECTORY,
)
from rag_engine.chunking.constants import (
    DEFAULT_NEIGHBOR_CHILD_COUNT as DEFAULT_NEIGHBOR_CHILD_COUNT,
)
from rag_engine.chunking.constants import (
    LATEST_CHUNKS_FILE as LATEST_CHUNKS_FILE,
)
from rag_engine.chunking.constants import (
    PARENT_CHUNK_LEVEL as PARENT_CHUNK_LEVEL,
)
from rag_engine.chunking.constants import (
    RUN_ID_PATTERN as RUN_ID_PATTERN,
)
from rag_engine.chunking.constants import (
    SEARCH_TEXT_SCHEMA_VERSION as SEARCH_TEXT_SCHEMA_VERSION,
)
from rag_engine.chunking.constants import (
    ChunkingConfig as ChunkingConfig,
)
from rag_engine.chunking.constants import (
    ChunkingResult as ChunkingResult,
)
from rag_engine.chunking.constants import (
    DocumentChunk as DocumentChunk,
)
from rag_engine.chunking.constants import (
    _bool_value as _bool_value,
)
from rag_engine.chunking.constants import (
    _flatten_table_html as _flatten_table_html,
)
from rag_engine.chunking.constants import (
    _format_seq_ranges as _format_seq_ranges,
)
from rag_engine.chunking.constants import (
    _page_span as _page_span,
)
from rag_engine.chunking.constants import (
    _preview as _preview,
)
from rag_engine.chunking.constants import (
    _required_string as _required_string,
)
from rag_engine.chunking.constants import (
    _string_list as _string_list,
)
from rag_engine.chunking.evidence import (
    _annotation_context,
    _caption_context,
    _display_regions,
    _evidence_image_key,
    _footnote_context,
    _form_context,
    _form_image_evidence,
    _form_region_covers_fields,
    _formula_context,
    _image_evidence,
    _is_form_visual_ref,
    _list_context,
    _merged_image_evidence,
    _source_categories,
    _source_record_ref,
    _table_image_evidence,
    _union_ref_bboxes,
)
from rag_engine.chunking.headings import (
    _CHAPTER_LEVEL,
    _CIRCLED_LEVEL,
    _DOTTED_HEADING_PATTERN,
    _LETTERED_LEVEL,
    _RUNNING_FOOTER_TOP,
    _RUNNING_HEADER_TOP,
    _RUNNING_HEIGHT_TOLERANCE,
    _SECTION_PATH_LIMIT,
    _TOC_MIN_ENTRIES,
    _TOC_MIN_REAPPEARING,
    _UNIT_MAX_LEVEL,
    _heading_form,
    _heading_key,
    _heading_level,
    _heading_source,
    _marker_only_pattern,
    _merge_logical_page_labels,
    _merge_section_path_sources,
    _merge_section_paths,
    _page_band,
    _promote_headings,
    _record_height,
    _route_caption_pattern,
    _running_heading_keys,
    _section_path_state_after,
    _section_unit_cached,
    _sentence_boundary_pattern,
    _series_start_pattern,
    _step_marker_pattern,
    _toc_entry_ids,
    _toc_entry_pattern,
    _updated_section_path,
    layout_section_paths,
)
from rag_engine.chunking.headings import (
    _section_unit as _section_unit,
)
from rag_engine.chunking.layout import (
    _annotate_layout_records,
    _annotate_list_group,
    _annotate_list_records,
    _attached_layout_annotations,
    _attached_layout_annotations_by_target,
    _attached_layout_annotations_for_targets,
    _engine_page_key,
    _inline_icons_by_merge_target,
    _is_annotation_target_record,
    _is_excluded_page_boilerplate_record,
    _is_list_sequence_boundary,
    _is_page_boilerplate_item,
    _layout_target_score,
    _looks_like_page_boilerplate_text,
    _mark_layout_relationship,
    _nearest_layout_target,
    _table_contained_visual_ids,
    _visual_group_key,
    _visual_groups,
)
from rag_engine.chunking.metadata import (
    _CHUNK_LAYOUT_KEYS,
    _CHUNK_METADATA_OPTIONAL_KEYS,
    _CHUNK_METADATA_REQUIRED_KEYS,
    _chunk_classification_metadata,
    _chunk_metadata,
    _project_chunk_metadata,
    _rounded_coordinates,
    _validate_chunk_metadata_v4,
    _without_table_cells,
)
from rag_engine.chunking.records import (
    _bbox_contains,
    _bbox_gap,
    _bbox_horizontal_overlap,
    _bbox_intersects,
    _bbox_tuple,
    _buffer_has_body,
    _filter_image_evidence,
    _first_text_value,
    _form_field_payload,
    _form_record_text,
    _formula_payload,
    _has_explicit_form_role,
    _image_evidence_embedding_modality,
    _image_fallback_text,
    _is_attached_atomic_annotation,
    _is_form_like_record,
    _join_records_text,
    _list_level,
    _list_marker,
    _optional_bool_value,
    _raw_has_value,
    _record_can_supply_image_evidence,
    _record_text,
    _record_text_for_chunk,
    _record_visual_role,
    _records_char_count,
    _relative_position,
    _table_structure,
    _table_visual_evidence_label,
    _table_visual_evidence_text,
)
from rag_engine.chunking.search_text import (
    _REPEATED_SEPARATOR_PATTERN,
    _append_search_component,
    _child_search_keywords,
    _child_search_text,
    _chunk_page_context_text,
    _classification_search_text,
    _content_signal_text,
    _form_search_text,
    _formula_search_text,
    _pack_search_context,
    _table_search_text,
    _visual_search_text,
    _without_screen_examples,
)
from rag_engine.chunking.search_text import (
    CHILD_SEARCH_TEXT_HEADER as CHILD_SEARCH_TEXT_HEADER,
)
from rag_engine.chunking.tables import (
    _attach_unmatched_table_visuals,
    _contained_table_visual_evidence,
    _estimated_table_row_group_bbox,
    _normalized_table_context,
    _paired_picture_ocr_text,
    _source_table_crop_evidence,
    _table_context,
    _table_record_with_metadata,
    _table_row_group_records,
    _table_supplements_by_table,
    _table_visual_evidence_for_row_group,
    _table_visual_key,
    _visual_evidence_matches_row_group,
)

if TYPE_CHECKING:
    from rag_engine.chunking.presentation import (
        chunk_table_rows as chunk_table_rows,
    )
    from rag_engine.chunking.presentation import (
        summarize_chunk_run as summarize_chunk_run,
    )
    from rag_engine.chunking.storage import (
        _load_latest_chunk_run_for_source_identity as _load_latest_chunk_run_for_source_identity,
    )
    from rag_engine.chunking.storage import (
        _load_viewer_payload as _load_viewer_payload,
    )
    from rag_engine.chunking.storage import (
        _optional_file_sha256 as _optional_file_sha256,
    )
    from rag_engine.chunking.storage import (
        _write_json as _write_json,
    )
    from rag_engine.chunking.storage import (
        _write_jsonl as _write_jsonl,
    )
    from rag_engine.chunking.storage import (
        chunk_payload as chunk_payload,
    )
    from rag_engine.chunking.storage import (
        chunk_result_from_payload as chunk_result_from_payload,
    )
    from rag_engine.chunking.storage import (
        create_chunk_run as create_chunk_run,
    )
    from rag_engine.chunking.storage import (
        load_chunk_run_by_id as load_chunk_run_by_id,
    )
    from rag_engine.chunking.storage import (
        load_latest_chunk_run as load_latest_chunk_run,
    )
    from rag_engine.chunking.storage import (
        load_latest_chunk_run_for_run_source as load_latest_chunk_run_for_run_source,
    )
    from rag_engine.chunking.storage import (
        load_latest_chunk_run_for_source as load_latest_chunk_run_for_source,
    )
    from rag_engine.chunking.storage import (
        load_latest_or_source_chunk_run as load_latest_or_source_chunk_run,
    )


def __getattr__(name: str) -> Any:
    """旧 chunking API の保存・表示関数を遅延転送する。"""
    if name in [
        "_optional_file_sha256",
        "_load_latest_chunk_run_for_source_identity",
        "_load_viewer_payload",
        "_write_json",
        "_write_jsonl",
        "chunk_payload",
        "chunk_result_from_payload",
        "create_chunk_run",
        "load_chunk_run_by_id",
        "load_latest_chunk_run",
        "load_latest_chunk_run_for_run_source",
        "load_latest_chunk_run_for_source",
        "load_latest_or_source_chunk_run",
    ]:
        from importlib import import_module

        return getattr(import_module("rag_engine.chunking.storage"), name)
    if name in ["chunk_table_rows", "summarize_chunk_run"]:
        from importlib import import_module

        return getattr(import_module("rag_engine.chunking.presentation"), name)
    raise AttributeError(name)
