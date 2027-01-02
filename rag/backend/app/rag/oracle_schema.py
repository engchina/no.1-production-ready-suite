"""Oracle AI Database schema artifact generator.

Oracle DDL は staging / production でレビュー済み artifact として適用する。
この CLI はアプリ内の DDL 契約から deterministic な SQL と manifest を生成する。
"""

import argparse
import hashlib
import json
import re
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from app.clients.chat_retired_schema import (
    RETIRE_CHAT_MIGRATION,
    RETIRED_CHAT_TABLES,
    RETIRED_RUN_HISTORY_INDEX_SCHEMA,
    release_retired_chat_trace_bodies,
    retire_chat_sql,
)
from app.clients.chunk_carryover_store import retired_chunk_hash_schema_sql
from app.clients.document_category_store import oracle_document_category_schema_sql
from app.clients.document_cleanup_store import oracle_document_cleanup_schema_sql
from app.clients.document_summary_store import oracle_document_summary_schema_sql
from app.clients.entity_store import oracle_entity_schema_sql
from app.clients.evaluation_testset_retired_schema import RETIRED_EVALUATION_TESTSET_SCHEMA
from app.clients.evaluation_workbook_store import oracle_evaluation_source_workbook_schema_sql
from app.clients.extraction_revision_store import oracle_extraction_revision_schema_sql
from app.clients.graph_build_schema import GRAPH_BUILD_SCHEMA
from app.clients.graph_limit_schema import (
    GRAPH_LIMIT_SCHEMA,
    RETIRED_GRAPH_RESERVATION_SCHEMA,
    removed_graph_cost_settings_sql,
    removed_graph_limits_sql,
)
from app.clients.graph_publication_schema import GRAPH_PUBLICATION_SCHEMA
from app.clients.graph_retired_schema import (
    RETIRED_GRAPH_EDIT_SCHEMA,
    RETIRED_GRAPH_EXTRA_TABLES,
    RETIRED_GRAPH_PLAN_QUOTA_SCHEMA,
    RETIRED_GRAPH_RECOMMEND_QUOTA_SCHEMA,
    remove_retired_graph_config_fields,
    retire_graph_extras_sql,
)
from app.clients.graph_trial_schema import GRAPH_TRIAL_SCHEMA
from app.clients.language_pack_release_store import language_pack_release_statements
from app.clients.native_hybrid_schema import (
    NATIVE_SCOPE_COVER_INDEX_SQL,
    chunk_embedding_trigger_sql,
    native_hybrid_ivf_migration_sql,
    native_hybrid_migration_sql,
    native_hybrid_missing_scope_migration_sql,
    native_hybrid_objects_sql,
    native_hybrid_scope_migration_sql,
    native_hybrid_scope_objects_sql,
    native_hybrid_sync_columns_migration_sql,
    native_hybrid_text_search_migration_sql,
)
from app.clients.native_maintenance_schema import (
    native_maintenance_activation_sql,
    native_maintenance_current_activation_sql,
    native_maintenance_tables_sql,
    native_maintenance_trigger_sql,
)
from app.clients.oracle import (
    oracle_answer_prompt_schema_sql,
    oracle_answer_record_schema_sql,
    oracle_chunk_document_index_sql,
    oracle_chunk_embedding_schema_sql,
    oracle_chunk_scope_document_index_sql,
    oracle_chunk_set_schema_sql,
    oracle_document_recipe_schema_sql,
    oracle_document_schema_sql,
    oracle_document_sections_schema_sql,
    oracle_evaluation_artifact_schema_sql,
    oracle_evaluation_job_case_result_schema_sql,
    oracle_evaluation_job_schema_sql,
    oracle_feedback_details_schema_sql,
    oracle_feedback_schema_sql,
    oracle_ingestion_job_schema_sql,
    oracle_ingestion_segment_schema_sql,
    oracle_knowledge_base_schema_sql,
    oracle_role_access_schema_sql,
    oracle_search_answer_profile_knowledge_schema_sql,
    oracle_search_answer_profile_schema_sql,
    oracle_vector_index_create_sql,
    oracle_vector_schema_sql,
)
from app.clients.oracle_run_history import oracle_run_history_schema_sql
from app.clients.recipe_version_log import recipe_version_log_schema_sql
from app.clients.section_map_store import oracle_section_map_schema_sql
from app.clients.section_revision_store import oracle_section_revision_schema_sql
from app.clients.support_guide_retired_schema import (
    RETIRED_SUPPORT_GUIDE_EMBEDDING_SCHEMA,
    retire_support_guide_v2_sql,
)
from app.clients.support_guide_store import (
    oracle_support_guide_revision_schema_sql,
    oracle_support_guide_schema_sql,
    unpublish_archived_guides_sql,
)
from app.clients.wiki_graph_index import GRAPH_SCHEMA, backfill_graph_index
from app.clients.wiki_reference_index import REFERENCE_SCHEMA, backfill_references
from app.clients.wiki_store import backfill_unit_titles, wiki_schema_sql
from app.rag.approved_faq_5107_migration import (
    removed_approved_faq_fields_sql,
    removed_faq_answer_prompt_sql,
)
from app.rag.domain_keywords_7057_migration import retired_domain_keywords_sql
from app.rag.ingestion_language import language_pack_artifact_statements
from app.rag.language_pack_retired_fields import (
    RETIRED_4784_FIELDS,
    RETIRED_5515_LABEL_FIELDS,
    RETIRED_7229_FIELDS,
    RETIRED_ANSWER_CHECK_CUE_FIELDS,
    RETIRED_ANSWER_LABEL_FIELDS,
    RETIRED_CRAG_ANSWER_LABEL_FIELDS,
    RETIRED_EVIDENCE_TAG_FIELDS,
    RETIRED_QUESTION_CUE_FIELDS,
    RETIRED_QUESTION_WORD_FIELDS,
    RETIRED_SECTIONS,
    RETIRED_UNREAD_FIELDS,
    RETIRED_UNREAD_SECTIONS,
    remove_retired_language_pack_fields,
)
from app.rag.prompt_overrides_4782_generation_migration import removed_prompt_overrides_sql
from app.rag.prompt_overrides_6273_vision_migration import (
    removed_prompt_overrides_sql as removed_vision_prompt_overrides_sql,
)
from app.rag.request_context import with_system_access
from app.rag.runtime_rules_4799_migration import removed_runtime_rules_sql
from app.rag.search_answer_profile_migration import rename_sql as search_answer_profile_rename_sql
from app.rag.search_answer_profile_retired_fields import (
    KEPT_LANGUAGE_PACK_SECTIONS,
    KEPT_QUERY_FIELDS,
    remove_retired_search_answer_profile_fields,
)
from app.rag.vector_index_adapter import default_vector_index_build
from app.rag.wiki_models import WIKI_RELATION_PRIORITY

SCHEMA_NAME = "production-ready-rag-oracle-26ai"
SCHEMA_VERSION = "3"
MIGRATION_ARTIFACT_VERSION = "20261009_001"
VECTOR_CONTRACT = "VECTOR(1536, FLOAT32)"
# 新しい環境の主検索索引の契約(作成の DDL と同じく、既定の検索精度の推奨ビルドから作る。#1990)。
_DEFAULT_VECTOR_INDEX_BUILD = default_vector_index_build()
VECTOR_INDEX_CONTRACT = {
    "type": "HNSW",
    "distance": _DEFAULT_VECTOR_INDEX_BUILD.distance,
    "target_accuracy": _DEFAULT_VECTOR_INDEX_BUILD.target_accuracy,
    "neighbors": _DEFAULT_VECTOR_INDEX_BUILD.neighbors,
    "efconstruction": _DEFAULT_VECTOR_INDEX_BUILD.efconstruction,
}


def vector_index_reindex_sql(
    *,
    target_accuracy: int,
    neighbors: int,
    efconstruction: int,
    distance: str = "COSINE",
    table: str = "rag_chunk_embeddings",
    index: str = "rag_chunks_embedding_hnsw_idx",
) -> str:
    """選択 profile のビルド推奨値で HNSW 索引を再作成する DDL を返す。

    backend は実行時に DDL を実行しないため、ここでは適用用の SQL を生成するだけにする
    (DBA がレビュー済み artifact として適用する)。引数は ``resolve_vector_index_adapter``
    で解決済みの値を呼び出し側が渡す。
    対象は主検索索引(rag_chunk_embeddings の埋め込み。#5241)だけ。
    """
    create_sql = oracle_vector_index_create_sql(
        table=table,
        index=index,
        target_accuracy=target_accuracy,
        neighbors=neighbors,
        efconstruction=efconstruction,
        distance=distance,
    )
    return f"DROP INDEX {index};\n{create_sql}"


@dataclass(frozen=True)
class OracleSchemaSection:
    """Oracle schema artifact の論理セクション。

    `destructive_note` は、データを消す（テーブルの DROP・行の DELETE を含む）migration の印と、
    消えるデータ・適用の前にすることの説明（#619）。空でない migration が未適用なら、
    「作成・更新」（画面・`system_schema_cli initialize`）は明示の承認が無ければ止まり、
    実 Oracle のテストの fixture は当てない。checksum（SQL だけから作る）には含めない。

    `data_step` は SQL だけでは書けないデータの移行（保存値から hash を計算し直すなど）。
    `sql` の後に同じ接続で呼ぶ。途中で止まって流し直しても同じ結果になるように書く。
    未初期化の DB では呼ばない。
    """

    name: str
    table_name: str
    sql: str
    destructive_note: str = ""
    data_step: Callable[[Any], None] | None = None

    @property
    def destructive(self) -> bool:
        return bool(self.destructive_note)


def oracle_system_schema_control_sql() -> str:
    """明示的な schema 操作の lease / migration ledger 用 DDL を返す。"""
    return """
CREATE TABLE rag_schema_operations (
    operation_key    VARCHAR2(64) PRIMARY KEY,
    status           VARCHAR2(16) DEFAULT 'IDLE' NOT NULL,
    operation_kind   VARCHAR2(16),
    lease_owner      VARCHAR2(64),
    lease_expires_at TIMESTAMP WITH TIME ZONE,
    last_error_code  VARCHAR2(64),
    schema_epoch     NUMBER(19) DEFAULT 0 NOT NULL,
    updated_at       TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT rag_schema_operations_status_ck
        CHECK (status IN ('IDLE', 'RUNNING', 'FAILED')),
    CONSTRAINT rag_schema_operations_kind_ck
        CHECK (operation_kind IS NULL OR operation_kind IN ('INITIALIZE', 'RECREATE'))
);

CREATE TABLE rag_schema_migrations (
    migration_name VARCHAR2(64) PRIMARY KEY,
    description    VARCHAR2(512) NOT NULL,
    checksum       CHAR(64) NOT NULL,
    applied_at     TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL
);

MERGE INTO rag_schema_operations target
USING (
    SELECT 'system_schema' AS operation_key
    FROM dual
) source
ON (target.operation_key = source.operation_key)
WHEN NOT MATCHED THEN INSERT (
    operation_key,
    status,
    schema_epoch,
    updated_at
) VALUES (
    source.operation_key,
    'IDLE',
    0,
    SYSTIMESTAMP
);
""".strip()


def oracle_schema_sections() -> list[OracleSchemaSection]:
    """production RAG に必要な Oracle schema section を順序付きで返す。"""
    return [
        OracleSchemaSection(
            name="system_schema_control",
            table_name="rag_schema_operations",
            sql=oracle_system_schema_control_sql(),
        ),
        OracleSchemaSection(
            name="language_pack_releases",
            table_name="rag_language_pack_releases",
            sql=language_pack_release_statements(),
        ),
        OracleSchemaSection(
            name="documents",
            table_name="rag_documents",
            sql=oracle_document_schema_sql(),
        ),
        OracleSchemaSection(
            name="document_recipes",
            table_name="rag_document_recipes",
            sql=oracle_document_recipe_schema_sql(),
        ),
        OracleSchemaSection(
            name="knowledge_bases",
            table_name="rag_knowledge_bases",
            sql=oracle_knowledge_base_schema_sql(),
        ),
        OracleSchemaSection(
            name="search_answer_profiles",
            table_name="rag_search_answer_profiles",
            sql=oracle_search_answer_profile_schema_sql(),
        ),
        OracleSchemaSection(
            name="answer_records",
            table_name="rag_answer_records",
            sql=oracle_answer_record_schema_sql(),
        ),
        OracleSchemaSection(
            name="answer_prompts",
            table_name="rag_answer_prompts",
            sql=oracle_answer_prompt_schema_sql(),
        ),
        # 実行履歴（RAG 検索・Wiki 検索・Graph 検索の実行。#1890）。
        OracleSchemaSection(
            name="run_history",
            table_name="rag_run_history",
            sql=oracle_run_history_schema_sql(),
        ),
        # 文書の分類の一覧（大分類 → 中分類 → 小分類。#2131）。
        OracleSchemaSection(
            name="document_categories",
            table_name="rag_document_categories",
            sql=oracle_document_category_schema_sql(),
        ),
        # 文書の削除の後始末（保存先から消せなかった原本・成果物）の記録（#2452）。
        OracleSchemaSection(
            name="document_cleanups",
            table_name="rag_document_cleanups",
            sql=oracle_document_cleanup_schema_sql(),
        ),
        OracleSchemaSection(
            name="search_answer_profile_knowledge",
            table_name="rag_search_answer_profile_knowledge",
            sql=oracle_search_answer_profile_knowledge_schema_sql(),
        ),
        # 業務ガイド（#1237）。頭（下書き）と公開の版。
        OracleSchemaSection(
            name="support_guides",
            table_name="rag_support_guides",
            sql=oracle_support_guide_schema_sql(),
        ),
        OracleSchemaSection(
            name="support_guide_revisions",
            table_name="rag_support_guide_revisions",
            sql=oracle_support_guide_revision_schema_sql(),
        ),
        OracleSchemaSection(
            name="document_sections",
            table_name="rag_document_sections",
            sql=oracle_document_sections_schema_sql(),
        ),
        OracleSchemaSection(
            name="document_section_revisions",
            table_name="rag_document_section_revisions",
            sql=oracle_section_revision_schema_sql(),
        ),
        OracleSchemaSection(
            name="ingestion_jobs",
            table_name="rag_ingestion_jobs",
            sql=oracle_ingestion_job_schema_sql(),
        ),
        OracleSchemaSection(
            name="ingestion_segments",
            table_name="rag_ingestion_segments",
            sql=oracle_ingestion_segment_schema_sql(),
        ),
        OracleSchemaSection(
            name="chunks",
            table_name="rag_chunks",
            sql=oracle_vector_schema_sql(),
        ),
        # chunk の埋め込み（#5241）。rag_chunks を参照し、原生索引の同期 trigger が読む。
        OracleSchemaSection(
            name="chunk_embeddings",
            table_name="rag_chunk_embeddings",
            sql=oracle_chunk_embedding_schema_sql(),
        ),
        OracleSchemaSection(
            name="native_hybrid", table_name="rag_chunks", sql=native_hybrid_objects_sql()
        ),
        OracleSchemaSection(
            name="chunk_sets",
            table_name="rag_chunk_sets",
            sql=oracle_chunk_set_schema_sql(),
        ),
        OracleSchemaSection(
            name="native_maintenance",
            table_name="rag_native_index_maintenance",
            sql=native_maintenance_tables_sql()
            + "\n\n"
            + native_maintenance_current_activation_sql(),
        ),
        OracleSchemaSection(
            name="native_search_scopes",
            table_name="rag_native_search_scopes",
            sql=native_hybrid_scope_objects_sql(),
        ),
        OracleSchemaSection(
            name="document_extraction_revisions",
            table_name="rag_document_extraction_revisions",
            sql=oracle_extraction_revision_schema_sql(),
        ),
        # 実体の層（#1362）。実体・別名・実体と chunk の関連。rag_chunk_sets / rag_chunks
        # を参照する。
        OracleSchemaSection(
            name="entities",
            table_name="rag_entities",
            sql=oracle_entity_schema_sql(),
        ),
        # 章節と chunk の対応（#1438）。rag_chunks を参照する。
        OracleSchemaSection(
            name="section_map",
            table_name="rag_chunk_set_sections",
            sql=oracle_section_map_schema_sql(),
        ),
        # 切替の履歴（#4167）。文書とレシピを参照する。
        OracleSchemaSection(
            name="recipe_version_log",
            table_name="rag_recipe_version_log",
            sql=recipe_version_log_schema_sql(),
        ),
        # 清掃で消した版の chunk の本文の hash（#4169）。文書とレシピを参照する。
        OracleSchemaSection(
            name="retired_chunk_hashes",
            table_name="rag_retired_chunk_hashes",
            sql=retired_chunk_hash_schema_sql(),
        ),
        # Wiki の構築（#4941）。解析済みの原文を参照し、本文の処理方式を変えない。
        OracleSchemaSection(
            name="document_wiki", table_name="rag_wiki_documents", sql=wiki_schema_sql()
        ),
        OracleSchemaSection(
            name="wiki_graph_nodes", table_name="rag_wiki_graph_nodes", sql=GRAPH_SCHEMA
        ),
        # 案内の、別の文書への参照（#5784）。Wiki の案内を参照する。
        OracleSchemaSection(
            name="wiki_references", table_name="rag_wiki_references", sql=REFERENCE_SCHEMA
        ),
        OracleSchemaSection(
            name="graph_builds", table_name="rag_kb_graph_configs", sql=GRAPH_BUILD_SCHEMA
        ),
        OracleSchemaSection(
            name="graph_publication", table_name="rag_kb_graph_nodes", sql=GRAPH_PUBLICATION_SCHEMA
        ),
        OracleSchemaSection(
            name="graph_limits", table_name="rag_global_graph_policy", sql=GRAPH_LIMIT_SCHEMA
        ),
        # 文書全体の要約（#4793）。文書を参照する。
        OracleSchemaSection(
            name="document_summaries",
            table_name="rag_document_summaries",
            sql=oracle_document_summary_schema_sql(),
        ),
        OracleSchemaSection(
            name="citation_feedback",
            table_name="rag_citation_feedback",
            sql=oracle_feedback_schema_sql(),
        ),
        OracleSchemaSection(
            name="feedback_details",
            table_name="rag_feedback_details",
            sql=oracle_feedback_details_schema_sql(),
        ),
        OracleSchemaSection(
            name="evaluation_artifacts",
            table_name="rag_evaluation_runs",
            sql=oracle_evaluation_artifact_schema_sql(),
        ),
        # 品質評価にアップロードした Excel（#4212）。job が参照するので先に作る。
        OracleSchemaSection(
            name="evaluation_source_workbooks",
            table_name="rag_evaluation_source_workbooks",
            sql=oracle_evaluation_source_workbook_schema_sql(),
        ),
        # 品質評価の job（非同期の実行・進捗・取り消し。#390）。
        OracleSchemaSection(
            name="evaluation_jobs",
            table_name="rag_evaluation_jobs",
            sql=oracle_evaluation_job_schema_sql(),
        ),
        # 品質評価の job のケースごとの結果（#4208）。
        OracleSchemaSection(
            name="evaluation_job_case_results",
            table_name="rag_evaluation_job_case_results",
            sql=oracle_evaluation_job_case_result_schema_sql(),
        ),
        # ロールの RAG 権限と対象範囲（#214）。
        # PLATFORM_ROLES と検索・回答プロファイル・KB を参照する。
        OracleSchemaSection(
            name="role_access",
            table_name="rag_role_permissions",
            sql=oracle_role_access_schema_sql(),
        ),
    ]


def oracle_schema_sql(sections: Sequence[OracleSchemaSection] | None = None) -> str:
    """SQLcl 等で適用できる Oracle schema SQL artifact を返す。"""
    resolved_sections = list(sections or oracle_schema_sections())
    return (
        "\n\n".join(
            f"-- section: {section.name}\n{section.sql.rstrip()}" for section in resolved_sections
        )
        + "\n"
    )


def oracle_schema_migration_sections() -> list[OracleSchemaSection]:
    """過去の SQL/checksum は archive で固定し、新 migration だけを追加する。"""
    archive = json.loads(
        (Path(__file__).parent / "schema_migrations/pre_profile_rename.json").read_text()
    )
    sections = [OracleSchemaSection(**item) for item in archive["migrations"]]
    sections.append(
        OracleSchemaSection(
            name="20261003_001_search_answer_profiles",
            table_name="rag_search_answer_profiles",
            sql=search_answer_profile_rename_sql(),
            destructive_note=(
                "旧権限 code を新 code へコピーした後、旧 code の grant 行だけを削除します。"
                "実効権限と対象 ID・業務データは保持します。"
                "更新前に schema / 権限を export してください。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261005_001_message_answer_runs",
            table_name="rag_messages",
            sql=message_answer_runs_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261007_001_document_superseded",
            table_name="rag_documents",
            sql=document_superseded_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261009_001_entity_layer",
            table_name="rag_entities",
            sql=entity_layer_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261011_001_section_chunk_map",
            table_name="rag_chunk_set_sections",
            sql=section_chunk_map_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261015_001_message_clarification",
            table_name="rag_messages",
            sql=message_clarification_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261015_002_run_history",
            table_name="rag_run_history",
            sql=run_history_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261015_003_run_history_conversation_idx",
            table_name="rag_run_history",
            sql=run_history_conversation_index_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261015_004_ingestion_job_progress",
            table_name="rag_ingestion_jobs",
            sql=ingestion_job_progress_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261016_001_retire_evaluation_compare",
            table_name="rag_evaluation_jobs",
            sql=retire_evaluation_compare_migration_sql(),
            destructive_note=(
                "品質評価の設定比較（#2088 で削除）の job の行（kind = 'compare'）を削除し、"
                "設定比較だけが使った列（rag_evaluation_runs.best_experiment_id・"
                "rag_evaluation_jobs.current_experiment_id）と索引を削除します。"
                "評価の結果（rag_evaluation_runs の行と result_json）は残ります。"
                "設定比較の job の記録が要るなら、"
                "更新前に rag_evaluation_jobs を書き出してください。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261016_003_document_categories",
            table_name="rag_document_categories",
            sql=document_categories_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261018_001_support_guide_embeddings",
            table_name="rag_support_guide_embeddings",
            sql=support_guide_embeddings_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261018_002_message_answer_notice",
            table_name="rag_messages",
            sql=answer_notice_column_migration_sql("RAG_MESSAGES"),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261018_003_answer_record_notice",
            table_name="rag_answer_records",
            sql=answer_notice_column_migration_sql("RAG_ANSWER_RECORDS"),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261018_004_support_guide_schema_v2",
            table_name="rag_support_guides",
            sql=support_guide_schema_v2_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261019_001_restore_document_classification",
            table_name="rag_documents",
            sql=restore_document_classification_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261019_002_document_cleanups",
            table_name="rag_document_cleanups",
            sql=document_cleanups_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261019_003_structured_records_jsonl_profiles",
            table_name="rag_document_recipes",
            sql=structured_records_jsonl_profiles_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261019_010_message_attachments",
            table_name="rag_messages",
            sql=message_attachments_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261021_001_answer_prompt_placeholders",
            table_name="rag_answer_prompts",
            sql=answer_prompt_placeholders_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261021_002_document_delete_fk_indexes",
            table_name="rag_documents",
            sql="""
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_indexes
    WHERE index_name = 'RAG_ARTIFACT_LAYERS_DOCUMENT_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'CREATE INDEX rag_artifact_layers_document_idx '
            || 'ON rag_artifact_layers (document_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes
    WHERE index_name = 'RAG_DOCUMENTS_DUPLICATE_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'CREATE INDEX rag_documents_duplicate_idx '
            || 'ON rag_documents (duplicate_of_document_id)';
    END IF;
END;
/
""".strip(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261022_001_cited_evidence",
            table_name="rag_answer_records",
            sql=cited_evidence_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261027_001_raptor_prompt_consolidation",
            table_name="rag_answer_prompts",
            sql=raptor_prompt_consolidation_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261028_001_language_pack_releases",
            table_name="rag_language_pack_releases",
            # 適用済みの checksum を変えないよう、当時の形に固定する（#7795 で列を足した）。
            sql=_CHANGE_NOTE_TEXT_COLUMN.sub("", language_pack_release_statements()),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261028_002_language_pack_artifacts",
            table_name="rag_chunk_sets",
            sql=language_pack_artifact_statements(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261029_001_retire_query_history",
            table_name="rag_query_history",
            sql=retire_query_history_sql(),
            destructive_note=(
                "廃止する質問候補専用の RAG_QUERY_HISTORY と全行、同表の索引・制約を削除します。"
                "会話・メッセージ・回答の記録・実行履歴は削除しません。"
                "必要な履歴は適用前に同表を export してください。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261101_001_native_hybrid",
            table_name="rag_chunks",
            sql=native_hybrid_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261101_002_native_hybrid_ivf",
            table_name="rag_chunks",
            sql=native_hybrid_ivf_migration_sql(),
        )
    )
    # 既存の移行SQLのchecksumを保ち、範囲列の補完より先に同期を限定する。
    sections.append(
        OracleSchemaSection(
            name="20261101_004_native_hybrid_sync_columns",
            table_name="rag_chunks",
            sql=native_hybrid_sync_columns_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261101_003_native_hybrid_scope",
            table_name="rag_chunks",
            sql=native_hybrid_scope_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261102_002_native_missing_scopes",
            table_name="rag_chunks",
            sql=native_hybrid_missing_scope_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261102_003_native_text_search_only",
            table_name="rag_chunks",
            sql=native_hybrid_text_search_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261102_004_native_index_maintenance",
            table_name="rag_native_index_maintenance",
            sql=_create_missing_objects_sql(native_maintenance_tables_sql(), "原生索引の整理要求")
            + "\n\n"
            + native_maintenance_activation_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261102_006_recipe_version_log",
            table_name="rag_recipe_version_log",
            sql=_create_missing_objects_sql(recipe_version_log_schema_sql(), "版の切替の履歴"),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261102_007_chunk_set_retired_at",
            table_name="rag_chunk_sets",
            sql=chunk_set_retired_at_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261102_008_document_extraction_revisions",
            table_name="rag_document_extraction_revisions",
            sql=_create_missing_objects_sql(
                oracle_extraction_revision_schema_sql(), "抽出の修訂の版"
            ),
        )
    )
    # 番号は Issue の番号。並行の PR の連番（20261102_006 など）と重ならない。
    sections.append(
        OracleSchemaSection(
            name="20261102_4171_document_section_revisions",
            table_name="rag_document_section_revisions",
            sql=_create_missing_objects_sql(oracle_section_revision_schema_sql(), "章節の修正の版"),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261103_4208_evaluation_job_case_results",
            table_name="rag_evaluation_job_case_results",
            sql=evaluation_job_case_results_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261103_4212_evaluation_source_workbooks",
            table_name="rag_evaluation_source_workbooks",
            sql=evaluation_source_workbooks_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261105_4396_evaluation_testsets",
            table_name="rag_evaluation_testsets",
            sql=_create_missing_objects_sql(
                RETIRED_EVALUATION_TESTSET_SCHEMA, "テストセットの下書き"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261107_4185_drop_document_preprocess_artifact",
            table_name="rag_documents",
            sql=drop_document_preprocess_artifact_sql(),
            destructive_note=(
                "RAG_DOCUMENTS の旧列 PREPROCESS_ARTIFACT（文書単位の処理後のファイルの情報）を"
                "削除します。処理後のファイルの正本は RAG_DOCUMENT_RECIPES.PREPROCESS_ARTIFACT で、"
                "現行のコードはこの列を読み書きしません。保存先のファイル・レシピ・抽出・chunk は"
                "削除しません。値が残る環境は適用前に同列を export してください。"
                "削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261108_4617_drop_document_extraction_processing_config",
            table_name="rag_documents",
            sql=drop_document_extraction_processing_config_sql(),
            destructive_note=(
                "RAG_DOCUMENTS の旧列 EXTRACTION（文書単位の旧い抽出の JSON）と PROCESSING_CONFIG"
                "（文書単位の旧い処理設定）を削除します。抽出の正本は RAG_DOCUMENT_EXTRACTIONS、"
                "処理設定の正本は RAG_DOCUMENT_RECIPES.PROCESSING_CONFIG で、現行のコードは"
                "この 2 列を読み書きしません。レシピの抽出の版が無い文書では EXTRACTION が"
                "唯一の旧い抽出の記録なので、残す必要があれば適用前に同列を export してください。"
                "保存先のファイル・"
                "レシピ・抽出の版・chunk は削除しません。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261109_4666_language_pack_retired_question_cues",
            table_name="rag_language_pack_releases",
            # 処理は data_step（公開版の hash の計算は SQL では書けない）。SQL は何もしない。
            # 項目の一覧を書くので、項目を変えると checksum も変わる。
            sql=f"BEGIN\n  NULL; -- {','.join(sorted(RETIRED_QUESTION_CUE_FIELDS))}\nEND;\n/",
            data_step=remove_retired_language_pack_fields,
            destructive_note=(
                "言語資源の公開版（RAG_LANGUAGE_PACK_RELEASES.EFFECTIVE_JSON）・下書き"
                "（RAG_LANGUAGE_PACK_STATE.DRAFT_EFFECTIVE_JSON）・検索・回答プロファイルの上書き"
                "（RAG_SEARCH_ANSWER_PROFILES.PROFILE_CONFIG の language_pack）から、廃止した質問の"
                "手がかりの 11 項目（どの処理も読まない項目）の値を削除し、公開版の CONTENT_HASH を"
                "計算し直します。ほかの項目・版の番号・公開の履歴・INGEST_HASH は変えません。"
                "項目に保存した語を残す必要があれば適用前に同列を export してください。"
                "削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261109_4712_answer_prompt_reading_rules",
            table_name="rag_answer_prompts",
            sql=answer_prompt_reading_rules_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261109_4714_language_pack_retired_answer_checks",
            table_name="rag_language_pack_releases",
            # 処理は data_step。項目の一覧を書くので、項目を変えると checksum も変わる。
            sql=(
                "BEGIN\n  NULL; -- "
                + ",".join(
                    sorted(
                        RETIRED_ANSWER_LABEL_FIELDS
                        | RETIRED_ANSWER_CHECK_CUE_FIELDS
                        | RETIRED_SECTIONS
                    )
                )
                + "\nEND;\n/"
            ),
            data_step=remove_retired_language_pack_fields,
            destructive_note=(
                "言語資源の公開版（RAG_LANGUAGE_PACK_RELEASES.EFFECTIVE_JSON）・下書き"
                "（RAG_LANGUAGE_PACK_STATE.DRAFT_EFFECTIVE_JSON）・検索・回答プロファイルの上書き"
                "（RAG_SEARCH_ANSWER_PROFILES.PROFILE_CONFIG の language_pack）から、回答の生成後の"
                "確認をやめて読まれなくなった項目（answer_labels の一部・answer_check_cues の一部・"
                "guide_check_cues の節）の値を削除し、公開版の CONTENT_HASH を計算し直します。"
                "ほかの項目・版の番号・公開の履歴・INGEST_HASH は変えません。"
                "項目に保存した語を残す必要があれば適用前に同列を export してください。"
                "削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261109_4668_language_pack_retired_unread_checks",
            table_name="rag_language_pack_releases",
            # 処理は data_step。項目の一覧を書くので、項目を変えると checksum も変わる。
            sql=(
                "BEGIN\n  NULL; -- "
                + ",".join(sorted(RETIRED_UNREAD_FIELDS | RETIRED_UNREAD_SECTIONS))
                + "\nEND;\n/"
            ),
            data_step=remove_retired_language_pack_fields,
            destructive_note=(
                "言語資源の公開版（RAG_LANGUAGE_PACK_RELEASES.EFFECTIVE_JSON）・下書き"
                "（RAG_LANGUAGE_PACK_STATE.DRAFT_EFFECTIVE_JSON）・検索・回答プロファイルの上書き"
                "（RAG_SEARCH_ANSWER_PROFILES.PROFILE_CONFIG の language_pack）から、動いていない"
                "語の判定を消して読まれなくなった項目（search_terms・evidence_cues・answer_labels・"
                "answer_check_cues の一部と operation_audit_cues の節）の値を削除し、公開版の "
                "CONTENT_HASH を計算し直します。ほかの項目・版の番号・公開の履歴・INGEST_HASH は"
                "変えません。項目に保存した語を残す必要があれば適用前に同列を export してください。"
                "削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261110_4668_language_pack_retired_evidence_tags",
            table_name="rag_language_pack_releases",
            # 処理は data_step。項目の一覧を書くので、項目を変えると checksum も変わる。
            sql="BEGIN\n  NULL; -- " + ",".join(sorted(RETIRED_EVIDENCE_TAG_FIELDS)) + "\nEND;\n/",
            data_step=remove_retired_language_pack_fields,
            destructive_note=(
                "言語資源の公開版（RAG_LANGUAGE_PACK_RELEASES.EFFECTIVE_JSON）・下書き"
                "（RAG_LANGUAGE_PACK_STATE.DRAFT_EFFECTIVE_JSON）・検索・回答プロファイルの上書き"
                "（RAG_SEARCH_ANSWER_PROFILES.PROFILE_CONFIG の language_pack）から、根拠の語の印と"
                "本文の語の書き換えをやめて読まれなくなった項目（question_cues・evidence_cues・"
                "answer_check_cues・grounding_cues の一部）の値を削除し、公開版の CONTENT_HASH を"
                "計算し直します。ほかの項目・版の番号・公開の履歴・INGEST_HASH は変えません。"
                "項目に保存した語を残す必要があれば適用前に同列を export してください。"
                "削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261110_4668_language_pack_retired_question_word_checks",
            table_name="rag_language_pack_releases",
            # 処理は data_step。項目の一覧を書くので、項目を変えると checksum も変わる。
            sql="BEGIN\n  NULL; -- " + ",".join(sorted(RETIRED_QUESTION_WORD_FIELDS)) + "\nEND;\n/",
            data_step=remove_retired_language_pack_fields,
            destructive_note=(
                "言語資源の公開版（RAG_LANGUAGE_PACK_RELEASES.EFFECTIVE_JSON）・下書き"
                "（RAG_LANGUAGE_PACK_STATE.DRAFT_EFFECTIVE_JSON）・検索・回答プロファイルの上書き"
                "（RAG_SEARCH_ANSWER_PROFILES.PROFILE_CONFIG の language_pack）から、質問の種類の"
                "語の判定と根拠の順位づけの語をやめて読まれなくなった項目（question_cues・"
                "evidence_cues・grounding_cues・answer_labels の一部）と節（enumeration_cues・"
                "definition_cues）の値を削除し、公開版の CONTENT_HASH を計算し直します。"
                "ほかの項目・版の番号・公開の履歴・INGEST_HASH は変えません。項目に保存した語を"
                "残す必要があれば適用前に同列を export してください。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261110_4749_language_pack_retired_crag_labels",
            table_name="rag_language_pack_releases",
            # 処理は data_step。項目の一覧を書くので、項目を変えると checksum も変わる。
            sql=(
                "BEGIN\n  NULL; -- "
                + ",".join(sorted(RETIRED_CRAG_ANSWER_LABEL_FIELDS))
                + "\nEND;\n/"
            ),
            data_step=remove_retired_language_pack_fields,
            destructive_note=(
                "言語資源の公開版（RAG_LANGUAGE_PACK_RELEASES.EFFECTIVE_JSON）・下書き"
                "（RAG_LANGUAGE_PACK_STATE.DRAFT_EFFECTIVE_JSON）・検索・回答プロファイルの上書き"
                "（RAG_SEARCH_ANSWER_PROFILES.PROFILE_CONFIG の language_pack）から、CRAG の工程を"
                "消して読まれなくなった answer_labels の項目の値を削除し、公開版の CONTENT_HASH を"
                "計算し直します。ほかの項目・版の番号・公開の履歴・INGEST_HASH は変えません。"
                "項目に保存した語を残す必要があれば適用前に同列を export してください。"
                "削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261110_4782_generation_prompt_overrides",
            table_name="rag_answer_prompts",
            sql=removed_prompt_overrides_sql(),
            destructive_note=(
                "RAG_ANSWER_PROMPTS から、編集欄を外した指示の保存値（PROMPT_KEY が vlm_answer・"
                "generation.system・generation.batchReading・generation.assumptionSystem・"
                "generation.evidenceReading・generation.guideRules・support_guide_draft.*・"
                "support_guide_conditions.*・rule_selection.*・history_rewrite.system・"
                "field_filter.system・screen_linking.system・article_catalog.*・"
                "section_extraction.system の行）を削除します。ほかの行（generation.role・"
                "faq_answer.system・evaluation.*・picture_description.*・image_retrieval・"
                "取込の指示）は変えません。編集した文を残す必要があれば、適用前に該当の行の "
                "CONTENT を export してください。削除後は復元できず、新しい編集欄へは写しません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261110_4781_retire_evaluation_calibration",
            table_name="rag_evaluation_jobs",
            sql=retire_evaluation_calibration_sql(),
            destructive_note=(
                "品質評価の判定の校正をやめたため、校正の表（RAG_EVALUATION_CALIBRATIONS・"
                "RAG_EVALUATION_LABELS・RAG_EVALUATION_LABEL_ITEMS・RAG_EVALUATION_LABEL_SETS）を"
                "行ごと削除し、校正の job の行（RAG_EVALUATION_JOBS の kind が calibration）と、"
                "ロールの権限（RAG_ROLE_PERMISSIONS）の「判定の校正の管理」の行を削除します。"
                "品質評価の job・ケースごとの結果・回答の記録は変えません。人手の判定を残す必要が"
                "あれば適用前に同表を export してください。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261110_4781_retire_removed_answer_prompts",
            table_name="rag_answer_prompts",
            sql=retire_removed_answer_prompts_sql(),
            destructive_note=(
                "保存した指示（RAG_ANSWER_PROMPTS）から、工程を消して読まれなくなったキーの行を"
                "削除します: " + "・".join(RETIRED_ANSWER_PROMPT_KEYS) + "。ほかのキーの行と、"
                "品質評価の結果・回答の記録は変えません。保存した文を残す必要があれば適用前に"
                "同表を export してください。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261110_4784_search_answer_profile_retired_fields",
            table_name="rag_search_answer_profiles",
            # 処理は data_step。残す欄と節の一覧を書くので、一覧を変えると checksum も変わる。
            sql=(
                "BEGIN\n  NULL; -- query: "
                + ",".join(sorted(KEPT_QUERY_FIELDS))
                + " / language_pack: "
                + ",".join(sorted(KEPT_LANGUAGE_PACK_SECTIONS))
                + "\nEND;\n/"
            ),
            data_step=remove_retired_search_answer_profile_fields,
            destructive_note=(
                "検索・回答プロファイル（RAG_SEARCH_ANSWER_PROFILES.PROFILE_CONFIG）の query から、"
                "max_anchors_per_document と support_guide_enabled 以外の欄（適用していなかった"
                "検索方法の欄・業務ガイドの意味の照合と近い候補の確認の欄・旧データの欄）の値を"
                "削除し、language_pack から、検索と回答で読まない節（search_terms・question_cues・"
                "evidence_cues・answer_labels・answer_check_cues・grounding_cues 以外。業務ガイドの"
                "取込の見出しの語 guide_import_cues など）の上書きを削除します。ナレッジベース"
                "（RAG_KNOWLEDGE_BASES.RETRIEVAL_CONFIG）からは、読まれていない query を削除"
                "します。"
                "ほかの欄・節の値は変えません。業務ガイドの意味の照合・近い候補の確認・取込の"
                "見出しの語をプロファイルごとに変えていた環境は、適用前に同列を export し、"
                "全体の設定・全体の言語資源へ写してください。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261110_4784_language_pack_retired_unread",
            table_name="rag_language_pack_releases",
            # 処理は data_step。項目の一覧を書くので、項目を変えると checksum も変わる。
            sql="BEGIN\n  NULL; -- " + ",".join(sorted(RETIRED_4784_FIELDS)) + "\nEND;\n/",
            data_step=remove_retired_language_pack_fields,
            destructive_note=(
                "言語資源の公開版（RAG_LANGUAGE_PACK_RELEASES.EFFECTIVE_JSON）・下書き"
                "（RAG_LANGUAGE_PACK_STATE.DRAFT_EFFECTIVE_JSON）・検索・回答プロファイルの上書き"
                "（RAG_SEARCH_ANSWER_PROFILES.PROFILE_CONFIG の language_pack）から、どの処理も"
                "読まない項目（numbers・grounding_cues・answer_labels の一部）と、語の一覧をやめた"
                "根拠の手がかり（evidence_cues の 2 項目）と、NFKC に固定した"
                "文字の正規化（symbols.normalization）と、読み飛ばしていた古い節（inquiry_cues）の"
                "値を削除し、公開版の CONTENT_HASH と INGEST_HASH を計算し直します。取込の項目を"
                "消した版は、その版で作った索引の集合（RAG_CHUNK_SETS）・版の切り替えの記録"
                "（RAG_RECIPE_VERSION_LOG）・抽出の成果物（RAG_DOCUMENT_EXTRACTIONS・"
                "RAG_DOCUMENT_EXTRACTION_REVISIONS の parser_artifacts）に残した取込 hash も新しい"
                "値に書き換えます（内容は変わらないので、取込済みの文書の再処理は要りません。"
                "NFKC 以外の正規化を公開していた版の索引は書き換えず「再処理を推奨」になります）。"
                "ほかの項目・版の番号・公開の履歴は変えません。項目に保存した語を残す必要があれば"
                "適用前に同列を export してください。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261110_4782_remove_raptor",
            table_name="rag_chunks",
            sql=remove_raptor_sql(),
            destructive_note=(
                "取込の RAPTOR の階層の要約を消したので、保存済みの RAPTOR の要約の chunk"
                "（RAG_CHUNKS の METADATA_JSON に raptor_summary の印がある行）と、RAPTOR の要約の"
                "プロンプトの保存値（RAG_ANSWER_PROMPTS の raptor_summary_system・"
                "raptor_summary_archived）を削除します。原文の chunk・章節の要約・項目抽出の値・"
                "ほかのプロンプトは変えません。保存したプロンプトを残す必要があれば適用前に同表を "
                "export してください。削除後は復元できません（要約の chunk は再取込でも"
                "作りません）。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261110_4799_search_answer_profile_runtime_rules",
            table_name="rag_search_answer_profile_knowledge",
            sql=removed_runtime_rules_sql(),
            destructive_note=(
                "検索・回答プロファイルの知識（RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE の KIND が "
                "runtime_knowledge の行の PAYLOAD_JSON）から、登録ルール（$.rules。確認の質問と"
                "選択肢を含む）を削除します。用語・同義語（$.terms）と、ドメインキーワード・"
                "登録済み Q&A の行は変えません。登録ルールは確認・回答に使わなくなり、回答の規則は"
                "回答プロンプトの役割の文に書きます。ルールの文を残す必要があれば、適用前に同列を "
                "export し、役割の文へ手で写してください。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261110_4811_evaluation_job_visibility",
            table_name="rag_evaluation_jobs",
            sql=evaluation_job_visibility_migration_sql(),
        )
    )
    # 文書全体の要約の表（#4793）。無い表だけを作り、既存のデータは変えない。
    sections.append(
        OracleSchemaSection(
            name="20261110_4793_document_summaries",
            table_name="rag_document_summaries",
            sql=_create_missing_objects_sql(oracle_document_summary_schema_sql(), "文書全体の要約"),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261112_4955_chunk_document_index",
            table_name="rag_chunks",
            sql=_create_missing_objects_sql(
                oracle_chunk_document_index_sql() + ";", "文書の chunk"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261115_5107_approved_faq_fields",
            table_name="rag_search_answer_profile_knowledge",
            sql=removed_approved_faq_fields_sql(),
            destructive_note=(
                "登録済み Q&A を質問と回答だけにしたため、検索・回答プロファイルの知識"
                "（RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE の KIND が approved_faq の行の"
                " PAYLOAD_JSON）から、FAQ ごとの当てはめない質問（negative_questions）・"
                "対象のナレッジベース"
                "（target_knowledge_base_ids）・引用した文書と版（source_documents）・承認者と時刻"
                "（approval）と、プロファイルの「一致度が高いときは回答をそのまま返す」の設定"
                "（direct_answer_enabled）と、意味照合の index の cache（semantic_index_cache。次の"
                "照合で作り直す）を削除します。質問・回答・回答の前に提示するかの設定（enabled）と"
                "ほかの種別の行は変えません。消す値を残す必要があれば、適用前に同列を export して"
                "ください。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261115_5107_faq_answer_prompt",
            table_name="rag_answer_prompts",
            sql=removed_faq_answer_prompt_sql(),
            destructive_note=(
                "選んだ登録済み Q&A の回答をそのまま返すようにし、FAQ から回答を作る LLM の指示を"
                "なくしたため、RAG_ANSWER_PROMPTS の PROMPT_KEY が faq_answer.system の行（編集した"
                " FAQ の回答の指示）を削除します。ほかの行は変えません。編集した文を残す必要が"
                "あれば、適用前に該当の行の CONTENT を export してください。"
                "削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261117_5241_chunk_embeddings",
            table_name="rag_chunk_embeddings",
            sql=chunk_embeddings_migration_sql(),
            destructive_note=(
                "chunk の埋め込みを RAG_CHUNKS.EMBEDDING から新しい表 RAG_CHUNK_EMBEDDINGS へ写し、"
                "RAG_CHUNKS の EMBEDDING 列と、その列の HNSW 索引"
                "（RAG_CHUNKS_EMBEDDING_HNSW_IDX）を削除します（同じ名前の索引を新しい表に作り直します）。埋め込みの値は新しい表に残り、"
                "再取込・再埋め込みは要りません。原生索引（RAG_CHUNKS_HYBRID_IDX）の内容は変えません。"
                "列の削除は RAG_CHUNKS の全行を書き換えるため、取込を止めてから適用してください。"
                "適用前に RAG_CHUNKS を export してください。列の削除は元に戻せません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261117_5313_document_extracted_text_hash",
            table_name="rag_documents",
            sql=document_extracted_text_hash_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261117_5340_evaluation_job_answer_mode",
            table_name="rag_evaluation_jobs",
            sql=evaluation_job_answer_mode_migration_sql(),
        )
    )
    # Wiki の構築（#4941）。KB の構築を指定した利用者の列と、無い表・索引だけを足す。
    sections.append(
        OracleSchemaSection(
            name="20261118_4941_document_wiki",
            table_name="rag_wiki_documents",
            sql=wiki_build_actor_migration_sql()
            + "\n"
            + _create_missing_objects_sql(wiki_schema_sql(), "Wiki"),
        )
    )
    # 文書をまたぐ Wiki の関連（#5492）。無い表・索引だけを足す。
    sections.append(
        OracleSchemaSection(
            name="20261119_5492_wiki_links",
            table_name="rag_wiki_links",
            sql=_create_missing_objects_sql(
                retired_wiki_link_schema_sql(include_progress=False), "Wiki の関連"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261119_5511_retire_structure_index",
            table_name="rag_knowledge_bases",
            sql=retire_structure_index_sql(),
            destructive_note=(
                "文書構造索引を Wiki に置き換えたため、文書構造索引の表（"
                + "・".join(RETIRED_STRUCTURE_INDEX_TABLES)
                + "）を行ごと削除します（構築の記録・構築の job の状態・章節の見出しのつながり・"
                "明示参照の記録）。Wiki・Wiki の関連・実体の層（RAG_ENTITIES など）・文書・"
                "chunk・埋め込みは変えず、検索・回答の結果も変わりません。記録を残す必要があれば"
                "適用前に同表を export してください。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261119_5515_language_pack_retired_structure_labels",
            table_name="rag_language_pack_releases",
            # 処理は data_step。項目の一覧を書くので、項目を変えると checksum も変わる。
            sql="BEGIN\n  NULL; -- " + ",".join(sorted(RETIRED_5515_LABEL_FIELDS)) + "\nEND;\n/",
            data_step=remove_retired_language_pack_fields,
            destructive_note=(
                "言語資源の公開版（RAG_LANGUAGE_PACK_RELEASES.EFFECTIVE_JSON）・下書き"
                "（RAG_LANGUAGE_PACK_STATE.DRAFT_EFFECTIVE_JSON）・検索・回答プロファイルの上書き"
                "（RAG_SEARCH_ANSWER_PROFILES.PROFILE_CONFIG の language_pack）から、文書構造索引の"
                "削除で読まれなくなった表示のラベル（labels の whole_document・graph_contains・"
                "graph_document・graph_section）の値を削除し、公開版の CONTENT_HASH と"
                " INGEST_HASH を計算し直します。その版で作った索引の集合（RAG_CHUNK_SETS）・"
                "版の切り替えの記録"
                "（RAG_RECIPE_VERSION_LOG）・抽出の成果物（RAG_DOCUMENT_EXTRACTIONS・"
                "RAG_DOCUMENT_EXTRACTION_REVISIONS の parser_artifacts）に残した取込 hash も新しい"
                "値に書き換えます（どの処理も読まない項目なので、取込済みの文書の再処理は要りません）。"
                "以前の廃止の migration が、項目を足す前に保存した公開版を読めずに飛ばして"
                "廃止項目が残った環境（#5524）では、その公開版からもすべての廃止項目を消します。"
                "ほかの項目・版の番号・公開の履歴は変えません。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261120_5599_wiki_graph_nodes",
            table_name="rag_wiki_graph_nodes",
            sql=_create_missing_objects_sql(GRAPH_SCHEMA, "Wiki の図"),
            data_step=backfill_graph_index,
            destructive_note=(
                "Wiki の図の派生索引を文書単位で置き換えます。再生成元の公開済み案内は保持します。"
            ),
        )
    )
    # Wiki の構築の実際の開始の時刻（#5748）。列を足すだけでデータは変えない。
    sections.append(
        OracleSchemaSection(
            name="20261122_5748_wiki_build_started_at",
            table_name="rag_wiki_documents",
            sql=wiki_build_started_at_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261122_5760_wiki_link_progress",
            table_name="rag_wiki_link_documents",
            sql=wiki_link_progress_migration_sql(),
        )
    )
    # 文書をまたぐ関連を文書の内容の参照から取る（#5784）。参照の表を作り、公開済みの文書の
    # 決定論の参照を入れる。
    sections.append(
        OracleSchemaSection(
            name="20261124_5784_retire_wiki_links",
            table_name="rag_wiki_pages",
            sql=retire_wiki_links_sql(),
            destructive_note=(
                "Wiki の文書をまたぐ関連を、文書の内容の参照（RAG_WIKI_REFERENCES）から取る方式に"
                "変えたため、関連の判定の表（"
                + "・".join(RETIRED_WIKI_LINK_TABLES)
                + "）を行ごと削除します（判定した関連と、文書ごとの関連の構築の状態）。"
                "Wiki の案内・同じ文書の依存・文書・chunk・埋め込みは変えません。"
                "削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261124_5784_wiki_references",
            table_name="rag_wiki_references",
            # 適用済みの checksum を変えないよう、当時の形（バイト数）に固定する（#7795）。
            sql=_create_missing_objects_sql(
                REFERENCE_SCHEMA.replace("(400 CHAR)", "(400)"), "Wiki の参照"
            ),
            data_step=backfill_references,
            destructive_note=(
                "Wiki の参照の派生索引を文書単位で作り直します（取込で取り出した参照と、生成した"
                "案内の参照から）。再生成元の公開済み案内と chunk は保持します。"
            ),
        )
    )
    # Wiki の案内の全文検索の索引（#5827）。検索の経路が使わなくなった（#5825）。
    # 表・列・行は消さない。
    sections.append(
        OracleSchemaSection(
            name="20261125_5827_drop_wiki_page_text_index",
            table_name="rag_wiki_pages",
            sql=drop_wiki_page_text_index_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261127_5870_answer_file_review",
            table_name="rag_answer_records",
            sql="""
DECLARE
    n NUMBER;
BEGIN
    SELECT COUNT(*) INTO n FROM user_tab_columns WHERE table_name='RAG_ANSWER_RECORDS'
        AND column_name='REVIEW_STATE';
    IF n = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_answer_records ADD (review_state JSON'
            || ', review_request JSON'
            || ', review_root_id VARCHAR2(64), review_version NUMBER)';
    END IF;
END;
/
""".strip(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261130_6053_chat_file_scope",
            table_name="rag_conversations",
            sql=chat_file_scope_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261130_6058_drop_answer_review_state",
            table_name="rag_answer_records",
            sql=drop_answer_review_state_migration_sql(),
            destructive_note=(
                "回答の記録（rag_answer_records）の列 review_state・review_request を削除します。"
                "資料を選び直した再回答の版の状態（#6053 より前に作った「回答 2」以降の本文と根拠の"
                "写し）と、再回答に使った検索の要求が消えます。回答の記録そのもの・評価・"
                "質問ごとの結び付き（review_root_id・review_version）は残ります。"
                "以前の版の内容が要るなら、適用前に 2 つの列を書き出してください。"
                "削除後は復元できません。"
            ),
        )
    )
    # Wiki の案内の埋め込みを、埋め込みだけの細い表へ移す（#6093）。
    sections.append(
        OracleSchemaSection(
            name="20261202_6093_wiki_page_embeddings",
            table_name="rag_wiki_page_embeddings",
            sql=wiki_page_embeddings_migration_sql(),
            destructive_note=(
                "Wiki の案内の埋め込みを RAG_WIKI_PAGES.EMBEDDING から新しい表 "
                "RAG_WIKI_PAGE_EMBEDDINGS へ写し、RAG_WIKI_PAGES の EMBEDDING 列を削除します。"
                "埋め込みの値は新しい表に残り、Wiki の作り直し・再埋め込みは要りません。"
                "案内・同じ文書の依存・別の文書への参照・文書・chunk は変えません。"
                "列の削除は RAG_WIKI_PAGES の全行を書き換えるため、Wiki の構築を止めてから"
                "適用してください。適用前に RAG_WIKI_PAGES を export してください。"
                "列の削除は元に戻せません。"
            ),
        )
    )
    # 実行履歴の種類に Wiki 検索を足す（#6128）。CHECK 制約の値を足すだけでデータは変えない。
    sections.append(
        OracleSchemaSection(
            name="20261204_6128_run_history_wiki_surface",
            table_name="rag_run_history",
            sql=run_history_wiki_surface_migration_sql(),
        )
    )
    # 保存済みの Wiki の案内の題名を、今の決め方で付け直す（#6244）。表・行・埋め込みは消さない。
    sections.append(
        OracleSchemaSection(
            name="20261207_6244_wiki_unit_titles",
            table_name="rag_wiki_pages",
            # SQL だけでは書けない（題名の決め方は Python の `_unit_title`）。処理は data_step。
            sql="BEGIN\n  NULL; -- unit.title\nEND;\n/",
            data_step=backfill_unit_titles,
            destructive_note=(
                "保存済みの Wiki の案内（RAG_WIKI_PAGES）のうち、原文単位の題名が今の決め方"
                "（章節の見出し → 引用の位置 → 原文の冒頭）と違う行の題名（PAGE_JSON の"
                " unit.title）と、検索の文（SEARCH_TEXT）の 1 行目を書き換えます。前の題名"
                "（文書のファイル名）は RAG_DOCUMENTS に残ります。案内の文・関係・参照・埋め込み・"
                "文書・chunk は変えず、Wiki の作り直しは要りません。行は消しません。"
            ),
        )
    )
    # 図・画像の読み取りで編集欄を外した指示の保存値を消す（#6273。#4782 と同じ扱い）。
    sections.append(
        OracleSchemaSection(
            name="20261209_6273_vision_prompt_overrides",
            table_name="rag_answer_prompts",
            sql=removed_vision_prompt_overrides_sql(),
            destructive_note=(
                "RAG_ANSWER_PROMPTS から、図・画像の読み取りで編集欄を外した指示の保存値"
                "（PROMPT_KEY が picture_description.system・picture_description.picture・"
                "picture_description.table・picture_description.contextImage・"
                "picture_description.contextRecords・picture_description.sourceShapes の行）を"
                "削除します。ほかの行（image_retrieval・picture_description.rules・generation.role・"
                "evaluation.*・取込の指示）は変えません。編集した文を残す必要があれば、適用前に"
                "該当の行の CONTENT を export してください。削除後は復元できず、ほかの編集欄へは"
                "写しません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261216_6494_graph_builds",
            table_name="rag_kb_graph_configs",
            sql=_create_missing_objects_sql(GRAPH_BUILD_SCHEMA, "Graph の構築"),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261216_6520_graph_publication",
            table_name="rag_kb_graph_nodes",
            sql=_create_missing_objects_sql(GRAPH_PUBLICATION_SCHEMA, "Graph の公開"),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261216_6545_graph_edits",
            table_name="rag_kb_graph_edits",
            sql=_create_missing_objects_sql(RETIRED_GRAPH_EDIT_SCHEMA, "Graph の修正履歴"),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261216_6573_run_history_graph_surface",
            table_name="rag_run_history",
            sql=run_history_graph_surface_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261216_6576_graph_trials",
            table_name="rag_kb_graph_trials",
            sql=_create_missing_objects_sql(GRAPH_TRIAL_SCHEMA, "Graph の試行"),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261216_6587_graph_limits",
            table_name="rag_global_graph_policy",
            sql=_create_missing_objects_sql(
                GRAPH_LIMIT_SCHEMA + "\n\n" + RETIRED_GRAPH_RESERVATION_SCHEMA, "Graph の制限"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261217_6611_graph_plan_calls",
            table_name="rag_global_graph_plan_calls",
            sql=_create_missing_objects_sql(RETIRED_GRAPH_PLAN_QUOTA_SCHEMA, "Select AI の実行枠"),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261217_6846_graph_rec_calls",
            table_name="rag_global_graph_rec_calls",
            sql=_create_missing_objects_sql(
                RETIRED_GRAPH_RECOMMEND_QUOTA_SCHEMA, "原文の推薦の実行枠"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261221_6998_retire_graph_trials",
            table_name="rag_knowledge_bases",
            sql=retire_graph_trials_sql(),
            destructive_note=(
                "ナレッジベースの Graph の「型の提案と試し抽出」を廃止したため、試行の表（"
                + "・".join(RETIRED_GRAPH_TRIAL_TABLES)
                + "）を行ごと削除し、ロールの権限（RAG_ROLE_PERMISSIONS）の「Graph の提案」"
                "「Graph の試し抽出」の行を削除します。Graph の設定・構築・公開版・訂正・"
                "利用量の記録・文書は変えません。回収していない試行の抽出用オブジェクトがある場合は、何も削除せずに"
                "止まります（更新前の版で回収してから適用してください）。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261222_7004_graph_cost_settings",
            table_name="rag_global_graph_policy",
            sql=removed_graph_cost_settings_sql(),
            destructive_note=(
                "Graph の「金額を事前に確定できない場合も実行を許可する」と「費用の上限」を廃止"
                "したため、Graph の共通設定（RAG_GLOBAL_GRAPH_POLICY）からこの 2 つの値を削除"
                "します。許可していないか上限額がある環境では、構築を止めたままにするため、抽出"
                "モデル ID も空にします。実行履歴（RAG_RUN_HISTORY）の Graph 検索の方法「自動」"
                "は、同じ動きの「キーワード」に直します。構築した Graph・公開版・利用量の記録は"
                "変えません。削除した設定は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261222_7007_retire_huggingface_settings",
            table_name="rag_role_permissions",
            sql=retire_huggingface_permission_sql(),
            destructive_note=(
                "運用設定の「HuggingFace 設定」の画面を廃止したため、ロールの権限"
                "（RAG_ROLE_PERMISSIONS）の「HuggingFace」の行を削除します。ほかの権限・ロール・利用者・文書は変えません。"
                "削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261223_7043_graph_limits",
            table_name="rag_global_graph_policy",
            sql=removed_graph_limits_sql(),
            destructive_note=(
                "Graph の構築の「1 日の実行回数」「1 回の文字数」「1 日の文字数」の上限を廃止した"
                "ため、Graph の共通設定（RAG_GLOBAL_GRAPH_POLICY）からこの 3 つの値を削除し、"
                "当日の合計を数えるための表（RAG_GLOBAL_GRAPH_RESERVATIONS）を行ごと削除します。"
                "同時実行数・タイムアウト・1 回の文書数・抽出モデルの設定と、構築の履歴・使用量の"
                "記録・公開した Graph は変えません。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261223_7057_retire_domain_keywords",
            table_name="rag_search_answer_profile_knowledge",
            sql=retired_domain_keywords_sql(),
            destructive_note=(
                "検索・回答プロファイルのドメインキーワードの機能を廃止したため、保存した"
                "キーワード（RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE の KIND が domain_keywords の"
                "行）をすべて削除します。登録済み Q&A・用語・同義語・業務ガイドは変えません。"
                "残す必要があれば、適用前に同じ行を export してください。削除後は復元できません。"
            ),
        )
    )
    # 清掃で消した版の chunk の本文の hash（#4169）。無い表と索引だけを作る。
    sections.append(
        OracleSchemaSection(
            name="20261224_4169_retired_chunk_hashes",
            table_name="rag_retired_chunk_hashes",
            sql=_create_missing_objects_sql(
                retired_chunk_hash_schema_sql(), "清掃で消した版の本文の hash"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261225_7174_retire_graph_extras",
            table_name="rag_kb_graph_edges",
            # 設定の指紋は SQL で計算できないので data_step で直す。
            sql=retire_graph_extras_sql(),
            destructive_note=(
                "Graph の「訂正と審査」「公開待ち」「型の提案」「Select AI の検索」「原文の推薦」を"
                "廃止したため、訂正の履歴と呼び出し回数の表（"
                + "・".join(RETIRED_GRAPH_EXTRA_TABLES)
                + "）を行ごと削除し、公開した Graph から手で足した関係と、モデルが"
                "提案した関係（採用したものも含む）を削除します。"
                "訂正した名前・種類・非表示・統合は、抽出したときの内容に戻ります。公開待ちの構築は"
                "「取り消し」にします。保存済みの構築の設定からは、公開の方法・関係の種類の提案・"
                "型の説明と例の項目を削除します。公開済みの Graph・構築の履歴・ほかの設定は"
                "残り、再構築は不要です。削除後は復元できません。"
            ),
            data_step=remove_retired_graph_config_fields,
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261225_7184_retire_graph_relation_types",
            table_name="rag_kb_graph_configs",
            # 設定の指紋は SQL で計算できないので、書き換えは data_step だけで行う。
            sql="BEGIN\n    NULL;\nEND;\n/",
            destructive_note=(
                "Graph の構築設定から、結果に効かない「関係型」（名前・向き・始点・終点）と"
                "「同じエンティティをまとめる」を廃止したため、保存済みの設定からこれらの項目を"
                "削除します。抽出方法の「厳密」は「型を指定」に変わります。構築済みの Graph・"
                "エンティティ型・色・構築の履歴は残り、再構築は不要です。削除後は復元できません。"
            ),
            data_step=remove_retired_graph_config_fields,
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261226_7229_simple_support_guides",
            table_name="rag_support_guides",
            # 言語資源の項目は data_step で消す。項目の一覧を書くので、変えると checksum も変わる。
            sql=retire_support_guide_v2_sql(",".join(sorted(RETIRED_7229_FIELDS))),
            data_step=remove_retired_language_pack_fields,
            destructive_note=(
                "業務ガイドの入力を作り直したため、今の業務ガイドをすべて（下書き・公開の版・"
                "公開の履歴とも。RAG_SUPPORT_GUIDES・RAG_SUPPORT_GUIDE_REVISIONS の行）削除し、"
                "質問の例の埋め込みの表（RAG_SUPPORT_GUIDE_EMBEDDINGS）を削除します。"
                "新しい形へは写しません。この版には書き出しの機能がありません。控えが要るときは、"
                "適用せずに旧版へ戻し、旧版の画面の「書き出し」で保存してから更新してください。言語資源の公開版・下書き・検索・回答"
                "プロファイルの上書きからは、読まれなくなった guide_import_cues と "
                "guide_approval_template の値を削除します。登録済み Q&A・用語・同義語・"
                "回答の記録は変えません。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261226_7253_unpublish_archived_guides",
            table_name="rag_support_guides",
            sql=unpublish_archived_guides_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261226_7232_retire_rag_audit_tables",
            table_name="rag_search_audit",
            sql=drop_tables_sql(RETIRED_AUDIT_TABLES),
            destructive_note=(
                "RAG だけの古い監査の表 2 つ（"
                + "・".join(RETIRED_AUDIT_TABLES)
                + "）を行ごと削除します。消えるのは、検索と取り込みの計測の記録（日時・結果・件数・"
                "処理時間・エラーの種類など。質問や文書の本文は入っていません）です。"
                "3 製品共通の「監査ログ」へは移しません。"
                "計測値は今後もアプリケーションのログに出ます。"
                "文書・会話・実行履歴・フィードバックは変えません。記録を残す必要があれば、適用前に"
                "この 2 つの表を export してください。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261226_7271_document_info_updated_at",
            table_name="rag_documents",
            sql=document_info_updated_at_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261226_7236_chat_branches",
            table_name="rag_messages",
            sql=chat_branches_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261227_7274_personal_documents",
            table_name="rag_documents",
            sql=personal_documents_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261227_7300_conversation_deleted_at",
            table_name="rag_conversations",
            sql=conversation_deleted_at_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261228_7352_feedback_agent_answer",
            table_name="rag_citation_feedback",
            sql=feedback_agent_answer_migration_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name=RETIRE_CHAT_MIGRATION,
            table_name="rag_conversations",
            sql=retire_chat_sql(),
            data_step=release_retired_chat_trace_bodies,
            destructive_note=(
                "RAG の前のチャットを廃止し、チャットは 3 製品で共通の「チャット」だけにしました。"
                "RAG の前のチャットの会話と回答の表 2 つ（"
                + "・".join(RETIRED_CHAT_TABLES)
                + "）を行ごと削除し、その回答の記録・実行履歴・処理の経過、会話に添付したファイル、"
                "会話の共有、「チャットの添付」の設定と権限を削除します。"
                "共通の「チャット」へは移しません。"
                "共通の「チャット」の会話、RAG 検索・Wiki 検索・Graph 検索・品質評価・Agent が"
                "使った回答の記録と、フィードバック（前のチャットの回答への評価も）・"
                "登録済み Q&A は残ります。会話を残す必要があれば、適用せずに旧版へ戻し、"
                "旧版の画面の書き出しで保存してから更新してください。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261230_7456_evaluation_search_only",
            table_name="rag_evaluation_jobs",
            sql=evaluation_search_only_sql(),
            destructive_note=(
                "RAG の品質評価を、RAG 検索を測る形にしました。回答の方法が「チャット」か"
                "「未記録」の過去の評価と、別の検索・回答プロファイルと比較した過去の評価を、"
                "結果ごと削除します（RAG_EVALUATION_JOBS・RAG_EVALUATION_JOB_CASE_RESULTS・"
                "RAG_EVALUATION_RUNS）。比較していない RAG 検索の評価と"
                "回答の記録は残ります。必要な結果は先に Excel でダウンロードしてください"
                "（適用せずに旧版へ戻し、旧版の「品質評価」の「過去の評価」から取れます）。"
                "削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261230_7472_evaluation_answer_model",
            table_name="rag_evaluation_jobs",
            sql=evaluation_answer_model_sql(),
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20261230_7476_retire_evaluation_testsets",
            table_name="rag_evaluation_testsets",
            sql=drop_tables_sql(("RAG_EVALUATION_TESTSETS",)),
            destructive_note=(
                "RAG の品質評価の「テストセット」を廃止し、保存済みのテストセットを"
                "確認の状態ごと削除します（RAG_EVALUATION_TESTSETS）。過去の評価と、その結果・"
                "元の Excel は残ります。使い続ける質問は先に Excel でダウンロードしてください"
                "（適用せずに旧版へ戻し、旧版の「品質評価」の「テストセット」から取れます。"
                "出るのは確認済みの質問だけです）。削除後は復元できません。"
            ),
        )
    )
    sections.append(
        OracleSchemaSection(
            # 項目を足す前に保存した公開版・下書きに、組み込みの値を入れて hash を計算し直す
            # （#7674）。値を足すだけで消さないので、承認なしで当てる。
            name="20270102_7674_language_pack_all_fields",
            table_name="rag_language_pack_releases",
            # 処理は data_step（SQL では hash を計算できない）。
            sql="BEGIN\n    NULL;\nEND;\n/",
            data_step=remove_retired_language_pack_fields,
        )
    )
    sections.append(
        OracleSchemaSection(
            name="20270102_7795_character_length_columns",
            table_name="rag_knowledge_bases",
            sql=character_length_columns_sql(),
        )
    )
    return sections


# 言語資源の公開版の DDL のうち、#7795 で足した列とその説明。
_CHANGE_NOTE_TEXT_COLUMN = re.compile(
    r"    -- [^\n]*#7795[^\n]*\n(?:    change_note_text CLOB,\n)?"
)
# 入力の上限は文字数なのに、長さがバイト数だった列（#7795）。同じ数字の文字数に広げる。
_CHARACTER_LENGTH_COLUMNS = (
    ("RAG_DOCUMENTS", "CATEGORY_NAME"),
    ("RAG_SUPPORT_GUIDES", "TITLE"),
    ("RAG_SUPPORT_GUIDE_REVISIONS", "TITLE"),
    ("RAG_WIKI_REFERENCES", "TARGET_NAME"),
    ("RAG_WIKI_REFERENCES", "TARGET_KEY"),
    ("RAG_WIKI_REFERENCES", "TARGET_SECTION"),
)
# 2,000 字までの文の列（表・これまでの列・新しい CLOB の列）。
_LONG_TEXT_COLUMNS = (
    ("rag_knowledge_bases", "description", "description_text"),
    ("rag_search_answer_profiles", "description", "description_text"),
    ("rag_language_pack_releases", "change_note", "change_note_text"),
)


def character_length_columns_sql() -> str:
    """日本語を上限の字数まで保存できるよう、名前の列を文字数に、長い文の列を CLOB にする（#7795）。

    - 名前・題・参照先: 長さを同じ数字の文字数に広げる。値は変えない。
    - ナレッジベースと検索・回答プロファイルの名前: 一意の索引が式（``LOWER(name)``）なので、索引が
      あると列を変えられない（ORA-30556）。索引を外し、列を広げ、同じ定義で作り直す。
    - 説明と変更説明（2,000 字まで）: 日本語では 6,000 バイトになり、``MAX_STRING_SIZE`` が
      ``STANDARD`` の DB では ``VARCHAR2`` の上限の 4,000 バイトを超える。CLOB の列を足して写す。
      ``VARCHAR2`` の列は CLOB に変えられない（ORA-22858）。これまでの列は消さない（D-619）。

    DDL は途中で commit されるので、どこで止まっても流し直せる形にする。
    """
    targets = ", ".join(f"('{table}', '{column}')" for table, column in _CHARACTER_LENGTH_COLUMNS)
    blocks = [
        f"""BEGIN
    FOR target IN (
        SELECT table_name, column_name, data_length
        FROM user_tab_columns
        WHERE char_used = 'B' AND (table_name, column_name) IN ({targets})
    ) LOOP
        EXECUTE IMMEDIATE 'ALTER TABLE ' || target.table_name || ' MODIFY ('
            || target.column_name || ' VARCHAR2(' || target.data_length || ' CHAR))';
    END LOOP;
END;
/"""
    ]
    for table in ("rag_knowledge_bases", "rag_search_answer_profiles"):
        index = f"{table}_tenant_name_uidx"
        blocks.append(
            f"""DECLARE
    v_bytes NUMBER;
    v_index NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_bytes FROM user_tab_columns
    WHERE table_name = '{table.upper()}' AND column_name = 'NAME' AND char_used = 'B';
    SELECT COUNT(*) INTO v_index FROM user_indexes WHERE index_name = '{index.upper()}';
    IF v_bytes > 0 THEN
        IF v_index > 0 THEN
            EXECUTE IMMEDIATE 'DROP INDEX {index}';
            v_index := 0;
        END IF;
        EXECUTE IMMEDIATE 'ALTER TABLE {table} MODIFY (name VARCHAR2(256 CHAR))';
    END IF;
    IF v_index = 0 THEN
        EXECUTE IMMEDIATE 'CREATE UNIQUE INDEX {index} ON {table} ('
            || 'NVL(tenant_id_hash, ''__GLOBAL__''), LOWER(name))';
    END IF;
END;
/"""
        )
    for table, source, target in _LONG_TEXT_COLUMNS:
        blocks.append(
            f"""DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tab_columns
    WHERE table_name = '{table.upper()}' AND column_name = '{target.upper()}';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE {table} ADD ({target} CLOB)';
    END IF;
    EXECUTE IMMEDIATE 'UPDATE {table} SET {target} = {source} '
        || 'WHERE {target} IS NULL AND {source} IS NOT NULL';
END;
/"""
        )
    return "\n\n".join(blocks)


def evaluation_answer_model_sql() -> str:
    """評価の job に回答したモデルの列を足し、終わった評価の分を結果の記録から埋める（#7472）。

    回答を生成しない評価と、記録の無い評価（失敗・取り消し・古い評価）は NULL のままにする。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_EVALUATION_JOBS' AND column_name = 'ANSWER_MODEL_ID';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_evaluation_jobs ADD (answer_model_id VARCHAR2(256 CHAR))';
    END IF;
    EXECUTE IMMEDIATE q'[
        UPDATE rag_evaluation_jobs
        SET answer_model_id =
            NULLIF(JSON_VALUE(result_json, '$.run_manifest.models.answer'
                RETURNING VARCHAR2(256 CHAR)), 'unverified')
        WHERE answer_model_id IS NULL AND generate_answer = 1
    ]';
END;
/"""


def evaluation_search_only_sql() -> str:
    """RAG 検索以外の評価と比較した評価を消し、列を入れ替える（#7456）。

    回答の方法と比較の 2 つの列を外し、「拡張あり」の列を足す。

    2 つの列は 1 文で外すので、途中で止まっても流し直せる（列が残っていれば最初から）。消した評価の
    元の Excel は、使われていないファイルの片付け（``purge_unreferenced``）が、Object Storage の
    ファイルと一緒に消す。ここで行だけを消すと、ファイルを片付けられなくなる。
    """
    retired = (
        "answer_mode IS NULL OR answer_mode <> ''search'' "
        "OR compare_search_answer_profile_id IS NOT NULL"
    )
    return f"""DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_EVALUATION_JOBS'
      AND column_name IN ('ANSWER_MODE', 'COMPARE_SEARCH_ANSWER_PROFILE_ID');
    IF v_count = 2 THEN
        EXECUTE IMMEDIATE 'DELETE FROM rag_evaluation_runs r '
            || 'WHERE JSON_VALUE(r.request_json, ''$.answer_mode'') IS NULL '
            || 'OR JSON_VALUE(r.request_json, ''$.answer_mode'') <> ''search'' '
            || 'OR JSON_VALUE(r.request_json, ''$.compare_search_answer_profile_id'') IS NOT NULL';
        EXECUTE IMMEDIATE 'DELETE FROM rag_evaluation_jobs '
            || 'WHERE {retired}';
        EXECUTE IMMEDIATE 'ALTER TABLE rag_evaluation_jobs '
            || 'DROP (answer_mode, compare_search_answer_profile_id)';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_EVALUATION_JOBS' AND column_name = 'EXPANDED';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_evaluation_jobs ADD (expanded NUMBER(1) '
            || 'DEFAULT 0 NOT NULL CONSTRAINT rag_evaluation_jobs_expanded_ck '
            || 'CHECK (expanded IN (0, 1)))';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_EVALUATION_JOBS' AND column_name = 'GENERATE_ANSWER';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_evaluation_jobs ADD (generate_answer NUMBER(1) '
            || 'DEFAULT 1 NOT NULL CONSTRAINT rag_evaluation_jobs_generate_ck '
            || 'CHECK (generate_answer IN (0, 1)))';
    END IF;
END;
/"""


def run_history_graph_surface_migration_sql() -> str:
    """新しい制約を先に有効にし、途中で止まっても制約がない時間を作らない。"""
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_constraints
    WHERE table_name = 'RAG_RUN_HISTORY' AND constraint_name = 'RAG_RUN_HISTORY_SURFACE_NEW';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_run_history ADD CONSTRAINT rag_run_history_surface_new '
            || 'CHECK (surface IN (''search'', ''chat'', ''wiki'', ''graph''))';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_constraints
    WHERE table_name = 'RAG_RUN_HISTORY' AND constraint_name = 'RAG_RUN_HISTORY_SURFACE_CK';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_run_history DROP CONSTRAINT rag_run_history_surface_ck';
    END IF;
    EXECUTE IMMEDIATE 'ALTER TABLE rag_run_history RENAME CONSTRAINT rag_run_history_surface_new '
        || 'TO rag_run_history_surface_ck';
END;
/"""


def wiki_page_embeddings_migration_sql() -> str:
    """Wiki の案内の埋め込みを案内の行から細い表へ移す（#6093）。途中で止まっても流し直せる。

    案内の行（JSON・検索用の文・約 6KB の埋め込み）は複数の block にまたがり、近い順の読取の
    全表走査がその続きをたどる。検証環境で、その読取が ``ORA-01410`` になった。埋め込みだけの
    細い表（1 行が 1 block に収まる。chunk の埋め込み #5241 と同じ形）へ移す。
    写すときも全表走査で埋め込みを読まないよう、主キーで 1 行ずつ読む。
    """
    table_sql = next(
        statement
        for statement in split_sql_statements(wiki_schema_sql())
        if statement.startswith("CREATE TABLE rag_wiki_page_embeddings")
    )
    return f"""
{_create_missing_objects_sql(table_sql + ";", "Wiki の案内の埋め込み")}

DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tab_columns
    WHERE table_name = 'RAG_WIKI_PAGES' AND column_name = 'EMBEDDING';
    IF v_count = 1 THEN
        EXECUTE IMMEDIATE q'~BEGIN
            FOR page IN (SELECT p.page_id FROM rag_wiki_pages p WHERE NOT EXISTS (
                SELECT 1 FROM rag_wiki_page_embeddings e WHERE e.page_id = p.page_id)) LOOP
                INSERT INTO rag_wiki_page_embeddings (page_id, embedding)
                    SELECT p.page_id, p.embedding FROM rag_wiki_pages p
                    WHERE p.page_id = page.page_id AND p.embedding IS NOT NULL;
            END LOOP;
            COMMIT;
        END;~';
        EXECUTE IMMEDIATE 'ALTER TABLE rag_wiki_pages DROP COLUMN embedding';
    END IF;
END;
/
""".strip()


def drop_wiki_page_text_index_sql() -> str:
    """Wiki の案内の全文検索の索引を消す（#5827）。索引が無い環境でも適用できる（冪等）。

    Oracle Text の索引は作成の途中で失敗した状態でも消せるように ``FORCE`` を付ける。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_PAGE_TEXT_IDX';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'DROP INDEX rag_wiki_page_text_idx FORCE';
    END IF;
END;
/"""


# 文書構造索引の表（#5511）。子の表を先に並べる（CASCADE CONSTRAINTS で消すので順は問わない）。
RETIRED_STRUCTURE_INDEX_TABLES: tuple[str, ...] = (
    "RAG_STRUCTURE_INDEX_BUILDS",
    "RAG_STRUCTURE_INDEX_JOBS",
    "RAG_GRAPH_REFERENCES",
    "RAG_GRAPH_ENTITY_CHUNKS",
    "RAG_GRAPH_RELATIONSHIPS",
    "RAG_GRAPH_ENTITIES",
)


# 文書をまたぐ関連の判定の表（#5784 で廃止）。
RETIRED_WIKI_LINK_TABLES: tuple[str, ...] = ("RAG_WIKI_LINKS", "RAG_WIKI_LINK_DOCUMENTS")


# 検索・取込の監査の表（#7232 で廃止。計測は構造化ログだけに出す）。
RETIRED_AUDIT_TABLES: tuple[str, ...] = ("RAG_SEARCH_AUDIT", "RAG_INGESTION_AUDIT")


def drop_tables_sql(tables: Sequence[str]) -> str:
    """廃止した表を索引・制約ごと消す。表が無い環境でも適用できる（冪等）。"""
    names = ", ".join(f"'{name}'" for name in tables)
    return f"""BEGIN
    FOR retired IN (
        SELECT table_name FROM user_tables WHERE table_name IN ({names})
    ) LOOP
        EXECUTE IMMEDIATE 'DROP TABLE ' || retired.table_name || ' CASCADE CONSTRAINTS PURGE';
    END LOOP;
END;
/"""


# Graph の型の提案と試し抽出の表（#6998 で廃止）。
RETIRED_GRAPH_TRIAL_TABLES: tuple[str, ...] = (
    "RAG_KB_GRAPH_TRIAL_EVENTS",
    "RAG_KB_GRAPH_TRIALS",
)


def retire_graph_trials_sql() -> str:
    """Graph の試行の表と専用の権限の行を消す（#6998）。表が無い環境でも適用できる（冪等）。

    試行の表は抽出用オブジェクトの名前の唯一の記録なので、実行中か未回収の試行が残る間は
    何も消さずに止める。
    """
    names = ", ".join(f"'{name}'" for name in RETIRED_GRAPH_TRIAL_TABLES)
    return f"""DECLARE
    v_count NUMBER;
    v_pending NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name IN ({names});
    IF v_count = {len(RETIRED_GRAPH_TRIAL_TABLES)} THEN
        EXECUTE IMMEDIATE q'~SELECT COUNT(*) FROM rag_kb_graph_trials t
            WHERE (t.state = 'RUNNING' AND t.lease_until > SYSTIMESTAMP)
            OR (t.graph_name IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM rag_kb_graph_trial_events e
                WHERE e.knowledge_base_id = t.knowledge_base_id AND e.build_id = t.build_id
                AND e.step_code = 'CANDIDATE_RECLAIMED'))~' INTO v_pending;
        IF v_pending > 0 THEN
            RAISE_APPLICATION_ERROR(-20001,
                '実行中または未回収の Graph の試行が ' || v_pending
                || ' 件あります。更新前の版で回収してから適用してください。');
        END IF;
    END IF;
    FOR retired IN (
        SELECT table_name FROM user_tables WHERE table_name IN ({names})
        ORDER BY table_name
    ) LOOP
        EXECUTE IMMEDIATE 'DROP TABLE ' || retired.table_name || ' CASCADE CONSTRAINTS PURGE';
    END LOOP;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_ROLE_PERMISSIONS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE
            'DELETE FROM rag_role_permissions WHERE permission_code IN (:1, :2)'
            USING 'rag.graph.suggest', 'rag.graph.preview';
    END IF;
END;
/"""


def retire_huggingface_permission_sql() -> str:
    """HuggingFace 設定の画面の権限を消す（#7007）。表が無い環境でも適用できる（冪等）。

    残すと、その権限を持つロールの保存が「未登録の権限コード」で失敗する。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_ROLE_PERMISSIONS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE
            'DELETE FROM rag_role_permissions WHERE permission_code = :1'
            USING 'menu.settings_huggingface';
    END IF;
END;
/"""


def retire_wiki_links_sql() -> str:
    """文書をまたぐ関連の判定の表を消す（#5784）。表が無い環境でも適用できる（冪等）。"""
    return drop_tables_sql(RETIRED_WIKI_LINK_TABLES)


def retired_wiki_link_schema_sql(*, include_progress: bool = True) -> str:
    """文書をまたぐ関連と、文書ごとの関連の構築の状態（#5492）。

    #5784 で廃止した。過去の migration だけが使う。

    関連は起点と終点の案内（保存版の指紋を含む page_id）を外部キーで持ち、文書・案内の削除で消える。
    """
    relations = ",".join(f"'{relation}'" for relation in WIKI_RELATION_PRIORITY)
    progress_columns = (
        "\n    judged_count NUMBER,\n    planned_count NUMBER,\n    failure_phase VARCHAR2(64),"
        if include_progress
        else ""
    )
    return f"""
CREATE TABLE rag_wiki_link_documents (
    document_id VARCHAR2(64) PRIMARY KEY,
    source_fingerprint CHAR(64) NOT NULL,
    link_fingerprint CHAR(64) NOT NULL,
    done_json JSON,{progress_columns}
    status VARCHAR2(16) DEFAULT 'QUEUED' NOT NULL,
    lease_token VARCHAR2(64),
    lease_until TIMESTAMP WITH TIME ZONE,
    failure_code VARCHAR2(64),
    build_started_at TIMESTAMP WITH TIME ZONE,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT rag_wiki_link_doc_fk FOREIGN KEY (document_id)
        REFERENCES rag_documents(document_id) ON DELETE CASCADE,
    CONSTRAINT rag_wiki_link_status_ck
        CHECK (status IN ('QUEUED','RUNNING','READY','FAILED'))
);
CREATE TABLE rag_wiki_links (
    source_page_id VARCHAR2(64) NOT NULL,
    target_page_id VARCHAR2(64) NOT NULL,
    source_document_id VARCHAR2(64) NOT NULL,
    source_unit_id VARCHAR2(64) NOT NULL,
    source_fingerprint CHAR(64) NOT NULL,
    target_document_id VARCHAR2(64) NOT NULL,
    target_unit_id VARCHAR2(64) NOT NULL,
    target_fingerprint CHAR(64) NOT NULL,
    relation VARCHAR2(32) NOT NULL,
    reason VARCHAR2(800),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT rag_wiki_link_pk PRIMARY KEY (source_page_id,target_page_id),
    CONSTRAINT rag_wiki_link_source_fk FOREIGN KEY (source_page_id)
        REFERENCES rag_wiki_pages(page_id) ON DELETE CASCADE,
    CONSTRAINT rag_wiki_link_target_fk FOREIGN KEY (target_page_id)
        REFERENCES rag_wiki_pages(page_id) ON DELETE CASCADE,
    CONSTRAINT rag_wiki_link_relation_ck CHECK (relation IN ({relations}))
);
CREATE INDEX rag_wiki_link_target_page_idx ON rag_wiki_links(target_page_id);
CREATE INDEX rag_wiki_link_source_unit_idx ON rag_wiki_links(source_unit_id);
CREATE INDEX rag_wiki_link_target_unit_idx ON rag_wiki_links(target_unit_id);
CREATE INDEX rag_wiki_link_queue_idx ON rag_wiki_link_documents(status,lease_until);
""".strip()


def retire_structure_index_sql() -> str:
    """文書構造索引の表を索引・制約ごと消す（#5511）。表が無い環境でも適用できる（冪等）。"""
    return drop_tables_sql(RETIRED_STRUCTURE_INDEX_TABLES)


def chunk_embeddings_migration_sql() -> str:
    """埋め込みを chunk の行から細い表へ移す（#5241）。途中で止まっても流し直せる。

    原生索引の JSON には埋め込みが既にあるので、写す間は JSON を作り直す trigger を止める
    （作り直すと全行の JSON と原生索引を書き換える）。trigger は後の文で作り直して有効にする。
    範囲の解決・距離順の読みが表の行を読まないよう、2 つの索引を範囲の列を含む定義に作り直す。
    HNSW 索引はシステムテーブルの更新が無い索引として新しい表に作る。
    """
    table_sql = split_sql_statements(oracle_chunk_embedding_schema_sql())[0]
    document_index = oracle_chunk_scope_document_index_sql().replace("\n", " ")
    return f"""
{_create_missing_objects_sql(table_sql + ";", "chunk の埋め込み")}

DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tab_columns
    WHERE table_name = 'RAG_CHUNKS' AND column_name = 'EMBEDDING';
    IF v_count = 1 THEN
        SELECT COUNT(*) INTO v_count FROM user_triggers
        WHERE trigger_name = 'RAG_CHUNK_EMBEDDINGS_HYBRID_SYNC';
        IF v_count = 1 THEN
            EXECUTE IMMEDIATE 'ALTER TRIGGER RAG_CHUNK_EMBEDDINGS_HYBRID_SYNC DISABLE';
        END IF;
        EXECUTE IMMEDIATE q'~INSERT INTO rag_chunk_embeddings (chunk_id, embedding)
            SELECT c.chunk_id, c.embedding FROM rag_chunks c
            WHERE c.embedding IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM rag_chunk_embeddings e WHERE e.chunk_id = c.chunk_id)~';
        COMMIT;
        SELECT COUNT(*) INTO v_count FROM user_indexes
        WHERE index_name = 'RAG_CHUNKS_EMBEDDING_HNSW_IDX' AND table_name = 'RAG_CHUNKS';
        IF v_count = 1 THEN
            EXECUTE IMMEDIATE 'DROP INDEX RAG_CHUNKS_EMBEDDING_HNSW_IDX';
        END IF;
        EXECUTE IMMEDIATE 'ALTER TABLE rag_chunks DROP COLUMN embedding';
    END IF;
END;
/

{chunk_embedding_trigger_sql()}

{native_maintenance_trigger_sql()}

DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_ind_columns
    WHERE index_name = 'RAG_CHUNKS_DOCUMENT_IDX';
    IF v_count NOT IN (0, 5) THEN
        EXECUTE IMMEDIATE 'DROP INDEX RAG_CHUNKS_DOCUMENT_IDX';
        v_count := 0;
    END IF;
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE '{document_index}';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_ind_columns
    WHERE index_name = 'RAG_CHUNKS_NATIVE_SCOPE_IDX';
    IF v_count NOT IN (0, 4) THEN
        EXECUTE IMMEDIATE 'DROP INDEX RAG_CHUNKS_NATIVE_SCOPE_IDX';
        v_count := 0;
    END IF;
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE '{NATIVE_SCOPE_COVER_INDEX_SQL}';
    END IF;
END;
/
""".strip()


def chunk_set_retired_at_migration_sql() -> str:
    """旧版を残すための退役の時刻の列と索引を無ければ足す（#4168）。

    列を足すだけで既存の行は変えない。既存の非 active の行は NULL のまま（版ではなく候補の扱い）。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_CHUNK_SETS' AND column_name = 'RETIRED_AT';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_chunk_sets ADD (retired_at TIMESTAMP WITH TIME ZONE)';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_indexes
    WHERE index_name = 'RAG_CHUNK_SETS_RETIRED_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'CREATE INDEX rag_chunk_sets_retired_idx ON rag_chunk_sets (retired_at)';
    END IF;
END;
/"""


def drop_document_preprocess_artifact_sql() -> str:
    """文書の行の旧列 preprocess_artifact を削除する。列が無い環境でも適用できる（#4185）。"""
    return """
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_DOCUMENTS' AND column_name = 'PREPROCESS_ARTIFACT';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_documents DROP COLUMN preprocess_artifact';
    END IF;
END;
/
""".strip()


def drop_document_extraction_processing_config_sql() -> str:
    """文書の行の旧列 extraction・processing_config を削除する。列が無くても適用できる（#4617）。"""
    return """
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_DOCUMENTS' AND column_name = 'EXTRACTION';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_documents DROP COLUMN extraction';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_DOCUMENTS' AND column_name = 'PROCESSING_CONFIG';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_documents DROP COLUMN processing_config';
    END IF;
END;
/
""".strip()


def retire_query_history_sql() -> str:
    """質問候補専用表だけを削除し、未作成・削除済みの環境でも適用する。"""
    return """
BEGIN
    EXECUTE IMMEDIATE 'DROP TABLE rag_query_history PURGE';
EXCEPTION
    WHEN OTHERS THEN
        IF SQLCODE != -942 THEN
            RAISE;
        END IF;
END;
/
""".strip()


def remove_raptor_sql() -> str:
    """消した RAPTOR の階層の要約の、保存済みの chunk とプロンプトを消す（#4782）。

    残すと、要約の chunk が原文の chunk として検索・引用に出る（派生の chunk の印を読まなくなる）。
    何度当てても同じ結果になる。
    """
    return """
DELETE FROM rag_chunks
WHERE JSON_VALUE(metadata_json, '$.raptor_summary') = 'true';

DELETE FROM rag_answer_prompts
WHERE prompt_key IN ('raptor_summary_system', 'raptor_summary_archived');
""".strip()


def raptor_prompt_consolidation_sql() -> str:
    """保存した両方の指示を結合し、旧指示を監査用に残す。適用は migration ledger で一度だけ。"""
    return """
MERGE INTO rag_answer_prompts target
USING (
    SELECT 'raptor_summary_system' AS prompt_key,
        COALESCE(
            (SELECT content FROM rag_answer_prompts WHERE prompt_key = 'raptor_summary_system'),
            TO_CLOB('## 目的' || CHR(10) || CHR(10)
                || 'あなたは文書を階層的に要約するアシスタントです。')
        ) || CHR(10) || CHR(10) || COALESCE(
            (SELECT content FROM rag_answer_prompts WHERE prompt_key = 'raptor_summary'),
            TO_CLOB('## 目的' || CHR(10) || CHR(10)
                || '次のテキスト群の要点を簡潔な日本語で要約してください。')
        ) AS content
    FROM dual
    WHERE EXISTS (
        SELECT 1 FROM rag_answer_prompts
        WHERE prompt_key IN ('raptor_summary_system', 'raptor_summary')
    )
) source
ON (target.prompt_key = source.prompt_key)
WHEN MATCHED THEN UPDATE SET target.content = source.content, target.updated_at = SYSTIMESTAMP
WHEN NOT MATCHED THEN INSERT (prompt_key, content) VALUES (source.prompt_key, source.content);

UPDATE rag_answer_prompts
SET prompt_key = 'raptor_summary_archived'
WHERE prompt_key = 'raptor_summary';
""".strip()


def evaluation_job_case_results_migration_sql() -> str:
    """品質評価の job のケースごとの結果の表を無ければ作る（#4208）。

    表を足すだけでデータは変えない。DDL は正本
    （``oracle_evaluation_job_case_result_schema_sql``）から作る。
    """
    return _create_missing_objects_sql(
        oracle_evaluation_job_case_result_schema_sql(), "品質評価のケースごとの結果"
    )


def evaluation_source_workbooks_migration_sql() -> str:
    """品質評価にアップロードした Excel の表と、job からの参照の列を無ければ足す（#4212）。

    表・列・制約・索引を足すだけで、既存の行は変えない（既存の job の列は NULL）。
    """
    objects = _create_missing_objects_sql(
        oracle_evaluation_source_workbook_schema_sql(), "品質評価にアップロードした Excel"
    )
    column = """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_EVALUATION_JOBS' AND column_name = 'SOURCE_WORKBOOK_ID';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_evaluation_jobs ADD (source_workbook_id VARCHAR2(64))';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_constraints
    WHERE table_name = 'RAG_EVALUATION_JOBS'
      AND constraint_name = 'RAG_EVALUATION_JOBS_SOURCE_WORKBOOK_FK';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_evaluation_jobs '
            || 'ADD CONSTRAINT rag_evaluation_jobs_source_workbook_fk '
            || 'FOREIGN KEY (source_workbook_id) '
            || 'REFERENCES rag_evaluation_source_workbooks (workbook_id) ON DELETE SET NULL';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_indexes
    WHERE index_name = 'RAG_EVALUATION_JOBS_SOURCE_WORKBOOK_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'CREATE INDEX rag_evaluation_jobs_source_workbook_idx '
            || 'ON rag_evaluation_jobs (source_workbook_id)';
    END IF;
END;
/"""
    return f"{objects}\n\n{column}"


def evaluation_job_visibility_migration_sql() -> str:
    """品質評価の job に、使った検索・回答プロファイルと実行した利用者の UUID の列を足す（#4811）。

    列を足すだけで行は消さない。既存の行のプロファイルは、保存した結果の実行条件
    （``result_json`` の ``run_manifest.request``）と、ケースごとの結果
    （``rag_evaluation_job_case_results`` の pass ごとの ``search_answer_profile_id``）から埋める。
    どちらにも無い行（プロファイルを使わない評価・結果の無い行）は NULL のままで、実行した本人と
    system_admin だけが見られる。利用者の UUID は既存の行には無い（hash からは戻せない）ので
    埋めない。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_EVALUATION_JOBS';
    IF v_count = 0 THEN
        RETURN;
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_EVALUATION_JOBS' AND column_name = 'SEARCH_ANSWER_PROFILE_ID';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_evaluation_jobs ADD (search_answer_profile_id VARCHAR2(128))';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_EVALUATION_JOBS'
      AND column_name = 'COMPARE_SEARCH_ANSWER_PROFILE_ID';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_evaluation_jobs ADD (compare_search_answer_profile_id VARCHAR2(128))';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_EVALUATION_JOBS' AND column_name = 'USER_UUID';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_evaluation_jobs ADD (user_uuid VARCHAR2(64))';
    END IF;
    EXECUTE IMMEDIATE q'[
        UPDATE rag_evaluation_jobs j
        SET search_answer_profile_id = COALESCE(
                JSON_VALUE(j.result_json, '$.run_manifest.request.search_answer_profile_id'),
                (SELECT MAX(r.search_answer_profile_id)
                 FROM rag_evaluation_job_case_results r
                 WHERE r.job_id = j.job_id AND r.pass_index = 0)
            ),
            compare_search_answer_profile_id = COALESCE(
                JSON_VALUE(
                    j.result_json, '$.run_manifest.request.compare_search_answer_profile_id'
                ),
                JSON_VALUE(j.result_json, '$.comparison.search_answer_profile_id'),
                (SELECT MAX(r.search_answer_profile_id)
                 FROM rag_evaluation_job_case_results r
                 WHERE r.job_id = j.job_id AND r.pass_index = 1)
            )
        WHERE j.search_answer_profile_id IS NULL
          AND j.compare_search_answer_profile_id IS NULL
    ]';
END;
/"""


# 工程を消して読まれなくなった指示の保存キー（#4749 の検索の振り分け・質問の広げ直し・旧い生成の
# 指示と、#4781 の評価の判定 5 本）。一覧を変えると migration の checksum も変わる。
RETIRED_ANSWER_PROMPT_KEYS: tuple[str, ...] = (
    "evaluation.scope",
    "evaluation.coverage",
    "evaluation.claim",
    "evaluation.evidenceCoverage",
    "evaluation.absenceScope",
    "crag.system",
    "crag.template",
    "routing.system",
    "routing.template",
    "expansion.system",
    "expansion.template",
    "generation.instruction",
    "generation.plannedSystem",
)


def retire_removed_answer_prompts_sql() -> str:
    """読まれなくなった指示の保存値だけを消す。ほかのキーの行は変えない（#4781）。"""
    keys = ", ".join(f"'{key}'" for key in RETIRED_ANSWER_PROMPT_KEYS)
    return f"DELETE FROM rag_answer_prompts WHERE prompt_key IN ({keys});"


def retire_evaluation_calibration_sql() -> str:
    """判定の校正の表・job・権限の行を消し、job の kind を run だけに戻す（#4781）。

    表・制約が無い環境でも適用できる（冪等）。品質評価の job と結果の行は変えない。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    FOR retired IN (
        SELECT table_name FROM user_tables
        WHERE table_name IN (
            'RAG_EVALUATION_CALIBRATIONS', 'RAG_EVALUATION_LABELS',
            'RAG_EVALUATION_LABEL_ITEMS', 'RAG_EVALUATION_LABEL_SETS'
        )
    ) LOOP
        EXECUTE IMMEDIATE 'DROP TABLE ' || retired.table_name || ' CASCADE CONSTRAINTS PURGE';
    END LOOP;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_ROLE_PERMISSIONS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE
            'DELETE FROM rag_role_permissions WHERE permission_code = :1'
            USING 'rag.evaluation_calibration.manage';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_EVALUATION_JOBS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'DELETE FROM rag_evaluation_jobs WHERE kind = :1' USING 'calibration';
        SELECT COUNT(*) INTO v_count
        FROM user_constraints
        WHERE table_name = 'RAG_EVALUATION_JOBS'
          AND constraint_name = 'RAG_EVALUATION_JOBS_KIND_CK';
        IF v_count > 0 THEN
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_evaluation_jobs DROP CONSTRAINT rag_evaluation_jobs_kind_ck';
        END IF;
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_evaluation_jobs ADD CONSTRAINT rag_evaluation_jobs_kind_ck '
            || 'CHECK (kind IN (''run''))';
    END IF;
END;
/"""


# #2457 で改名したファイル準備の値(旧, 新)。JSON を文字列にして置き換える(値と、抽出の ID の入力の
# key の両方。引用符まで含めて書き、ほかの名前の一部を置き換えない)。
STORED_PREPROCESS_RENAMES_2457: tuple[tuple[str, str], ...] = (
    ('"csv_to_json"', '"csv_to_jsonl"'),
    ('"excel_to_json"', '"excel_to_jsonl"'),
    ('"csv_to_json_format"', '"csv_to_jsonl_format"'),
    ('"excel_to_json_format"', '"excel_to_jsonl_format"'),
)
# ファイル準備の値を持ちうる JSON の列(表, 列)。設定・レシピ・その記録だけで、抽出の本文は変えない。
STORED_PREPROCESS_COLUMNS_2457: tuple[tuple[str, str], ...] = (
    ("RAG_DOCUMENTS", "PROCESSING_CONFIG"),
    ("RAG_DOCUMENT_RECIPES", "PROCESSING_CONFIG"),
    ("RAG_KNOWLEDGE_BASES", "RETRIEVAL_CONFIG"),
    ("RAG_INGESTION_JOBS", "SETTINGS_OVERRIDES"),
    ("RAG_CHUNK_SETS", "RECIPE_SUBSET"),
    ("RAG_DOCUMENT_EXTRACTIONS", "RECIPE_SUBSET"),
)
# 文書レシピの処理設定の列(解析エンジンと分割符も書き換える)。
STORED_RECIPE_COLUMNS_2457: tuple[tuple[str, str], ...] = (
    ("RAG_DOCUMENTS", "PROCESSING_CONFIG"),
    ("RAG_DOCUMENT_RECIPES", "PROCESSING_CONFIG"),
)
# #2457 の前の固定分割符の既定(escape 表現)。
PREVIOUS_DEFAULT_CHUNK_DELIMITER_2457 = "\\n\\n"


def apply_stored_preprocess_renames_2457(text: str) -> str:
    """``STORED_PREPROCESS_RENAMES_2457`` を migration の SQL と同じ順に当てる(テストで照合)。"""
    for old, new in STORED_PREPROCESS_RENAMES_2457:
        text = text.replace(old, new)
    return text


def structured_records_jsonl_profiles_migration_sql() -> str:
    """ファイル準備 csv_to_json / excel_to_json の保存値を ``*_jsonl`` に移す(#2457)。

    - 設定・レシピ・取込ジョブ・その記録の JSON の ``"csv_to_json"`` / ``"excel_to_json"`` を
      ``*_jsonl`` に書き換える(抽出の ID の入力の key ``*_format`` も)。
    - 文書レシピでファイル準備が ``*_jsonl`` で、解析エンジンが Docling / Unstructured か未指定
      (global を継承)なら、解析エンジンを構造化レコード JSONL にする(Docling / Unstructured は
      構造化レコードの JSONL を受けなくなった)。分割の方式は書き換えない。
    - 文書レシピの分割方式が固定分割で分割符が未指定なら、旧い既定の ``\\n\\n`` を明示する
      (既定の分割符を記録の境界のマーカーに変えても、分割の結果を変えない)。
    表・列が無ければ何もしない。何度当てても同じ結果になる(冪等)。
    """
    targets = ", ".join(f"'{table}.{column}'" for table, column in STORED_PREPROCESS_COLUMNS_2457)
    recipe_targets = ", ".join(
        f"'{table}.{column}'" for table, column in STORED_RECIPE_COLUMNS_2457
    )
    replaces = "\n".join(
        f"            v_expr := 'REPLACE(' || v_expr || ', ''{old}'', ''{new}'')';"
        for old, new in STORED_PREPROCESS_RENAMES_2457
    )
    delimiter = PREVIOUS_DEFAULT_CHUNK_DELIMITER_2457
    return f"""DECLARE
    TYPE t_names IS TABLE OF VARCHAR2(261);
    v_targets t_names := t_names({targets});
    v_recipes t_names := t_names({recipe_targets});
    v_table   VARCHAR2(128);
    v_column  VARCHAR2(128);
    v_type    VARCHAR2(128);
    v_text    VARCHAR2(512);
    v_json    VARCHAR2(512);
    v_expr    VARCHAR2(32767);
    FUNCTION stored(p_expr VARCHAR2) RETURN VARCHAR2 IS
    BEGIN
        IF v_type = 'JSON' THEN
            RETURN p_expr;
        END IF;
        RETURN 'JSON_SERIALIZE(' || p_expr || ' RETURNING CLOB)';
    END;
BEGIN
    FOR i IN 1 .. v_targets.COUNT LOOP
        v_table := SUBSTR(v_targets(i), 1, INSTR(v_targets(i), '.') - 1);
        v_column := SUBSTR(v_targets(i), INSTR(v_targets(i), '.') + 1);
        SELECT MAX(data_type) INTO v_type
        FROM user_tab_columns
        WHERE table_name = v_table AND column_name = v_column;
        IF v_type IS NOT NULL THEN
            IF v_type = 'JSON' THEN
                v_text := 'JSON_SERIALIZE(' || v_column || ' RETURNING CLOB)';
            ELSE
                v_text := v_column;
            END IF;
            v_expr := v_text;
{replaces}
            IF v_type = 'JSON' THEN
                v_expr := 'JSON(' || v_expr || ')';
            END IF;
            EXECUTE IMMEDIATE
                'UPDATE ' || v_table || ' SET ' || v_column || ' = ' || v_expr
                || ' WHERE ' || v_text || ' LIKE ''%_to_json"%'''
                || ' OR ' || v_text || ' LIKE ''%_to_json_format"%''';
            COMMIT;
        END IF;
    END LOOP;
    FOR i IN 1 .. v_recipes.COUNT LOOP
        v_table := SUBSTR(v_recipes(i), 1, INSTR(v_recipes(i), '.') - 1);
        v_column := SUBSTR(v_recipes(i), INSTR(v_recipes(i), '.') + 1);
        SELECT MAX(data_type) INTO v_type
        FROM user_tab_columns
        WHERE table_name = v_table AND column_name = v_column;
        IF v_type IS NOT NULL THEN
            IF v_type = 'JSON' THEN
                v_json := v_column;
            ELSE
                v_json := 'JSON(' || v_column || ')';
            END IF;
            EXECUTE IMMEDIATE
                'UPDATE ' || v_table || ' SET ' || v_column || ' = '
                || stored('JSON_TRANSFORM(' || v_json
                || ', SET ''$.parser_adapter_backend'' = ''structured_records_jsonl'')')
                || ' WHERE ' || v_column || ' IS NOT NULL'
                || ' AND JSON_VALUE(' || v_json || ', ''$.preprocess_profile'')'
                || ' IN (''csv_to_jsonl'', ''excel_to_jsonl'')'
                || ' AND NVL(JSON_VALUE(' || v_json || ', ''$.parser_adapter_backend''),'
                || ' ''docling'') IN (''docling'', ''unstructured'')';
            EXECUTE IMMEDIATE
                'UPDATE ' || v_table || ' SET ' || v_column || ' = '
                || stored('JSON_TRANSFORM(' || v_json
                || ', SET ''$.chunk_delimiter'' = ''{delimiter}'')')
                || ' WHERE ' || v_column || ' IS NOT NULL'
                || ' AND JSON_VALUE(' || v_json || ', ''$.chunking_strategy'')'
                || ' = ''fixed_delimiter'''
                || ' AND JSON_VALUE(' || v_json || ', ''$.chunk_delimiter'') IS NULL';
            COMMIT;
        END IF;
    END LOOP;
END;
/"""


def document_cleanups_migration_sql() -> str:
    """文書の削除の後始末の記録の表（rag_document_cleanups）と索引を無ければ作る（#2452）。

    表と索引を足すだけでデータは変えない。DDL は正本
    （``oracle_document_cleanup_schema_sql``）から作る。
    """
    return _create_missing_objects_sql(
        oracle_document_cleanup_schema_sql(), "文書の削除の後始末の記録"
    )


def restore_document_classification_migration_sql() -> str:
    """取り消した migration ``20261016_002_document_effective_period`` を当てた DB の列を戻す。

    #2450。取り消した migration は ``rag_documents.classification`` を ``effective_period`` に
    改名して有効期間以外の key を消し、``rag_query_history.classification_filter`` を削除した。
    台帳には適用済みで残るので、ここで今の正本の形にそろえる（新しい DB・当てていない DB では
    何もしない）。

    - ``rag_documents.classification``・``rag_query_history.classification_filter`` が無ければ
      JSON の列を足す。
    - ``effective_period`` があれば、``classification`` が NULL の行にだけ、有効期間
      （``effective_from`` / ``effective_to``。YYYY-MM-DD の日付で、開始日 < 終了日）を写す。
      列の改名はしない。``effective_period`` の列と値は消さず、形の合わない値は写さない。
      取り消した migration が消した分類（大分類・中分類・小分類）と検索の履歴の分類の条件は DB に
      残っていないので戻らない（要るなら、そのときの書き出し・バックアップから戻す）。
    どの文も、表・列があるときだけ実行し、何度当てても同じ結果になる（冪等）。
    """
    period_date = (
        "TO_DATE(CASE WHEN REGEXP_LIKE(JSON_VALUE(effective_period, '$.{key}'), "
        "'^[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}$') "
        "THEN JSON_VALUE(effective_period, '$.{key}') END "
        "DEFAULT NULL ON CONVERSION ERROR, 'YYYY-MM-DD')"
    )
    effective_from = period_date.format(key="effective_from")
    effective_to = period_date.format(key="effective_to")
    return f"""DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_DOCUMENTS';
    IF v_count > 0 THEN
        SELECT COUNT(*) INTO v_count
        FROM user_tab_columns
        WHERE table_name = 'RAG_DOCUMENTS' AND column_name = 'CLASSIFICATION';
        IF v_count = 0 THEN
            EXECUTE IMMEDIATE 'ALTER TABLE rag_documents ADD (classification JSON)';
        END IF;
        SELECT COUNT(*) INTO v_count
        FROM user_tab_columns
        WHERE table_name = 'RAG_DOCUMENTS' AND column_name = 'EFFECTIVE_PERIOD';
        IF v_count > 0 THEN
            EXECUTE IMMEDIATE q'[MERGE INTO rag_documents target
USING (
    SELECT document_id, period_from, period_to
    FROM (
        SELECT document_id,
            {effective_from} AS period_from,
            {effective_to} AS period_to,
            JSON_VALUE(effective_period, '$.effective_from') AS raw_from,
            JSON_VALUE(effective_period, '$.effective_to') AS raw_to
        FROM rag_documents
        WHERE effective_period IS NOT NULL AND classification IS NULL
    )
    WHERE (period_from IS NOT NULL OR period_to IS NOT NULL)
        AND (raw_from IS NULL OR period_from IS NOT NULL)
        AND (raw_to IS NULL OR period_to IS NOT NULL)
        AND (period_from IS NULL OR period_to IS NULL OR period_from < period_to)
) source
ON (target.document_id = source.document_id)
WHEN MATCHED THEN UPDATE SET target.classification = JSON_OBJECT(
    'effective_from' VALUE TO_CHAR(source.period_from, 'YYYY-MM-DD'),
    'effective_to' VALUE TO_CHAR(source.period_to, 'YYYY-MM-DD')
    ABSENT ON NULL RETURNING JSON)
WHERE target.classification IS NULL]';
        END IF;
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_QUERY_HISTORY';
    IF v_count > 0 THEN
        SELECT COUNT(*) INTO v_count
        FROM user_tab_columns
        WHERE table_name = 'RAG_QUERY_HISTORY' AND column_name = 'CLASSIFICATION_FILTER';
        IF v_count = 0 THEN
            EXECUTE IMMEDIATE 'ALTER TABLE rag_query_history ADD (classification_filter JSON)';
        END IF;
    END IF;
END;
/"""


def support_guide_embeddings_migration_sql() -> str:
    """業務ガイドの質問の例の埋め込みの表（rag_support_guide_embeddings）を無ければ作る（#2398）。

    表を足すだけでデータは変えない。この表は #7229 の migration が消す。
    """
    return _create_missing_objects_sql(
        RETIRED_SUPPORT_GUIDE_EMBEDDING_SCHEMA, "業務ガイドの埋め込み"
    )


def message_attachments_migration_sql() -> str:
    """質問に添付したファイルの列（USER のメッセージの attachments_json）を無ければ足す（#2517）。

    列を足すだけでデータは変えない。この機能より前の質問は NULL（添付なし）。JSON 型の列は既存の
    index の隠し列と ORA-54015 になる（#1193）ため、JSON の文字列を CLOB で持つ。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_MESSAGES' AND column_name = 'ATTACHMENTS_JSON';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_messages ADD (attachments_json CLOB)';
    END IF;
END;
/"""


def chat_file_scope_migration_sql() -> str:
    """資料を選んで送り直す検索の範囲の列を無ければ足す（#6053）。

    会話に外している資料の一覧（rag_conversations.excluded_documents_json）、質問のメッセージに
    送り直しの範囲（rag_messages.file_scope_json）。列を足すだけでデータは変えない。この機能より
    前の会話・質問は NULL（外している資料なし・通常の質問）。JSON の文字列を CLOB で持つ
    （JSON 型の列は既存の index の隠し列と ORA-54015 になる。#1193）。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_CONVERSATIONS' AND column_name = 'EXCLUDED_DOCUMENTS_JSON';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_conversations ADD (excluded_documents_json CLOB)';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_MESSAGES' AND column_name = 'FILE_SCOPE_JSON';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_messages ADD (file_scope_json CLOB)';
    END IF;
END;
/"""


def chat_branches_migration_sql() -> str:
    """チャットの質問のやり直しの分岐の列を無ければ足す（#7236）。

    質問の親（rag_messages.parent_message_id）・質問の後に外している資料
    （rag_messages.excluded_documents_json）・会話で最後に使った分岐の末端
    （rag_conversations.active_message_id）。列を足すだけでデータは変えない。この機能より前の会話は
    すべて NULL で、1 本の並びとして読む。JSON の文字列を CLOB で持つ（#1193）。
    """
    columns = (
        ("RAG_MESSAGES", "PARENT_MESSAGE_ID", "VARCHAR2(64)"),
        ("RAG_MESSAGES", "EXCLUDED_DOCUMENTS_JSON", "CLOB"),
        ("RAG_CONVERSATIONS", "ACTIVE_MESSAGE_ID", "VARCHAR2(64)"),
    )
    steps = "\n".join(
        f"""    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = '{table}' AND column_name = '{column}';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE {table.lower()} ADD ({column.lower()} {data_type})';
    END IF;"""
        for table, column, data_type in columns
    )
    return f"DECLARE\n    v_count NUMBER;\nBEGIN\n{steps}\nEND;\n/"


def conversation_deleted_at_migration_sql() -> str:
    """会話を利用者が削除した時刻の列を無ければ足す（D-7300）。NULL は削除していない会話。"""
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_CONVERSATIONS' AND column_name = 'DELETED_AT';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_conversations ADD '
            || '(deleted_at TIMESTAMP WITH TIME ZONE)';
    END IF;
END;
/"""


def drop_answer_review_state_migration_sql() -> str:
    """回答の記録の、資料を選び直した版の状態の列を消す（#6058）。

    資料の再検索は同じ質問の送り直しになり（#6053）、review_state（回答ごとの版の状態）と
    review_request（再回答に使う検索の要求）は読まれなくなった。質問ごとの結び付き
    （review_root_id・review_version）は、フィードバックの集計が使うので残す。
    列があるときだけ実行し、何度当てても同じ結果になる（冪等）。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_ANSWER_RECORDS' AND column_name = 'REVIEW_STATE';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_answer_records DROP COLUMN review_state';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_ANSWER_RECORDS' AND column_name = 'REVIEW_REQUEST';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_answer_records DROP COLUMN review_request';
    END IF;
END;
/"""


def answer_notice_column_migration_sql(table_name: str) -> str:
    """回答に付けた注意書きの列（answer_notice）を無ければ足す（#2405）。

    列を足すだけでデータは変えない。この機能より前の回答は NULL（注意書きを出していない）。
    """
    return f"""DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = '{table_name}' AND column_name = 'ANSWER_NOTICE';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE {table_name.lower()} ADD (answer_notice CLOB)';
    END IF;
END;
/"""


def support_guide_schema_v2_migration_sql() -> str:
    """業務ガイドの内容の形の版を 1 から 2 にする（#2395）。

    版 2 は資料の頁の範囲（``references[].page_ranges``）と手順の参照（``steps[].references``）
    を足しただけで、版 1 の内容はそのまま版 2 として読める。下書きと公開の版の
    ``schema_version`` だけを書き換え、ほかの値・内容の指紋の列は変えない（冪等。表が無ければ
    何もしない）。
    """
    updates = (
        ("RAG_SUPPORT_GUIDES", "rag_support_guides", "draft_json"),
        ("RAG_SUPPORT_GUIDE_REVISIONS", "rag_support_guide_revisions", "content_json"),
    )
    blocks = "\n".join(
        f"""    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = '{table}';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE q'[UPDATE {name} SET {column} = JSON_TRANSFORM({column}, """
        f"""SET '$.schema_version' = 2) WHERE JSON_VALUE({column}, '$.schema_version' """
        f"""RETURNING NUMBER) = 1]';
    END IF;"""
        for table, name, column in updates
    )
    return f"""DECLARE
    v_count NUMBER;
BEGIN
{blocks}
    COMMIT;
END;
/"""


def document_categories_migration_sql() -> str:
    """文書の分類の一覧の表（rag_document_categories）と索引を無ければ作る（#2131）。

    表と索引を足すだけでデータは変えない。DDL は正本
    （``oracle_document_category_schema_sql``）から作る。
    """
    return _create_missing_objects_sql(oracle_document_category_schema_sql(), "文書の分類の一覧")


def retire_evaluation_compare_migration_sql() -> str:
    """品質評価の設定比較（#2088 で削除）の名残を消す（#2099）。

    - 設定比較の job の行（kind <> 'run'）を消し、job の kind の CHECK を 'run' だけにする。
    - 設定比較だけが書いた列（rag_evaluation_jobs.current_experiment_id・
      rag_evaluation_runs.best_experiment_id）と、その索引（rag_evaluation_runs_best_experiment_idx）
      を消す。
    どの文も、表・列・索引・制約があるときだけ実行し、何度当てても同じ結果になる（冪等）。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_EVALUATION_JOBS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'DELETE FROM rag_evaluation_jobs WHERE kind <> ''run''';
        SELECT COUNT(*) INTO v_count
        FROM user_constraints
        WHERE table_name = 'RAG_EVALUATION_JOBS'
          AND constraint_name = 'RAG_EVALUATION_JOBS_KIND_CK';
        IF v_count > 0 THEN
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_evaluation_jobs DROP CONSTRAINT rag_evaluation_jobs_kind_ck';
        END IF;
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_evaluation_jobs ADD CONSTRAINT rag_evaluation_jobs_kind_ck '
            || 'CHECK (kind IN (''run''))';
        SELECT COUNT(*) INTO v_count
        FROM user_tab_columns
        WHERE table_name = 'RAG_EVALUATION_JOBS' AND column_name = 'CURRENT_EXPERIMENT_ID';
        IF v_count > 0 THEN
            EXECUTE IMMEDIATE 'ALTER TABLE rag_evaluation_jobs DROP COLUMN current_experiment_id';
        END IF;
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_indexes
    WHERE index_name = 'RAG_EVALUATION_RUNS_BEST_EXPERIMENT_IDX';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'DROP INDEX rag_evaluation_runs_best_experiment_idx';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_EVALUATION_RUNS' AND column_name = 'BEST_EXPERIMENT_ID';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_evaluation_runs DROP COLUMN best_experiment_id';
    END IF;
END;
/"""


def run_history_migration_sql() -> str:
    """実行履歴の表（rag_run_history）と索引を無ければ作る（#1890）。

    表と索引を足すだけでデータは変えない。DDL は正本（``oracle_run_history_schema_sql``）から作る。
    種類の値は作ったときの 2 つに固定する（適用済みの checksum を変えない。Wiki 検索は #6128 の
    ``run_history_wiki_surface_migration_sql`` が足す）。
    """
    return _create_missing_objects_sql(
        oracle_run_history_schema_sql(surfaces=("search", "chat"))
        + "\n\n"
        + RETIRED_RUN_HISTORY_INDEX_SCHEMA,
        "実行履歴",
    )


def run_history_conversation_index_migration_sql() -> str:
    """実行履歴の会話の索引（rag_run_history_conversation_idx）を無ければ作る（#1954）。

    会話の持ち主にも、持ち主の会話で system_admin が実行した行を見せる条件に使う。索引を足すだけで
    データは変えない。この索引は #7354 の migration が消す。
    """
    return _create_missing_objects_sql(RETIRED_RUN_HISTORY_INDEX_SCHEMA, "実行履歴")


def run_history_wiki_surface_migration_sql() -> str:
    """実行履歴の種類（surface）の CHECK 制約に Wiki 検索（'wiki'）を足して作り直す（#6128）。

    値を足すだけで、行は変えない。適用済みの checksum を変えないよう、値はここに固定で書く
    （正本 ``RUN_SURFACES`` を後で変えるときは別の migration を足す）。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_constraints
    WHERE table_name = 'RAG_RUN_HISTORY'
      AND constraint_name = 'RAG_RUN_HISTORY_SURFACE_CK';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_run_history DROP CONSTRAINT rag_run_history_surface_ck';
    END IF;
    EXECUTE IMMEDIATE
        'ALTER TABLE rag_run_history ADD CONSTRAINT rag_run_history_surface_ck '
        || 'CHECK (surface IN (''search'', ''chat'', ''wiki''))';
END;
/"""


def message_clarification_migration_sql() -> str:
    """回答前に確認した内容の列（USER のメッセージ）を無ければ足す（#1839）。

    列を足すだけでデータは変えない。JSON 型の列を足すと既存の index の隠し列と ORA-54015 になる
    （#1193）ため、JSON の文字列を CLOB で持つ。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_MESSAGES' AND column_name = 'CLARIFICATION_JSON';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_messages ADD (clarification_json CLOB)';
    END IF;
END;
/"""


def ingestion_job_progress_migration_sql() -> str:
    """取込 job の抽出の段の進捗の列（rag_ingestion_jobs.progress_json）を無ければ足す（#1999）。

    列を足すだけでデータは変えない。JSON 型の列は既存の index の隠し列と ORA-54015 になりうる
    （#1193）ため、JSON の文字列を CLOB で持つ。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_INGESTION_JOBS' AND column_name = 'PROGRESS_JSON';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_ingestion_jobs ADD (progress_json CLOB)';
    END IF;
END;
/"""


def entity_layer_migration_sql() -> str:
    """実体の層の表(rag_entities / rag_entity_aliases /
    rag_entity_chunks)と索引を無ければ作る(#1362)。

    表と索引を足すだけでデータは変えない。DDL は正本(``oracle_entity_schema_sql``)から作る。
    """
    return _create_missing_objects_sql(oracle_entity_schema_sql(), "実体の層")


def section_chunk_map_migration_sql() -> str:
    """章節と chunk の対応の表(rag_chunk_set_sections / rag_section_chunks)と索引を無ければ
    作る(#1438)。

    表と索引を足すだけでデータは変えない。DDL は正本(``oracle_section_map_schema_sql``)から作る。
    対応は取込の後・章節の保存の後と、MCP で章節を読むときに無ければ作る。
    """
    return _create_missing_objects_sql(oracle_section_map_schema_sql(), "章節と chunk の対応")


def _create_missing_objects_sql(ddl: str, label: str) -> str:
    """表・索引の DDL を、無いものだけを作る PL/SQL にする。"""
    blocks: list[str] = []
    for statement in split_sql_statements(ddl):
        match = _CREATE_OBJECT_PATTERN.match(statement)
        if match is None:
            raise ValueError(f"{label}の DDL に表・索引以外の文があります: {statement[:60]}")
        kind, name = match.group(1).upper(), match.group(2).upper()
        dictionary = (
            "user_tables WHERE table_name" if kind == "TABLE" else "user_indexes WHERE index_name"
        )
        literal_lines = _ddl_literal_lines(statement.replace("'", "''"))
        lines = "\n".join(
            f"            {'|| ' if index else ''}'{line}'"
            for index, line in enumerate(literal_lines)
        )
        blocks.append(
            f"""    SELECT COUNT(*) INTO v_count FROM {dictionary} = '{name}';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
{lines};
    END IF;"""
        )
    body = "\n".join(blocks)
    return f"""DECLARE
    v_count NUMBER;
BEGIN
{body}
END;
/"""


_CREATE_OBJECT_PATTERN = re.compile(
    r"^CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX)\s+([A-Za-z0-9_]+)", re.IGNORECASE
)


def _ddl_literal_lines(statement: str) -> list[str]:
    """DDL を EXECUTE IMMEDIATE の文字列の行にする(行の間は空白 1 つでつなぐ)。"""
    lines = [line.strip() for line in statement.splitlines() if line.strip()]
    return [line + " " if index < len(lines) - 1 else line for index, line in enumerate(lines)]


def document_superseded_migration_sql() -> str:
    """文書の版(置き換えた新しい版の文書と、置き換えた日時)の列を無ければ足す(#1248)。

    列を足すだけでデータは変えない。自己参照の FK は付けない(存在・循環はアプリで検証する)。
    """
    columns = (
        ("SUPERSEDED_BY_DOCUMENT_ID", "superseded_by_document_id VARCHAR2(64)"),
        ("SUPERSEDED_AT", "superseded_at TIMESTAMP WITH TIME ZONE"),
    )
    column_blocks = "\n".join(
        f"""    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_DOCUMENTS' AND column_name = '{name}';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_documents ADD ({definition})';
    END IF;
"""
        for name, definition in columns
    )
    return f"""DECLARE
    v_count NUMBER;
BEGIN
{column_blocks}END;
/"""


def document_info_updated_at_migration_sql() -> str:
    """文書の情報(分類・新しい版・所属)を最後に変えた時刻の列を無ければ足す(#7271)。

    列を足すだけでデータは変えない。既存の文書は NULL のままで、一覧の「更新日時」には登録・
    取り込みの時刻を出す。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_DOCUMENTS' AND column_name = 'INFO_UPDATED_AT';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_documents ADD (info_updated_at TIMESTAMP WITH TIME ZONE)';
    END IF;
END;
/"""


def personal_documents_migration_sql() -> str:
    """個人用の資料の持ち主の列と索引、評価した回答の印の列を無ければ足す（#7274）。

    列と索引を足すだけでデータは変えない。既存の文書・ナレッジベースは NULL（共通の資料）のまま。
    既存の評価の印も NULL（個人用の資料がまだ無いときの回答）のまま。
    一意の索引は NULL の行を含まないので、共通のナレッジベースには効かない。
    """
    columns = "\n".join(
        f"""    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = '{table.upper()}' AND column_name = 'OWNER_USER_UUID';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE {table} ADD (owner_user_uuid VARCHAR2(64))';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = '{index.upper()}';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'CREATE {kind} {index} ON {table} (owner_user_uuid)';
    END IF;
"""
        for table, kind, index in (
            ("rag_knowledge_bases", "UNIQUE INDEX", "rag_knowledge_bases_owner_uidx"),
            ("rag_documents", "INDEX", "rag_documents_owner_idx"),
        )
    )
    return f"""DECLARE
    v_count NUMBER;
BEGIN
{columns}    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_CITATION_FEEDBACK' AND column_name = 'PERSONAL_DOCUMENTS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_citation_feedback ADD (personal_documents NUMBER(1))';
    END IF;
END;
/"""


def feedback_agent_answer_migration_sql() -> str:
    """Agent のチャットの回答への評価の印の列を無ければ足す（#7352）。データは変えない。"""
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_CITATION_FEEDBACK' AND column_name = 'AGENT_ANSWER';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_citation_feedback ADD (agent_answer VARCHAR2(16))';
    END IF;
END;
/"""


def wiki_build_actor_migration_sql() -> str:
    """KB の Wiki の構築を指定した利用者の列を無ければ足す（#4941）。データは変えない。"""
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_KNOWLEDGE_BASES' AND column_name = 'WIKI_BUILD_ACTOR_UUID';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_knowledge_bases ADD (wiki_build_actor_uuid VARCHAR2(64))';
    END IF;
END;
/"""


def wiki_link_progress_migration_sql() -> str:
    return "\n".join(
        f"""DECLARE
    n NUMBER;
BEGIN
    SELECT COUNT(*) INTO n FROM user_tab_columns
    WHERE table_name='RAG_WIKI_LINK_DOCUMENTS' AND column_name='{column.upper()}';
    IF n=0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_wiki_link_documents ADD ({column} {kind})';
    END IF;
END;
/"""
        for column, kind in (
            ("judged_count", "NUMBER"),
            ("planned_count", "NUMBER"),
            ("failure_phase", "VARCHAR2(64)"),
        )
    )


def wiki_build_started_at_migration_sql() -> str:
    """Wiki の案内・関連の構築の状態に、実際に構築を始めた時刻の列を無ければ足す（#5748）。

    列を足すだけでデータは変えない。既存の行は NULL のままで、次に構築を始めた時に記録する。
    """
    blocks = "\n".join(
        f"""    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = '{table.upper()}' AND column_name = 'BUILD_STARTED_AT';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE {table} ADD (build_started_at TIMESTAMP WITH TIME ZONE)';
    END IF;
"""
        for table in ("rag_wiki_documents", "rag_wiki_link_documents")
    )
    return f"""DECLARE
    v_count NUMBER;
BEGIN
{blocks}END;
/"""


def document_extracted_text_hash_migration_sql() -> str:
    """文書の解析後の本文の hash の列と索引を無ければ足す(#5313)。

    列と索引を足すだけでデータは変えない。既存の文書の値は NULL のままで、次に既定のレシピを
    解析した時に記録する(既に登録済みの文書を遡って重複にはしない)。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_DOCUMENTS' AND column_name = 'EXTRACTED_TEXT_SHA256';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_documents ADD (extracted_text_sha256 CHAR(64))';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_indexes
    WHERE index_name = 'RAG_DOCUMENTS_TEXT_SHA256_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_documents_text_sha256_idx ON rag_documents (extracted_text_sha256)';
    END IF;
END;
/"""


def evaluation_job_answer_mode_migration_sql() -> str:
    """品質評価の job に回答の方法（chat / search）の列と CHECK を無ければ足す（#5340）。

    列を足すだけでデータは変えない。既存の行は NULL のまま（画面・Excel では「未記録」）で、過去の
    実行の方法を推測して埋めない。
    """
    return """DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_EVALUATION_JOBS';
    IF v_count = 0 THEN
        RETURN;
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_EVALUATION_JOBS' AND column_name = 'ANSWER_MODE';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_evaluation_jobs ADD (answer_mode VARCHAR2(16))';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_constraints
    WHERE table_name = 'RAG_EVALUATION_JOBS'
      AND constraint_name = 'RAG_EVALUATION_JOBS_ANSWER_MODE_CK';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_evaluation_jobs '
            || 'ADD CONSTRAINT rag_evaluation_jobs_answer_mode_ck '
            || 'CHECK (answer_mode IN (''chat'', ''search''))';
    END IF;
END;
/"""


def message_answer_runs_migration_sql() -> str:
    """作成中の回答の段階・プロセス・heartbeat の列と、停止（CANCELLED）の状態を足す（#1175）。

    既存の rag_messages は created_at を含む index を 2 つ持ち、どちらも同じ式
    SYS_EXTRACT_UTC("CREATED_AT") の隠し列を作る。その表に JSON の列を足すと ORA-54015 になるため、
    JSON の列が無いときだけ conversation_created_idx を一時的に消し、列を足してから
    同じ定義で作り直す（#1193）。
    """
    columns = (
        ("LEASE_OWNER", "lease_owner VARCHAR2(128)"),
        ("HEARTBEAT_AT", "heartbeat_at TIMESTAMP WITH TIME ZONE"),
    )
    column_blocks = "\n".join(
        f"""    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_MESSAGES' AND column_name = '{name}';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_messages ADD ({definition})';
    END IF;
"""
        for name, definition in columns
    )
    return f"""DECLARE
    v_count NUMBER;
    v_index_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_MESSAGES' AND column_name = 'PROGRESS_JSON';
    IF v_count = 0 THEN
        SELECT COUNT(*) INTO v_index_count
        FROM user_indexes
        WHERE index_name = 'RAG_MESSAGES_CONVERSATION_CREATED_IDX';
        IF v_index_count > 0 THEN
            EXECUTE IMMEDIATE 'DROP INDEX rag_messages_conversation_created_idx';
        END IF;
        EXECUTE IMMEDIATE 'ALTER TABLE rag_messages ADD (progress_json JSON)';
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_messages_conversation_created_idx '
            || 'ON rag_messages (conversation_id, created_at)';
    END IF;
{column_blocks}
    SELECT COUNT(*) INTO v_count
    FROM user_constraints
    WHERE table_name = 'RAG_MESSAGES'
      AND constraint_name = 'RAG_MESSAGES_STATUS_CK';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_messages DROP CONSTRAINT rag_messages_status_ck';
    END IF;
    EXECUTE IMMEDIATE
        'ALTER TABLE rag_messages ADD CONSTRAINT rag_messages_status_ck CHECK '
        || '(status IN (''STREAMING'', ''COMPLETE'', ''ERROR'', ''CANCELLED''))';
END;
/"""


def oracle_schema_migration_sql(
    sections: Sequence[OracleSchemaSection] | None = None,
) -> str:
    """SQLcl 等で適用できる Oracle schema migration artifact を返す。"""
    resolved_sections = list(sections or oracle_schema_migration_sections())
    return (
        "\n\n".join(
            f"-- migration: {section.name}\n{section.sql.rstrip()}"
            + ("" if section.sql.rstrip().endswith((";", "/")) else ";")
            for section in resolved_sections
        )
        + "\n"
    )


def oracle_schema_manifest(sections: Sequence[OracleSchemaSection] | None = None) -> dict[str, Any]:
    """schema artifact の監査用 manifest を返す。"""
    resolved_sections = list(sections or oracle_schema_sections())
    sql = oracle_schema_sql(resolved_sections)
    return {
        "schema_name": SCHEMA_NAME,
        "schema_version": SCHEMA_VERSION,
        "vector_contract": VECTOR_CONTRACT,
        "vector_index": VECTOR_INDEX_CONTRACT,
        "sha256": _sha256(sql),
        "statement_count": len(split_sql_statements(sql)),
        "sections": [
            {
                "name": section.name,
                "table_name": section.table_name,
                "sha256": _sha256(section.sql),
                "statement_count": len(split_sql_statements(section.sql)),
            }
            for section in resolved_sections
        ],
    }


def oracle_schema_migration_manifest(
    sections: Sequence[OracleSchemaSection] | None = None,
) -> dict[str, Any]:
    """schema migration artifact の監査用 manifest を返す。"""
    resolved_sections = list(sections or oracle_schema_migration_sections())
    sql = oracle_schema_migration_sql(resolved_sections)
    return {
        "schema_name": SCHEMA_NAME,
        "schema_version": SCHEMA_VERSION,
        "artifact_type": "migration",
        "migration_artifact_version": MIGRATION_ARTIFACT_VERSION,
        "sha256": _sha256(sql),
        "statement_count": len(split_sql_statements(sql)),
        "migrations": [
            {
                "name": section.name,
                "table_name": section.table_name,
                "sha256": _sha256(section.sql),
                "statement_count": len(split_sql_statements(section.sql)),
                # データを消す migration（#619）。SQLcl などで直接当てる前に書き出しを確かめる。
                "destructive": section.destructive,
            }
            for section in resolved_sections
        ],
    }


def split_sql_statements(sql: str) -> list[str]:
    """SQL artifact を statement ごとに分割する。

    通常 DDL はセミコロン終端で分割する。SQLcl 向け PL/SQL block は
    行単独の `/` までを 1 statement として扱う。
    """
    statements: list[str] = []
    current: list[str] = []
    in_plsql_block = False
    for line in sql.splitlines():
        if not line.strip():
            continue
        stripped = line.strip()
        if (
            not in_plsql_block
            and not _current_statement_has_sql(current)
            and _starts_plsql_block(stripped)
        ):
            in_plsql_block = True
        if in_plsql_block and stripped == "/":
            statement = "\n".join(current).strip()
            if statement:
                statements.append(statement)
            current = []
            in_plsql_block = False
            continue
        current.append(line.rstrip())
        if not in_plsql_block and line.rstrip().endswith(";"):
            statement = "\n".join(current).strip()
            statements.append(statement.removesuffix(";").rstrip())
            current = []
    if current:
        statements.append("\n".join(current).strip())
    return statements


# #599 で改名した、保存値の中の名前(旧, 新)。JSON を文字列にしてこの順に置き換える
# (長い名前を先にし、短い名前が長い名前の一部を置き換えないようにする)。
# JSON_SERIALIZE は空白を入れないので、`"key":"value"` の形で key と値の組を書ける。
STORED_NAME_RENAMES_599: tuple[tuple[str, str], ...] = (
    # 分割方式の値
    ("docrag_small_to_big", "small_to_big"),
    # Settings の属性名(取込ジョブの上書き・chunk set の recipe の記録)
    ("rag_docrag_table_child_target_chars", "rag_chunk_table_child_target_chars"),
    ("rag_docrag_child_target_chars", "rag_chunk_child_target_chars"),
    ("rag_docrag_parent_target_chars", "rag_chunk_parent_target_chars"),
    ("rag_docrag_parent_max_children", "rag_chunk_parent_max_children"),
    ("rag_docrag_parent_max_pages", "rag_chunk_parent_max_pages"),
    ("rag_docrag_answer_vision_enabled", "rag_answer_vision_enabled"),
    ("rag_docrag_history_rewrite_enabled", "rag_history_rewrite_enabled"),
    ("rag_docrag_screen_linking_enabled", "rag_screen_linking_enabled"),
    ("rag_docrag_neighbor_child_count", "rag_neighbor_child_count"),
    ("rag_docrag_query_strategy", "rag_query_strategy"),
    ("rag_docrag_rerank_enabled", "rag_rerank_enabled"),
    ("rag_docrag_answer_flow", "rag_answer_flow"),
    ("rag_docrag_profile", "rag_answer_profile"),
    # 文書・レシピの処理設定、KB の構築設定、検索・回答プロファイルの検索・回答設定の key
    ("docrag_table_child_target_chars", "chunk_table_child_target_chars"),
    ("docrag_child_target_chars", "chunk_child_target_chars"),
    ("docrag_parent_target_chars", "chunk_parent_target_chars"),
    ("docrag_parent_max_children", "chunk_parent_max_children"),
    ("docrag_parent_max_pages", "chunk_parent_max_pages"),
    ("docrag_screen_linking_enabled", "screen_linking_enabled"),
    ("docrag_neighbor_child_count", "neighbor_child_count"),
    ("docrag_query_strategy", "query_strategy"),
    ("docrag_rerank_enabled", "rerank_enabled"),
    ("docrag_answer_flow", "answer_flow"),
    # 親子階層の chunk の metadata
    ("docrag_first_page_context_json", "first_page_context_json"),
    ("docrag_source_record_refs_json", "source_record_refs_json"),
    ("docrag_source_seq_ranges_json", "source_seq_ranges_json"),
    ("docrag_metadata_json", "engine_metadata_json"),
    ("docrag_search_text", "engine_search_text"),
    ("docrag_parent_text", "parent_text"),
    ("docrag_chunk_seq", "engine_chunk_seq"),
    ("docrag_chunk_id", "engine_chunk_id"),
    ("docrag_model_used", "evidence_model_used"),
    ("docrag_role", "evidence_role"),
    ("docrag_parent", "small_to_big_parent"),
    ("docling_docrag", "docling_layout"),
    ("docrag_instruction_callout", "instruction_callout"),
    # Docling の解析結果(parser_artifacts)と、縮退の理由
    ("docrag_layout_records", "layout_records"),
    ("docrag_layout_missing", "layout_missing"),
    ("docrag_layout", "layout_records"),
    # 派生情報レイヤーの指紋の入力
    ("docrag_chunk_contract", "chunk_metadata_contract"),
    # 回答の経路・段の名前・診断(品質評価の結果・回答の記録)
    ('"docrag_retrieval_only"', '"retrieval_only"'),
    ('"docrag_grounded"', '"grounded"'),
    ('"docrag_history_rewrite"', '"history_rewrite"'),
    ('"docrag_answer"', '"answer"'),
    ('"retrieval_strategy":"docrag"', '"retrieval_strategy":"hybrid"'),
    ('"answer_engine":"docrag"', '"answer_engine":"grounded"'),
    ('"docrag":', '"answer":'),
)

# 保存値に #599 の前の名前を持ちうる JSON の列(表, 列)。
STORED_NAME_COLUMNS_599: tuple[tuple[str, str], ...] = (
    ("RAG_DOCUMENTS", "PROCESSING_CONFIG"),
    ("RAG_DOCUMENTS", "EXTRACTION"),
    ("RAG_DOCUMENT_RECIPES", "PROCESSING_CONFIG"),
    ("RAG_KNOWLEDGE_BASES", "RETRIEVAL_CONFIG"),
    ("RAG_BUSINESS_VIEWS", "VIEW_CONFIG"),
    ("RAG_INGESTION_JOBS", "SETTINGS_OVERRIDES"),
    ("RAG_INGESTION_JOBS", "QUALITY_WARNINGS"),
    ("RAG_CHUNK_SETS", "RECIPE_SUBSET"),
    ("RAG_CHUNK_SETS", "METRICS_JSON"),
    ("RAG_CHUNK_SETS", "FIRST_PAGE_CONTEXT"),
    ("RAG_DOCUMENT_EXTRACTIONS", "RECIPE_SUBSET"),
    ("RAG_DOCUMENT_EXTRACTIONS", "EXTRACTION_JSON"),
    ("RAG_DOCUMENT_EXTRACTIONS", "METRICS_JSON"),
    ("RAG_ARTIFACT_LAYERS", "INPUT_FINGERPRINT"),
    ("RAG_ARTIFACT_LAYERS", "METRICS_JSON"),
    ("RAG_CHUNKS", "METADATA_JSON"),
    ("RAG_ANSWER_RECORDS", "CITATIONS_JSON"),
    ("RAG_ANSWER_RECORDS", "DIAGNOSTICS_JSON"),
    ("RAG_ANSWER_RECORDS", "EVALUATION_INPUT_JSON"),
    ("RAG_ANSWER_RECORDS", "EVALUATION_JSON"),
    ("RAG_MESSAGES", "CITATIONS_JSON"),
    ("RAG_FEEDBACK_DETAILS", "CITATIONS_JSON"),
    ("RAG_EVALUATION_RUNS", "REQUEST_JSON"),
    ("RAG_EVALUATION_RUNS", "RESULT_JSON"),
    ("RAG_EVALUATION_JOBS", "RESULT_JSON"),
)


def apply_stored_name_renames_599(text: str) -> str:
    """``STORED_NAME_RENAMES_599`` を migration の SQL と同じ順に当てる(テストで照合する)。"""
    for old, new in STORED_NAME_RENAMES_599:
        text = text.replace(old, new)
    return text


def _current_statement_has_sql(lines: Sequence[str]) -> bool:
    return any(line.strip() and not line.strip().startswith("--") for line in lines)


def _starts_plsql_block(stripped_line: str) -> bool:
    upper = stripped_line.upper()
    return upper == "DECLARE" or upper == "BEGIN" or upper.startswith(("DECLARE ", "BEGIN "))


@with_system_access
def main(argv: Sequence[str] | None = None) -> int:
    """CLI entrypoint。"""
    parser = _build_parser()
    args = parser.parse_args(argv)
    if args.migration:
        sections = oracle_schema_migration_sections()
        sql = oracle_schema_migration_sql(sections)
        manifest = oracle_schema_migration_manifest(sections)
    else:
        sections = oracle_schema_sections()
        sql = oracle_schema_sql(sections)
        manifest = oracle_schema_manifest(sections)

    if args.manifest_only:
        _write_json(manifest, args.manifest_output)
        return 0

    _write_text(sql, args.output)
    if args.manifest_output is not None:
        _write_json(manifest, args.manifest_output)
    return 0


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="rag-oracle-schema",
        description="Oracle AI Database 用 RAG schema SQL と監査 manifest を生成します。",
    )
    parser.add_argument(
        "--output",
        type=Path,
        help="SQL artifact の保存先。未指定なら stdout に出力します。",
    )
    parser.add_argument(
        "--manifest-output",
        type=Path,
        help="manifest JSON の保存先。--manifest-only では未指定なら stdout に出力します。",
    )
    parser.add_argument(
        "--manifest-only",
        action="store_true",
        help="SQL ではなく manifest JSON だけを出力します。",
    )
    parser.add_argument(
        "--migration",
        action="store_true",
        help="新規 schema DDL ではなく既存 schema 用 migration SQL を出力します。",
    )
    return parser


def _write_text(content: str, output_path: Path | None) -> None:
    if output_path is None:
        print(content, end="")
        return
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(content, encoding="utf-8")


def _write_json(payload: dict[str, Any], output_path: Path | None) -> None:
    serialized = json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    _write_text(serialized, output_path)


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def answer_prompt_placeholders_migration_sql() -> str:
    """編集済みの指示を保ち、回答用の placeholder だけを改名する。"""
    return """
UPDATE RAG_ANSWER_PROMPTS
SET CONTENT = REPLACE(REPLACE(CONTENT,
    '{{images}}', '{{answer_context}}'),
    '{{image_metadata}}', '{{evidence_metadata}}')
WHERE PROMPT_KEY = 'vlm_answer'
""".strip()


def answer_prompt_reading_rules_migration_sql() -> str:
    """保存済みの回答テンプレートの本文を保ち、読み方の placeholder を根拠の前に足す。"""
    return """
UPDATE RAG_ANSWER_PROMPTS
SET CONTENT = REPLACE(CONTENT,
    '{{answer_context}}', '{{reading_rules}}' || CHR(10) || CHR(10) || '{{answer_context}}')
WHERE PROMPT_KEY = 'vlm_answer' AND INSTR(CONTENT, '{{reading_rules}}') = 0
""".strip()


def cited_evidence_migration_sql() -> str:
    """保存済み評価入力の引用キーを変更し、画像だけの ID は変更しない。"""
    return """
DECLARE
    v_conflicts NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_conflicts FROM rag_answer_records
    WHERE (JSON_EXISTS(evaluation_input_json, '$.used_images')
           AND JSON_EXISTS(evaluation_input_json, '$.cited_evidence'))
       OR (JSON_EXISTS(evaluation_input_json, '$.used_image_ids')
           AND JSON_EXISTS(evaluation_input_json, '$.cited_evidence_ids'))
       OR JSON_EXISTS(evaluation_input_json, '$.used_images[*].evidence_id');
    IF v_conflicts > 0 THEN
        RAISE_APPLICATION_ERROR(-20001,
            '引用証拠の新旧キーが重複しています。重複を解消してください。');
    END IF;
    UPDATE rag_answer_records
    SET evaluation_input_json = JSON_TRANSFORM(
        evaluation_input_json,
        RENAME '$.used_images' = 'cited_evidence',
        RENAME '$.used_image_ids' = 'cited_evidence_ids',
        RENAME '$.cited_evidence[*].image_id' = 'evidence_id'
    )
    WHERE JSON_EXISTS(evaluation_input_json, '$.used_images')
       OR JSON_EXISTS(evaluation_input_json, '$.used_image_ids');
END;
/
""".strip()


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
