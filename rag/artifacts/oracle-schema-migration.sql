-- migration: 20260615_001_ingestion_jobs_attempt_counters
DECLARE
    v_column_count NUMBER;
    v_nullable VARCHAR2(1);
BEGIN
    SELECT COUNT(*)
    INTO v_column_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_INGESTION_JOBS'
      AND column_name = 'ATTEMPT_COUNT';

    IF v_column_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_ingestion_jobs ADD '
            || '(attempt_count NUMBER(5) DEFAULT 0 NOT NULL)';
    ELSE
        SELECT nullable
        INTO v_nullable
        FROM user_tab_columns
        WHERE table_name = 'RAG_INGESTION_JOBS'
          AND column_name = 'ATTEMPT_COUNT';

        EXECUTE IMMEDIATE
            'UPDATE rag_ingestion_jobs SET attempt_count = 0 '
            || 'WHERE attempt_count IS NULL';
        IF v_nullable = 'Y' THEN
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_ingestion_jobs MODIFY '
                || '(attempt_count DEFAULT 0 NOT NULL)';
        ELSE
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_ingestion_jobs MODIFY '
                || '(attempt_count DEFAULT 0)';
        END IF;
    END IF;
END;
/

DECLARE
    v_column_count NUMBER;
    v_nullable VARCHAR2(1);
BEGIN
    SELECT COUNT(*)
    INTO v_column_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_INGESTION_JOBS'
      AND column_name = 'MAX_ATTEMPTS';

    IF v_column_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_ingestion_jobs ADD '
            || '(max_attempts NUMBER(5) DEFAULT 3 NOT NULL)';
    ELSE
        SELECT nullable
        INTO v_nullable
        FROM user_tab_columns
        WHERE table_name = 'RAG_INGESTION_JOBS'
          AND column_name = 'MAX_ATTEMPTS';

        EXECUTE IMMEDIATE
            'UPDATE rag_ingestion_jobs SET max_attempts = 3 '
            || 'WHERE max_attempts IS NULL';
        IF v_nullable = 'Y' THEN
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_ingestion_jobs MODIFY '
                || '(max_attempts DEFAULT 3 NOT NULL)';
        ELSE
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_ingestion_jobs MODIFY '
                || '(max_attempts DEFAULT 3)';
        END IF;
    END IF;
END;
/

DECLARE
    v_constraint_count NUMBER;
BEGIN
    SELECT COUNT(*)
    INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_INGESTION_JOBS'
      AND constraint_name = 'RAG_INGESTION_JOBS_ATTEMPTS_CK';

    IF v_constraint_count > 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_ingestion_jobs DROP CONSTRAINT '
            || 'rag_ingestion_jobs_attempts_ck';
    END IF;

    EXECUTE IMMEDIATE
        'ALTER TABLE rag_ingestion_jobs ADD CONSTRAINT '
        || 'rag_ingestion_jobs_attempts_ck CHECK '
        || '(attempt_count >= 0 AND max_attempts >= 1)';
END;
/

-- migration: 20260616_001_search_audit_search_mode
DECLARE
    v_mode_count NUMBER;
    v_search_mode_count NUMBER;
    v_constraint_count NUMBER;
BEGIN
    SELECT COUNT(*)
    INTO v_mode_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_SEARCH_AUDIT'
      AND column_name = 'MODE';

    SELECT COUNT(*)
    INTO v_search_mode_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_SEARCH_AUDIT'
      AND column_name = 'SEARCH_MODE';

    IF v_mode_count > 0 AND v_search_mode_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_search_audit RENAME COLUMN mode TO search_mode';
    ELSIF v_mode_count = 0 AND v_search_mode_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_search_audit ADD '
            || '(search_mode VARCHAR2(16) DEFAULT ''hybrid'' NOT NULL)';
    END IF;

    SELECT COUNT(*)
    INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_SEARCH_AUDIT'
      AND constraint_name IN ('RAG_SEARCH_AUDIT_MODE_CK', 'RAG_SEARCH_AUDIT_SEARCH_MODE_CK');

    IF v_constraint_count > 0 THEN
        BEGIN
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_search_audit DROP CONSTRAINT rag_search_audit_mode_ck';
        EXCEPTION
            WHEN OTHERS THEN NULL;
        END;
        BEGIN
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_search_audit DROP CONSTRAINT rag_search_audit_search_mode_ck';
        EXCEPTION
            WHEN OTHERS THEN NULL;
        END;
    END IF;

    EXECUTE IMMEDIATE
        'ALTER TABLE rag_search_audit ADD CONSTRAINT '
        || 'rag_search_audit_search_mode_ck CHECK '
        || '(search_mode IN (''hybrid'', ''vector'', ''keyword''))';
END;
/

-- migration: 20260616_002_evaluation_runs_result_sha256
DECLARE
    v_column_count NUMBER;
    v_index_count NUMBER;
BEGIN
    SELECT COUNT(*)
    INTO v_column_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_EVALUATION_RUNS'
      AND column_name = 'RESULT_SHA256';

    IF v_column_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_evaluation_runs ADD '
            || '(result_sha256 CHAR(64) DEFAULT '''
            || RPAD('0', 64, '0')
            || ''' NOT NULL)';
    END IF;

    SELECT COUNT(*)
    INTO v_index_count
    FROM user_indexes
    WHERE index_name = 'RAG_EVALUATION_RUNS_RESULT_HASH_IDX';

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_evaluation_runs_result_hash_idx '
            || 'ON rag_evaluation_runs (result_sha256)';
    END IF;
END;
/

-- migration: 20260616_003_ingestion_jobs_cancelled_status
DECLARE
    v_constraint_count NUMBER;
BEGIN
    SELECT COUNT(*)
    INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_INGESTION_JOBS'
      AND constraint_name = 'RAG_INGESTION_JOBS_STATUS_CK';

    IF v_constraint_count > 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_ingestion_jobs DROP CONSTRAINT '
            || 'rag_ingestion_jobs_status_ck';
    END IF;

    EXECUTE IMMEDIATE
        'ALTER TABLE rag_ingestion_jobs ADD CONSTRAINT '
        || 'rag_ingestion_jobs_status_ck CHECK '
        || '(status IN (''QUEUED'', ''RUNNING'', ''SUCCEEDED'', ''FAILED'', '
        || '''SKIPPED'', ''CANCELLED''))';
END;
/

-- migration: 20260616_004_ingestion_segments
DECLARE
    v_table_count NUMBER;
    v_index_count NUMBER;
BEGIN
    SELECT COUNT(*)
    INTO v_table_count
    FROM user_tables
    WHERE table_name = 'RAG_INGESTION_SEGMENTS';

    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_ingestion_segments ('
            || 'segment_id VARCHAR2(128) PRIMARY KEY,'
            || 'document_id VARCHAR2(64) NOT NULL,'
            || 'tenant_id_hash CHAR(64),'
            || 'status VARCHAR2(32) DEFAULT ''QUEUED'' NOT NULL,'
            || 'parser_backend VARCHAR2(80) DEFAULT ''enterprise_ai'' NOT NULL,'
            || 'parser_profile VARCHAR2(80) DEFAULT ''enterprise_ai_generic'' NOT NULL,'
            || 'page_start NUMBER(10),'
            || 'page_end NUMBER(10),'
            || 'attempt_count NUMBER(5) DEFAULT 0 NOT NULL,'
            || 'artifact_path VARCHAR2(1024),'
            || 'error_code VARCHAR2(128),'
            || 'error_message VARCHAR2(2000),'
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'CONSTRAINT rag_ingestion_segments_status_ck CHECK '
            || '(status IN (''QUEUED'', ''RUNNING'', ''SUCCEEDED'', ''FAILED'', ''CANCELLED'')),'
            || 'CONSTRAINT rag_ingestion_segments_attempts_ck CHECK (attempt_count >= 0),'
            || 'CONSTRAINT rag_ingestion_segments_page_range_ck CHECK '
            || '(page_start IS NULL OR page_end IS NULL OR page_start <= page_end),'
            || 'CONSTRAINT rag_ingestion_segments_document_fk FOREIGN KEY (document_id) '
            || 'REFERENCES rag_documents (document_id) ON DELETE CASCADE'
            || ')';
    END IF;

    SELECT COUNT(*)
    INTO v_index_count
    FROM user_indexes
    WHERE index_name IN (
        'RAG_INGESTION_SEGMENTS_DOC_STATUS_IDX',
        'RAG_INGESTION_SEGMENTS_DOCUMENT_STATUS_IDX'
    );

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_ingestion_segments_document_status_idx '
            || 'ON rag_ingestion_segments (document_id, status, page_start, page_end)';
    END IF;

    SELECT COUNT(*)
    INTO v_index_count
    FROM user_indexes
    WHERE index_name = 'RAG_INGESTION_SEGMENTS_TENANT_STATUS_IDX';

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_ingestion_segments_tenant_status_idx '
            || 'ON rag_ingestion_segments (tenant_id_hash, status, updated_at DESC)';
    END IF;
END;
/

-- migration: 20260616_005_search_audit_memory_engineering
DECLARE
    PROCEDURE add_column_if_missing(p_column_name VARCHAR2, p_column_ddl VARCHAR2) IS
        v_column_count NUMBER;
    BEGIN
        SELECT COUNT(*)
        INTO v_column_count
        FROM user_tab_columns
        WHERE table_name = 'RAG_SEARCH_AUDIT'
          AND column_name = p_column_name;

        IF v_column_count = 0 THEN
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_search_audit ADD (' || p_column_ddl || ')';
        END IF;
    END;
BEGIN
    add_column_if_missing('MEMORY_PLAN_ID', 'memory_plan_id VARCHAR2(32)');
    add_column_if_missing(
        'EVIDENCE_COUNT',
        'evidence_count NUMBER(10) DEFAULT 0 NOT NULL'
    );
    add_column_if_missing(
        'SUPPORT_COUNT',
        'support_count NUMBER(10) DEFAULT 0 NOT NULL'
    );
    add_column_if_missing(
        'STRUCTURE_COUNT',
        'structure_count NUMBER(10) DEFAULT 0 NOT NULL'
    );
    add_column_if_missing(
        'HISTORY_COUNT',
        'history_count NUMBER(10) DEFAULT 0 NOT NULL'
    );
    add_column_if_missing(
        'RESOLVER_REJECTED_COUNT',
        'resolver_rejected_count NUMBER(10) DEFAULT 0 NOT NULL'
    );
    add_column_if_missing(
        'INSUFFICIENT_CONTEXT_COUNT',
        'insufficient_context_count NUMBER(10) DEFAULT 0 NOT NULL'
    );
    add_column_if_missing(
        'AGENT_MEMORY_RETRIEVED_COUNT',
        'agent_memory_retrieved_count NUMBER(10) DEFAULT 0 NOT NULL'
    );
    add_column_if_missing(
        'AGENT_MEMORY_WRITEBACK_COUNT',
        'agent_memory_writeback_count NUMBER(10) DEFAULT 0 NOT NULL'
    );
    add_column_if_missing(
        'AGENT_MEMORY_WRITEBACK_STATUS',
        'agent_memory_writeback_status VARCHAR2(32) DEFAULT ''skipped'' NOT NULL'
    );
END;
/

-- migration: 20260616_006_agent_memories
DECLARE
    v_table_count NUMBER;
    v_index_count NUMBER;

    PROCEDURE add_column_if_missing(p_column_name VARCHAR2, p_column_ddl VARCHAR2) IS
        v_column_count NUMBER;
    BEGIN
        SELECT COUNT(*)
        INTO v_column_count
        FROM user_tab_columns
        WHERE table_name = 'RAG_AGENT_MEMORIES'
          AND column_name = p_column_name;

        IF v_column_count = 0 THEN
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_agent_memories ADD (' || p_column_ddl || ')';
        END IF;
    END;

    PROCEDURE create_index_if_missing(p_index_name VARCHAR2, p_sql VARCHAR2) IS
    BEGIN
        SELECT COUNT(*)
        INTO v_index_count
        FROM user_indexes
        WHERE index_name = p_index_name;

        IF v_index_count = 0 THEN
            EXECUTE IMMEDIATE p_sql;
        END IF;
    END;
BEGIN
    SELECT COUNT(*)
    INTO v_table_count
    FROM user_tables
    WHERE table_name = 'RAG_AGENT_MEMORIES';

    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_agent_memories ('
            || 'memory_id VARCHAR2(64) PRIMARY KEY,'
            || 'tenant_id_hash CHAR(64),'
            || 'user_id_hash CHAR(64),'
            || 'role_id_hash CHAR(64),'
            || 'agent_id_hash CHAR(64),'
            || 'thread_id_hash CHAR(64),'
            || 'trace_id VARCHAR2(64) NOT NULL,'
            || 'memory_text CLOB NOT NULL,'
            || 'metadata_json JSON,'
            || 'embedding VECTOR(1536, FLOAT32) NOT NULL,'
            || 'usefulness_score NUMBER(8,6) DEFAULT 0.5 NOT NULL,'
            || 'eval_count NUMBER(10) DEFAULT 0 NOT NULL,'
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'CONSTRAINT rag_agent_memories_usefulness_ck CHECK '
            || '(usefulness_score >= 0 AND usefulness_score <= 1),'
            || 'CONSTRAINT rag_agent_memories_eval_count_ck CHECK (eval_count >= 0)'
            || ')';
    END IF;

    add_column_if_missing('ROLE_ID_HASH', 'role_id_hash CHAR(64)');

    create_index_if_missing(
        'RAG_AGENT_MEMORIES_EMBEDDING_HNSW_IDX',
        'CREATE VECTOR INDEX rag_agent_memories_embedding_hnsw_idx '
        || 'ON rag_agent_memories (embedding) '
        || 'ORGANIZATION INMEMORY NEIGHBOR GRAPH DISTANCE COSINE '
        || 'WITH TARGET ACCURACY 95 '
        || 'PARAMETERS (TYPE HNSW, NEIGHBORS 32, EFCONSTRUCTION 500)'
    );
    create_index_if_missing(
        'RAG_AGENT_MEMORIES_TEXT_IDX',
        'CREATE INDEX rag_agent_memories_text_idx '
        || 'ON rag_agent_memories (memory_text) INDEXTYPE IS CTXSYS.CONTEXT'
    );
    create_index_if_missing(
        'RAG_AGENT_MEMORIES_SCOPE_IDX',
        'CREATE INDEX rag_agent_memories_scope_idx '
        || 'ON rag_agent_memories (tenant_id_hash, user_id_hash, '
        || 'role_id_hash, agent_id_hash, thread_id_hash, updated_at DESC)'
    );
    create_index_if_missing(
        'RAG_AGENT_MEMORIES_TRACE_IDX',
        'CREATE INDEX rag_agent_memories_trace_idx ON rag_agent_memories (trace_id)'
    );
END;
/

-- migration: 20260617_001_ingestion_audit_file_processing_metrics
DECLARE
    v_index_count NUMBER;

    PROCEDURE add_column_if_missing(p_column_name VARCHAR2, p_column_ddl VARCHAR2) IS
        v_column_count NUMBER;
    BEGIN
        SELECT COUNT(*)
        INTO v_column_count
        FROM user_tab_columns
        WHERE table_name = 'RAG_INGESTION_AUDIT'
          AND column_name = p_column_name;

        IF v_column_count = 0 THEN
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_ingestion_audit ADD (' || p_column_ddl || ')';
        END IF;
    END;
BEGIN
    add_column_if_missing('PARSER_BACKEND', 'parser_backend VARCHAR2(80)');
    add_column_if_missing('PARSER_PROFILE', 'parser_profile VARCHAR2(80)');
    add_column_if_missing(
        'SEGMENT_COUNT',
        'segment_count NUMBER(10) DEFAULT 0 NOT NULL'
    );
    add_column_if_missing(
        'FALLBACK_COUNT',
        'fallback_count NUMBER(10) DEFAULT 0 NOT NULL'
    );
    add_column_if_missing(
        'FAILED_SEGMENT_COUNT',
        'failed_segment_count NUMBER(10) DEFAULT 0 NOT NULL'
    );

    SELECT COUNT(*)
    INTO v_index_count
    FROM user_indexes
    WHERE index_name = 'RAG_INGESTION_AUDIT_PARSER_CREATED_IDX';

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_ingestion_audit_parser_created_idx '
            || 'ON rag_ingestion_audit (parser_backend, parser_profile, created_at DESC)';
    END IF;
END;
/

-- migration: 20260617_002_search_audit_adaptive_context
DECLARE
    v_column_count NUMBER;
BEGIN
    SELECT COUNT(*)
    INTO v_column_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_SEARCH_AUDIT'
      AND column_name = 'CONTEXT_ADAPTIVE_EXPANDED_COUNT';

    IF v_column_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_search_audit ADD '
            || '(context_adaptive_expanded_count NUMBER(10) DEFAULT 0 NOT NULL)';
    END IF;
END;
/

-- migration: 20260617_003_search_audit_dependency_context
DECLARE
    v_column_count NUMBER;
BEGIN
    SELECT COUNT(*)
    INTO v_column_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_SEARCH_AUDIT'
      AND column_name = 'CONTEXT_DEPENDENCY_PROMOTED_COUNT';

    IF v_column_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_search_audit ADD '
            || '(context_dependency_promoted_count NUMBER(10) DEFAULT 0 NOT NULL)';
    END IF;
END;
/

-- migration: 20260618_001_documents_review_status
DECLARE
    v_constraint_count NUMBER;
BEGIN
    SELECT COUNT(*)
    INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_DOCUMENTS'
      AND constraint_name = 'RAG_DOCUMENTS_STATUS_CK';

    IF v_constraint_count > 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_documents DROP CONSTRAINT '
            || 'rag_documents_status_ck';
    END IF;

    EXECUTE IMMEDIATE
        'ALTER TABLE rag_documents ADD CONSTRAINT '
        || 'rag_documents_status_ck CHECK '
        || '(status IN (''UPLOADED'', ''PREPROCESSING'', ''PREPROCESSED'', '
        || '''INGESTING'', ''REVIEW'', ''CHUNKING'', ''CHUNKED'', ''INDEXING'', '
        || '''INDEXED'', ''ERROR''))';
END;
/

-- migration: 20260618_002_ingestion_jobs_phase
DECLARE
    v_column_count NUMBER;
    v_constraint_count NUMBER;
BEGIN
    SELECT COUNT(*)
    INTO v_column_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_INGESTION_JOBS'
      AND column_name = 'PHASE';

    IF v_column_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_ingestion_jobs ADD '
            || '(phase VARCHAR2(16) DEFAULT ''PREPROCESS'' NOT NULL)';
    END IF;

    SELECT COUNT(*)
    INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_INGESTION_JOBS'
      AND constraint_name = 'RAG_INGESTION_JOBS_PHASE_CK';

    IF v_constraint_count > 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_ingestion_jobs DROP CONSTRAINT '
            || 'rag_ingestion_jobs_phase_ck';
    END IF;

    EXECUTE IMMEDIATE
        'ALTER TABLE rag_ingestion_jobs ADD CONSTRAINT '
        || 'rag_ingestion_jobs_phase_ck CHECK '
        || '(phase IN (''PREPROCESS'', ''EXTRACT'', ''CHUNK'', ''INDEX''))';
END;
/

-- migration: 20260619_001_business_views
DECLARE
    v_table_count NUMBER;
    v_index_count NUMBER;
BEGIN
    SELECT COUNT(*)
    INTO v_table_count
    FROM user_tables
    WHERE table_name = 'RAG_BUSINESS_VIEWS';

    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_business_views ('
            || 'business_view_id VARCHAR2(64) PRIMARY KEY,'
            || 'tenant_id_hash CHAR(64),'
            || 'name VARCHAR2(256) NOT NULL,'
            || 'description VARCHAR2(2000),'
            || 'status VARCHAR2(32) DEFAULT ''ACTIVE'' NOT NULL,'
            || 'view_config JSON,'
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'archived_at TIMESTAMP WITH TIME ZONE,'
            || 'CONSTRAINT rag_business_views_status_ck CHECK '
            || '(status IN (''ACTIVE'', ''ARCHIVED''))'
            || ')';
    END IF;

    SELECT COUNT(*)
    INTO v_index_count
    FROM user_indexes
    WHERE index_name = 'RAG_BUSINESS_VIEWS_TENANT_NAME_UIDX';

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE UNIQUE INDEX rag_business_views_tenant_name_uidx '
            || 'ON rag_business_views (NVL(tenant_id_hash, ''__GLOBAL__''), LOWER(name))';
    END IF;

    SELECT COUNT(*)
    INTO v_index_count
    FROM user_indexes
    WHERE index_name = 'RAG_BUSINESS_VIEWS_TENANT_STATUS_IDX';

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_business_views_tenant_status_idx '
            || 'ON rag_business_views (tenant_id_hash, status, updated_at DESC)';
    END IF;
END;
/

-- migration: 20260621_001_chunk_sets
DECLARE
    v_table_count NUMBER;
    v_index_count NUMBER;
    v_col_count   NUMBER;
    v_constraint_count NUMBER;
    PROCEDURE add_column_if_missing(
        p_table_name IN VARCHAR2,
        p_column_name IN VARCHAR2,
        p_definition IN VARCHAR2
    ) IS
    BEGIN
        SELECT COUNT(*) INTO v_col_count
        FROM user_tab_columns
        WHERE table_name = p_table_name AND column_name = p_column_name;

        IF v_col_count = 0 THEN
            EXECUTE IMMEDIATE 'ALTER TABLE ' || p_table_name || ' ADD (' || p_definition || ')';
        END IF;
    END;
BEGIN
    SELECT COUNT(*) INTO v_table_count
    FROM user_tables WHERE table_name = 'RAG_CHUNK_SETS';

    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_chunk_sets ('
            || 'chunk_set_id VARCHAR2(64) PRIMARY KEY,'
            || 'document_id VARCHAR2(64) NOT NULL,'
            || 'extraction_recipe_id VARCHAR2(64),'
            || 'tenant_id_hash CHAR(64),'
            || 'recipe_subset JSON,'
            || 'status VARCHAR2(32) DEFAULT ''INGESTING'' NOT NULL,'
            || 'chunk_count NUMBER(10) DEFAULT 0 NOT NULL,'
            || 'vector_count NUMBER(10) DEFAULT 0 NOT NULL,'
            || 'metrics_json JSON,'
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'CONSTRAINT rag_chunk_sets_document_fk FOREIGN KEY (document_id) '
            || 'REFERENCES rag_documents (document_id) ON DELETE CASCADE,'
            || 'CONSTRAINT rag_chunk_sets_status_ck CHECK '
            || '(status IN (''INGESTING'', ''CHUNKED'', ''INDEXED'', ''ERROR''))'
            || ')';
    END IF;

    SELECT COUNT(*) INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_CHUNK_SETS'
      AND constraint_name = 'RAG_CHUNK_SETS_STATUS_CK';

    IF v_constraint_count > 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_chunk_sets DROP CONSTRAINT rag_chunk_sets_status_ck';
    END IF;

    EXECUTE IMMEDIATE
        'ALTER TABLE rag_chunk_sets ADD CONSTRAINT rag_chunk_sets_status_ck CHECK '
        || '(status IN (''INGESTING'', ''CHUNKED'', ''INDEXED'', ''ERROR''))';

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes WHERE index_name = 'RAG_CHUNK_SETS_DOCUMENT_IDX';

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_chunk_sets_document_idx ON rag_chunk_sets (document_id, status)';
    END IF;

    SELECT COUNT(*) INTO v_col_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_CHUNK_SETS' AND column_name = 'EXTRACTION_RECIPE_ID';

    IF v_col_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_chunk_sets ADD (extraction_recipe_id VARCHAR2(64))';
    END IF;

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes WHERE index_name = 'RAG_CHUNK_SETS_EXTRACTION_IDX';

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_chunk_sets_extraction_idx '
            || 'ON rag_chunk_sets (document_id, extraction_recipe_id)';
    END IF;

    SELECT COUNT(*) INTO v_table_count
    FROM user_tables WHERE table_name = 'RAG_DOCUMENT_EXTRACTIONS';

    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_document_extractions ('
            || 'document_id VARCHAR2(64) NOT NULL,'
            || 'extraction_recipe_id VARCHAR2(64) NOT NULL,'
            || 'source_sha256 CHAR(64),'
            || 'tenant_id_hash CHAR(64),'
            || 'recipe_subset JSON,'
            || 'extraction_json JSON,'
            || 'status VARCHAR2(32) DEFAULT ''planned_only'' NOT NULL,'
            || 'reason VARCHAR2(2000),'
            || 'metrics_json JSON,'
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'CONSTRAINT rag_document_extractions_pk '
            || 'PRIMARY KEY (document_id, extraction_recipe_id),'
            || 'CONSTRAINT rag_doc_ext_document_fk FOREIGN KEY (document_id) '
            || 'REFERENCES rag_documents (document_id) ON DELETE CASCADE,'
            || 'CONSTRAINT rag_doc_ext_status_ck CHECK '
            || '(status IN (''not_requested'', ''planned_only'', ''materialized'', '
            || '''needs_reingest'', ''error''))'
            || ')';
    END IF;

    add_column_if_missing('RAG_DOCUMENT_EXTRACTIONS', 'DOCUMENT_ID', 'document_id VARCHAR2(64)');
    add_column_if_missing(
        'RAG_DOCUMENT_EXTRACTIONS',
        'EXTRACTION_RECIPE_ID',
        'extraction_recipe_id VARCHAR2(64)'
    );
    add_column_if_missing('RAG_DOCUMENT_EXTRACTIONS', 'SOURCE_SHA256', 'source_sha256 CHAR(64)');
    add_column_if_missing('RAG_DOCUMENT_EXTRACTIONS', 'TENANT_ID_HASH', 'tenant_id_hash CHAR(64)');
    add_column_if_missing('RAG_DOCUMENT_EXTRACTIONS', 'RECIPE_SUBSET', 'recipe_subset JSON');
    add_column_if_missing('RAG_DOCUMENT_EXTRACTIONS', 'EXTRACTION_JSON', 'extraction_json JSON');
    add_column_if_missing(
        'RAG_DOCUMENT_EXTRACTIONS',
        'STATUS',
        'status VARCHAR2(32) DEFAULT ''planned_only'''
    );
    add_column_if_missing('RAG_DOCUMENT_EXTRACTIONS', 'REASON', 'reason VARCHAR2(2000)');
    add_column_if_missing('RAG_DOCUMENT_EXTRACTIONS', 'METRICS_JSON', 'metrics_json JSON');
    add_column_if_missing(
        'RAG_DOCUMENT_EXTRACTIONS',
        'CREATED_AT',
        'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP'
    );
    add_column_if_missing(
        'RAG_DOCUMENT_EXTRACTIONS',
        'UPDATED_AT',
        'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP'
    );

    SELECT COUNT(*) INTO v_col_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_DOCUMENT_EXTRACTIONS' AND column_name = 'EXTRACTION_ID';

    IF v_col_count > 0 THEN
        BEGIN
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_document_extractions '
                || 'MODIFY (extraction_id DEFAULT RAWTOHEX(SYS_GUID()))';
        EXCEPTION
            WHEN OTHERS THEN
                NULL;
        END;
    END IF;

    SELECT COUNT(*) INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_DOCUMENT_EXTRACTIONS'
      AND constraint_name = 'RAG_DOCUMENT_EXTRACTIONS_STATUS_CK';

    IF v_constraint_count > 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_document_extractions '
            || 'DROP CONSTRAINT rag_document_extractions_status_ck';
    END IF;

    SELECT COUNT(*) INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_DOCUMENT_EXTRACTIONS'
      AND constraint_name = 'RAG_DOC_EXT_STATUS_CK';

    IF v_constraint_count = 0 THEN
        BEGIN
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_document_extractions ADD CONSTRAINT rag_doc_ext_status_ck '
                || 'CHECK (status IN (''not_requested'', ''planned_only'', ''materialized'', '
                || '''needs_reingest'', ''error''))';
        EXCEPTION
            WHEN OTHERS THEN
                NULL;
        END;
    END IF;

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes
    WHERE index_name IN (
        'RAG_DOC_EXT_STATUS_IDX',
        'RAG_DOCUMENT_EXTRACTIONS_DOCUMENT_IDX'
    );

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_doc_ext_status_idx ON rag_document_extractions (document_id, status)';
    END IF;

    SELECT COUNT(*) INTO v_table_count
    FROM user_tables WHERE table_name = 'RAG_ARTIFACT_LAYERS';

    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_artifact_layers ('
            || 'layer_id VARCHAR2(64) PRIMARY KEY,'
            || 'layer_kind VARCHAR2(32) NOT NULL,'
            || 'parent_chunk_set_id VARCHAR2(64) NOT NULL,'
            || 'document_id VARCHAR2(64) NOT NULL,'
            || 'tenant_id_hash CHAR(64),'
            || 'requested NUMBER(1) DEFAULT 1 NOT NULL,'
            || 'status VARCHAR2(32) DEFAULT ''planned_only'' NOT NULL,'
            || 'reason VARCHAR2(2000),'
            || 'metrics_json JSON,'
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'CONSTRAINT rag_artifact_layers_chunk_set_fk FOREIGN KEY (parent_chunk_set_id) '
            || 'REFERENCES rag_chunk_sets (chunk_set_id) ON DELETE CASCADE,'
            || 'CONSTRAINT rag_artifact_layers_document_fk FOREIGN KEY (document_id) '
            || 'REFERENCES rag_documents (document_id) ON DELETE CASCADE,'
            || 'CONSTRAINT rag_artifact_layers_requested_ck CHECK (requested IN (0, 1)),'
            || 'CONSTRAINT rag_artifact_layers_kind_ck CHECK '
            || '(layer_kind IN (''metadata'', ''graph'', ''navigation'')),'
            || 'CONSTRAINT rag_artifact_layers_status_ck CHECK '
            || '(status IN (''not_requested'', ''planned_only'', ''materialized'', '
            || '''needs_reingest'', ''error''))'
            || ')';
    END IF;

    add_column_if_missing('RAG_ARTIFACT_LAYERS', 'LAYER_ID', 'layer_id VARCHAR2(64)');
    add_column_if_missing('RAG_ARTIFACT_LAYERS', 'LAYER_KIND', 'layer_kind VARCHAR2(32)');
    add_column_if_missing(
        'RAG_ARTIFACT_LAYERS',
        'PARENT_CHUNK_SET_ID',
        'parent_chunk_set_id VARCHAR2(64)'
    );
    add_column_if_missing('RAG_ARTIFACT_LAYERS', 'DOCUMENT_ID', 'document_id VARCHAR2(64)');
    add_column_if_missing('RAG_ARTIFACT_LAYERS', 'TENANT_ID_HASH', 'tenant_id_hash CHAR(64)');
    add_column_if_missing('RAG_ARTIFACT_LAYERS', 'REQUESTED', 'requested NUMBER(1) DEFAULT 1');
    add_column_if_missing(
        'RAG_ARTIFACT_LAYERS',
        'STATUS',
        'status VARCHAR2(32) DEFAULT ''planned_only'''
    );
    add_column_if_missing('RAG_ARTIFACT_LAYERS', 'REASON', 'reason VARCHAR2(2000)');
    add_column_if_missing('RAG_ARTIFACT_LAYERS', 'METRICS_JSON', 'metrics_json JSON');
    add_column_if_missing(
        'RAG_ARTIFACT_LAYERS',
        'CREATED_AT',
        'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP'
    );
    add_column_if_missing(
        'RAG_ARTIFACT_LAYERS',
        'UPDATED_AT',
        'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP'
    );

    SELECT COUNT(*) INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_ARTIFACT_LAYERS'
      AND constraint_name = 'RAG_ARTIFACT_LAYERS_STATUS_CK';

    IF v_constraint_count > 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_artifact_layers '
            || 'DROP CONSTRAINT rag_artifact_layers_status_ck';
    END IF;

    SELECT COUNT(*) INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_ARTIFACT_LAYERS'
      AND constraint_name = 'RAG_ARTIFACT_LAYERS_KIND_CK';

    IF v_constraint_count > 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_artifact_layers '
            || 'DROP CONSTRAINT rag_artifact_layers_kind_ck';
    END IF;

    SELECT COUNT(*) INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_ARTIFACT_LAYERS'
      AND constraint_name = 'RAG_ARTIFACT_LAYERS_STATUS_CK';

    IF v_constraint_count = 0 THEN
        BEGIN
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_artifact_layers ADD CONSTRAINT rag_artifact_layers_status_ck '
                || 'CHECK (status IN (''not_requested'', ''planned_only'', ''materialized'', '
                || '''needs_reingest'', ''error''))';
        EXCEPTION
            WHEN OTHERS THEN
                NULL;
        END;
    END IF;

    SELECT COUNT(*) INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_ARTIFACT_LAYERS'
      AND constraint_name = 'RAG_ARTIFACT_LAYERS_KIND_CK';

    IF v_constraint_count = 0 THEN
        BEGIN
            EXECUTE IMMEDIATE
                'ALTER TABLE rag_artifact_layers ADD CONSTRAINT rag_artifact_layers_kind_ck '
                || 'CHECK (layer_kind IN (''metadata'', ''graph'', ''navigation''))';
        EXCEPTION
            WHEN OTHERS THEN
                NULL;
        END;
    END IF;

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes WHERE index_name = 'RAG_ARTIFACT_LAYERS_PARENT_IDX';

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_artifact_layers_parent_idx '
            || 'ON rag_artifact_layers (parent_chunk_set_id, layer_kind, status)';
    END IF;

    SELECT COUNT(*) INTO v_table_count
    FROM user_tables WHERE table_name = 'RAG_KB_CHUNK_SET_BINDINGS';

    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_kb_chunk_set_bindings ('
            || 'knowledge_base_id VARCHAR2(64) NOT NULL,'
            || 'document_id VARCHAR2(64) NOT NULL,'
            || 'chunk_set_id VARCHAR2(64) NOT NULL,'
            || 'tenant_id_hash CHAR(64),'
            || 'is_serving NUMBER(1) DEFAULT 1 NOT NULL,'
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'CONSTRAINT rag_kb_chunk_set_bindings_pk '
            || 'PRIMARY KEY (knowledge_base_id, document_id, chunk_set_id),'
            || 'CONSTRAINT rag_kb_cs_bind_cs_fk FOREIGN KEY (chunk_set_id) '
            || 'REFERENCES rag_chunk_sets (chunk_set_id) ON DELETE CASCADE,'
            || 'CONSTRAINT rag_kb_cs_bind_serving_ck CHECK (is_serving IN (0, 1))'
            || ')';
    END IF;

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes WHERE index_name = 'RAG_KB_CS_BIND_CS_IDX';

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_kb_cs_bind_cs_idx ON rag_kb_chunk_set_bindings (chunk_set_id)';
    END IF;

    SELECT COUNT(*) INTO v_col_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_CHUNKS' AND column_name = 'CHUNK_SET_ID';

    IF v_col_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_chunks ADD (chunk_set_id VARCHAR2(64))';
    END IF;

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes WHERE index_name = 'RAG_CHUNKS_CHUNK_SET_IDX';

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_chunks_chunk_set_idx ON rag_chunks (chunk_set_id, chunk_index)';
    END IF;
END;
/

-- migration: 20260621_002_document_extractions
DECLARE
    v_table_count NUMBER;
    v_index_count NUMBER;
    v_col_count   NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_table_count
    FROM user_tables WHERE table_name = 'RAG_DOCUMENT_EXTRACTIONS';

    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_document_extractions ('
            || 'extraction_id VARCHAR2(64) PRIMARY KEY,'
            || 'document_id VARCHAR2(64) NOT NULL,'
            || 'tenant_id_hash CHAR(64),'
            || 'recipe_subset JSON,'
            || 'extraction_json JSON,'
            || 'status VARCHAR2(32) DEFAULT ''EXTRACTING'' NOT NULL,'
            || 'quality_json JSON,'
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'CONSTRAINT rag_document_extractions_document_fk FOREIGN KEY (document_id) '
            || 'REFERENCES rag_documents (document_id) ON DELETE CASCADE,'
            || 'CONSTRAINT rag_document_extractions_status_ck CHECK '
            || '(status IN (''EXTRACTING'', ''EXTRACTED'', ''ERROR''))'
            || ')';
    END IF;

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes WHERE index_name = 'RAG_DOCUMENT_EXTRACTIONS_DOCUMENT_IDX';

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_document_extractions_document_idx '
            || 'ON rag_document_extractions (document_id, status)';
    END IF;

    SELECT COUNT(*) INTO v_col_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_CHUNK_SETS' AND column_name = 'EXTRACTION_ID';

    IF v_col_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_chunk_sets ADD (extraction_id VARCHAR2(64))';
    END IF;

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes WHERE index_name = 'RAG_CHUNK_SETS_EXTRACTION_IDX';

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_chunk_sets_extraction_idx ON rag_chunk_sets (extraction_id)';
    END IF;
END;
/

-- migration: 20260623_001_nullable_chunk_embeddings
DECLARE
    v_nullable VARCHAR2(1);
BEGIN
    SELECT nullable INTO v_nullable
    FROM user_tab_columns
    WHERE table_name = 'RAG_CHUNKS'
      AND column_name = 'EMBEDDING';

    IF v_nullable = 'N' THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_chunks MODIFY (embedding NULL)';
    END IF;
EXCEPTION
    WHEN NO_DATA_FOUND THEN
        NULL;
END;
/

-- migration: 20260625_001_chunks_text_world_lexer
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM ctx_user_preferences
    WHERE pre_name = 'RAG_TEXT_WORLD_LEXER'
      AND pre_class = 'LEXER';

    IF v_count = 0 THEN
        CTX_DDL.CREATE_PREFERENCE('RAG_TEXT_WORLD_LEXER', 'WORLD_LEXER');
    END IF;
END;
/

DECLARE
    v_count NUMBER;
    PROCEDURE add_stopword(p_word VARCHAR2) IS
    BEGIN
        CTX_DDL.ADD_STOPWORD('RAG_TEXT_STOPLIST', p_word);
    EXCEPTION
        WHEN OTHERS THEN
            NULL;
    END;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM ctx_user_stoplists
    WHERE spl_name = 'RAG_TEXT_STOPLIST';

    IF v_count = 0 THEN
        CTX_DDL.CREATE_STOPLIST('RAG_TEXT_STOPLIST', 'BASIC_STOPLIST');
    END IF;

    add_stopword('の');
    add_stopword('は');
    add_stopword('が');
    add_stopword('を');
    add_stopword('に');
    add_stopword('へ');
    add_stopword('で');
    add_stopword('と');
    add_stopword('も');
    add_stopword('か');
    add_stopword('です');
    add_stopword('ます');
    add_stopword('なん');
    add_stopword('んで');
END;
/

DECLARE
    v_table_count NUMBER;
    v_index_count NUMBER;
    v_target_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_table_count
    FROM user_tables
    WHERE table_name = 'RAG_CHUNKS';

    IF v_table_count > 0 THEN
        SELECT COUNT(*) INTO v_index_count
        FROM user_indexes
        WHERE index_name = 'RAG_CHUNKS_TEXT_IDX';

        IF v_index_count > 0 THEN
            SELECT COUNT(*) INTO v_target_count
            FROM ctx_user_index_objects o
            JOIN ctx_user_indexes i
              ON i.idx_name = o.ixo_index_name
            WHERE o.ixo_index_name = 'RAG_CHUNKS_TEXT_IDX'
              AND o.ixo_class = 'LEXER'
              AND o.ixo_object = 'WORLD_LEXER'
              AND i.idx_sync_type = 'ON COMMIT';

            IF v_target_count = 0 THEN
                EXECUTE IMMEDIATE 'DROP INDEX rag_chunks_text_idx';
                v_index_count := 0;
            END IF;
        END IF;

        IF v_index_count = 0 THEN
            EXECUTE IMMEDIATE
                'CREATE INDEX rag_chunks_text_idx '
                || 'ON rag_chunks (chunk_text) '
                || 'INDEXTYPE IS CTXSYS.CONTEXT '
                || 'PARAMETERS (''LEXER RAG_TEXT_WORLD_LEXER STOPLIST RAG_TEXT_STOPLIST SYNC (ON COMMIT)'')';
        END IF;
    END IF;
END;
/

-- migration: 20260625_002_preprocess_artifact
DECLARE
    v_column_count NUMBER;
    v_constraint_count NUMBER;
BEGIN
    SELECT COUNT(*)
    INTO v_column_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_DOCUMENTS'
      AND column_name = 'PREPROCESS_ARTIFACT';

    IF v_column_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_documents ADD (preprocess_artifact JSON)';
    END IF;

    SELECT COUNT(*)
    INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_DOCUMENTS'
      AND constraint_name = 'RAG_DOCUMENTS_STATUS_CK';

    IF v_constraint_count > 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_documents DROP CONSTRAINT rag_documents_status_ck';
    END IF;

    EXECUTE IMMEDIATE
        'ALTER TABLE rag_documents ADD CONSTRAINT '
        || 'rag_documents_status_ck CHECK '
        || '(status IN (''UPLOADED'', ''PREPROCESSING'', ''PREPROCESSED'', '
        || '''INGESTING'', ''REVIEW'', ''CHUNKING'', ''CHUNKED'', ''INDEXING'', '
        || '''INDEXED'', ''ERROR''))';
END;
/

-- migration: 20260627_001_documents_preprocessed_status
DECLARE
    v_constraint_count NUMBER;
BEGIN
    SELECT COUNT(*)
    INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_DOCUMENTS'
      AND constraint_name = 'RAG_DOCUMENTS_STATUS_CK';

    IF v_constraint_count > 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_documents DROP CONSTRAINT rag_documents_status_ck';
    END IF;

    EXECUTE IMMEDIATE
        'ALTER TABLE rag_documents ADD CONSTRAINT '
        || 'rag_documents_status_ck CHECK '
        || '(status IN (''UPLOADED'', ''PREPROCESSING'', ''PREPROCESSED'', '
        || '''INGESTING'', ''REVIEW'', ''CHUNKING'', ''CHUNKED'', ''INDEXING'', '
        || '''INDEXED'', ''ERROR''))';
END;
/

-- migration: 20260629_001_chunk_sets_serving
DECLARE
    v_col_count   NUMBER;
    v_constraint_count NUMBER;
    v_index_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_col_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_CHUNK_SETS' AND column_name = 'IS_SERVING';

    IF v_col_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_chunk_sets ADD (is_serving NUMBER(1) DEFAULT 1 NOT NULL)';
        -- backfill は列追加直後の一度だけ。動的 SQL(EXECUTE IMMEDIATE)にしないと新列を
        -- 静的参照できず PL/SQL コンパイルに失敗する。同一文書で別 chunk_set が serving
        -- binding を持ち自分は持たない chunk_set だけ 0、それ以外は既定 1(配信を残す安全側)。
        EXECUTE IMMEDIATE
            'UPDATE rag_chunk_sets cs SET is_serving = 0 '
            || 'WHERE EXISTS (SELECT 1 FROM rag_kb_chunk_set_bindings b '
            || 'WHERE b.document_id = cs.document_id AND b.is_serving = 1 '
            || 'AND b.chunk_set_id <> cs.chunk_set_id) '
            || 'AND NOT EXISTS (SELECT 1 FROM rag_kb_chunk_set_bindings b2 '
            || 'WHERE b2.chunk_set_id = cs.chunk_set_id AND b2.is_serving = 1)';
    END IF;

    SELECT COUNT(*) INTO v_constraint_count
    FROM user_constraints
    WHERE table_name = 'RAG_CHUNK_SETS'
      AND constraint_name = 'RAG_CHUNK_SETS_SERVING_CK';

    IF v_constraint_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_chunk_sets ADD CONSTRAINT '
            || 'rag_chunk_sets_serving_ck CHECK (is_serving IN (0, 1))';
    END IF;

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes WHERE index_name = 'RAG_CHUNK_SETS_SERVING_IDX';

    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_chunk_sets_serving_idx '
            || 'ON rag_chunk_sets (document_id, is_serving)';
    END IF;
END;
/

-- migration: 20260629_002_drop_kb_chunk_set_bindings
DECLARE
    v_table_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_table_count
    FROM user_tables WHERE table_name = 'RAG_KB_CHUNK_SET_BINDINGS';

    IF v_table_count > 0 THEN
        EXECUTE IMMEDIATE 'DROP TABLE rag_kb_chunk_set_bindings';
    END IF;
END;
/

-- migration: 20260629_003_ingestion_jobs_settings_overrides
DECLARE
    v_column_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_column_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_INGESTION_JOBS'
      AND column_name = 'SETTINGS_OVERRIDES';

    IF v_column_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_ingestion_jobs ADD (settings_overrides JSON)';
    END IF;
END;
/

-- migration: 20260629_004_documents_processing_config
DECLARE
    v_column_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_column_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_DOCUMENTS'
      AND column_name = 'PROCESSING_CONFIG';

    IF v_column_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_documents ADD (processing_config JSON)';
    END IF;
END;
/

-- migration: 20260630_001_default_knowledge_base_name
BEGIN
    UPDATE rag_knowledge_bases current_default
    SET
        name = 'DEFAULT-' || current_default.knowledge_base_id,
        updated_at = SYSTIMESTAMP
    WHERE LOWER(current_default.name) = 'default'
      AND EXISTS (
          SELECT 1
          FROM rag_knowledge_bases legacy_default
          WHERE legacy_default.name = '既定ナレッジベース'
            AND NVL(legacy_default.tenant_id_hash, '__GLOBAL__') =
                NVL(current_default.tenant_id_hash, '__GLOBAL__')
      );

    UPDATE rag_knowledge_bases
    SET
        name = 'DEFAULT',
        updated_at = SYSTIMESTAMP
    WHERE name = '既定ナレッジベース';
END;
/
COMMIT;

-- migration: 20260630_002_default_business_view
UPDATE rag_business_views bv
SET
    status = 'ACTIVE',
    view_config = (
        SELECT JSON_MERGEPATCH(
            COALESCE(bv.view_config, JSON_OBJECT('version' VALUE 1 RETURNING JSON)),
            JSON_OBJECT(
                'knowledge_base_ids' VALUE
                    JSON_ARRAY(kb.knowledge_base_id RETURNING JSON)
                RETURNING JSON
            )
            RETURNING JSON
        )
        FROM rag_knowledge_bases kb
        WHERE LOWER(kb.name) = 'default'
          AND NVL(kb.tenant_id_hash, '__GLOBAL__') =
              NVL(bv.tenant_id_hash, '__GLOBAL__')
    ),
    updated_at = SYSTIMESTAMP,
    archived_at = NULL
WHERE LOWER(bv.name) = 'default'
  AND EXISTS (
      SELECT 1
      FROM rag_knowledge_bases kb
      WHERE LOWER(kb.name) = 'default'
        AND NVL(kb.tenant_id_hash, '__GLOBAL__') =
            NVL(bv.tenant_id_hash, '__GLOBAL__')
  );

INSERT INTO rag_business_views (
    business_view_id,
    tenant_id_hash,
    name,
    description,
    status,
    view_config,
    created_at,
    updated_at,
    archived_at
)
SELECT
    LOWER(RAWTOHEX(SYS_GUID())),
    kb.tenant_id_hash,
    'DEFAULT',
    NULL,
    'ACTIVE',
    JSON_OBJECT(
        'version' VALUE 1,
        'knowledge_base_ids' VALUE JSON_ARRAY(kb.knowledge_base_id RETURNING JSON),
        'query' VALUE JSON_OBJECT(RETURNING JSON),
        'system_prompt' VALUE NULL,
        'default_language' VALUE NULL,
        'serving_mode' VALUE 'single'
        RETURNING JSON
    ),
    SYSTIMESTAMP,
    SYSTIMESTAMP,
    NULL
FROM rag_knowledge_bases kb
WHERE LOWER(kb.name) = 'default'
  AND kb.status = 'ACTIVE'
  AND NOT EXISTS (
      SELECT 1
      FROM rag_business_views bv
      WHERE LOWER(bv.name) = 'default'
        AND NVL(bv.tenant_id_hash, '__GLOBAL__') =
            NVL(kb.tenant_id_hash, '__GLOBAL__')
  );

COMMIT;

-- migration: 20260630_003_document_recipes
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables
    WHERE table_name = 'RAG_DOCUMENT_RECIPES';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE q'[
            CREATE TABLE rag_document_recipes (
                recipe_id VARCHAR2(64) PRIMARY KEY,
                document_id VARCHAR2(64) NOT NULL,
                slot_no NUMBER(1) NOT NULL,
                tenant_id_hash CHAR(64),
                processing_config JSON,
                status VARCHAR2(32) DEFAULT 'UPLOADED' NOT NULL,
                failed_phase VARCHAR2(16),
                preprocess_artifact JSON,
                active_extraction_recipe_id VARCHAR2(64),
                config_revision NUMBER(10) DEFAULT 1 NOT NULL,
                materialized_revision NUMBER(10),
                error_message VARCHAR2(2000),
                started_at TIMESTAMP WITH TIME ZONE,
                finished_at TIMESTAMP WITH TIME ZONE,
                created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
                updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
                CONSTRAINT rag_document_recipes_document_fk
                    FOREIGN KEY (document_id) REFERENCES rag_documents (document_id)
                    ON DELETE CASCADE,
                CONSTRAINT rag_document_recipes_slot_ck CHECK (slot_no BETWEEN 1 AND 3),
                CONSTRAINT rag_document_recipes_status_ck CHECK (
                    status IN ('UPLOADED','PREPROCESSING','PREPROCESSED','INGESTING','REVIEW',
                               'CHUNKING','CHUNKED','INDEXING','INDEXED','ERROR')
                ),
                CONSTRAINT rag_document_recipes_phase_ck CHECK (
                    failed_phase IS NULL OR failed_phase IN ('PREPROCESS','EXTRACT','CHUNK','INDEX')
                ),
                CONSTRAINT rag_document_recipes_revision_ck CHECK (
                    config_revision >= 1
                    AND (materialized_revision IS NULL OR materialized_revision >= 1)
                ),
                CONSTRAINT rag_document_recipes_slot_uq UNIQUE (document_id, slot_no)
            )
        ]';
    END IF;
END;
/

MERGE INTO rag_document_recipes r
USING (
    SELECT
        LOWER(RAWTOHEX(STANDARD_HASH(document_id || ':recipe:1', 'SHA256'))) AS recipe_id,
        document_id,
        tenant_id_hash,
        processing_config,
        status,
        preprocess_artifact,
        error_message,
        uploaded_at,
        indexed_at
    FROM rag_documents
) d
ON (r.document_id = d.document_id AND r.slot_no = 1)
WHEN NOT MATCHED THEN INSERT (
    recipe_id, document_id, slot_no, tenant_id_hash, processing_config, status,
    preprocess_artifact, config_revision, materialized_revision, error_message,
    created_at, updated_at, finished_at
) VALUES (
    d.recipe_id, d.document_id, 1, d.tenant_id_hash, d.processing_config, d.status,
    d.preprocess_artifact, 1, CASE WHEN d.status = 'INDEXED' THEN 1 END, d.error_message,
    d.uploaded_at, SYSTIMESTAMP, d.indexed_at
);

DECLARE
    PROCEDURE add_column_if_missing(
        p_table_name IN VARCHAR2,
        p_column_name IN VARCHAR2,
        p_definition IN VARCHAR2
    ) IS
        v_count NUMBER;
    BEGIN
        SELECT COUNT(*) INTO v_count FROM user_tab_columns
        WHERE table_name = p_table_name AND column_name = p_column_name;
        IF v_count = 0 THEN
            EXECUTE IMMEDIATE 'ALTER TABLE ' || p_table_name || ' ADD (' || p_definition || ')';
        END IF;
    END;
BEGIN
    add_column_if_missing('RAG_CHUNK_SETS', 'RECIPE_ID', 'recipe_id VARCHAR2(64)');
    add_column_if_missing(
        'RAG_CHUNK_SETS', 'IS_ACTIVE', 'is_active NUMBER(1) DEFAULT 0 NOT NULL'
    );
    add_column_if_missing('RAG_INGESTION_JOBS', 'RECIPE_ID', 'recipe_id VARCHAR2(64)');
    add_column_if_missing(
        'RAG_INGESTION_JOBS', 'RECIPE_REVISION', 'recipe_revision NUMBER(10)'
    );
    add_column_if_missing('RAG_INGESTION_SEGMENTS', 'RECIPE_ID', 'recipe_id VARCHAR2(64)');
    add_column_if_missing('RAG_GRAPH_ENTITIES', 'CHUNK_SET_ID', 'chunk_set_id VARCHAR2(64)');
    add_column_if_missing(
        'RAG_GRAPH_RELATIONSHIPS', 'CHUNK_SET_ID', 'chunk_set_id VARCHAR2(64)'
    );
    add_column_if_missing('RAG_GRAPH_CLAIMS', 'CHUNK_SET_ID', 'chunk_set_id VARCHAR2(64)');
    add_column_if_missing(
        'RAG_GRAPH_COMMUNITY_SUMMARIES', 'CHUNK_SET_ID', 'chunk_set_id VARCHAR2(64)'
    );
    add_column_if_missing(
        'RAG_GRAPH_ENTITY_CHUNKS', 'CHUNK_SET_ID', 'chunk_set_id VARCHAR2(64)'
    );
END;
/

MERGE INTO rag_document_recipes r
USING (
    SELECT
        LOWER(RAWTOHEX(STANDARD_HASH(
            ranked.document_id || ':recipe:' || TO_CHAR(ranked.slot_no), 'SHA256'
        ))) AS recipe_id,
        ranked.document_id,
        ranked.slot_no,
        ranked.tenant_id_hash,
        JSON_QUERY(ranked.recipe_subset, '$.processing_config' RETURNING CLOB) AS processing_config,
        ranked.extraction_recipe_id,
        ranked.updated_at
    FROM (
        SELECT
            cs.document_id,
            cs.tenant_id_hash,
            cs.recipe_subset,
            cs.extraction_recipe_id,
            cs.updated_at,
            ROW_NUMBER() OVER (
                PARTITION BY cs.document_id
                ORDER BY cs.updated_at DESC, cs.chunk_set_id DESC
            ) + 1 AS slot_no
        FROM rag_chunk_sets cs
        WHERE cs.status = 'INDEXED' AND cs.is_serving = 0
    ) ranked
    WHERE ranked.slot_no <= 3
) candidate
ON (r.document_id = candidate.document_id AND r.slot_no = candidate.slot_no)
WHEN NOT MATCHED THEN INSERT (
    recipe_id, document_id, slot_no, tenant_id_hash, processing_config, status,
    active_extraction_recipe_id, config_revision, materialized_revision,
    created_at, updated_at, finished_at
) VALUES (
    candidate.recipe_id, candidate.document_id, candidate.slot_no, candidate.tenant_id_hash,
    candidate.processing_config, 'INDEXED', candidate.extraction_recipe_id, 1, 1,
    candidate.updated_at, SYSTIMESTAMP, candidate.updated_at
);

MERGE INTO rag_chunk_sets cs
USING (
    SELECT ranked.chunk_set_id, r.recipe_id
    FROM (
        SELECT
            candidate.chunk_set_id,
            candidate.document_id,
            ROW_NUMBER() OVER (
                PARTITION BY candidate.document_id
                ORDER BY candidate.updated_at DESC, candidate.chunk_set_id DESC
            ) AS candidate_rank
        FROM rag_chunk_sets candidate
        WHERE candidate.status = 'INDEXED' AND candidate.is_serving = 0
    ) ranked
    JOIN rag_document_recipes r
      ON r.document_id = ranked.document_id
     AND r.slot_no = ranked.candidate_rank + 1
    WHERE ranked.candidate_rank <= 2
) mapped
ON (cs.chunk_set_id = mapped.chunk_set_id)
WHEN MATCHED THEN UPDATE SET cs.recipe_id = mapped.recipe_id, cs.is_active = 1;

UPDATE rag_chunk_sets cs
SET
    recipe_id = (
        SELECT r.recipe_id FROM rag_document_recipes r
        WHERE r.document_id = cs.document_id AND r.slot_no = 1
    ),
    is_active = CASE WHEN cs.status = 'INDEXED' THEN 1 ELSE 0 END
WHERE cs.recipe_id IS NULL AND cs.is_serving = 1;

UPDATE rag_graph_entity_chunks ec
SET chunk_set_id = (
    SELECT c.chunk_set_id FROM rag_chunks c WHERE c.chunk_id = ec.chunk_id
)
WHERE ec.chunk_set_id IS NULL;

UPDATE rag_graph_claims claim
SET chunk_set_id = (
    SELECT c.chunk_set_id FROM rag_chunks c WHERE c.chunk_id = claim.source_chunk_id
)
WHERE claim.chunk_set_id IS NULL;

UPDATE rag_graph_entities entity
SET chunk_set_id = (
    SELECT MIN(ec.chunk_set_id)
    FROM rag_graph_entity_chunks ec
    WHERE ec.entity_id = entity.entity_id
)
WHERE entity.chunk_set_id IS NULL;

UPDATE rag_graph_relationships relationship
SET chunk_set_id = (
    SELECT entity.chunk_set_id
    FROM rag_graph_entities entity
    WHERE entity.entity_id = relationship.source_entity_id
)
WHERE relationship.chunk_set_id IS NULL;

UPDATE rag_graph_community_summaries community
SET chunk_set_id = (
    SELECT MIN(cs.chunk_set_id)
    FROM rag_chunk_sets cs
    WHERE cs.is_active = 1
      AND cs.status = 'INDEXED'
      AND JSON_EXISTS(
          community.source_document_ids,
          '$[*]?(@ == $document_id)'
          PASSING cs.document_id AS "document_id"
      )
)
WHERE community.chunk_set_id IS NULL;

DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_indexes
    WHERE index_name = 'RAG_GRAPH_ENTITIES_CHUNK_SET_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_graph_entities_chunk_set_idx '
            || 'ON rag_graph_entities (chunk_set_id)';
    END IF;

    SELECT COUNT(*) INTO v_count FROM user_indexes
    WHERE index_name = 'RAG_GRAPH_COMMUNITY_CHUNK_SET_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_graph_community_chunk_set_idx '
            || 'ON rag_graph_community_summaries (chunk_set_id)';
    END IF;

    SELECT COUNT(*) INTO v_count FROM user_indexes
    WHERE index_name = 'RAG_INGESTION_JOBS_RECIPE_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_ingestion_jobs_recipe_idx '
            || 'ON rag_ingestion_jobs (recipe_id, status, queued_at DESC)';
    END IF;

    SELECT COUNT(*) INTO v_count FROM user_indexes
    WHERE index_name = 'RAG_INGESTION_SEGMENTS_RECIPE_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_ingestion_segments_recipe_idx '
            || 'ON rag_ingestion_segments (recipe_id, status, updated_at DESC)';
    END IF;

    SELECT COUNT(*) INTO v_count FROM user_indexes
    WHERE index_name = 'RAG_CHUNK_SETS_RECIPE_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_chunk_sets_recipe_idx '
            || 'ON rag_chunk_sets (recipe_id, status, updated_at DESC)';
    END IF;

    SELECT COUNT(*) INTO v_count FROM user_indexes
    WHERE index_name = 'RAG_CHUNK_SETS_RECIPE_ACTIVE_UIDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE UNIQUE INDEX rag_chunk_sets_recipe_active_uidx '
            || 'ON rag_chunk_sets (CASE WHEN is_active = 1 THEN recipe_id END)';
    END IF;

    SELECT COUNT(*) INTO v_count FROM user_constraints
    WHERE constraint_name = 'RAG_CHUNK_SETS_RECIPE_FK';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_chunk_sets ADD CONSTRAINT rag_chunk_sets_recipe_fk '
            || 'FOREIGN KEY (recipe_id) REFERENCES rag_document_recipes (recipe_id) '
            || 'ON DELETE CASCADE';
    END IF;

    SELECT COUNT(*) INTO v_count FROM user_constraints
    WHERE constraint_name = 'RAG_CHUNK_SETS_ACTIVE_CK';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_chunk_sets ADD CONSTRAINT rag_chunk_sets_active_ck '
            || 'CHECK (is_active IN (0, 1))';
    END IF;

    SELECT COUNT(*) INTO v_count FROM user_constraints
    WHERE constraint_name = 'RAG_INGESTION_JOBS_RECIPE_FK';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_ingestion_jobs ADD CONSTRAINT rag_ingestion_jobs_recipe_fk '
            || 'FOREIGN KEY (recipe_id) REFERENCES rag_document_recipes (recipe_id) '
            || 'ON DELETE CASCADE';
    END IF;

    SELECT COUNT(*) INTO v_count FROM user_constraints
    WHERE constraint_name = 'RAG_INGESTION_SEGMENTS_RECIPE_FK';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_ingestion_segments '
            || 'ADD CONSTRAINT rag_ingestion_segments_recipe_fk '
            || 'FOREIGN KEY (recipe_id) REFERENCES rag_document_recipes (recipe_id) '
            || 'ON DELETE CASCADE';
    END IF;
END;
/

COMMIT;

-- migration: 20260701_001_general_feedback
DECLARE
    v_count NUMBER;

    PROCEDURE add_column_if_missing(p_name VARCHAR2, p_definition VARCHAR2) IS
    BEGIN
        SELECT COUNT(*) INTO v_count
        FROM user_tab_columns
        WHERE table_name = 'RAG_CITATION_FEEDBACK' AND column_name = UPPER(p_name);
        IF v_count = 0 THEN
            EXECUTE IMMEDIATE 'ALTER TABLE rag_citation_feedback ADD (' || p_definition || ')';
        END IF;
    END;

    PROCEDURE drop_constraint_if_exists(p_name VARCHAR2) IS
    BEGIN
        SELECT COUNT(*) INTO v_count
        FROM user_constraints
        WHERE table_name = 'RAG_CITATION_FEEDBACK' AND constraint_name = UPPER(p_name);
        IF v_count > 0 THEN
            EXECUTE IMMEDIATE 'ALTER TABLE rag_citation_feedback DROP CONSTRAINT ' || p_name;
        END IF;
    END;

    PROCEDURE add_constraint_if_missing(p_name VARCHAR2, p_definition VARCHAR2) IS
    BEGIN
        SELECT COUNT(*) INTO v_count
        FROM user_constraints
        WHERE table_name = 'RAG_CITATION_FEEDBACK' AND constraint_name = UPPER(p_name);
        IF v_count = 0 THEN
            EXECUTE IMMEDIATE 'ALTER TABLE rag_citation_feedback ADD CONSTRAINT '
                || p_name || ' ' || p_definition;
        END IF;
    END;

    PROCEDURE add_index_if_missing(p_name VARCHAR2, p_columns VARCHAR2) IS
    BEGIN
        SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = UPPER(p_name);
        IF v_count = 0 THEN
            EXECUTE IMMEDIATE 'CREATE INDEX ' || p_name
                || ' ON rag_citation_feedback (' || p_columns || ')';
        END IF;
    END;
BEGIN
    add_column_if_missing('BUSINESS_VIEW_ID', 'business_view_id VARCHAR2(64)');
    add_column_if_missing(
        'TARGET_TYPE',
        'target_type VARCHAR2(16) DEFAULT ''citation'' NOT NULL'
    );
    add_column_if_missing('SOURCE_SURFACE', 'source_surface VARCHAR2(16)');

    FOR column_row IN (
        SELECT column_name
        FROM user_tab_columns
        WHERE table_name = 'RAG_CITATION_FEEDBACK'
          AND column_name IN ('DOCUMENT_ID', 'CHUNK_ID')
          AND nullable = 'N'
    ) LOOP
        EXECUTE IMMEDIATE 'ALTER TABLE rag_citation_feedback MODIFY ('
            || column_row.column_name || ' NULL)';
    END LOOP;

    UPDATE rag_citation_feedback
    SET reason = NULL
    WHERE rating = 'helpful' AND reason IS NOT NULL;

    UPDATE rag_citation_feedback
    SET reason = 'answer_untrusted'
    WHERE rating = 'not_helpful' AND reason IS NULL;

    drop_constraint_if_exists('RAG_CITATION_FEEDBACK_REASON_CK');
    add_constraint_if_missing(
        'RAG_CITATION_FEEDBACK_REASON_CK',
        'CHECK ((rating = ''helpful'' AND reason IS NULL) OR '
        || '(rating = ''not_helpful'' AND ('
        || '(target_type = ''answer'' AND reason IN ('
        || '''incorrect'', ''incomplete'', ''not_relevant'', ''answer_untrusted'')) OR '
        || '(target_type = ''citation'' AND reason IN ('
        || '''missing_evidence'', ''not_relevant'', ''answer_untrusted'')))))'
    );
    add_constraint_if_missing(
        'RAG_CITATION_FEEDBACK_TARGET_CK',
        'CHECK (target_type IN (''answer'', ''citation''))'
    );
    add_constraint_if_missing(
        'RAG_CITATION_FEEDBACK_SURFACE_CK',
        'CHECK (source_surface IS NULL OR source_surface IN (''search'', ''chat''))'
    );
    add_constraint_if_missing(
        'RAG_CITATION_FEEDBACK_SHAPE_CK',
        'CHECK ((target_type = ''answer'' AND document_id IS NULL AND chunk_id IS NULL) '
        || 'OR (target_type = ''citation'' AND document_id IS NOT NULL '
        || 'AND chunk_id IS NOT NULL))'
    );

    add_index_if_missing(
        'RAG_FEEDBACK_BUSINESS_CREATED_IDX',
        'tenant_id_hash, business_view_id, created_at DESC'
    );
    add_index_if_missing(
        'RAG_FEEDBACK_USER_TRACE_IDX',
        'tenant_id_hash, user_id_hash, trace_id, created_at DESC'
    );
END;
/

-- migration: 20260701_002_conversation_titles
MERGE INTO rag_conversations c
USING (
    SELECT
        conversation_id,
        CASE
            WHEN LENGTH(normalized_title) > 80
            THEN SUBSTR(normalized_title, 1, 79) || '…'
            ELSE normalized_title
        END AS title
    FROM (
        SELECT
            conversation_id,
            NULLIF(
                REGEXP_REPLACE(
                    TRIM(DBMS_LOB.SUBSTR(content, 400, 1)),
                    '[[:space:]]+',
                    ' '
                ),
                ''
            ) AS normalized_title
        FROM (
            SELECT
                m.conversation_id,
                m.content,
                ROW_NUMBER() OVER (
                    PARTITION BY m.conversation_id
                    ORDER BY m.created_at, m.message_id
                ) AS message_order
            FROM rag_messages m
            WHERE m.role = 'USER'
        ) ranked_messages
        WHERE message_order = 1
    ) first_messages
    WHERE normalized_title IS NOT NULL
) first_message
ON (c.conversation_id = first_message.conversation_id)
WHEN MATCHED THEN UPDATE SET c.title = first_message.title
WHERE c.title IS NULL;

COMMIT;

-- migration: 20260702_001_chunk_search_text
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM ctx_user_preferences
    WHERE pre_name = 'RAG_TEXT_WORLD_LEXER'
      AND pre_class = 'LEXER';

    IF v_count = 0 THEN
        CTX_DDL.CREATE_PREFERENCE('RAG_TEXT_WORLD_LEXER', 'WORLD_LEXER');
    END IF;
END;
/

DECLARE
    v_count NUMBER;
    PROCEDURE add_stopword(p_word VARCHAR2) IS
    BEGIN
        CTX_DDL.ADD_STOPWORD('RAG_TEXT_STOPLIST', p_word);
    EXCEPTION
        WHEN OTHERS THEN
            NULL;
    END;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM ctx_user_stoplists
    WHERE spl_name = 'RAG_TEXT_STOPLIST';

    IF v_count = 0 THEN
        CTX_DDL.CREATE_STOPLIST('RAG_TEXT_STOPLIST', 'BASIC_STOPLIST');
    END IF;

    add_stopword('の');
    add_stopword('は');
    add_stopword('が');
    add_stopword('を');
    add_stopword('に');
    add_stopword('へ');
    add_stopword('で');
    add_stopword('と');
    add_stopword('も');
    add_stopword('か');
    add_stopword('です');
    add_stopword('ます');
    add_stopword('なん');
    add_stopword('んで');
END;
/

DECLARE
    v_table_count NUMBER;
    v_col_count NUMBER;
    v_nullable VARCHAR2(1);
    v_index_count NUMBER;
    v_target_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_table_count
    FROM user_tables
    WHERE table_name = 'RAG_CHUNKS';

    IF v_table_count > 0 THEN
        SELECT COUNT(*) INTO v_col_count
        FROM user_tab_columns
        WHERE table_name = 'RAG_CHUNKS'
          AND column_name = 'SEARCH_TEXT';

        IF v_col_count = 0 THEN
            EXECUTE IMMEDIATE 'ALTER TABLE rag_chunks ADD (search_text CLOB)';
        END IF;

        EXECUTE IMMEDIATE
            'UPDATE rag_chunks SET search_text = chunk_text WHERE search_text IS NULL';

        SELECT nullable INTO v_nullable
        FROM user_tab_columns
        WHERE table_name = 'RAG_CHUNKS'
          AND column_name = 'SEARCH_TEXT';

        IF v_nullable = 'Y' THEN
            EXECUTE IMMEDIATE 'ALTER TABLE rag_chunks MODIFY (search_text NOT NULL)';
        END IF;

        SELECT COUNT(*) INTO v_index_count
        FROM user_indexes
        WHERE index_name = 'RAG_CHUNKS_TEXT_IDX';

        IF v_index_count > 0 THEN
            SELECT COUNT(*) INTO v_target_count
            FROM user_ind_columns
            WHERE index_name = 'RAG_CHUNKS_TEXT_IDX'
              AND column_name = 'SEARCH_TEXT';

            IF v_target_count = 0 THEN
                EXECUTE IMMEDIATE 'DROP INDEX rag_chunks_text_idx';
                v_index_count := 0;
            END IF;
        END IF;

        IF v_index_count = 0 THEN
            EXECUTE IMMEDIATE
                'CREATE INDEX rag_chunks_text_idx '
                || 'ON rag_chunks (search_text) '
                || 'INDEXTYPE IS CTXSYS.CONTEXT '
                || 'PARAMETERS (''LEXER RAG_TEXT_WORLD_LEXER STOPLIST RAG_TEXT_STOPLIST SYNC (ON COMMIT)'')';
        END IF;
    END IF;
END;
/

-- migration: 20260703_001_generation_settings
DECLARE
    v_table_count NUMBER;
    v_index_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_table_count
    FROM user_tables
    WHERE table_name = 'RAG_PROMPT_VERSIONS';

    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_prompt_versions ('
            || 'version_id VARCHAR2(64) PRIMARY KEY,'
            || 'name VARCHAR2(120) NOT NULL,'
            || 'system_prompt CLOB NOT NULL,'
            || 'note VARCHAR2(2000),'
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'created_by_hash CHAR(64)'
            || ')';
    END IF;

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes
    WHERE index_name = 'RAG_PROMPT_VERSIONS_CREATED_IDX';
    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_prompt_versions_created_idx '
            || 'ON rag_prompt_versions (created_at DESC, version_id DESC)';
    END IF;

    SELECT COUNT(*) INTO v_table_count
    FROM user_tables
    WHERE table_name = 'RAG_GENERATION_SETTINGS';

    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_generation_settings ('
            || 'settings_key VARCHAR2(32) PRIMARY KEY,'
            || 'generation_profile VARCHAR2(64) NOT NULL,'
            || 'active_prompt_version_id VARCHAR2(64),'
            || 'revision NUMBER(19) DEFAULT 1 NOT NULL,'
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'updated_by_hash CHAR(64),'
            || 'CONSTRAINT rag_generation_settings_singleton_ck '
            || 'CHECK (settings_key = ''GLOBAL''),'
            || 'CONSTRAINT rag_generation_settings_profile_ck CHECK ('
            || 'generation_profile IN ('
            || '''grounded_concise'',''detailed_cited'',''strict_extractive'','
            || '''structured_json'',''bilingual_ja_en'',''inline_cited'',''custom'')),'
            || 'CONSTRAINT rag_generation_settings_revision_ck CHECK (revision >= 1),'
            || 'CONSTRAINT rag_generation_settings_active_prompt_fk '
            || 'FOREIGN KEY (active_prompt_version_id) '
            || 'REFERENCES rag_prompt_versions (version_id)'
            || ')';
    END IF;
END;
/

-- migration: 20260703_002_feedback_details
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM ctx_user_preferences
    WHERE pre_name = 'RAG_TEXT_WORLD_LEXER'
      AND pre_class = 'LEXER';

    IF v_count = 0 THEN
        CTX_DDL.CREATE_PREFERENCE('RAG_TEXT_WORLD_LEXER', 'WORLD_LEXER');
    END IF;
END;
/

DECLARE
    v_count NUMBER;
    PROCEDURE add_stopword(p_word VARCHAR2) IS
    BEGIN
        CTX_DDL.ADD_STOPWORD('RAG_TEXT_STOPLIST', p_word);
    EXCEPTION
        WHEN OTHERS THEN
            NULL;
    END;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM ctx_user_stoplists
    WHERE spl_name = 'RAG_TEXT_STOPLIST';

    IF v_count = 0 THEN
        CTX_DDL.CREATE_STOPLIST('RAG_TEXT_STOPLIST', 'BASIC_STOPLIST');
    END IF;

    add_stopword('の');
    add_stopword('は');
    add_stopword('が');
    add_stopword('を');
    add_stopword('に');
    add_stopword('へ');
    add_stopword('で');
    add_stopword('と');
    add_stopword('も');
    add_stopword('か');
    add_stopword('です');
    add_stopword('ます');
    add_stopword('なん');
    add_stopword('んで');
END;
/

DECLARE
    v_table_count NUMBER;
    v_index_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_table_count
    FROM user_tables
    WHERE table_name = 'RAG_FEEDBACK_DETAILS';

    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_feedback_details ('
            || 'feedback_id VARCHAR2(64) PRIMARY KEY,'
            || 'tenant_id_hash CHAR(64),'
            || 'message_id VARCHAR2(64),'
            || 'content_source VARCHAR2(32) NOT NULL,'
            || 'question_text CLOB,'
            || 'answer_text CLOB,'
            || 'comment_text VARCHAR2(1000 CHAR),'
            || 'citations_json JSON,'
            || 'search_text CLOB,'
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'CONSTRAINT rag_feedback_details_feedback_fk FOREIGN KEY (feedback_id) '
            || 'REFERENCES rag_citation_feedback (feedback_id) ON DELETE CASCADE,'
            || 'CONSTRAINT rag_feedback_details_source_ck CHECK '
            || '(content_source IN (''chat_message'', ''search_snapshot''))'
            || ')';
    END IF;

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes
    WHERE index_name = 'RAG_FEEDBACK_DETAILS_TENANT_CREATED_IDX';
    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_feedback_details_tenant_created_idx '
            || 'ON rag_feedback_details (tenant_id_hash, created_at DESC)';
    END IF;

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes
    WHERE index_name = 'RAG_FEEDBACK_DETAILS_MESSAGE_IDX';
    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_feedback_details_message_idx '
            || 'ON rag_feedback_details (message_id)';
    END IF;

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes
    WHERE index_name = 'RAG_FEEDBACK_DETAILS_TEXT_IDX';
    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_feedback_details_text_idx '
            || 'ON rag_feedback_details (search_text) '
            || 'INDEXTYPE IS CTXSYS.CONTEXT '
            || 'PARAMETERS (''LEXER RAG_TEXT_WORLD_LEXER STOPLIST RAG_TEXT_STOPLIST SYNC (ON COMMIT)'')';
    END IF;
END;
/

-- migration: 20260925_001_business_view_knowledge
DECLARE
    v_table_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_table_count
    FROM user_tables
    WHERE table_name = 'RAG_BUSINESS_VIEW_KNOWLEDGE';

    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_business_view_knowledge ('
            || 'business_view_id VARCHAR2(64) NOT NULL,'
            || 'kind VARCHAR2(32) NOT NULL,'
            || 'payload_json JSON NOT NULL,'
            || 'revision NUMBER(19) DEFAULT 1 NOT NULL,'
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'CONSTRAINT rag_business_view_knowledge_pk PRIMARY KEY (business_view_id, kind),'
            || 'CONSTRAINT rag_business_view_knowledge_kind_ck CHECK ('
            || 'kind IN (''domain_keywords'', ''approved_faq'', ''runtime_knowledge'')))';
    END IF;
END;
/

-- migration: 20260925_002_answer_records
DECLARE
    v_table_count NUMBER;
    v_index_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_table_count
    FROM user_tables
    WHERE table_name = 'RAG_ANSWER_RECORDS';

    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_answer_records ('
            || 'trace_id VARCHAR2(64) PRIMARY KEY,'
            || 'business_view_id VARCHAR2(64),'
            || 'surface VARCHAR2(16) NOT NULL,'
            || 'answer_engine VARCHAR2(32) NOT NULL,'
            || 'question CLOB NOT NULL,'
            || 'rewritten_question CLOB,'
            || 'answer CLOB NOT NULL,'
            || 'citations_json JSON NOT NULL,'
            || 'diagnostics_json JSON NOT NULL,'
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'CONSTRAINT rag_answer_records_surface_ck CHECK '
            || '(surface IN (''search'', ''chat'')))';
    END IF;

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes
    WHERE index_name = 'RAG_ANSWER_RECORDS_VIEW_IDX';
    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_answer_records_view_idx '
            || 'ON rag_answer_records (business_view_id, created_at DESC)';
    END IF;
END;
/

-- migration: 20260926_001_documents_classification
DECLARE
    v_column_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_column_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_DOCUMENTS'
      AND column_name = 'CLASSIFICATION';

    IF v_column_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_documents ADD (classification JSON)';
    END IF;
END;
/

-- migration: 20260926_002_answer_record_evaluation
DECLARE
    PROCEDURE add_json_column(p_column VARCHAR2) IS
        v_column_count NUMBER;
    BEGIN
        SELECT COUNT(*) INTO v_column_count
        FROM user_tab_columns
        WHERE table_name = 'RAG_ANSWER_RECORDS'
          AND column_name = UPPER(p_column);
        IF v_column_count = 0 THEN
            EXECUTE IMMEDIATE 'ALTER TABLE rag_answer_records ADD (' || p_column || ' JSON)';
        END IF;
    END;
BEGIN
    add_json_column('evaluation_input_json');
    add_json_column('evaluation_json');
END;
/

-- migration: 20260926_003_feedback_reasons_corrected_answer
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_FEEDBACK_DETAILS'
      AND column_name = 'CORRECTED_ANSWER_TEXT';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_feedback_details ADD (corrected_answer_text CLOB)';
    END IF;

    SELECT COUNT(*) INTO v_count
    FROM user_constraints
    WHERE table_name = 'RAG_CITATION_FEEDBACK'
      AND constraint_name = 'RAG_CITATION_FEEDBACK_REASON_CK';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_citation_feedback DROP CONSTRAINT rag_citation_feedback_reason_ck';
    END IF;
    EXECUTE IMMEDIATE
        'ALTER TABLE rag_citation_feedback ADD CONSTRAINT rag_citation_feedback_reason_ck '
        || 'CHECK ((rating = ''helpful'' AND reason IS NULL) OR '
        || '(rating = ''not_helpful'' AND ('
        || '(target_type = ''answer'' AND reason IN ('
        || '''incorrect'', ''incomplete'', ''not_relevant'', ''answer_untrusted'', '
        || '''missing_knowledge'', ''outdated_source'', ''ambiguous_question'')) OR '
        || '(target_type = ''citation'' AND reason IN ('
        || '''missing_evidence'', ''not_relevant'', ''answer_untrusted'')))))';
END;
/

-- migration: 20260926_004_docrag_prompts
DECLARE
    v_table_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_table_count
    FROM user_tables
    WHERE table_name = 'RAG_DOCRAG_PROMPTS';
    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_docrag_prompts ('
            || 'prompt_key VARCHAR2(64) PRIMARY KEY,'
            || 'content CLOB NOT NULL,'
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL)';
    END IF;
END;
/

-- migration: 20260926_005_query_history
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_QUERY_HISTORY';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_query_history ('
            || 'query_id VARCHAR2(64) PRIMARY KEY,'
            || 'business_view_id VARCHAR2(64) NOT NULL,'
            || 'surface VARCHAR2(16) NOT NULL,'
            || 'question VARCHAR2(2000 CHAR) NOT NULL,'
            || 'normalized_question VARCHAR2(2000 CHAR) NOT NULL,'
            || 'classification_filter JSON,'
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_QUERY_HISTORY_VIEW_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_query_history_view_idx '
            || 'ON rag_query_history (business_view_id, created_at DESC)';
    END IF;
END;
/

-- migration: 20260927_001_role_access
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_ROLE_PERMISSIONS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_role_permissions ('
            || 'role_id VARCHAR2(36) NOT NULL,'
            || 'permission_code VARCHAR2(128) NOT NULL,'
            || 'CONSTRAINT rag_role_permissions_pk PRIMARY KEY (role_id, permission_code),'
            || 'CONSTRAINT rag_role_permissions_role_fk FOREIGN KEY (role_id) '
            || 'REFERENCES platform_roles (role_id) ON DELETE CASCADE)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_ROLE_BUSINESS_VIEWS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_role_business_views ('
            || 'role_id VARCHAR2(36) NOT NULL,'
            || 'business_view_id VARCHAR2(64) NOT NULL,'
            || 'CONSTRAINT rag_role_business_views_pk PRIMARY KEY (role_id, business_view_id),'
            || 'CONSTRAINT rag_role_business_views_role_fk FOREIGN KEY (role_id) '
            || 'REFERENCES platform_roles (role_id) ON DELETE CASCADE,'
            || 'CONSTRAINT rag_role_business_views_view_fk FOREIGN KEY (business_view_id) '
            || 'REFERENCES rag_business_views (business_view_id) ON DELETE CASCADE)';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_indexes WHERE index_name = 'RAG_ROLE_BUSINESS_VIEWS_VIEW_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_role_business_views_view_idx '
            || 'ON rag_role_business_views (business_view_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_ROLE_KNOWLEDGE_BASES';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_role_knowledge_bases ('
            || 'role_id VARCHAR2(36) NOT NULL,'
            || 'knowledge_base_id VARCHAR2(64) NOT NULL,'
            || 'CONSTRAINT rag_role_knowledge_bases_pk PRIMARY KEY (role_id, knowledge_base_id),'
            || 'CONSTRAINT rag_role_knowledge_bases_role_fk FOREIGN KEY (role_id) '
            || 'REFERENCES platform_roles (role_id) ON DELETE CASCADE,'
            || 'CONSTRAINT rag_role_knowledge_bases_kb_fk FOREIGN KEY (knowledge_base_id) '
            || 'REFERENCES rag_knowledge_bases (knowledge_base_id) ON DELETE CASCADE)';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_indexes WHERE index_name = 'RAG_ROLE_KNOWLEDGE_BASES_KB_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_role_knowledge_bases_kb_idx '
            || 'ON rag_role_knowledge_bases (knowledge_base_id)';
    END IF;
END;
/

-- migration: 20260928_001_retire_dashboard_permission
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_ROLE_PERMISSIONS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE
            'DELETE FROM rag_role_permissions WHERE permission_code = ''menu.dashboard''';
    END IF;
END;
/

-- migration: 20260928_002_answer_record_owner
DECLARE
    v_column_count NUMBER;
    v_index_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_column_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_ANSWER_RECORDS'
      AND column_name = 'USER_ID_HASH';
    IF v_column_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_answer_records ADD (user_id_hash CHAR(64))';
    END IF;

    SELECT COUNT(*) INTO v_index_count
    FROM user_indexes
    WHERE index_name = 'RAG_ANSWER_RECORDS_OWNER_IDX';
    IF v_index_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_answer_records_owner_idx '
            || 'ON rag_answer_records (user_id_hash, business_view_id, created_at DESC)';
    END IF;

    -- 列を足した後の文なので動的 SQL で実行する。表が無い環境（ORA-00942）は補わない。
    BEGIN
        EXECUTE IMMEDIATE
            'UPDATE rag_answer_records r SET r.user_id_hash = ('
            || 'SELECT MIN(m.user_id_hash) FROM rag_messages m '
            || 'WHERE m.trace_id = r.trace_id AND m.role = ''ASSISTANT'' '
            || 'AND m.user_id_hash IS NOT NULL '
            || 'HAVING COUNT(DISTINCT m.user_id_hash) = 1) '
            || 'WHERE r.user_id_hash IS NULL';
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLCODE != -942 THEN
                RAISE;
            END IF;
    END;
    BEGIN
        EXECUTE IMMEDIATE
            'UPDATE rag_answer_records r SET r.user_id_hash = ('
            || 'SELECT MIN(a.user_id_hash) FROM rag_search_audit a '
            || 'WHERE a.trace_id = r.trace_id AND a.user_id_hash IS NOT NULL '
            || 'HAVING COUNT(DISTINCT a.user_id_hash) = 1) '
            || 'WHERE r.user_id_hash IS NULL';
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLCODE != -942 THEN
                RAISE;
            END IF;
    END;
END;
/

-- migration: 20260928_003_default_document_recipes
MERGE INTO rag_document_recipes r
USING (
    SELECT
        LOWER(RAWTOHEX(STANDARD_HASH(d.document_id || ':recipe:1', 'SHA256'))) AS recipe_id,
        d.document_id,
        d.tenant_id_hash,
        d.processing_config,
        d.status,
        d.preprocess_artifact,
        d.error_message,
        d.uploaded_at,
        d.indexed_at
    FROM rag_documents d
    WHERE NOT EXISTS (
        SELECT 1 FROM rag_document_recipes existing
        WHERE existing.document_id = d.document_id
    )
) d
ON (r.document_id = d.document_id AND r.slot_no = 1)
WHEN NOT MATCHED THEN INSERT (
    recipe_id, document_id, slot_no, tenant_id_hash, processing_config, status,
    preprocess_artifact, config_revision, materialized_revision, error_message,
    created_at, updated_at, finished_at
) VALUES (
    d.recipe_id, d.document_id, 1, d.tenant_id_hash, d.processing_config, d.status,
    d.preprocess_artifact, 1, CASE WHEN d.status = 'INDEXED' THEN 1 END, d.error_message,
    d.uploaded_at, SYSTIMESTAMP, d.indexed_at
);

-- migration: 20260928_004_ingestion_jobs_lease
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_INGESTION_JOBS'
      AND column_name = 'LEASE_OWNER';

    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_ingestion_jobs ADD (lease_owner VARCHAR2(128))';
    END IF;

    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_INGESTION_JOBS'
      AND column_name = 'HEARTBEAT_AT';

    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_ingestion_jobs ADD (heartbeat_at TIMESTAMP WITH TIME ZONE)';
    END IF;

    SELECT COUNT(*) INTO v_count
    FROM user_indexes
    WHERE index_name = 'RAG_INGESTION_JOBS_LEASE_IDX';

    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_ingestion_jobs_lease_idx '
            || 'ON rag_ingestion_jobs (lease_owner, status)';
    END IF;
END;
/

-- migration: 20260928_005_evaluation_jobs
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_EVALUATION_JOBS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_evaluation_jobs ('
            || 'job_id VARCHAR2(64) PRIMARY KEY,'
            || 'kind VARCHAR2(16) NOT NULL,'
            || 'status VARCHAR2(16) NOT NULL,'
            || 'tenant_id_hash VARCHAR2(64),'
            || 'user_id_hash VARCHAR2(64),'
            || 'total_cases NUMBER(10) DEFAULT 0 NOT NULL,'
            || 'completed_cases NUMBER(10) DEFAULT 0 NOT NULL,'
            || 'current_case_id VARCHAR2(200 CHAR),'
            || 'current_experiment_id VARCHAR2(80 CHAR),'
            || 'current_case_started_at TIMESTAMP WITH TIME ZONE,'
            || 'lease_owner VARCHAR2(128),'
            || 'heartbeat_at TIMESTAMP WITH TIME ZONE,'
            || 'time_limit_seconds NUMBER(10) NOT NULL,'
            || 'error_message VARCHAR2(2000 CHAR),'
            || 'result_json JSON,'
            || 'evaluation_run_id VARCHAR2(64),'
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'started_at TIMESTAMP WITH TIME ZONE,'
            || 'finished_at TIMESTAMP WITH TIME ZONE,'
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'CONSTRAINT rag_evaluation_jobs_kind_ck CHECK (kind IN (''run'', ''compare'')),'
            || 'CONSTRAINT rag_evaluation_jobs_status_ck '
            || 'CHECK (status IN (''RUNNING'', ''SUCCEEDED'', ''FAILED'', ''CANCELLED'')))';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_indexes
    WHERE index_name = 'RAG_EVALUATION_JOBS_STATUS_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_evaluation_jobs_status_idx '
            || 'ON rag_evaluation_jobs (status, heartbeat_at)';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_indexes
    WHERE index_name = 'RAG_EVALUATION_JOBS_OWNER_CREATED_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_evaluation_jobs_owner_created_idx '
            || 'ON rag_evaluation_jobs (tenant_id_hash, user_id_hash, created_at DESC)';
    END IF;
END;
/

-- migration: 20260930_001_default_descriptions
UPDATE rag_knowledge_bases
SET
    description = 'ナレッジベースを指定せずにアップロードした文書が入る、既定のナレッジベースです。',
    updated_at = SYSTIMESTAMP
WHERE LOWER(name) = 'default'
  AND TRIM(description) IS NULL;

UPDATE rag_business_views
SET
    description = 'DEFAULT ナレッジベースを検索・回答に使う、既定の業務ビューです。',
    updated_at = SYSTIMESTAMP
WHERE LOWER(name) = 'default'
  AND TRIM(description) IS NULL;

COMMIT;

-- migration: 20260930_002_artifact_layers_input_fingerprint
DECLARE
    v_column_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_column_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_ARTIFACT_LAYERS'
      AND column_name = 'INPUT_FINGERPRINT';

    IF v_column_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_artifact_layers ADD (input_fingerprint JSON)';
    END IF;
END;
/

-- migration: 20260930_003_chunk_sets_first_page_context
DECLARE
    v_column_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_column_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_CHUNK_SETS'
      AND column_name = 'FIRST_PAGE_CONTEXT';

    IF v_column_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_chunk_sets ADD (first_page_context JSON)';
    END IF;
END;
/

-- migration: 20260930_004_knowledge_base_extraction_fields
DECLARE
    v_column_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_column_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_KNOWLEDGE_BASES'
      AND column_name = 'EXTRACTION_FIELDS';

    IF v_column_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_knowledge_bases ADD (extraction_fields JSON)';
    END IF;
END;
/

-- migration: 20260930_005_retire_standard_engine_objects
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_ROLE_PERMISSIONS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE
            'DELETE FROM rag_role_permissions WHERE permission_code IN ('
            || '''menu.settings_grounding'', ''menu.settings_generation'', '
            || '''menu.settings_agentic'')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_GENERATION_SETTINGS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'DROP TABLE rag_generation_settings CASCADE CONSTRAINTS PURGE';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_PROMPT_VERSIONS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'DROP TABLE rag_prompt_versions CASCADE CONSTRAINTS PURGE';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_AGENT_MEMORIES';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'DROP TABLE rag_agent_memories CASCADE CONSTRAINTS PURGE';
    END IF;
END;
/

-- migration: 20260930_006_graph_profile_entities
UPDATE rag_documents
SET processing_config = JSON_TRANSFORM(processing_config, REPLACE '$.graph_profile' = 'entities')
WHERE JSON_VALUE(processing_config, '$.graph_profile') = 'full';

UPDATE rag_document_recipes
SET processing_config = JSON_TRANSFORM(processing_config, REPLACE '$.graph_profile' = 'entities')
WHERE JSON_VALUE(processing_config, '$.graph_profile') = 'full';

UPDATE rag_knowledge_bases
SET retrieval_config = JSON_TRANSFORM(retrieval_config, REPLACE '$.ingestion.graph_profile' = 'entities')
WHERE JSON_VALUE(retrieval_config, '$.ingestion.graph_profile') = 'full';

UPDATE rag_ingestion_jobs
SET settings_overrides = JSON_TRANSFORM(settings_overrides, REPLACE '$.processing_config.graph_profile' = 'entities')
WHERE JSON_VALUE(settings_overrides, '$.processing_config.graph_profile') = 'full';

UPDATE rag_chunk_sets
SET recipe_subset = JSON_TRANSFORM(recipe_subset, REPLACE '$.processing_config.graph_profile' = 'entities')
WHERE JSON_VALUE(recipe_subset, '$.processing_config.graph_profile') = 'full';

UPDATE rag_chunk_sets
SET recipe_subset = JSON_TRANSFORM(recipe_subset, REPLACE '$.effective_processing_config.graph_profile' = 'entities')
WHERE JSON_VALUE(recipe_subset, '$.effective_processing_config.graph_profile') = 'full';

COMMIT;

-- migration: 20260930_007_retire_graph_claims_community
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_GRAPH_CLAIMS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'DROP TABLE rag_graph_claims CASCADE CONSTRAINTS PURGE';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_tables
    WHERE table_name = 'RAG_GRAPH_COMMUNITY_SUMMARIES';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'DROP TABLE rag_graph_community_summaries CASCADE CONSTRAINTS PURGE';
    END IF;
END;
/

-- migration: 20260930_008_answer_prompts_table
DECLARE
    v_old_count NUMBER;
    v_new_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_old_count FROM user_tables WHERE table_name = 'RAG_DOCRAG_PROMPTS';
    SELECT COUNT(*) INTO v_new_count FROM user_tables WHERE table_name = 'RAG_ANSWER_PROMPTS';
    IF v_old_count > 0 AND v_new_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_docrag_prompts RENAME TO rag_answer_prompts';
    ELSIF v_old_count > 0 THEN
        EXECUTE IMMEDIATE
            'MERGE INTO rag_answer_prompts target '
            || 'USING (SELECT prompt_key, content, updated_at FROM rag_docrag_prompts) source '
            || 'ON (target.prompt_key = source.prompt_key) '
            || 'WHEN NOT MATCHED THEN INSERT (prompt_key, content, updated_at) '
            || 'VALUES (source.prompt_key, source.content, source.updated_at)';
        COMMIT;
    END IF;
END;
/

-- migration: 20260930_009_stored_engine_names
DECLARE
    TYPE t_names IS TABLE OF VARCHAR2(261);
    v_targets t_names := t_names('RAG_DOCUMENTS.PROCESSING_CONFIG', 'RAG_DOCUMENTS.EXTRACTION', 'RAG_DOCUMENT_RECIPES.PROCESSING_CONFIG', 'RAG_KNOWLEDGE_BASES.RETRIEVAL_CONFIG', 'RAG_BUSINESS_VIEWS.VIEW_CONFIG', 'RAG_INGESTION_JOBS.SETTINGS_OVERRIDES', 'RAG_INGESTION_JOBS.QUALITY_WARNINGS', 'RAG_CHUNK_SETS.RECIPE_SUBSET', 'RAG_CHUNK_SETS.METRICS_JSON', 'RAG_CHUNK_SETS.FIRST_PAGE_CONTEXT', 'RAG_DOCUMENT_EXTRACTIONS.RECIPE_SUBSET', 'RAG_DOCUMENT_EXTRACTIONS.EXTRACTION_JSON', 'RAG_DOCUMENT_EXTRACTIONS.METRICS_JSON', 'RAG_ARTIFACT_LAYERS.INPUT_FINGERPRINT', 'RAG_ARTIFACT_LAYERS.METRICS_JSON', 'RAG_CHUNKS.METADATA_JSON', 'RAG_ANSWER_RECORDS.CITATIONS_JSON', 'RAG_ANSWER_RECORDS.DIAGNOSTICS_JSON', 'RAG_ANSWER_RECORDS.EVALUATION_INPUT_JSON', 'RAG_ANSWER_RECORDS.EVALUATION_JSON', 'RAG_MESSAGES.CITATIONS_JSON', 'RAG_FEEDBACK_DETAILS.CITATIONS_JSON', 'RAG_EVALUATION_RUNS.REQUEST_JSON', 'RAG_EVALUATION_RUNS.RESULT_JSON', 'RAG_EVALUATION_JOBS.RESULT_JSON');
    v_table   VARCHAR2(128);
    v_column  VARCHAR2(128);
    v_type    VARCHAR2(128);
    v_text    VARCHAR2(512);
    v_expr    VARCHAR2(32767);
    v_count   NUMBER;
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
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_small_to_big'', ''small_to_big'')';
            v_expr := 'REPLACE(' || v_expr || ', ''rag_docrag_table_child_target_chars'', ''rag_chunk_table_child_target_chars'')';
            v_expr := 'REPLACE(' || v_expr || ', ''rag_docrag_child_target_chars'', ''rag_chunk_child_target_chars'')';
            v_expr := 'REPLACE(' || v_expr || ', ''rag_docrag_parent_target_chars'', ''rag_chunk_parent_target_chars'')';
            v_expr := 'REPLACE(' || v_expr || ', ''rag_docrag_parent_max_children'', ''rag_chunk_parent_max_children'')';
            v_expr := 'REPLACE(' || v_expr || ', ''rag_docrag_parent_max_pages'', ''rag_chunk_parent_max_pages'')';
            v_expr := 'REPLACE(' || v_expr || ', ''rag_docrag_answer_vision_enabled'', ''rag_answer_vision_enabled'')';
            v_expr := 'REPLACE(' || v_expr || ', ''rag_docrag_history_rewrite_enabled'', ''rag_history_rewrite_enabled'')';
            v_expr := 'REPLACE(' || v_expr || ', ''rag_docrag_screen_linking_enabled'', ''rag_screen_linking_enabled'')';
            v_expr := 'REPLACE(' || v_expr || ', ''rag_docrag_neighbor_child_count'', ''rag_neighbor_child_count'')';
            v_expr := 'REPLACE(' || v_expr || ', ''rag_docrag_query_strategy'', ''rag_query_strategy'')';
            v_expr := 'REPLACE(' || v_expr || ', ''rag_docrag_rerank_enabled'', ''rag_rerank_enabled'')';
            v_expr := 'REPLACE(' || v_expr || ', ''rag_docrag_answer_flow'', ''rag_answer_flow'')';
            v_expr := 'REPLACE(' || v_expr || ', ''rag_docrag_profile'', ''rag_answer_profile'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_table_child_target_chars'', ''chunk_table_child_target_chars'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_child_target_chars'', ''chunk_child_target_chars'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_parent_target_chars'', ''chunk_parent_target_chars'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_parent_max_children'', ''chunk_parent_max_children'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_parent_max_pages'', ''chunk_parent_max_pages'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_screen_linking_enabled'', ''screen_linking_enabled'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_neighbor_child_count'', ''neighbor_child_count'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_query_strategy'', ''query_strategy'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_rerank_enabled'', ''rerank_enabled'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_answer_flow'', ''answer_flow'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_first_page_context_json'', ''first_page_context_json'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_source_record_refs_json'', ''source_record_refs_json'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_source_seq_ranges_json'', ''source_seq_ranges_json'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_metadata_json'', ''engine_metadata_json'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_search_text'', ''engine_search_text'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_parent_text'', ''parent_text'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_chunk_seq'', ''engine_chunk_seq'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_chunk_id'', ''engine_chunk_id'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_model_used'', ''evidence_model_used'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_role'', ''evidence_role'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_parent'', ''small_to_big_parent'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docling_docrag'', ''docling_layout'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_instruction_callout'', ''instruction_callout'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_layout_records'', ''layout_records'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_layout_missing'', ''layout_missing'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_layout'', ''layout_records'')';
            v_expr := 'REPLACE(' || v_expr || ', ''docrag_chunk_contract'', ''chunk_metadata_contract'')';
            v_expr := 'REPLACE(' || v_expr || ', ''"docrag_retrieval_only"'', ''"retrieval_only"'')';
            v_expr := 'REPLACE(' || v_expr || ', ''"docrag_grounded"'', ''"grounded"'')';
            v_expr := 'REPLACE(' || v_expr || ', ''"docrag_history_rewrite"'', ''"history_rewrite"'')';
            v_expr := 'REPLACE(' || v_expr || ', ''"docrag_answer"'', ''"answer"'')';
            v_expr := 'REPLACE(' || v_expr || ', ''"retrieval_strategy":"docrag"'', ''"retrieval_strategy":"hybrid"'')';
            v_expr := 'REPLACE(' || v_expr || ', ''"answer_engine":"docrag"'', ''"answer_engine":"grounded"'')';
            v_expr := 'REPLACE(' || v_expr || ', ''"docrag":'', ''"answer":'')';
            IF v_type = 'JSON' THEN
                v_expr := 'JSON(' || v_expr || ')';
            END IF;
            EXECUTE IMMEDIATE
                'UPDATE ' || v_table || ' SET ' || v_column || ' = ' || v_expr
                || ' WHERE ' || v_text || ' LIKE ''%docrag%''';
            COMMIT;
        END IF;
    END LOOP;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_ANSWER_RECORDS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE
            'UPDATE rag_answer_records SET answer_engine = ''grounded'' '
            || 'WHERE answer_engine = ''docrag''';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_SEARCH_AUDIT';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE
            'UPDATE rag_search_audit SET error_stage = SUBSTR(error_stage, 8) '
            || 'WHERE error_stage IN (''docrag_answer'', ''docrag_history_rewrite'')';
    END IF;
    COMMIT;
END;
/

-- migration: 20261001_001_document_sections
DECLARE
    v_table_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_table_count
    FROM user_tables
    WHERE table_name = 'RAG_DOCUMENT_SECTIONS';

    IF v_table_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_document_sections ('
            || 'document_id VARCHAR2(64) NOT NULL,'
            || 'sections_json JSON NOT NULL,'
            || 'revision NUMBER(19) DEFAULT 1 NOT NULL,'
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,'
            || 'CONSTRAINT rag_document_sections_pk PRIMARY KEY (document_id),'
            || 'CONSTRAINT rag_document_sections_document_fk FOREIGN KEY (document_id) '
            || 'REFERENCES rag_documents (document_id) ON DELETE CASCADE)';
    END IF;
END;
/

-- migration: 20261003_001_search_answer_profiles
DECLARE
    old_count NUMBER;
    new_count NUMBER;
    table_value VARCHAR2(128);
    PROCEDURE rename_table(old_name VARCHAR2, new_name VARCHAR2) IS
    BEGIN
        SELECT COUNT(*) INTO old_count FROM user_tables WHERE table_name = old_name;
        SELECT COUNT(*) INTO new_count FROM user_tables WHERE table_name = new_name;
        IF old_count > 0 AND new_count > 0 THEN
            RAISE_APPLICATION_ERROR(-20060, 'PROFILE_RENAME_CONFLICT');
        ELSIF old_count > 0 THEN
            EXECUTE IMMEDIATE 'ALTER TABLE ' || old_name || ' RENAME TO ' || new_name;
        END IF;
    END;
    PROCEDURE rename_column(tab VARCHAR2, old_name VARCHAR2, new_name VARCHAR2) IS
    BEGIN
        SELECT COUNT(*) INTO old_count
            FROM user_tab_columns WHERE table_name = tab
            AND column_name = old_name;
        SELECT COUNT(*) INTO new_count
            FROM user_tab_columns WHERE table_name = tab
            AND column_name = new_name;
        IF old_count > 0 AND new_count > 0 THEN
            RAISE_APPLICATION_ERROR(-20060, 'PROFILE_COLUMN_RENAME_CONFLICT');
        ELSIF old_count > 0 THEN
            EXECUTE IMMEDIATE 'ALTER TABLE ' || tab || ' RENAME COLUMN '
                || old_name || ' TO ' || new_name;
        END IF;
    END;
    PROCEDURE rename_index(old_name VARCHAR2, new_name VARCHAR2) IS
    BEGIN
        SELECT COUNT(*) INTO old_count FROM user_indexes WHERE index_name = old_name;
        SELECT COUNT(*) INTO new_count FROM user_indexes WHERE index_name = new_name;
        IF old_count > 0 AND new_count > 0 THEN
            RAISE_APPLICATION_ERROR(-20060, 'PROFILE_INDEX_RENAME_CONFLICT');
        ELSIF old_count > 0 THEN
            EXECUTE IMMEDIATE 'ALTER INDEX ' || old_name || ' RENAME TO ' || new_name;
        END IF;
    END;
    PROCEDURE rename_constraint(old_name VARCHAR2, new_name VARCHAR2) IS
    BEGIN
        SELECT COUNT(*) INTO old_count
                FROM user_constraints WHERE constraint_name = old_name;
        SELECT COUNT(*) INTO new_count FROM user_constraints WHERE constraint_name = new_name;
        IF old_count > 0 AND new_count > 0 THEN
            RAISE_APPLICATION_ERROR(-20060, 'PROFILE_CONSTRAINT_RENAME_CONFLICT');
        ELSIF old_count > 0 THEN
            SELECT table_name INTO table_value
                FROM user_constraints WHERE constraint_name = old_name;
            EXECUTE IMMEDIATE 'ALTER TABLE ' || table_value || ' RENAME CONSTRAINT '
                || old_name || ' TO ' || new_name;
        END IF;
    END;
    PROCEDURE rename_permission(old_code VARCHAR2, new_code VARCHAR2) IS
    BEGIN
        SELECT COUNT(*) INTO old_count FROM user_tables WHERE table_name = 'RAG_ROLE_PERMISSIONS';
        IF old_count > 0 THEN
            EXECUTE IMMEDIATE 'MERGE INTO rag_role_permissions dst USING '
                || '(SELECT role_id FROM rag_role_permissions WHERE permission_code = :1) src '
                || 'ON (dst.role_id = src.role_id AND dst.permission_code = :2) '
                || 'WHEN NOT MATCHED THEN INSERT (role_id, permission_code) '
                || 'VALUES (src.role_id, :3)'
                USING old_code, new_code, new_code;
            EXECUTE IMMEDIATE 'DELETE FROM rag_role_permissions WHERE permission_code = :1'
                USING old_code;
        END IF;
    END;
    PROCEDURE rename_diagnostics IS
    BEGIN
        SELECT COUNT(*) INTO old_count FROM user_tab_columns
            WHERE table_name = 'RAG_ANSWER_RECORDS' AND column_name = 'DIAGNOSTICS_JSON';
        IF old_count > 0 THEN
            EXECUTE IMMEDIATE q'[SELECT COUNT(*) FROM rag_answer_records
                WHERE JSON_EXISTS(diagnostics_json, '$.business_view_applied')
                AND JSON_EXISTS(diagnostics_json, '$.search_answer_profile_applied')]'
                INTO new_count;
            IF new_count > 0 THEN
                RAISE_APPLICATION_ERROR(-20060, 'PROFILE_DIAGNOSTICS_RENAME_CONFLICT');
            END IF;
            EXECUTE IMMEDIATE q'[UPDATE rag_answer_records
                SET diagnostics_json = JSON_TRANSFORM(diagnostics_json,
                    RENAME '$.business_view_applied' = 'search_answer_profile_applied')
                WHERE JSON_EXISTS(diagnostics_json, '$.business_view_applied')]';
        END IF;
    END;
BEGIN
    rename_diagnostics;
    rename_table('RAG_BUSINESS_VIEWS', 'RAG_SEARCH_ANSWER_PROFILES');
    rename_table('RAG_BUSINESS_VIEW_KNOWLEDGE', 'RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE');
    rename_table('RAG_ROLE_BUSINESS_VIEWS', 'RAG_ROLE_SEARCH_ANSWER_PROFILES');
    rename_column('RAG_SEARCH_ANSWER_PROFILES', 'BUSINESS_VIEW_ID', 'SEARCH_ANSWER_PROFILE_ID');
    rename_column('RAG_SEARCH_ANSWER_PROFILES', 'VIEW_CONFIG', 'PROFILE_CONFIG');
    rename_column('RAG_ANSWER_RECORDS', 'BUSINESS_VIEW_ID', 'SEARCH_ANSWER_PROFILE_ID');
    rename_column('RAG_QUERY_HISTORY', 'BUSINESS_VIEW_ID', 'SEARCH_ANSWER_PROFILE_ID');
    rename_column('RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE', 'BUSINESS_VIEW_ID', 'SEARCH_ANSWER_PROFILE_ID');
    rename_column('RAG_CONVERSATIONS', 'BUSINESS_VIEW_ID', 'SEARCH_ANSWER_PROFILE_ID');
    rename_column('RAG_CITATION_FEEDBACK', 'BUSINESS_VIEW_ID', 'SEARCH_ANSWER_PROFILE_ID');
    rename_column('RAG_ROLE_SEARCH_ANSWER_PROFILES', 'BUSINESS_VIEW_ID', 'SEARCH_ANSWER_PROFILE_ID');
    rename_index('RAG_BUSINESS_VIEWS_TENANT_NAME_UIDX', 'RAG_SEARCH_ANSWER_PROFILES_TENANT_NAME_UIDX');
    rename_index('RAG_BUSINESS_VIEWS_TENANT_STATUS_IDX', 'RAG_SEARCH_ANSWER_PROFILES_TENANT_STATUS_IDX');
    rename_index('RAG_ANSWER_RECORDS_VIEW_IDX', 'RAG_ANSWER_RECORDS_PROFILE_IDX');
    rename_index('RAG_QUERY_HISTORY_VIEW_IDX', 'RAG_QUERY_HISTORY_PROFILE_IDX');
    rename_index('RAG_CONVERSATIONS_TENANT_VIEW_UPDATED_IDX', 'RAG_CONVERSATIONS_TENANT_PROFILE_UPDATED_IDX');
    rename_index('RAG_CONVERSATIONS_BUSINESS_VIEW_IDX', 'RAG_CONVERSATIONS_SEARCH_ANSWER_PROFILE_IDX');
    rename_index('RAG_ROLE_BUSINESS_VIEWS_VIEW_IDX', 'RAG_ROLE_SEARCH_ANSWER_PROFILES_VIEW_IDX');
    rename_constraint('RAG_BUSINESS_VIEWS_STATUS_CK', 'RAG_SEARCH_ANSWER_PROFILES_STATUS_CK');
    rename_constraint('RAG_BUSINESS_VIEW_KNOWLEDGE_PK', 'RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE_PK');
    rename_constraint('RAG_BUSINESS_VIEW_KNOWLEDGE_KIND_CK', 'RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE_KIND_CK');
    rename_constraint('RAG_CONVERSATIONS_BUSINESS_VIEW_FK', 'RAG_CONVERSATIONS_SEARCH_ANSWER_PROFILE_FK');
    rename_constraint('RAG_ROLE_BUSINESS_VIEWS_PK', 'RAG_ROLE_SEARCH_ANSWER_PROFILES_PK');
    rename_constraint('RAG_ROLE_BUSINESS_VIEWS_ROLE_FK', 'RAG_ROLE_SEARCH_ANSWER_PROFILES_ROLE_FK');
    rename_constraint('RAG_ROLE_BUSINESS_VIEWS_VIEW_FK', 'RAG_ROLE_SEARCH_ANSWER_PROFILES_VIEW_FK');
    rename_permission('menu.business_views', 'menu.search_answer_profiles');
    rename_permission('rag.business_views.manage', 'rag.search_answer_profiles.manage');
END;

-- migration: 20261005_001_message_answer_runs
DECLARE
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
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_MESSAGES' AND column_name = 'LEASE_OWNER';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_messages ADD (lease_owner VARCHAR2(128))';
    END IF;

    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_MESSAGES' AND column_name = 'HEARTBEAT_AT';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_messages ADD (heartbeat_at TIMESTAMP WITH TIME ZONE)';
    END IF;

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
/

-- migration: 20261007_001_document_superseded
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_DOCUMENTS' AND column_name = 'SUPERSEDED_BY_DOCUMENT_ID';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_documents ADD (superseded_by_document_id VARCHAR2(64))';
    END IF;

    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_DOCUMENTS' AND column_name = 'SUPERSEDED_AT';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_documents ADD (superseded_at TIMESTAMP WITH TIME ZONE)';
    END IF;
END;
/

-- migration: 20261009_001_entity_layer
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_ENTITIES';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_entities ( '
            || 'entity_id       VARCHAR2(64) PRIMARY KEY, '
            || 'chunk_set_id    VARCHAR2(64) NOT NULL, '
            || 'document_id     VARCHAR2(64) NOT NULL, '
            || 'tenant_id_hash  CHAR(64), '
            || 'entity_key      VARCHAR2(400 CHAR) NOT NULL, '
            || 'display_name    VARCHAR2(400 CHAR) NOT NULL, '
            || 'entity_type     VARCHAR2(16) NOT NULL, '
            || 'scope_label     VARCHAR2(200 CHAR), '
            || 'created_at      TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_entities_document_fk '
            || 'FOREIGN KEY (document_id) REFERENCES rag_documents (document_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_entities_type_ck '
            || 'CHECK (entity_type IN (''record'', ''defined'', ''value'', ''term'')) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_ENTITIES_CHUNK_SET_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_entities_chunk_set_idx '
            || 'ON rag_entities (chunk_set_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_ENTITIES_DOCUMENT_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_entities_document_idx '
            || 'ON rag_entities (document_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_ENTITY_ALIASES';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_entity_aliases ( '
            || 'entity_id   VARCHAR2(64) NOT NULL, '
            || 'alias_key   VARCHAR2(400 CHAR) NOT NULL, '
            || 'alias_text  VARCHAR2(400 CHAR) NOT NULL, '
            || 'alias_kind  VARCHAR2(16) NOT NULL, '
            || 'CONSTRAINT rag_entity_aliases_pk PRIMARY KEY (entity_id, alias_key), '
            || 'CONSTRAINT rag_entity_aliases_entity_fk '
            || 'FOREIGN KEY (entity_id) REFERENCES rag_entities (entity_id) ON DELETE CASCADE '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_ENTITY_ALIASES_KEY_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_entity_aliases_key_idx '
            || 'ON rag_entity_aliases (alias_key, entity_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_ENTITY_CHUNKS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_entity_chunks ( '
            || 'entity_id       VARCHAR2(64) NOT NULL, '
            || 'chunk_id        VARCHAR2(128) NOT NULL, '
            || 'chunk_role      VARCHAR2(16) NOT NULL, '
            || 'attribute_name  VARCHAR2(200 CHAR), '
            || 'CONSTRAINT rag_entity_chunks_pk PRIMARY KEY (entity_id, chunk_id), '
            || 'CONSTRAINT rag_entity_chunks_entity_fk '
            || 'FOREIGN KEY (entity_id) REFERENCES rag_entities (entity_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_entity_chunks_chunk_fk '
            || 'FOREIGN KEY (chunk_id) REFERENCES rag_chunks (chunk_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_entity_chunks_role_ck '
            || 'CHECK (chunk_role IN (''definition'', ''attribute'', ''mention'')) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_ENTITY_CHUNKS_CHUNK_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_entity_chunks_chunk_idx '
            || 'ON rag_entity_chunks (chunk_id, chunk_role)';
    END IF;
END;
/

-- migration: 20261011_001_section_chunk_map
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_CHUNK_SET_SECTIONS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_chunk_set_sections ( '
            || 'chunk_set_id       VARCHAR2(64) NOT NULL, '
            || 'section_id         VARCHAR2(64) NOT NULL, '
            || 'document_id        VARCHAR2(64) NOT NULL, '
            || 'section_ordinal    NUMBER(10) NOT NULL, '
            || 'section_level      NUMBER(2) NOT NULL, '
            || 'parent_section_id  VARCHAR2(64), '
            || 'title              VARCHAR2(400 CHAR) NOT NULL, '
            || 'page_start         NUMBER(10), '
            || 'page_end           NUMBER(10), '
            || 'chunk_count        NUMBER(10) DEFAULT 0 NOT NULL, '
            || 'char_count         NUMBER(19) DEFAULT 0 NOT NULL, '
            || 'first_chunk_index  NUMBER(10), '
            || 'last_chunk_index   NUMBER(10), '
            || 'created_at         TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_chunk_set_sections_pk PRIMARY KEY (chunk_set_id, section_id), '
            || 'CONSTRAINT rag_chunk_set_sections_document_fk '
            || 'FOREIGN KEY (document_id) REFERENCES rag_documents (document_id) ON DELETE CASCADE '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_CHUNK_SET_SECTIONS_DOCUMENT_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_chunk_set_sections_document_idx '
            || 'ON rag_chunk_set_sections (document_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_SECTION_CHUNKS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_section_chunks ( '
            || 'chunk_set_id  VARCHAR2(64) NOT NULL, '
            || 'section_id    VARCHAR2(64) NOT NULL, '
            || 'chunk_id      VARCHAR2(128) NOT NULL, '
            || 'document_id   VARCHAR2(64) NOT NULL, '
            || 'chunk_order   NUMBER(10) NOT NULL, '
            || 'chunk_index   NUMBER(10) NOT NULL, '
            || 'is_owner      NUMBER(1) DEFAULT 0 NOT NULL, '
            || 'CONSTRAINT rag_section_chunks_pk PRIMARY KEY (chunk_set_id, section_id, chunk_id), '
            || 'CONSTRAINT rag_section_chunks_section_fk '
            || 'FOREIGN KEY (chunk_set_id, section_id) '
            || 'REFERENCES rag_chunk_set_sections (chunk_set_id, section_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_section_chunks_chunk_fk '
            || 'FOREIGN KEY (chunk_id) REFERENCES rag_chunks (chunk_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_section_chunks_owner_ck CHECK (is_owner IN (0, 1)) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_SECTION_CHUNKS_CHUNK_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_section_chunks_chunk_idx '
            || 'ON rag_section_chunks (chunk_id, is_owner)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_SECTION_CHUNKS_DOCUMENT_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_section_chunks_document_idx '
            || 'ON rag_section_chunks (document_id)';
    END IF;
END;
/

-- migration: 20261015_001_message_clarification
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_MESSAGES' AND column_name = 'CLARIFICATION_JSON';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_messages ADD (clarification_json CLOB)';
    END IF;
END;
/

-- migration: 20261015_002_run_history
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_RUN_HISTORY';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_run_history ( '
            || 'run_id                    VARCHAR2(64) PRIMARY KEY, '
            || 'surface                   VARCHAR2(16) NOT NULL, '
            || 'search_answer_profile_id  VARCHAR2(64), '
            || 'tenant_id_hash            CHAR(64), '
            || 'user_id_hash              CHAR(64), '
            || 'user_uuid                 VARCHAR2(256), '
            || 'question                  CLOB, '
            || 'answer_generated          NUMBER(1) DEFAULT 0 NOT NULL, '
            || 'status                    VARCHAR2(16) NOT NULL, '
            || 'answer_outcome            VARCHAR2(32), '
            || 'verification              VARCHAR2(16), '
            || 'confidence                VARCHAR2(16), '
            || 'needs_human_review        NUMBER(1), '
            || 'citation_count            NUMBER(10) DEFAULT 0 NOT NULL, '
            || 'elapsed_ms                NUMBER(12, 3), '
            || 'error_stage               VARCHAR2(128), '
            || 'error_type                VARCHAR2(128), '
            || 'model_id                  VARCHAR2(256), '
            || 'conversation_id           VARCHAR2(64), '
            || 'message_id                VARCHAR2(64), '
            || 'stages_json               JSON, '
            || 'citations_json            JSON, '
            || 'created_at                TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_run_history_surface_ck CHECK (surface IN (''search'', ''chat'')), '
            || 'CONSTRAINT rag_run_history_status_ck CHECK (status IN (''success'', ''blocked'', ''error'')), '
            || 'CONSTRAINT rag_run_history_verification_ck '
            || 'CHECK (verification IS NULL OR verification IN (''verified'', ''partial'', ''unverified'')) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_RUN_HISTORY_CREATED_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_run_history_created_idx '
            || 'ON rag_run_history (created_at DESC, run_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_RUN_HISTORY_OWNER_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_run_history_owner_idx '
            || 'ON rag_run_history (user_id_hash, created_at DESC)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_RUN_HISTORY_CONVERSATION_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_run_history_conversation_idx '
            || 'ON rag_run_history (conversation_id)';
    END IF;
END;
/

-- migration: 20261015_003_run_history_conversation_idx
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_RUN_HISTORY_CONVERSATION_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_run_history_conversation_idx '
            || 'ON rag_run_history (conversation_id)';
    END IF;
END;
/

-- migration: 20261015_004_ingestion_job_progress
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_INGESTION_JOBS' AND column_name = 'PROGRESS_JSON';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_ingestion_jobs ADD (progress_json CLOB)';
    END IF;
END;
/

-- migration: 20261016_001_retire_evaluation_compare
DECLARE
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
/

-- migration: 20261016_003_document_categories
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_DOCUMENT_CATEGORIES';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_document_categories ( '
            || 'category_id     VARCHAR2(64) PRIMARY KEY, '
            || 'parent_id       VARCHAR2(64), '
            || 'category_level  NUMBER(1) NOT NULL, '
            || 'name            VARCHAR2(200 CHAR) NOT NULL, '
            || 'sort_order      NUMBER(10) DEFAULT 0 NOT NULL, '
            || 'created_at      TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'updated_at      TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_document_categories_level_ck CHECK (category_level BETWEEN 1 AND 3), '
            || 'CONSTRAINT rag_document_categories_parent_fk FOREIGN KEY (parent_id) REFERENCES rag_document_categories (category_id) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_DOCUMENT_CATEGORIES_NAME_UX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE UNIQUE INDEX rag_document_categories_name_ux '
            || 'ON rag_document_categories (NVL(parent_id, ''-''), name)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_DOCUMENT_CATEGORIES_PARENT_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_document_categories_parent_idx '
            || 'ON rag_document_categories (parent_id, sort_order)';
    END IF;
END;
/

-- migration: 20261018_001_support_guide_embeddings
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_SUPPORT_GUIDE_EMBEDDINGS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_support_guide_embeddings ( '
            || 'guide_id         VARCHAR2(64) NOT NULL, '
            || 'revision         NUMBER(19) NOT NULL, '
            || 'model_id         VARCHAR2(256) NOT NULL, '
            || 'dimension        NUMBER(10) NOT NULL, '
            || 'examples_sha256  CHAR(64) NOT NULL, '
            || 'vectors_json     CLOB NOT NULL, '
            || 'created_at       TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_support_guide_embeddings_pk PRIMARY KEY (guide_id, revision), '
            || 'CONSTRAINT rag_support_guide_embeddings_rev_fk FOREIGN KEY (guide_id, revision) '
            || 'REFERENCES rag_support_guide_revisions (guide_id, revision) ON DELETE CASCADE '
            || ')';
    END IF;
END;
/

-- migration: 20261018_002_message_answer_notice
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_MESSAGES' AND column_name = 'ANSWER_NOTICE';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_messages ADD (answer_notice CLOB)';
    END IF;
END;
/

-- migration: 20261018_003_answer_record_notice
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_ANSWER_RECORDS' AND column_name = 'ANSWER_NOTICE';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_answer_records ADD (answer_notice CLOB)';
    END IF;
END;
/

-- migration: 20261018_004_support_guide_schema_v2
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_SUPPORT_GUIDES';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE q'[UPDATE rag_support_guides SET draft_json = JSON_TRANSFORM(draft_json, SET '$.schema_version' = 2) WHERE JSON_VALUE(draft_json, '$.schema_version' RETURNING NUMBER) = 1]';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_SUPPORT_GUIDE_REVISIONS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE q'[UPDATE rag_support_guide_revisions SET content_json = JSON_TRANSFORM(content_json, SET '$.schema_version' = 2) WHERE JSON_VALUE(content_json, '$.schema_version' RETURNING NUMBER) = 1]';
    END IF;
    COMMIT;
END;
/

-- migration: 20261019_001_restore_document_classification
DECLARE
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
            TO_DATE(CASE WHEN REGEXP_LIKE(JSON_VALUE(effective_period, '$.effective_from'), '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') THEN JSON_VALUE(effective_period, '$.effective_from') END DEFAULT NULL ON CONVERSION ERROR, 'YYYY-MM-DD') AS period_from,
            TO_DATE(CASE WHEN REGEXP_LIKE(JSON_VALUE(effective_period, '$.effective_to'), '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') THEN JSON_VALUE(effective_period, '$.effective_to') END DEFAULT NULL ON CONVERSION ERROR, 'YYYY-MM-DD') AS period_to,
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
/

-- migration: 20261019_002_document_cleanups
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_DOCUMENT_CLEANUPS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_document_cleanups ( '
            || 'cleanup_id      VARCHAR2(64) PRIMARY KEY, '
            || 'document_id     VARCHAR2(64) NOT NULL, '
            || 'file_name       VARCHAR2(512) NOT NULL, '
            || 'tenant_id_hash  CHAR(64), '
            || 'user_id_hash    CHAR(64), '
            || 'targets         JSON NOT NULL, '
            || 'attempt_count   NUMBER(10) DEFAULT 0 NOT NULL, '
            || 'last_error_type VARCHAR2(128), '
            || 'created_at      TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'updated_at      TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_DOCUMENT_CLEANUPS_DOCUMENT_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_document_cleanups_document_idx '
            || 'ON rag_document_cleanups (document_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_DOCUMENT_CLEANUPS_UPDATED_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_document_cleanups_updated_idx '
            || 'ON rag_document_cleanups (updated_at)';
    END IF;
END;
/

-- migration: 20261019_003_structured_records_jsonl_profiles
DECLARE
    TYPE t_names IS TABLE OF VARCHAR2(261);
    v_targets t_names := t_names('RAG_DOCUMENTS.PROCESSING_CONFIG', 'RAG_DOCUMENT_RECIPES.PROCESSING_CONFIG', 'RAG_KNOWLEDGE_BASES.RETRIEVAL_CONFIG', 'RAG_INGESTION_JOBS.SETTINGS_OVERRIDES', 'RAG_CHUNK_SETS.RECIPE_SUBSET', 'RAG_DOCUMENT_EXTRACTIONS.RECIPE_SUBSET');
    v_recipes t_names := t_names('RAG_DOCUMENTS.PROCESSING_CONFIG', 'RAG_DOCUMENT_RECIPES.PROCESSING_CONFIG');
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
            v_expr := 'REPLACE(' || v_expr || ', ''"csv_to_json"'', ''"csv_to_jsonl"'')';
            v_expr := 'REPLACE(' || v_expr || ', ''"excel_to_json"'', ''"excel_to_jsonl"'')';
            v_expr := 'REPLACE(' || v_expr || ', ''"csv_to_json_format"'', ''"csv_to_jsonl_format"'')';
            v_expr := 'REPLACE(' || v_expr || ', ''"excel_to_json_format"'', ''"excel_to_jsonl_format"'')';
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
                || ', SET ''$.chunk_delimiter'' = ''\n\n'')')
                || ' WHERE ' || v_column || ' IS NOT NULL'
                || ' AND JSON_VALUE(' || v_json || ', ''$.chunking_strategy'')'
                || ' = ''fixed_delimiter'''
                || ' AND JSON_VALUE(' || v_json || ', ''$.chunk_delimiter'') IS NULL';
            COMMIT;
        END IF;
    END LOOP;
END;
/

-- migration: 20261019_010_message_attachments
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_MESSAGES' AND column_name = 'ATTACHMENTS_JSON';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_messages ADD (attachments_json CLOB)';
    END IF;
END;
/

-- migration: 20261021_001_answer_prompt_placeholders
UPDATE RAG_ANSWER_PROMPTS
SET CONTENT = REPLACE(REPLACE(CONTENT,
    '{{images}}', '{{answer_context}}'),
    '{{image_metadata}}', '{{evidence_metadata}}')
WHERE PROMPT_KEY = 'vlm_answer';

-- migration: 20261021_002_document_delete_fk_indexes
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

-- migration: 20261022_001_cited_evidence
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

-- migration: 20261027_001_raptor_prompt_consolidation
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

-- migration: 20261028_001_language_pack_releases
CREATE TABLE rag_language_pack_releases (
    release_id VARCHAR2(64) PRIMARY KEY,
    version NUMBER(19) NOT NULL UNIQUE,
    effective_json JSON NOT NULL,
    content_hash VARCHAR2(64) NOT NULL,
    ingest_hash VARCHAR2(64) NOT NULL,
    published_at TIMESTAMP WITH TIME ZONE NOT NULL,
    published_by VARCHAR2(256),
    previous_id VARCHAR2(64),
    restored_from VARCHAR2(64),
    change_note VARCHAR2(2000),
    CONSTRAINT rag_lang_release_version_ck CHECK (version >= 1),
    CONSTRAINT rag_lang_release_previous_fk FOREIGN KEY (previous_id)
        REFERENCES rag_language_pack_releases (release_id),
    CONSTRAINT rag_lang_release_restore_fk FOREIGN KEY (restored_from)
        REFERENCES rag_language_pack_releases (release_id)
);
CREATE TABLE rag_language_pack_state (
    singleton_id NUMBER(1) PRIMARY KEY,
    draft_revision NUMBER(19) NOT NULL,
    draft_effective_json JSON NOT NULL,
    current_release_id VARCHAR2(64),
    CONSTRAINT rag_lang_state_singleton_ck CHECK (singleton_id = 1),
    CONSTRAINT rag_lang_state_revision_ck CHECK (draft_revision >= 1),
    CONSTRAINT rag_lang_state_current_fk FOREIGN KEY (current_release_id)
        REFERENCES rag_language_pack_releases (release_id)
);
CREATE INDEX rag_lang_release_previous_idx ON rag_language_pack_releases (previous_id);
CREATE INDEX rag_lang_release_restore_idx ON rag_language_pack_releases (restored_from);
CREATE INDEX rag_lang_state_current_idx ON rag_language_pack_state (current_release_id);

-- migration: 20261028_002_language_pack_artifacts
DECLARE v_count NUMBER; BEGIN
                SELECT COUNT(*) INTO v_count FROM user_tab_columns
                WHERE table_name = 'RAG_INGESTION_JOBS' AND column_name = 'LANGUAGE_PACK_RELEASE_ID';
                IF v_count = 0 THEN EXECUTE IMMEDIATE
                    'ALTER TABLE RAG_INGESTION_JOBS ADD (LANGUAGE_PACK_RELEASE_ID VARCHAR2(64))'; END IF;
            END;
            /
DECLARE v_count NUMBER; BEGIN
                SELECT COUNT(*) INTO v_count FROM user_tab_columns
                WHERE table_name = 'RAG_CHUNK_SETS' AND column_name = 'LANGUAGE_PACK_RELEASE_ID';
                IF v_count = 0 THEN EXECUTE IMMEDIATE
                    'ALTER TABLE RAG_CHUNK_SETS ADD (LANGUAGE_PACK_RELEASE_ID VARCHAR2(64))'; END IF;
            END;
            /
DECLARE v_count NUMBER; BEGIN
                SELECT COUNT(*) INTO v_count FROM user_tab_columns
                WHERE table_name = 'RAG_CHUNK_SETS' AND column_name = 'LANGUAGE_PACK_INGEST_HASH';
                IF v_count = 0 THEN EXECUTE IMMEDIATE
                    'ALTER TABLE RAG_CHUNK_SETS ADD (LANGUAGE_PACK_INGEST_HASH VARCHAR2(64))'; END IF;
            END;
            /
DECLARE v_count NUMBER; BEGIN
                SELECT COUNT(*) INTO v_count FROM user_tab_columns
                WHERE table_name = 'RAG_CHUNK_SETS' AND column_name = 'LANGUAGE_PACK_JOB_ID';
                IF v_count = 0 THEN EXECUTE IMMEDIATE
                    'ALTER TABLE RAG_CHUNK_SETS ADD (LANGUAGE_PACK_JOB_ID VARCHAR2(64))'; END IF;
            END;
            /
DECLARE v_count NUMBER; BEGIN
                SELECT COUNT(*) INTO v_count FROM user_tab_columns
                WHERE table_name = 'RAG_CHUNK_SETS' AND column_name = 'LANGUAGE_PACK_BUILT_AT';
                IF v_count = 0 THEN EXECUTE IMMEDIATE
                    'ALTER TABLE RAG_CHUNK_SETS ADD (LANGUAGE_PACK_BUILT_AT TIMESTAMP WITH TIME ZONE)'; END IF;
            END;
            /
DECLARE v_count NUMBER; BEGIN
            SELECT COUNT(*) INTO v_count FROM user_constraints
            WHERE constraint_name = 'RAG_INGEST_JOB_LANG_RELEASE_FK';
            IF v_count = 0 THEN EXECUTE IMMEDIATE
                'ALTER TABLE RAG_INGESTION_JOBS ADD CONSTRAINT RAG_INGEST_JOB_LANG_RELEASE_FK '
                || 'FOREIGN KEY (LANGUAGE_PACK_RELEASE_ID) '
                || 'REFERENCES RAG_LANGUAGE_PACK_RELEASES (RELEASE_ID)'; END IF;
        END;
        /
DECLARE v_count NUMBER; BEGIN
            SELECT COUNT(*) INTO v_count FROM user_constraints
            WHERE constraint_name = 'RAG_CHUNK_SET_LANG_RELEASE_FK';
            IF v_count = 0 THEN EXECUTE IMMEDIATE
                'ALTER TABLE RAG_CHUNK_SETS ADD CONSTRAINT RAG_CHUNK_SET_LANG_RELEASE_FK '
                || 'FOREIGN KEY (LANGUAGE_PACK_RELEASE_ID) '
                || 'REFERENCES RAG_LANGUAGE_PACK_RELEASES (RELEASE_ID)'; END IF;
        END;
        /

-- migration: 20261029_001_retire_query_history
BEGIN
    EXECUTE IMMEDIATE 'DROP TABLE rag_query_history PURGE';
EXCEPTION
    WHEN OTHERS THEN
        IF SQLCODE != -942 THEN
            RAISE;
        END IF;
END;
/

-- migration: 20261101_001_native_hybrid
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tab_columns
    WHERE table_name = 'RAG_CHUNKS' AND column_name = 'HYBRID_PAYLOAD';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_chunks ADD (hybrid_payload JSON)';
    END IF;
END;
/

UPDATE rag_chunks SET hybrid_payload = JSON_OBJECT(
    'text' VALUE search_text,
    'embedding' VALUE JSON(VECTOR_SERIALIZE(embedding RETURNING CLOB))
    ABSENT ON NULL RETURNING JSON
) WHERE hybrid_payload IS NULL;

DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM ctx_user_preferences
    WHERE pre_name = 'RAG_CHUNKS_HYBRID_PREF';
    IF v_count = 0 THEN
        DBMS_VECTOR_CHAIN.CREATE_PREFERENCE(
            'RAG_CHUNKS_HYBRID_PREF', DBMS_VECTOR_CHAIN.VECTORIZER,
            JSON('{"vector_idxtype":"hnsw","distance":"COSINE","paths":[{"type":"VECTOR","path_list":["$.embedding"]}]}')
        );
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tab_columns
    WHERE table_name = 'RAG_CHUNKS' AND column_name = 'HYBRID_PAYLOAD';
    IF v_count = 1 THEN
        EXECUTE IMMEDIATE q'~CREATE OR REPLACE TRIGGER RAG_CHUNKS_HYBRID_SYNC
BEFORE INSERT OR UPDATE ON rag_chunks FOR EACH ROW
BEGIN
    SELECT JSON_OBJECT(
        'text' VALUE :NEW.search_text,
        'embedding' VALUE JSON(VECTOR_SERIALIZE(:NEW.embedding RETURNING CLOB))
        ABSENT ON NULL RETURNING JSON
    ) INTO :NEW.hybrid_payload FROM dual;
END;~';
    END IF;
END;
/

-- migration: 20261101_002_native_hybrid_ivf
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_indexes
    WHERE index_name = 'RAG_CHUNKS_HYBRID_IDX';
    IF v_count = 1 THEN
        EXECUTE IMMEDIATE 'DROP INDEX RAG_CHUNKS_HYBRID_IDX FORCE';
    END IF;
    SELECT COUNT(*) INTO v_count FROM ctx_user_preferences
    WHERE pre_name = 'RAG_CHUNKS_HYBRID_PREF';
    IF v_count = 1 THEN
        DBMS_VECTOR_CHAIN.DROP_PREFERENCE('RAG_CHUNKS_HYBRID_PREF');
    END IF;
END;
/

DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM ctx_user_preferences
    WHERE pre_name = 'RAG_CHUNKS_HYBRID_PREF';
    IF v_count = 0 THEN
        DBMS_VECTOR_CHAIN.CREATE_PREFERENCE(
            'RAG_CHUNKS_HYBRID_PREF', DBMS_VECTOR_CHAIN.VECTORIZER,
            JSON('{"vector_idxtype":"ivf","distance":"COSINE","paths":[{"type":"VECTOR","path_list":["$.embedding"]}]}')
        );
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tab_columns
    WHERE table_name = 'RAG_CHUNKS' AND column_name = 'HYBRID_PAYLOAD';
    IF v_count = 1 THEN
        EXECUTE IMMEDIATE q'~CREATE OR REPLACE TRIGGER RAG_CHUNKS_HYBRID_SYNC
BEFORE INSERT OR UPDATE ON rag_chunks FOR EACH ROW
BEGIN
    SELECT JSON_OBJECT(
        'text' VALUE :NEW.search_text,
        'embedding' VALUE JSON(VECTOR_SERIALIZE(:NEW.embedding RETURNING CLOB))
        ABSENT ON NULL RETURNING JSON
    ) INTO :NEW.hybrid_payload FROM dual;
END;~';
    END IF;
END;
/

-- migration: 20261101_004_native_hybrid_sync_columns
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM ctx_user_preferences
    WHERE pre_name = 'RAG_CHUNKS_HYBRID_PREF';
    IF v_count = 0 THEN
        DBMS_VECTOR_CHAIN.CREATE_PREFERENCE(
            'RAG_CHUNKS_HYBRID_PREF', DBMS_VECTOR_CHAIN.VECTORIZER,
            JSON('{"vector_idxtype":"ivf","distance":"COSINE","paths":[{"type":"VECTOR","path_list":["$.embedding"]}]}')
        );
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tab_columns
    WHERE table_name = 'RAG_CHUNKS' AND column_name = 'HYBRID_PAYLOAD';
    IF v_count = 1 THEN
        EXECUTE IMMEDIATE q'~CREATE OR REPLACE TRIGGER RAG_CHUNKS_HYBRID_SYNC
BEFORE INSERT OR UPDATE ON rag_chunks FOR EACH ROW
BEGIN
    IF INSERTING OR UPDATING('SEARCH_TEXT') OR UPDATING('EMBEDDING') THEN
    SELECT JSON_OBJECT(
        'text' VALUE :NEW.search_text,
        'embedding' VALUE JSON(VECTOR_SERIALIZE(:NEW.embedding RETURNING CLOB))
        ABSENT ON NULL RETURNING JSON
    ) INTO :NEW.hybrid_payload FROM dual;
    END IF;
END;~';
    END IF;
END;
/

-- migration: 20261101_003_native_hybrid_scope
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_NATIVE_SEARCH_SCOPES';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE q'~CREATE TABLE rag_native_search_scopes (
    chunk_set_id VARCHAR2(64) PRIMARY KEY,
    native_scope_id NUMBER GENERATED ALWAYS AS IDENTITY UNIQUE,
    CONSTRAINT RAG_NATIVE_SCOPE_CHUNK_SET_FK FOREIGN KEY (chunk_set_id)
        REFERENCES rag_chunk_sets(chunk_set_id) ON DELETE CASCADE
)~';
    END IF;
END;
/

DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tab_columns
    WHERE table_name = 'RAG_CHUNKS' AND column_name = 'NATIVE_SCOPE_ID';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_chunks ADD (native_scope_id NUMBER)';
    END IF;
END;
/

INSERT INTO rag_native_search_scopes (chunk_set_id)
SELECT cs.chunk_set_id FROM rag_chunk_sets cs WHERE NOT EXISTS (
    SELECT 1 FROM rag_native_search_scopes s WHERE s.chunk_set_id = cs.chunk_set_id
);

UPDATE rag_chunks c SET native_scope_id = (
    SELECT s.native_scope_id FROM rag_native_search_scopes s WHERE s.chunk_set_id = c.chunk_set_id
) WHERE c.chunk_set_id IS NOT NULL AND c.native_scope_id IS NULL;

DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_CHUNKS_NATIVE_SCOPE_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'CREATE INDEX RAG_CHUNKS_NATIVE_SCOPE_IDX ON rag_chunks(native_scope_id)';
    END IF;
END;
/

BEGIN
    EXECUTE IMMEDIATE q'~CREATE OR REPLACE TRIGGER RAG_CHUNKS_NATIVE_SCOPE_SYNC
BEFORE INSERT OR UPDATE OF chunk_set_id, native_scope_id ON rag_chunks FOR EACH ROW
DECLARE
    v_known_set NUMBER;
BEGIN
    IF :NEW.chunk_set_id IS NULL THEN
        :NEW.native_scope_id := NULL;
    ELSE
        SELECT COUNT(*) INTO v_known_set FROM rag_chunk_sets
        WHERE chunk_set_id = :NEW.chunk_set_id;
        IF v_known_set = 0 THEN
            :NEW.native_scope_id := NULL;
            RETURN;
        END IF;
        BEGIN
            SELECT native_scope_id INTO :NEW.native_scope_id FROM rag_native_search_scopes
            WHERE chunk_set_id = :NEW.chunk_set_id;
        EXCEPTION WHEN NO_DATA_FOUND THEN
            BEGIN
                INSERT INTO rag_native_search_scopes (chunk_set_id) VALUES (:NEW.chunk_set_id)
                RETURNING native_scope_id INTO :NEW.native_scope_id;
            EXCEPTION WHEN DUP_VAL_ON_INDEX THEN
                SELECT native_scope_id INTO :NEW.native_scope_id FROM rag_native_search_scopes
                WHERE chunk_set_id = :NEW.chunk_set_id;
            END;
        END;
    END IF;
END;~';
END;
/

-- migration: 20261102_002_native_missing_scopes
INSERT INTO rag_native_search_scopes (chunk_set_id)
SELECT cs.chunk_set_id FROM rag_chunk_sets cs
WHERE EXISTS (
    SELECT 1 FROM rag_chunks c
    WHERE c.chunk_set_id = cs.chunk_set_id AND c.native_scope_id IS NULL
) AND NOT EXISTS (
    SELECT 1 FROM rag_native_search_scopes s WHERE s.chunk_set_id = cs.chunk_set_id
);

UPDATE rag_chunks c SET native_scope_id = (
    SELECT s.native_scope_id FROM rag_native_search_scopes s WHERE s.chunk_set_id = c.chunk_set_id
) WHERE c.native_scope_id IS NULL AND EXISTS (
    SELECT 1 FROM rag_native_search_scopes s
    JOIN rag_chunk_sets cs ON cs.chunk_set_id = s.chunk_set_id
    WHERE s.chunk_set_id = c.chunk_set_id
);

-- migration: 20261102_003_native_text_search_only
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM ctx_user_index_values
    WHERE ixv_index_name = 'RAG_CHUNKS_HYBRID_IDX'
      AND ixv_class = 'SECTION_GROUP' AND ixv_attribute = 'RANGE_SEARCH_ENABLE'
      AND ixv_value IS NOT NULL;
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'DROP INDEX RAG_CHUNKS_HYBRID_IDX FORCE';
    END IF;
END;
/

-- migration: 20261102_004_native_index_maintenance
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_NATIVE_INDEX_MAINTENANCE';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE RAG_NATIVE_INDEX_MAINTENANCE ( '
            || 'state_key VARCHAR2(64) PRIMARY KEY, '
            || 'lease_owner VARCHAR2(128), '
            || 'lease_token VARCHAR2(32), '
            || 'lease_until TIMESTAMP WITH TIME ZONE, '
            || 'next_attempt_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'attempt_count NUMBER(10) DEFAULT 0 NOT NULL, '
            || 'bootstrap_requested NUMBER(1) DEFAULT 0 NOT NULL, '
            || 'last_error_type VARCHAR2(128), '
            || 'last_completed_at TIMESTAMP WITH TIME ZONE, '
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_NATIVE_INDEX_EVENTS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE RAG_NATIVE_INDEX_EVENTS ( '
            || 'event_id VARCHAR2(32) PRIMARY KEY, '
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_NATIVE_INDEX_EVENTS_TIME';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX RAG_NATIVE_INDEX_EVENTS_TIME ON RAG_NATIVE_INDEX_EVENTS (created_at, event_id)';
    END IF;
END;
/

BEGIN
    EXECUTE IMMEDIATE q'~CREATE OR REPLACE TRIGGER RAG_CHUNKS_NATIVE_MAINT
FOR DELETE OR UPDATE ON rag_chunks
COMPOUND TRIGGER
    v_dirty BOOLEAN := FALSE;
    BEFORE EACH ROW IS
    BEGIN
        IF (DELETING OR UPDATING('SEARCH_TEXT') OR UPDATING('EMBEDDING')
            OR UPDATING('HYBRID_PAYLOAD')) AND :OLD.embedding IS NOT NULL THEN
            v_dirty := TRUE;
        END IF;
    END BEFORE EACH ROW;
    AFTER STATEMENT IS
    BEGIN
        IF v_dirty THEN
            INSERT INTO RAG_NATIVE_INDEX_EVENTS (event_id) VALUES (RAWTOHEX(SYS_GUID()));
        END IF;
    END AFTER STATEMENT;
END;~';
END;
/

MERGE INTO RAG_NATIVE_INDEX_MAINTENANCE s
USING (SELECT 'hybrid_vectors' state_key FROM dual) v ON (s.state_key=v.state_key)
WHEN NOT MATCHED THEN INSERT (state_key) VALUES (v.state_key);

INSERT INTO RAG_NATIVE_INDEX_EVENTS (event_id)
SELECT RAWTOHEX(SYS_GUID()) FROM RAG_NATIVE_INDEX_MAINTENANCE
WHERE state_key='hybrid_vectors' AND bootstrap_requested=0;

UPDATE RAG_NATIVE_INDEX_MAINTENANCE SET bootstrap_requested=1
WHERE state_key='hybrid_vectors' AND bootstrap_requested=0;

-- migration: 20261102_006_recipe_version_log
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_RECIPE_VERSION_LOG';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_recipe_version_log ( '
            || 'log_id                    VARCHAR2(64) PRIMARY KEY, '
            || 'document_id               VARCHAR2(64) NOT NULL, '
            || 'recipe_id                 VARCHAR2(64) NOT NULL, '
            || 'chunk_set_id              VARCHAR2(64) NOT NULL, '
            || 'parent_chunk_set_id       VARCHAR2(64), '
            || 'operation                 VARCHAR2(16) NOT NULL, '
            || 'source_sha256             CHAR(64), '
            || 'extraction_recipe_id      VARCHAR2(64), '
            || 'chunk_set_input_id        VARCHAR2(64), '
            || 'recipe_revision           NUMBER(10), '
            || 'language_pack_release_id  VARCHAR2(64), '
            || 'language_pack_ingest_hash VARCHAR2(64), '
            || 'chunk_count               NUMBER(10) NOT NULL, '
            || 'job_id                    VARCHAR2(64), '
            || 'activated_at              TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_recipe_version_log_op_ck '
            || 'CHECK (operation IN (''INITIAL'', ''REPROCESS'', ''ROLLBACK'')), '
            || 'CONSTRAINT rag_recipe_version_log_doc_fk '
            || 'FOREIGN KEY (document_id) REFERENCES rag_documents (document_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_recipe_version_log_rcp_fk '
            || 'FOREIGN KEY (recipe_id) REFERENCES rag_document_recipes (recipe_id) ON DELETE CASCADE '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_RECIPE_VERSION_LOG_RCP_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_recipe_version_log_rcp_idx '
            || 'ON rag_recipe_version_log (recipe_id, activated_at DESC)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_RECIPE_VERSION_LOG_DOC_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_recipe_version_log_doc_idx '
            || 'ON rag_recipe_version_log (document_id)';
    END IF;
END;
/

-- migration: 20261102_007_chunk_set_retired_at
DECLARE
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
/

-- migration: 20261102_008_document_extraction_revisions
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_DOCUMENT_EXTRACTION_REVISIONS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_document_extraction_revisions ( '
            || 'recipe_id                  VARCHAR2(64) NOT NULL, '
            || 'revision_no                NUMBER(10) NOT NULL, '
            || 'parent_revision_no         NUMBER(10), '
            || 'base_revision_no           NUMBER(10) NOT NULL, '
            || 'restored_from_revision_no  NUMBER(10), '
            || 'revision_kind              VARCHAR2(16) NOT NULL, '
            || 'extraction_recipe_id       VARCHAR2(64) NOT NULL, '
            || 'parse_extraction_recipe_id VARCHAR2(64) NOT NULL, '
            || 'changed_element_count      NUMBER(10) DEFAULT 0 NOT NULL, '
            || 'extraction_json            JSON NOT NULL, '
            || 'created_at                 TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_doc_ext_rev_pk PRIMARY KEY (recipe_id, revision_no), '
            || 'CONSTRAINT rag_doc_ext_rev_recipe_fk FOREIGN KEY (recipe_id) '
            || 'REFERENCES rag_document_recipes (recipe_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_doc_ext_rev_kind_ck '
            || 'CHECK (revision_kind IN (''PARSED'', ''EDITED'', ''RESTORED'')) '
            || ')';
    END IF;
END;
/

-- migration: 20261102_4171_document_section_revisions
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_DOCUMENT_SECTION_REVISIONS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_document_section_revisions ( '
            || 'document_id                VARCHAR2(64) NOT NULL, '
            || 'revision_no                NUMBER(19) NOT NULL, '
            || 'parent_revision_no         NUMBER(19), '
            || 'restored_from_revision_no  NUMBER(19), '
            || 'revision_kind              VARCHAR2(16) NOT NULL, '
            || 'base_extraction_recipe_id  VARCHAR2(64), '
            || 'base_outline_sha256        VARCHAR2(64), '
            || 'changed_section_count      NUMBER(10) DEFAULT 0 NOT NULL, '
            || 'sections_json              JSON NOT NULL, '
            || 'created_at                 TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_doc_sec_rev_pk PRIMARY KEY (document_id, revision_no), '
            || 'CONSTRAINT rag_doc_sec_rev_document_fk FOREIGN KEY (document_id) '
            || 'REFERENCES rag_documents (document_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_doc_sec_rev_kind_ck '
            || 'CHECK (revision_kind IN (''EXTRACTED'', ''EDITED'', ''RESTORED'', ''RESET'')) '
            || ')';
    END IF;
END;
/

-- migration: 20261103_4208_evaluation_job_case_results
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_EVALUATION_JOB_CASE_RESULTS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_evaluation_job_case_results ( '
            || 'job_id                   VARCHAR2(64) NOT NULL, '
            || 'pass_index               NUMBER(1) NOT NULL, '
            || 'case_index               NUMBER(10) NOT NULL, '
            || 'case_id                  VARCHAR2(200 CHAR) NOT NULL, '
            || 'search_answer_profile_id VARCHAR2(128), '
            || 'result_json              JSON NOT NULL, '
            || 'created_at               TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_evaluation_job_case_results_pk PRIMARY KEY (job_id, pass_index, case_index), '
            || 'CONSTRAINT rag_evaluation_job_case_results_job_fk FOREIGN KEY (job_id) '
            || 'REFERENCES rag_evaluation_jobs (job_id) ON DELETE CASCADE '
            || ')';
    END IF;
END;
/

-- migration: 20261103_4212_evaluation_source_workbooks
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_EVALUATION_SOURCE_WORKBOOKS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_evaluation_source_workbooks ( '
            || 'workbook_id         VARCHAR2(64) PRIMARY KEY, '
            || 'tenant_id_hash      VARCHAR2(64), '
            || 'user_id_hash        VARCHAR2(64), '
            || 'file_name           VARCHAR2(512 CHAR) NOT NULL, '
            || 'content_sha256      VARCHAR2(64) NOT NULL, '
            || 'byte_size           NUMBER(12) NOT NULL, '
            || 'object_storage_path VARCHAR2(1024 CHAR) NOT NULL, '
            || 'created_at          TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_EVALUATION_SOURCE_WORKBOOKS_OWNER_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_evaluation_source_workbooks_owner_idx '
            || 'ON rag_evaluation_source_workbooks (tenant_id_hash, user_id_hash, content_sha256)';
    END IF;
END;
/

DECLARE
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
/

-- migration: 20261105_4396_evaluation_testsets
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_EVALUATION_TESTSETS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_evaluation_testsets ( '
            || 'draft_id VARCHAR2(64) PRIMARY KEY, '
            || 'tenant_id_hash VARCHAR2(64), '
            || 'user_id_hash VARCHAR2(64) NOT NULL, '
            || 'name VARCHAR2(200 CHAR) NOT NULL, '
            || 'revision NUMBER(10) NOT NULL, '
            || 'item_count NUMBER(10) NOT NULL, '
            || 'confirmed_count NUMBER(10) NOT NULL, '
            || 'draft_json JSON NOT NULL, '
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_EVALUATION_TESTSETS_OWNER_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_evaluation_testsets_owner_idx '
            || 'ON rag_evaluation_testsets (tenant_id_hash, user_id_hash, updated_at DESC)';
    END IF;
END;
/

-- migration: 20261107_4185_drop_document_preprocess_artifact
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

-- migration: 20261108_4617_drop_document_extraction_processing_config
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

-- migration: 20261109_4666_language_pack_retired_question_cues
BEGIN
  NULL; -- clause_split_chars,condition_cues,contrast_clause_endings,done_state_verbs,means_cues,observed_state_cues,passive_state_endings,tried_action_cues,uncertainty_cues,wish_endings,withdrawn_cues
END;
/

-- migration: 20261109_4712_answer_prompt_reading_rules
UPDATE RAG_ANSWER_PROMPTS
SET CONTENT = REPLACE(CONTENT,
    '{{answer_context}}', '{{reading_rules}}' || CHR(10) || CHR(10) || '{{answer_context}}')
WHERE PROMPT_KEY = 'vlm_answer' AND INSTR(CONTENT, '{{reading_rules}}') = 0;

-- migration: 20261109_4714_language_pack_retired_answer_checks
BEGIN
  NULL; -- abolish_particles,abolish_words,abolished_forms,answer_warning_template,cause_gap,completion_negations,evidence_id_labels,field_label_followers,guarantee_endings,guarantee_exceptions,guarantee_verbs,guide_check_cues,heading_bracket_pairs,heading_screen_words,marked_rules_section,marked_rules_section_note,marked_section,marked_section_note,match_claims,missing_request_template,navigation_residue_words,off_goal_gap,output_artifact_words,output_field_words,passage_note_template,passage_reason_labels,proviso_words,quote_operation_words,removed_section,removed_section_note,report_suffixes,screen_object_suffixes,speculation_words,subject_unconfirmed_gap,unsourced_section,unsourced_section_note,version_question_cues,version_units
END;
/

-- migration: 20261109_4668_language_pack_retired_unread_checks
BEGIN
  NULL; -- condition_adverb_kanji,condition_adverb_particles,condition_clause_nouns,condition_link,condition_range_particles,condition_sentence_endings,condition_strip_particles,condition_suffix,condition_template,condition_time_followers,condition_time_nouns,condition_topic_particles,condition_trailing_particles,deletion_words,entry_action_words,feedback_split_words,feedback_strip_suffixes,link_negations,link_verbs,navigation_evidence_words,navigation_words,operation_audit_cues,place_particles,predicate_endings,screen_place_words,unexplained_words
END;
/

-- migration: 20261110_4668_language_pack_retired_evidence_tags
BEGIN
  NULL; -- aggregate_value_words,amount_units,button_words,closing_quote_chars,completion_connectors,completion_verbs,completion_words,condition_followers,condition_nouns,condition_preceders,constraint_words,detail_words,mixed_number_notation_cues,mode_condition_words,mode_topic_particles,press_words,process_mode_words
END;
/

-- migration: 20261110_4668_language_pack_retired_question_word_checks
BEGIN
  NULL; -- absence_words,action_request_endings,action_target_verbs,aggregation_words,answer_instruction_cues,answer_instruction_endings,basis_cues,cause_cues,cause_noun_question_endings,cause_noun_question_leads,cause_nouns,chain_connectors,change_verb_endings,change_verbs,change_wish_cues,change_words,changed_field_endings,changed_field_particles,choice_words,contrast_particles,count_cues,count_query_words,crag_definition_aspect_template,default_question_cues,default_text_cues,definition_cues,document_kind_chars,done_marks,enumeration_cues,error_clause_particle_exceptions,error_clause_particles,error_connectors,error_words,existential_locatives,existential_particles,existential_predicates,explicit_condition_cues,facet_impact_cues,facet_method_cues,facet_necessity_cues,facet_output_cues,facet_withdrawal_objects,facet_withdrawal_words,fetch_failure_cues,filter_words,focus_particles,generic_target_words,grouping_extra_words,grouping_suffixes,hidden_field_states,hidden_field_words,hypothesis_cues,list_action_words,list_execute_words,list_output_words,list_query_words,list_text_cues,list_words,manner_words,member_cues,member_subject_words,method_cues,native_operation_words,object_particles,object_suffixes,operation_section_words,operation_text_cues,output_format_words,parallel_connectors,past_markers,procedure_cues,question_final_particles,recipient_action_words,recipient_list_words,recipient_subject_words,request_cues,requested_action_words,requester_particles,requester_sides,requester_terms,requester_verbs,software_version_words,split_operation_words,step_action_words,step_condition_cues,step_number_closers,target_particles,target_stop_terms,topic_particles,update_words
END;
/

-- migration: 20261110_4749_language_pack_retired_crag_labels
BEGIN
  NULL; -- crag_missing_aspect_template,crag_quote_only_note,crag_refusal_summary,crag_unknown_aspect_template
END;
/

-- migration: 20261110_4782_generation_prompt_overrides
DELETE FROM RAG_ANSWER_PROMPTS
WHERE PROMPT_KEY IN (
    'vlm_answer',
    'generation.system',
    'generation.batchReading',
    'generation.assumptionSystem',
    'generation.evidenceReading',
    'generation.guideRules',
    'support_guide_draft.system',
    'support_guide_draft.instruction',
    'support_guide_conditions.system',
    'support_guide_conditions.answerChoice',
    'rule_selection.system',
    'rule_selection.instruction',
    'history_rewrite.system',
    'field_filter.system',
    'screen_linking.system',
    'article_catalog.documentSystem',
    'article_catalog.system',
    'article_catalog.refineSystem',
    'section_extraction.system'
);

-- migration: 20261110_4781_retire_evaluation_calibration
DECLARE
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
/

-- migration: 20261110_4781_retire_removed_answer_prompts
DELETE FROM rag_answer_prompts WHERE prompt_key IN ('evaluation.scope', 'evaluation.coverage', 'evaluation.claim', 'evaluation.evidenceCoverage', 'evaluation.absenceScope', 'crag.system', 'crag.template', 'routing.system', 'routing.template', 'expansion.system', 'expansion.template', 'generation.instruction', 'generation.plannedSystem');

-- migration: 20261110_4784_search_answer_profile_retired_fields
BEGIN
  NULL; -- query: max_anchors_per_document,support_guide_enabled / language_pack: answer_check_cues,answer_labels,evidence_cues,grounding_cues,question_cues,search_terms
END;
/

-- migration: 20261110_4784_language_pack_retired_unread
BEGIN
  NULL; -- alias_followers,alias_negations,alias_words,alternative_connectors,alternative_query_words,amount_scale_units,aspect_labels,attribute_particles,attribute_words,calendar_words,count_counters,current_subject_words,date_units,denial_endings,denial_verbs,denial_words,digit_count_units,digit_range_labels,era_letters,example_words,fact_counters,fiscal_year_units,hedge_words,inquiry_cues,key_words,normalization,numeric_rule_words,range_connectors,relevance_stop_terms,rule_condition_words,rule_denial_prefixes,source_qualifiers,user_subject_particles,user_subject_words
END;
/

-- migration: 20261110_4782_remove_raptor
DELETE FROM rag_chunks
WHERE JSON_VALUE(metadata_json, '$.raptor_summary') = 'true';

DELETE FROM rag_answer_prompts
WHERE prompt_key IN ('raptor_summary_system', 'raptor_summary_archived');

-- migration: 20261110_4799_search_answer_profile_runtime_rules
UPDATE rag_search_answer_profile_knowledge
SET payload_json = JSON_TRANSFORM(payload_json, REMOVE '$.rules'),
    revision = revision + 1,
    updated_at = SYSTIMESTAMP
WHERE kind = 'runtime_knowledge'
  AND JSON_EXISTS(payload_json, '$.rules');

-- migration: 20261110_4811_evaluation_job_visibility
DECLARE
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
/

-- migration: 20261110_4793_document_summaries
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_DOCUMENT_SUMMARIES';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_document_summaries ( '
            || 'document_id      VARCHAR2(64) NOT NULL, '
            || 'status           VARCHAR2(16) NOT NULL, '
            || 'summary_text     CLOB, '
            || 'topics_json      JSON, '
            || 'input_hash       VARCHAR2(64), '
            || 'input_truncated  NUMBER(1) DEFAULT 0 NOT NULL, '
            || 'input_chars      NUMBER(10), '
            || 'source_chars     NUMBER(10), '
            || 'chunk_set_id     VARCHAR2(64), '
            || 'failure_code     VARCHAR2(40), '
            || 'generating_since TIMESTAMP WITH TIME ZONE, '
            || 'generated_at     TIMESTAMP WITH TIME ZONE, '
            || 'updated_at       TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_document_summaries_pk PRIMARY KEY (document_id), '
            || 'CONSTRAINT rag_document_summaries_document_fk '
            || 'FOREIGN KEY (document_id) REFERENCES rag_documents (document_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_document_summaries_status_ck '
            || 'CHECK (status IN (''PENDING'', ''READY'', ''FAILED'')), '
            || 'CONSTRAINT rag_document_summaries_truncated_ck CHECK (input_truncated IN (0, 1)) '
            || ')';
    END IF;
END;
/

-- migration: 20261112_4955_chunk_document_index
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_CHUNKS_DOCUMENT_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_chunks_document_idx '
            || 'ON rag_chunks (document_id, chunk_index)';
    END IF;
END;
/

-- migration: 20261115_5107_approved_faq_fields
UPDATE rag_search_answer_profile_knowledge
SET payload_json = JSON_TRANSFORM(
    payload_json,
    REMOVE '$.direct_answer_enabled',
    REMOVE '$.semantic_index_cache',
    REMOVE '$.records[*].negative_questions',
    REMOVE '$.records[*].target_knowledge_base_ids',
    REMOVE '$.records[*].source_documents',
    REMOVE '$.records[*].approval'
),
    revision = revision + 1,
    updated_at = SYSTIMESTAMP
WHERE kind = 'approved_faq'
  AND (JSON_EXISTS(payload_json, '$.direct_answer_enabled')
   OR JSON_EXISTS(payload_json, '$.semantic_index_cache')
   OR JSON_EXISTS(payload_json, '$.records[*].negative_questions')
   OR JSON_EXISTS(payload_json, '$.records[*].target_knowledge_base_ids')
   OR JSON_EXISTS(payload_json, '$.records[*].source_documents')
   OR JSON_EXISTS(payload_json, '$.records[*].approval'));

-- migration: 20261115_5107_faq_answer_prompt
DELETE FROM RAG_ANSWER_PROMPTS
WHERE PROMPT_KEY = 'faq_answer.system';

-- migration: 20261117_5241_chunk_embeddings
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_CHUNK_EMBEDDINGS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_chunk_embeddings ( '
            || 'chunk_id  VARCHAR2(128) PRIMARY KEY, '
            || 'embedding VECTOR(1536, FLOAT32) NOT NULL, '
            || 'CONSTRAINT rag_chunk_embeddings_chunk_fk '
            || 'FOREIGN KEY (chunk_id) REFERENCES rag_chunks (chunk_id) ON DELETE CASCADE '
            || ') NOCOMPRESS';
    END IF;
END;
/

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

BEGIN
    EXECUTE IMMEDIATE q'~CREATE OR REPLACE TRIGGER RAG_CHUNKS_HYBRID_SYNC
BEFORE INSERT OR UPDATE ON rag_chunks FOR EACH ROW
BEGIN
    IF INSERTING OR UPDATING('SEARCH_TEXT') THEN
        SELECT JSON_OBJECT('text' VALUE :NEW.search_text,
        'embedding' VALUE JSON(VECTOR_SERIALIZE(e.embedding RETURNING CLOB))
        ABSENT ON NULL RETURNING JSON)
        INTO :NEW.hybrid_payload
        FROM dual LEFT JOIN rag_chunk_embeddings e ON e.chunk_id = :NEW.chunk_id;
    END IF;
END;~';
    EXECUTE IMMEDIATE q'~CREATE OR REPLACE TRIGGER RAG_CHUNK_EMBEDDINGS_HYBRID_SYNC
AFTER INSERT OR UPDATE ON rag_chunk_embeddings FOR EACH ROW
BEGIN
    UPDATE rag_chunks c SET c.hybrid_payload = JSON_OBJECT('text' VALUE c.search_text,
        'embedding' VALUE JSON(VECTOR_SERIALIZE(:NEW.embedding RETURNING CLOB))
        ABSENT ON NULL RETURNING JSON)
    WHERE c.chunk_id = :NEW.chunk_id;
END;~';
END;
/

BEGIN
    EXECUTE IMMEDIATE q'~CREATE OR REPLACE TRIGGER RAG_CHUNKS_NATIVE_MAINT
FOR DELETE OR UPDATE ON rag_chunks
COMPOUND TRIGGER
    v_dirty BOOLEAN := FALSE;
    BEFORE EACH ROW IS
    BEGIN
        IF NOT v_dirty
            AND (DELETING OR UPDATING('SEARCH_TEXT') OR UPDATING('HYBRID_PAYLOAD'))
            AND JSON_EXISTS(:OLD.hybrid_payload, '$.embedding') THEN
            v_dirty := TRUE;
        END IF;
    END BEFORE EACH ROW;
    AFTER STATEMENT IS
    BEGIN
        IF v_dirty THEN
            INSERT INTO RAG_NATIVE_INDEX_EVENTS (event_id) VALUES (RAWTOHEX(SYS_GUID()));
        END IF;
    END AFTER STATEMENT;
END;~';
END;
/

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
        EXECUTE IMMEDIATE 'CREATE INDEX rag_chunks_document_idx     ON rag_chunks (document_id, chunk_index, chunk_set_id, native_scope_id, chunk_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_ind_columns
    WHERE index_name = 'RAG_CHUNKS_NATIVE_SCOPE_IDX';
    IF v_count NOT IN (0, 4) THEN
        EXECUTE IMMEDIATE 'DROP INDEX RAG_CHUNKS_NATIVE_SCOPE_IDX';
        v_count := 0;
    END IF;
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'CREATE INDEX RAG_CHUNKS_NATIVE_SCOPE_IDX ON rag_chunks(native_scope_id, chunk_index, chunk_id, document_id)';
    END IF;
END;
/

-- migration: 20261117_5313_document_extracted_text_hash
DECLARE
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
/

-- migration: 20261117_5340_evaluation_job_answer_mode
DECLARE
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
/

-- migration: 20261118_4941_document_wiki
DECLARE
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
/
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_WIKI_DOCUMENTS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_wiki_documents ( '
            || 'document_id VARCHAR2(64) PRIMARY KEY, '
            || 'source_fingerprint CHAR(64) NOT NULL, '
            || 'compiler_fingerprint CHAR(64), '
            || 'revision_fingerprint CHAR(64), '
            || 'chunk_sets_json JSON, '
            || 'owner_user_uuid VARCHAR2(64), '
            || 'published_fingerprint CHAR(64), '
            || 'status VARCHAR2(16) DEFAULT ''QUEUED'' NOT NULL, '
            || 'lease_token VARCHAR2(64), '
            || 'lease_until TIMESTAMP WITH TIME ZONE, '
            || 'failure_code VARCHAR2(64), '
            || 'build_started_at TIMESTAMP WITH TIME ZONE, '
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_wiki_doc_fk FOREIGN KEY (document_id) '
            || 'REFERENCES rag_documents(document_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_wiki_status_ck CHECK (status IN (''QUEUED'',''RUNNING'',''READY'',''FAILED'')) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_WIKI_PAGES';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_wiki_pages ( '
            || 'page_id VARCHAR2(64) PRIMARY KEY, '
            || 'document_id VARCHAR2(64) NOT NULL, '
            || 'chunk_set_id VARCHAR2(64) NOT NULL, '
            || 'source_chunk_id VARCHAR2(128) NOT NULL, '
            || 'unit_id VARCHAR2(64) NOT NULL, '
            || 'source_fingerprint CHAR(64) NOT NULL, '
            || 'page_json CLOB CHECK (page_json IS JSON), '
            || 'search_text CLOB, '
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_wiki_page_doc_fk FOREIGN KEY (document_id) '
            || 'REFERENCES rag_documents(document_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_wiki_page_set_fk FOREIGN KEY (chunk_set_id) '
            || 'REFERENCES rag_chunk_sets(chunk_set_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_wiki_page_chunk_fk FOREIGN KEY (source_chunk_id) '
            || 'REFERENCES rag_chunks(chunk_id) ON DELETE CASCADE '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_WIKI_PAGE_EMBEDDINGS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_wiki_page_embeddings ( '
            || 'page_id VARCHAR2(64) PRIMARY KEY, '
            || 'embedding VECTOR(1536, FLOAT32) NOT NULL, '
            || 'CONSTRAINT rag_wiki_page_emb_fk FOREIGN KEY (page_id) '
            || 'REFERENCES rag_wiki_pages(page_id) ON DELETE CASCADE '
            || ') NOCOMPRESS';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_PAGE_DOC_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_wiki_page_doc_idx ON rag_wiki_pages(document_id,source_fingerprint)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_PAGE_SET_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_wiki_page_set_idx ON rag_wiki_pages(chunk_set_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_PAGE_CHUNK_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_wiki_page_chunk_idx ON rag_wiki_pages(source_chunk_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_QUEUE_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_wiki_queue_idx ON rag_wiki_documents(status,lease_until)';
    END IF;
END;
/

-- migration: 20261119_5492_wiki_links
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_WIKI_LINK_DOCUMENTS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_wiki_link_documents ( '
            || 'document_id VARCHAR2(64) PRIMARY KEY, '
            || 'source_fingerprint CHAR(64) NOT NULL, '
            || 'link_fingerprint CHAR(64) NOT NULL, '
            || 'done_json JSON, '
            || 'status VARCHAR2(16) DEFAULT ''QUEUED'' NOT NULL, '
            || 'lease_token VARCHAR2(64), '
            || 'lease_until TIMESTAMP WITH TIME ZONE, '
            || 'failure_code VARCHAR2(64), '
            || 'build_started_at TIMESTAMP WITH TIME ZONE, '
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_wiki_link_doc_fk FOREIGN KEY (document_id) '
            || 'REFERENCES rag_documents(document_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_wiki_link_status_ck '
            || 'CHECK (status IN (''QUEUED'',''RUNNING'',''READY'',''FAILED'')) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_WIKI_LINKS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_wiki_links ( '
            || 'source_page_id VARCHAR2(64) NOT NULL, '
            || 'target_page_id VARCHAR2(64) NOT NULL, '
            || 'source_document_id VARCHAR2(64) NOT NULL, '
            || 'source_unit_id VARCHAR2(64) NOT NULL, '
            || 'source_fingerprint CHAR(64) NOT NULL, '
            || 'target_document_id VARCHAR2(64) NOT NULL, '
            || 'target_unit_id VARCHAR2(64) NOT NULL, '
            || 'target_fingerprint CHAR(64) NOT NULL, '
            || 'relation VARCHAR2(32) NOT NULL, '
            || 'reason VARCHAR2(800), '
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_wiki_link_pk PRIMARY KEY (source_page_id,target_page_id), '
            || 'CONSTRAINT rag_wiki_link_source_fk FOREIGN KEY (source_page_id) '
            || 'REFERENCES rag_wiki_pages(page_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_wiki_link_target_fk FOREIGN KEY (target_page_id) '
            || 'REFERENCES rag_wiki_pages(page_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_wiki_link_relation_ck CHECK (relation IN (''exception'',''prerequisite'',''warning'',''continuation'',''expected_result'',''reference'')) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_LINK_TARGET_PAGE_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_wiki_link_target_page_idx ON rag_wiki_links(target_page_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_LINK_SOURCE_UNIT_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_wiki_link_source_unit_idx ON rag_wiki_links(source_unit_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_LINK_TARGET_UNIT_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_wiki_link_target_unit_idx ON rag_wiki_links(target_unit_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_LINK_QUEUE_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_wiki_link_queue_idx ON rag_wiki_link_documents(status,lease_until)';
    END IF;
END;
/

-- migration: 20261119_5511_retire_structure_index
BEGIN
    FOR retired IN (
        SELECT table_name FROM user_tables WHERE table_name IN ('RAG_STRUCTURE_INDEX_BUILDS', 'RAG_STRUCTURE_INDEX_JOBS', 'RAG_GRAPH_REFERENCES', 'RAG_GRAPH_ENTITY_CHUNKS', 'RAG_GRAPH_RELATIONSHIPS', 'RAG_GRAPH_ENTITIES')
    ) LOOP
        EXECUTE IMMEDIATE 'DROP TABLE ' || retired.table_name || ' CASCADE CONSTRAINTS PURGE';
    END LOOP;
END;
/

-- migration: 20261119_5515_language_pack_retired_structure_labels
BEGIN
  NULL; -- graph_contains,graph_document,graph_section,whole_document
END;
/

-- migration: 20261120_5599_wiki_graph_nodes
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_WIKI_GRAPH_NODES';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_wiki_graph_nodes ( '
            || 'document_id VARCHAR2(64) NOT NULL, '
            || 'node_id VARCHAR2(64) NOT NULL, '
            || 'parent_id VARCHAR2(64) NOT NULL, '
            || 'sibling_index NUMBER NOT NULL, '
            || 'child_count NUMBER NOT NULL, '
            || 'unit_count NUMBER NOT NULL, '
            || 'path_depth NUMBER NOT NULL, '
            || 'page_id VARCHAR2(64) NOT NULL REFERENCES rag_wiki_pages(page_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_wiki_graph_node_pk PRIMARY KEY (document_id,node_id) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_GRAPH_PARENT_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE UNIQUE INDEX rag_wiki_graph_parent_idx ON rag_wiki_graph_nodes '
            || '(document_id,parent_id,sibling_index)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_GRAPH_PAGE_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_wiki_graph_page_idx ON rag_wiki_graph_nodes(page_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_WIKI_GRAPH_DEPS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_wiki_graph_deps ( '
            || 'page_id VARCHAR2(64) NOT NULL REFERENCES rag_wiki_pages(page_id) ON DELETE CASCADE, '
            || 'target_unit_id VARCHAR2(64) NOT NULL, '
            || 'relation VARCHAR2(32) NOT NULL, '
            || 'CONSTRAINT rag_wiki_graph_dep_pk PRIMARY KEY (page_id,target_unit_id,relation) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_GRAPH_TARGET_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_wiki_graph_target_idx ON rag_wiki_graph_deps(target_unit_id)';
    END IF;
END;
/

-- migration: 20261122_5748_wiki_build_started_at
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_WIKI_DOCUMENTS' AND column_name = 'BUILD_STARTED_AT';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_wiki_documents ADD (build_started_at TIMESTAMP WITH TIME ZONE)';
    END IF;

    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_WIKI_LINK_DOCUMENTS' AND column_name = 'BUILD_STARTED_AT';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'ALTER TABLE rag_wiki_link_documents ADD (build_started_at TIMESTAMP WITH TIME ZONE)';
    END IF;
END;
/

-- migration: 20261122_5760_wiki_link_progress
DECLARE
    n NUMBER;
BEGIN
    SELECT COUNT(*) INTO n FROM user_tab_columns
    WHERE table_name='RAG_WIKI_LINK_DOCUMENTS' AND column_name='JUDGED_COUNT';
    IF n=0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_wiki_link_documents ADD (judged_count NUMBER)';
    END IF;
END;
/
DECLARE
    n NUMBER;
BEGIN
    SELECT COUNT(*) INTO n FROM user_tab_columns
    WHERE table_name='RAG_WIKI_LINK_DOCUMENTS' AND column_name='PLANNED_COUNT';
    IF n=0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_wiki_link_documents ADD (planned_count NUMBER)';
    END IF;
END;
/
DECLARE
    n NUMBER;
BEGIN
    SELECT COUNT(*) INTO n FROM user_tab_columns
    WHERE table_name='RAG_WIKI_LINK_DOCUMENTS' AND column_name='FAILURE_PHASE';
    IF n=0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_wiki_link_documents ADD (failure_phase VARCHAR2(64))';
    END IF;
END;
/

-- migration: 20261124_5784_retire_wiki_links
BEGIN
    FOR retired IN (
        SELECT table_name FROM user_tables WHERE table_name IN ('RAG_WIKI_LINKS', 'RAG_WIKI_LINK_DOCUMENTS')
    ) LOOP
        EXECUTE IMMEDIATE 'DROP TABLE ' || retired.table_name || ' CASCADE CONSTRAINTS PURGE';
    END LOOP;
END;
/

-- migration: 20261124_5784_wiki_references
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_WIKI_REFERENCES';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_wiki_references ( '
            || 'page_id VARCHAR2(64) NOT NULL REFERENCES rag_wiki_pages(page_id) ON DELETE CASCADE, '
            || 'ordinal NUMBER NOT NULL, '
            || 'document_id VARCHAR2(64) NOT NULL, '
            || 'unit_id VARCHAR2(64) NOT NULL, '
            || 'target_name VARCHAR2(400) NOT NULL, '
            || 'target_key VARCHAR2(400) NOT NULL, '
            || 'target_section VARCHAR2(400), '
            || 'relation VARCHAR2(32) NOT NULL, '
            || 'CONSTRAINT rag_wiki_reference_pk PRIMARY KEY (page_id,ordinal) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_REFERENCE_KEY_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_wiki_reference_key_idx ON rag_wiki_references(target_key)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_REFERENCE_DOC_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_wiki_reference_doc_idx ON rag_wiki_references(document_id)';
    END IF;
END;
/

-- migration: 20261125_5827_drop_wiki_page_text_index
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_WIKI_PAGE_TEXT_IDX';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'DROP INDEX rag_wiki_page_text_idx FORCE';
    END IF;
END;
/

-- migration: 20261127_5870_answer_file_review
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

-- migration: 20261130_6053_chat_file_scope
DECLARE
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
/

-- migration: 20261130_6058_drop_answer_review_state
DECLARE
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
/

-- migration: 20261202_6093_wiki_page_embeddings
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_WIKI_PAGE_EMBEDDINGS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_wiki_page_embeddings ( '
            || 'page_id VARCHAR2(64) PRIMARY KEY, '
            || 'embedding VECTOR(1536, FLOAT32) NOT NULL, '
            || 'CONSTRAINT rag_wiki_page_emb_fk FOREIGN KEY (page_id) '
            || 'REFERENCES rag_wiki_pages(page_id) ON DELETE CASCADE '
            || ') NOCOMPRESS';
    END IF;
END;
/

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

-- migration: 20261204_6128_run_history_wiki_surface
DECLARE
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
/

-- migration: 20261207_6244_wiki_unit_titles
BEGIN
  NULL; -- unit.title
END;
/

-- migration: 20261209_6273_vision_prompt_overrides
DELETE FROM RAG_ANSWER_PROMPTS
WHERE PROMPT_KEY IN (
    'picture_description.system',
    'picture_description.picture',
    'picture_description.table',
    'picture_description.contextImage',
    'picture_description.contextRecords',
    'picture_description.sourceShapes'
);

-- migration: 20261216_6494_graph_builds
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_KB_GRAPH_CONFIGS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_kb_graph_configs ( '
            || 'knowledge_base_id VARCHAR2(64) NOT NULL, '
            || 'revision NUMBER(18) NOT NULL, '
            || 'config_digest CHAR(64) NOT NULL, '
            || 'config_json JSON NOT NULL, '
            || 'actor_uuid VARCHAR2(64) NOT NULL, '
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT pk_rag_kb_graph_configs PRIMARY KEY (knowledge_base_id, revision), '
            || 'CONSTRAINT fk_rag_kb_graph_config_kb FOREIGN KEY (knowledge_base_id) '
            || 'REFERENCES rag_knowledge_bases (knowledge_base_id) ON DELETE CASCADE, '
            || 'CONSTRAINT ck_rag_kb_graph_revision CHECK (revision > 0) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_KB_GRAPH_BUILDS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_kb_graph_builds ( '
            || 'knowledge_base_id VARCHAR2(64) NOT NULL, '
            || 'build_id VARCHAR2(64) NOT NULL, '
            || 'request_key VARCHAR2(128) NOT NULL, '
            || 'config_revision NUMBER(18) NOT NULL, '
            || 'manifest_digest CHAR(64) NOT NULL, '
            || 'expected_generation NUMBER(18) NOT NULL, '
            || 'actor_uuid VARCHAR2(64) NOT NULL, '
            || 'state VARCHAR2(24) DEFAULT ''QUEUED'' NOT NULL, '
            || 'lease_token VARCHAR2(64), '
            || 'lease_until TIMESTAMP WITH TIME ZONE, '
            || 'attempt NUMBER(10) DEFAULT 0 NOT NULL, '
            || 'reserved_amount NUMBER(24,10), '
            || 'actual_amount NUMBER(24,10), '
            || 'currency CHAR(3), '
            || 'usage_json JSON, '
            || 'graph_name VARCHAR2(128), '
            || 'error_code VARCHAR2(128), '
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'started_at TIMESTAMP WITH TIME ZONE, '
            || 'finished_at TIMESTAMP WITH TIME ZONE, '
            || 'CONSTRAINT pk_rag_kb_graph_builds PRIMARY KEY (knowledge_base_id, build_id), '
            || 'CONSTRAINT uq_rag_kb_graph_request UNIQUE (knowledge_base_id, request_key), '
            || 'CONSTRAINT uq_rag_kb_graph_state UNIQUE (knowledge_base_id, build_id, state), '
            || 'CONSTRAINT uq_rag_kb_graph_name UNIQUE (graph_name), '
            || 'CONSTRAINT fk_rag_kb_graph_build_config FOREIGN KEY (knowledge_base_id, config_revision) '
            || 'REFERENCES rag_kb_graph_configs (knowledge_base_id, revision), '
            || 'CONSTRAINT ck_rag_kb_graph_build_state CHECK (state IN '
            || '(''QUEUED'',''RUNNING'',''CANCELLING'',''REVIEW'',''PUBLISHED'',''FAILED'',''CANCELLED'',''STALE'')), '
            || 'CONSTRAINT ck_rag_kb_graph_build_counts CHECK (attempt >= 0 AND expected_generation >= 0), '
            || 'CONSTRAINT ck_rag_kb_graph_build_lease CHECK ( '
            || '(state IN (''RUNNING'',''CANCELLING'') AND lease_token IS NOT NULL AND lease_until IS NOT NULL) '
            || 'OR (state NOT IN (''RUNNING'',''CANCELLING'') AND lease_token IS NULL AND lease_until IS NULL)), '
            || 'CONSTRAINT ck_rag_kb_graph_build_cost CHECK ( '
            || '(reserved_amount IS NULL OR reserved_amount >= 0) '
            || 'AND (actual_amount IS NULL OR actual_amount >= 0) '
            || 'AND (currency IS NOT NULL OR (reserved_amount IS NULL AND actual_amount IS NULL))), '
            || 'CONSTRAINT ck_rag_kb_graph_build_end CHECK ( '
            || '(state IN (''PUBLISHED'',''FAILED'',''CANCELLED'',''STALE'') AND finished_at IS NOT NULL) '
            || 'OR (state NOT IN (''PUBLISHED'',''FAILED'',''CANCELLED'',''STALE'') AND finished_at IS NULL)) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'UX_RAG_KB_GRAPH_ACTIVE_BUILD';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE UNIQUE INDEX ux_rag_kb_graph_active_build ON rag_kb_graph_builds ( '
            || 'CASE WHEN state IN (''QUEUED'',''RUNNING'',''CANCELLING'',''REVIEW'') THEN knowledge_base_id END '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'IX_RAG_KB_GRAPH_BUILD_HISTORY';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX ix_rag_kb_graph_build_history '
            || 'ON rag_kb_graph_builds (knowledge_base_id, created_at DESC, build_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'IX_RAG_KB_GRAPH_BUILD_LEASE';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX ix_rag_kb_graph_build_lease '
            || 'ON rag_kb_graph_builds (state, lease_until, created_at)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'IX_RAG_KB_GRAPH_BUILD_CONFIG';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX ix_rag_kb_graph_build_config '
            || 'ON rag_kb_graph_builds (knowledge_base_id, config_revision)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_KB_GRAPH_HEADS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_kb_graph_heads ( '
            || 'knowledge_base_id VARCHAR2(64) NOT NULL, '
            || 'generation NUMBER(18) NOT NULL, '
            || 'build_id VARCHAR2(64) NOT NULL, '
            || 'published_state VARCHAR2(24) DEFAULT ''PUBLISHED'' NOT NULL, '
            || 'published_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'publisher_uuid VARCHAR2(64) NOT NULL, '
            || 'CONSTRAINT pk_rag_kb_graph_heads PRIMARY KEY (knowledge_base_id), '
            || 'CONSTRAINT ck_rag_kb_graph_generation CHECK (generation > 0), '
            || 'CONSTRAINT ck_rag_kb_graph_head_state CHECK (published_state = ''PUBLISHED''), '
            || 'CONSTRAINT fk_rag_kb_graph_published FOREIGN KEY (knowledge_base_id, build_id, published_state) '
            || 'REFERENCES rag_kb_graph_builds (knowledge_base_id, build_id, state) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'IX_RAG_KB_GRAPH_HEAD_BUILD';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX ix_rag_kb_graph_head_build '
            || 'ON rag_kb_graph_heads (knowledge_base_id, build_id, published_state)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_KB_GRAPH_BUILD_EVENTS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_kb_graph_build_events ( '
            || 'knowledge_base_id VARCHAR2(64) NOT NULL, '
            || 'build_id VARCHAR2(64) NOT NULL, '
            || 'event_no NUMBER(18) NOT NULL, '
            || 'actor_uuid VARCHAR2(64) NOT NULL, '
            || 'step_code VARCHAR2(64) NOT NULL, '
            || 'completed_count NUMBER(18) DEFAULT 0 NOT NULL, '
            || 'total_count NUMBER(18), '
            || 'error_code VARCHAR2(128), '
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT pk_rag_kb_graph_build_events PRIMARY KEY (knowledge_base_id, build_id, event_no), '
            || 'CONSTRAINT fk_rag_kb_graph_event_build FOREIGN KEY (knowledge_base_id, build_id) '
            || 'REFERENCES rag_kb_graph_builds (knowledge_base_id, build_id) ON DELETE CASCADE, '
            || 'CONSTRAINT ck_rag_kb_graph_event_counts CHECK (event_no > 0 AND completed_count >= 0 '
            || 'AND (total_count IS NULL OR completed_count <= total_count)) '
            || ')';
    END IF;
END;
/

-- migration: 20261216_6520_graph_publication
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_KB_GRAPH_NODES';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_kb_graph_nodes ( '
            || 'knowledge_base_id VARCHAR2(64) NOT NULL, '
            || 'build_id VARCHAR2(64) NOT NULL, '
            || 'node_id NUMBER NOT NULL, '
            || 'node_json JSON NOT NULL, '
            || 'CONSTRAINT pk_rag_kb_graph_nodes PRIMARY KEY (knowledge_base_id, build_id, node_id), '
            || 'CONSTRAINT fk_rag_kb_graph_nodes_build FOREIGN KEY (knowledge_base_id, build_id) '
            || 'REFERENCES rag_kb_graph_builds (knowledge_base_id, build_id) ON DELETE CASCADE '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_KB_GRAPH_EDGES';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_kb_graph_edges ( '
            || 'knowledge_base_id VARCHAR2(64) NOT NULL, '
            || 'build_id VARCHAR2(64) NOT NULL, '
            || 'edge_id NUMBER NOT NULL, '
            || 'source_id NUMBER NOT NULL, '
            || 'target_id NUMBER NOT NULL, '
            || 'edge_json JSON NOT NULL, '
            || 'CONSTRAINT pk_rag_kb_graph_edges PRIMARY KEY (knowledge_base_id, build_id, edge_id), '
            || 'CONSTRAINT fk_rag_kb_graph_edge_source FOREIGN KEY (knowledge_base_id, build_id, source_id) '
            || 'REFERENCES rag_kb_graph_nodes (knowledge_base_id, build_id, node_id) ON DELETE CASCADE, '
            || 'CONSTRAINT fk_rag_kb_graph_edge_target FOREIGN KEY (knowledge_base_id, build_id, target_id) '
            || 'REFERENCES rag_kb_graph_nodes (knowledge_base_id, build_id, node_id) ON DELETE CASCADE '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'IX_RAG_KB_GRAPH_EDGE_SOURCE';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX ix_rag_kb_graph_edge_source '
            || 'ON rag_kb_graph_edges (knowledge_base_id, build_id, source_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'IX_RAG_KB_GRAPH_EDGE_TARGET';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX ix_rag_kb_graph_edge_target '
            || 'ON rag_kb_graph_edges (knowledge_base_id, build_id, target_id)';
    END IF;
END;
/

-- migration: 20261216_6545_graph_edits
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_KB_GRAPH_EDITS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_kb_graph_edits ( '
            || 'knowledge_base_id VARCHAR2(64) NOT NULL, '
            || 'build_id VARCHAR2(64) NOT NULL, '
            || 'item_kind CHAR(1) NOT NULL, '
            || 'item_id NUMBER NOT NULL, '
            || 'revision NUMBER(15) NOT NULL, '
            || 'state VARCHAR2(16) NOT NULL, '
            || 'actor_uuid VARCHAR2(64) NOT NULL, '
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'edit_json JSON NOT NULL, '
            || 'CONSTRAINT pk_rag_kb_graph_edits PRIMARY KEY '
            || '(knowledge_base_id, build_id, item_kind, item_id, revision), '
            || 'CONSTRAINT fk_rag_kb_graph_edit_build FOREIGN KEY (knowledge_base_id, build_id) '
            || 'REFERENCES rag_kb_graph_builds (knowledge_base_id, build_id) ON DELETE CASCADE, '
            || 'CONSTRAINT ck_rag_kb_graph_edit_state CHECK (state IN (''PUBLISHED'',''REVIEW'')), '
            || 'CONSTRAINT ck_rag_kb_graph_edit_kind CHECK (item_kind IN (''n'',''e'')), '
            || 'CONSTRAINT ck_rag_kb_graph_edit_revision CHECK (revision>0) '
            || ')';
    END IF;
END;
/

-- migration: 20261216_6573_run_history_graph_surface
DECLARE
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
/

-- migration: 20261216_6576_graph_trials
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_KB_GRAPH_TRIALS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_kb_graph_trials ( '
            || 'knowledge_base_id VARCHAR2(64) NOT NULL, '
            || 'build_id VARCHAR2(64) NOT NULL, '
            || 'actor_uuid VARCHAR2(64) NOT NULL, '
            || 'request_key VARCHAR2(128) NOT NULL, '
            || 'operation VARCHAR2(16) NOT NULL, '
            || 'usage_json JSON NOT NULL, '
            || 'state VARCHAR2(16) NOT NULL, '
            || 'graph_name VARCHAR2(128), '
            || 'lease_token VARCHAR2(64), '
            || 'lease_until TIMESTAMP WITH TIME ZONE, '
            || 'started_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'finished_at TIMESTAMP WITH TIME ZONE, '
            || 'CONSTRAINT pk_rag_kb_graph_trial PRIMARY KEY (knowledge_base_id, build_id), '
            || 'CONSTRAINT uq_rag_kb_graph_trial_request UNIQUE (knowledge_base_id, request_key), '
            || 'CONSTRAINT uq_rag_kb_graph_trial_name UNIQUE (graph_name), '
            || 'CONSTRAINT fk_rag_kb_graph_trial_kb FOREIGN KEY (knowledge_base_id) '
            || 'REFERENCES rag_knowledge_bases (knowledge_base_id) ON DELETE CASCADE, '
            || 'CONSTRAINT ck_rag_kb_graph_trial_operation CHECK (operation IN (''suggestions'',''previews'')), '
            || 'CONSTRAINT ck_rag_kb_graph_trial_state CHECK ( '
            || '(state=''RUNNING'' AND finished_at IS NULL '
            || 'AND lease_until IS NOT NULL AND lease_token IS NOT NULL) '
            || 'OR (state IN (''DONE'',''FAILED'') AND finished_at IS NOT NULL '
            || 'AND lease_until IS NULL AND lease_token IS NULL)) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'UX_RAG_KB_GRAPH_TRIAL_ACTIVE';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE UNIQUE INDEX ux_rag_kb_graph_trial_active ON rag_kb_graph_trials ( '
            || 'CASE WHEN state=''RUNNING'' THEN knowledge_base_id END '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_KB_GRAPH_TRIAL_EVENTS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_kb_graph_trial_events ( '
            || 'knowledge_base_id VARCHAR2(64) NOT NULL, '
            || 'build_id VARCHAR2(64) NOT NULL, '
            || 'event_no NUMBER(18) NOT NULL, '
            || 'actor_uuid VARCHAR2(64) NOT NULL, '
            || 'step_code VARCHAR2(128) NOT NULL, '
            || 'created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT pk_rag_kb_graph_trial_events PRIMARY KEY (knowledge_base_id, build_id, event_no), '
            || 'CONSTRAINT fk_rag_kb_graph_trial_events FOREIGN KEY (knowledge_base_id, build_id) '
            || 'REFERENCES rag_kb_graph_trials (knowledge_base_id, build_id) ON DELETE CASCADE '
            || ')';
    END IF;
END;
/

-- migration: 20261216_6587_graph_limits
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_GLOBAL_GRAPH_POLICY';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_global_graph_policy ( '
            || 'policy_id NUMBER(1) NOT NULL, '
            || 'revision NUMBER(18) NOT NULL, '
            || 'policy_json JSON NOT NULL, '
            || 'updated_by VARCHAR2(64) NOT NULL, '
            || 'updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT pk_rag_global_graph_policy PRIMARY KEY (policy_id), '
            || 'CONSTRAINT ck_rag_global_graph_policy CHECK (policy_id=1 AND revision>0) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_GLOBAL_GRAPH_RESERVATIONS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_global_graph_reservations ( '
            || 'knowledge_base_id VARCHAR2(64) NOT NULL, '
            || 'build_id VARCHAR2(64) NOT NULL, '
            || 'operation VARCHAR2(16) NOT NULL, '
            || 'revision NUMBER(18) NOT NULL, '
            || 'document_count NUMBER(18) NOT NULL, '
            || 'input_characters NUMBER(18) NOT NULL, '
            || 'reserved_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'released_at TIMESTAMP WITH TIME ZONE, '
            || 'CONSTRAINT pk_rag_global_graph_reservations PRIMARY KEY (knowledge_base_id,build_id), '
            || 'CONSTRAINT ck_rag_global_graph_reservations CHECK '
            || '(operation IN (''build'',''suggestions'',''previews'') AND input_characters>0 '
            || 'AND document_count>0) '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'IX_RAG_GLOBAL_GRAPH_RESERVATIONS_TIME';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX ix_rag_global_graph_reservations_time ON rag_global_graph_reservations (reserved_at)';
    END IF;
END;
/

-- migration: 20261217_6611_graph_plan_calls
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_GLOBAL_GRAPH_PLAN_CALLS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_global_graph_plan_calls ( '
            || 'reserved_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL '
            || ')';
    END IF;
END;
/

-- migration: 20261217_6846_graph_rec_calls
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_GLOBAL_GRAPH_REC_CALLS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_global_graph_rec_calls ( '
            || 'token_hash VARCHAR2(64) PRIMARY KEY, '
            || 'reserved_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL '
            || ')';
    END IF;
END;
/

-- migration: 20261221_6998_retire_graph_trials
DECLARE
    v_count NUMBER;
    v_pending NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name IN ('RAG_KB_GRAPH_TRIAL_EVENTS', 'RAG_KB_GRAPH_TRIALS');
    IF v_count = 2 THEN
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
        SELECT table_name FROM user_tables WHERE table_name IN ('RAG_KB_GRAPH_TRIAL_EVENTS', 'RAG_KB_GRAPH_TRIALS')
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
/

-- migration: 20261222_7004_graph_cost_settings
BEGIN
UPDATE rag_global_graph_policy
SET policy_json = CASE
        WHEN JSON_VALUE(policy_json, '$.allow_unknown_cost') = 'true'
             AND JSON_VALUE(policy_json, '$.hard_cost_limit_usd') IS NULL
        THEN JSON_TRANSFORM(policy_json,
             REMOVE '$.allow_unknown_cost', REMOVE '$.hard_cost_limit_usd')
        ELSE JSON_TRANSFORM(policy_json,
             REMOVE '$.allow_unknown_cost', REMOVE '$.hard_cost_limit_usd',
             SET '$.generation_model' = '""' FORMAT JSON)
    END,
    revision = revision + 1,
    updated_at = SYSTIMESTAMP
WHERE JSON_EXISTS(policy_json, '$.allow_unknown_cost');

UPDATE rag_run_history
SET stages_json = JSON_TRANSFORM(stages_json,
        SET '$.conditions.requested_strategy' = 'keyword')
WHERE surface = 'graph'
  AND JSON_VALUE(stages_json, '$.conditions.requested_strategy') = 'auto';
END;
/

-- migration: 20261222_7007_retire_huggingface_settings
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_ROLE_PERMISSIONS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE
            'DELETE FROM rag_role_permissions WHERE permission_code = :1'
            USING 'menu.settings_huggingface';
    END IF;
END;
/

-- migration: 20261223_7043_graph_limits
DECLARE
    v_count NUMBER;
BEGIN
    UPDATE rag_global_graph_policy
    SET policy_json = JSON_TRANSFORM(policy_json, REMOVE '$.max_daily_runs',
            REMOVE '$.max_characters', REMOVE '$.max_daily_characters'),
        revision = revision + 1,
        updated_at = SYSTIMESTAMP
    WHERE JSON_EXISTS(policy_json, '$.max_daily_runs')
       OR JSON_EXISTS(policy_json, '$.max_characters')
       OR JSON_EXISTS(policy_json, '$.max_daily_characters');

    SELECT COUNT(*) INTO v_count FROM user_tables
    WHERE table_name = 'RAG_GLOBAL_GRAPH_RESERVATIONS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE
            'DROP TABLE rag_global_graph_reservations CASCADE CONSTRAINTS PURGE';
    END IF;
END;
/

-- migration: 20261223_7057_retire_domain_keywords
DECLARE
    v_count NUMBER;
BEGIN
    DELETE FROM rag_search_answer_profile_knowledge WHERE kind = 'domain_keywords';
    SELECT COUNT(*) INTO v_count
    FROM user_constraints
    WHERE table_name = 'RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE'
      AND constraint_name = 'RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE_KIND_CK';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_search_answer_profile_knowledge '
            || 'DROP CONSTRAINT rag_search_answer_profile_knowledge_kind_ck';
    END IF;
    EXECUTE IMMEDIATE 'ALTER TABLE rag_search_answer_profile_knowledge '
        || 'ADD CONSTRAINT rag_search_answer_profile_knowledge_kind_ck '
        || 'CHECK (kind IN (''approved_faq'', ''runtime_knowledge''))';
END;
/

-- migration: 20261224_4169_retired_chunk_hashes
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tables WHERE table_name = 'RAG_RETIRED_CHUNK_HASHES';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE TABLE rag_retired_chunk_hashes ( '
            || 'chunk_id       VARCHAR2(128) PRIMARY KEY, '
            || 'document_id    VARCHAR2(64) NOT NULL, '
            || 'recipe_id      VARCHAR2(64) NOT NULL, '
            || 'content_sha256 CHAR(64) NOT NULL, '
            || 'recorded_at    TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL, '
            || 'CONSTRAINT rag_retired_chunk_hashes_doc_fk '
            || 'FOREIGN KEY (document_id) REFERENCES rag_documents (document_id) ON DELETE CASCADE, '
            || 'CONSTRAINT rag_retired_chunk_hashes_rcp_fk '
            || 'FOREIGN KEY (recipe_id) REFERENCES rag_document_recipes (recipe_id) ON DELETE CASCADE '
            || ')';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_RETIRED_CHUNK_HASHES_DOC_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_retired_chunk_hashes_doc_idx '
            || 'ON rag_retired_chunk_hashes (document_id)';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_RETIRED_CHUNK_HASHES_RCP_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE
            'CREATE INDEX rag_retired_chunk_hashes_rcp_idx '
            || 'ON rag_retired_chunk_hashes (recipe_id)';
    END IF;
END;
/

-- migration: 20261225_7174_retire_graph_extras
BEGIN
    UPDATE rag_kb_graph_builds SET state = 'CANCELLED', finished_at = SYSTIMESTAMP
    WHERE state = 'REVIEW';

    DELETE FROM rag_kb_graph_edges
    WHERE JSON_VALUE(edge_json, '$.origin') = 'manual'
       OR JSON_EXISTS(edge_json, '$.suggestion')
       OR JSON_EXISTS(edge_json, '$.review')
       OR JSON_EXISTS(edge_json, '$.pending_access');

    UPDATE rag_kb_graph_builds
    SET usage_json = JSON_TRANSFORM(usage_json,
            REMOVE '$.relation_mapping_calls', REMOVE '$.relation_mapping_status',
            REMOVE '$.relation_mapping_proposed', REMOVE '$.relation_mapping_digest',
            REMOVE '$.relation_mapping_pairs', REMOVE '$.relation_mapping_max_calls',
            REMOVE '$.relation_mapping_max_candidates')
    WHERE JSON_EXISTS(usage_json, '$.relation_mapping_max_calls');

    FOR retired IN (
        SELECT table_name FROM user_tables WHERE table_name IN ('RAG_KB_GRAPH_EDITS', 'RAG_GLOBAL_GRAPH_PLAN_CALLS', 'RAG_GLOBAL_GRAPH_REC_CALLS') ORDER BY table_name
    ) LOOP
        EXECUTE IMMEDIATE 'DROP TABLE ' || retired.table_name || ' CASCADE CONSTRAINTS PURGE';
    END LOOP;
END;
/

-- migration: 20261225_7184_retire_graph_relation_types
BEGIN
    NULL;
END;
/

-- migration: 20261226_7229_simple_support_guides
DECLARE
    v_count NUMBER;
BEGIN
    -- guide_approval_template,guide_import_cues
    SELECT COUNT(*) INTO v_count FROM user_tables
    WHERE table_name = 'RAG_SUPPORT_GUIDE_EMBEDDINGS';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'DROP TABLE rag_support_guide_embeddings PURGE';
    END IF;
    DELETE FROM rag_support_guides
    WHERE NVL(JSON_VALUE(draft_json, '$.schema_version' RETURNING NUMBER), 0) < 3;
    COMMIT;
END;
/

-- migration: 20261226_7253_unpublish_archived_guides
UPDATE rag_support_guides
SET status = 'active', published_revision = NULL, published_sha256 = NULL
WHERE status = 'archived';

-- migration: 20261226_7232_retire_rag_audit_tables
BEGIN
    FOR retired IN (
        SELECT table_name FROM user_tables WHERE table_name IN ('RAG_SEARCH_AUDIT', 'RAG_INGESTION_AUDIT')
    ) LOOP
        EXECUTE IMMEDIATE 'DROP TABLE ' || retired.table_name || ' CASCADE CONSTRAINTS PURGE';
    END LOOP;
END;
/

-- migration: 20261226_7271_document_info_updated_at
DECLARE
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
/

-- migration: 20261226_7236_chat_branches
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_MESSAGES' AND column_name = 'PARENT_MESSAGE_ID';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_messages ADD (parent_message_id VARCHAR2(64))';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_MESSAGES' AND column_name = 'EXCLUDED_DOCUMENTS_JSON';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_messages ADD (excluded_documents_json CLOB)';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_CONVERSATIONS' AND column_name = 'ACTIVE_MESSAGE_ID';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_conversations ADD (active_message_id VARCHAR2(64))';
    END IF;
END;
/

-- migration: 20261227_7274_personal_documents
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_KNOWLEDGE_BASES' AND column_name = 'OWNER_USER_UUID';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_knowledge_bases ADD (owner_user_uuid VARCHAR2(64))';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_KNOWLEDGE_BASES_OWNER_UIDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'CREATE UNIQUE INDEX rag_knowledge_bases_owner_uidx ON rag_knowledge_bases (owner_user_uuid)';
    END IF;

    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_DOCUMENTS' AND column_name = 'OWNER_USER_UUID';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_documents ADD (owner_user_uuid VARCHAR2(64))';
    END IF;
    SELECT COUNT(*) INTO v_count FROM user_indexes WHERE index_name = 'RAG_DOCUMENTS_OWNER_IDX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'CREATE INDEX rag_documents_owner_idx ON rag_documents (owner_user_uuid)';
    END IF;
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_CITATION_FEEDBACK' AND column_name = 'PERSONAL_DOCUMENTS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_citation_feedback ADD (personal_documents NUMBER(1))';
    END IF;
END;
/

-- migration: 20261227_7300_conversation_deleted_at
DECLARE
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
/

-- migration: 20261228_7352_feedback_agent_answer
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM user_tab_columns
    WHERE table_name = 'RAG_CITATION_FEEDBACK' AND column_name = 'AGENT_ANSWER';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_citation_feedback ADD (agent_answer VARCHAR2(16))';
    END IF;
END;
/

-- migration: 20261228_7354_retire_rag_chat
DECLARE
    v_count NUMBER;
    FUNCTION has_table(p_name VARCHAR2) RETURN BOOLEAN IS
        v_tables NUMBER;
    BEGIN
        SELECT COUNT(*) INTO v_tables FROM user_tables WHERE table_name = p_name;
        RETURN v_tables > 0;
    END;
BEGIN
    IF has_table('RAG_MESSAGES') THEN
        EXECUTE IMMEDIATE q'~DELETE FROM rag_answer_records a WHERE a.surface = 'chat'
            AND EXISTS (SELECT 1 FROM rag_messages m WHERE m.trace_id = a.trace_id)~';
        IF has_table('PLATFORM_TRACE_SPANS') THEN
            EXECUTE IMMEDIATE q'~DELETE FROM PLATFORM_TRACE_SPANS s WHERE s.PRODUCT = 'rag'
                AND EXISTS (SELECT 1 FROM rag_messages m WHERE m.message_id = s.OPERATION_ID)~';
        END IF;
    END IF;
    EXECUTE IMMEDIATE q'~DELETE FROM rag_answer_records a WHERE a.surface = 'chat'
        AND EXISTS (SELECT 1 FROM rag_run_history r
            WHERE r.run_id = a.trace_id AND r.surface = 'chat')~';
    EXECUTE IMMEDIATE q'~DELETE FROM rag_run_history WHERE surface = 'chat'~';
    EXECUTE IMMEDIATE
        'UPDATE rag_feedback_details SET message_id = NULL WHERE message_id IS NOT NULL';
    IF has_table('PLATFORM_CHAT_ATTACHMENTS') THEN
        EXECUTE IMMEDIATE q'~DELETE FROM PLATFORM_CHAT_ATTACHMENTS WHERE PRODUCT = 'rag'~';
    END IF;
    IF has_table('PLATFORM_CHAT_ATTACHMENT_SETTINGS') THEN
        EXECUTE IMMEDIATE
            'DELETE FROM PLATFORM_CHAT_ATTACHMENT_SETTINGS WHERE SETTING_KEY = :1'
            USING 'chat_attachments:rag';
    END IF;
    IF has_table('PLATFORM_CHAT_SHARES') THEN
        EXECUTE IMMEDIATE q'~DELETE FROM PLATFORM_CHAT_SHARES WHERE PRODUCT = 'rag'~';
    END IF;
    IF has_table('RAG_ROLE_PERMISSIONS') THEN
        EXECUTE IMMEDIATE 'DELETE FROM rag_role_permissions WHERE permission_code = :1'
            USING 'menu.settings_chat_attachments';
    END IF;
    COMMIT;
    SELECT COUNT(*) INTO v_count FROM user_constraints
    WHERE table_name = 'RAG_RUN_HISTORY' AND constraint_name = 'RAG_RUN_HISTORY_SURFACE_CK';
    IF v_count > 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_run_history DROP CONSTRAINT rag_run_history_surface_ck';
    END IF;
    EXECUTE IMMEDIATE q'~ALTER TABLE rag_run_history ADD CONSTRAINT rag_run_history_surface_ck
        CHECK (surface IN ('search', 'wiki', 'graph'))~';
    FOR retired IN (
        SELECT index_name FROM user_indexes WHERE index_name IN ('RAG_RUN_HISTORY_CONVERSATION_IDX', 'RAG_FEEDBACK_DETAILS_MESSAGE_IDX')
    ) LOOP
        EXECUTE IMMEDIATE 'DROP INDEX ' || retired.index_name;
    END LOOP;
    IF has_table('RAG_MESSAGES') THEN
        EXECUTE IMMEDIATE 'DROP TABLE rag_messages CASCADE CONSTRAINTS PURGE';
    END IF;
    IF has_table('RAG_CONVERSATIONS') THEN
        EXECUTE IMMEDIATE 'DROP TABLE rag_conversations CASCADE CONSTRAINTS PURGE';
    END IF;
END;
/

-- migration: 20261230_7456_evaluation_search_only
DECLARE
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
            || 'WHERE answer_mode IS NULL OR answer_mode <> ''search'' OR compare_search_answer_profile_id IS NOT NULL';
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
/

-- migration: 20261230_7472_evaluation_answer_model
DECLARE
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
/

-- migration: 20261230_7476_retire_evaluation_testsets
BEGIN
    FOR retired IN (
        SELECT table_name FROM user_tables WHERE table_name IN ('RAG_EVALUATION_TESTSETS')
    ) LOOP
        EXECUTE IMMEDIATE 'DROP TABLE ' || retired.table_name || ' CASCADE CONSTRAINTS PURGE';
    END LOOP;
END;
/

-- migration: 20270102_7674_language_pack_all_fields
BEGIN
    NULL;
END;
/

-- migration: 20270102_7795_character_length_columns
BEGIN
    FOR target IN (
        SELECT table_name, column_name, data_length
        FROM user_tab_columns
        WHERE char_used = 'B' AND (table_name, column_name) IN (('RAG_DOCUMENTS', 'CATEGORY_NAME'), ('RAG_SUPPORT_GUIDES', 'TITLE'), ('RAG_SUPPORT_GUIDE_REVISIONS', 'TITLE'), ('RAG_WIKI_REFERENCES', 'TARGET_NAME'), ('RAG_WIKI_REFERENCES', 'TARGET_KEY'), ('RAG_WIKI_REFERENCES', 'TARGET_SECTION'))
    ) LOOP
        EXECUTE IMMEDIATE 'ALTER TABLE ' || target.table_name || ' MODIFY ('
            || target.column_name || ' VARCHAR2(' || target.data_length || ' CHAR))';
    END LOOP;
END;
/

DECLARE
    v_bytes NUMBER;
    v_index NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_bytes FROM user_tab_columns
    WHERE table_name = 'RAG_KNOWLEDGE_BASES' AND column_name = 'NAME' AND char_used = 'B';
    SELECT COUNT(*) INTO v_index FROM user_indexes WHERE index_name = 'RAG_KNOWLEDGE_BASES_TENANT_NAME_UIDX';
    IF v_bytes > 0 THEN
        IF v_index > 0 THEN
            EXECUTE IMMEDIATE 'DROP INDEX rag_knowledge_bases_tenant_name_uidx';
            v_index := 0;
        END IF;
        EXECUTE IMMEDIATE 'ALTER TABLE rag_knowledge_bases MODIFY (name VARCHAR2(256 CHAR))';
    END IF;
    IF v_index = 0 THEN
        EXECUTE IMMEDIATE 'CREATE UNIQUE INDEX rag_knowledge_bases_tenant_name_uidx ON rag_knowledge_bases ('
            || 'NVL(tenant_id_hash, ''__GLOBAL__''), LOWER(name))';
    END IF;
END;
/

DECLARE
    v_bytes NUMBER;
    v_index NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_bytes FROM user_tab_columns
    WHERE table_name = 'RAG_SEARCH_ANSWER_PROFILES' AND column_name = 'NAME' AND char_used = 'B';
    SELECT COUNT(*) INTO v_index FROM user_indexes WHERE index_name = 'RAG_SEARCH_ANSWER_PROFILES_TENANT_NAME_UIDX';
    IF v_bytes > 0 THEN
        IF v_index > 0 THEN
            EXECUTE IMMEDIATE 'DROP INDEX rag_search_answer_profiles_tenant_name_uidx';
            v_index := 0;
        END IF;
        EXECUTE IMMEDIATE 'ALTER TABLE rag_search_answer_profiles MODIFY (name VARCHAR2(256 CHAR))';
    END IF;
    IF v_index = 0 THEN
        EXECUTE IMMEDIATE 'CREATE UNIQUE INDEX rag_search_answer_profiles_tenant_name_uidx ON rag_search_answer_profiles ('
            || 'NVL(tenant_id_hash, ''__GLOBAL__''), LOWER(name))';
    END IF;
END;
/

DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tab_columns
    WHERE table_name = 'RAG_KNOWLEDGE_BASES' AND column_name = 'DESCRIPTION_TEXT';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_knowledge_bases ADD (description_text CLOB)';
    END IF;
    EXECUTE IMMEDIATE 'UPDATE rag_knowledge_bases SET description_text = description '
        || 'WHERE description_text IS NULL AND description IS NOT NULL';
END;
/

DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tab_columns
    WHERE table_name = 'RAG_SEARCH_ANSWER_PROFILES' AND column_name = 'DESCRIPTION_TEXT';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_search_answer_profiles ADD (description_text CLOB)';
    END IF;
    EXECUTE IMMEDIATE 'UPDATE rag_search_answer_profiles SET description_text = description '
        || 'WHERE description_text IS NULL AND description IS NOT NULL';
END;
/

DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM user_tab_columns
    WHERE table_name = 'RAG_LANGUAGE_PACK_RELEASES' AND column_name = 'CHANGE_NOTE_TEXT';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'ALTER TABLE rag_language_pack_releases ADD (change_note_text CLOB)';
    END IF;
    EXECUTE IMMEDIATE 'UPDATE rag_language_pack_releases SET change_note_text = change_note '
        || 'WHERE change_note_text IS NULL AND change_note IS NOT NULL';
END;
/
