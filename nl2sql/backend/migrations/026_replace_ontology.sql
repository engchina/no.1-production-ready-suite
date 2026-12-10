-- D-6347。旧 ontology の下書き・公開版と構築状態を消し、DB から作り直す。
-- 業務表・業務プロファイル・生成結果・実行監査・評価結果には触れない。
-- この migration は明示の初期化だけが実行し、版の登録とともに commit する。
DELETE FROM NL2SQL_ONTOLOGY_ARTIFACTS WHERE ARTIFACT_TYPE IN (
    'ontology_markdown_generated', 'ontology_markdown_preparation', 'ontology_markdown_snapshot',
    'ontology_markdown_head', 'ontology_markdown_draft', 'ontology_markdown_published',
    'ontology_llm_markdown', 'ontology_markdown_free_lines_parse', 'ontology_markdown_last_check',
    'ontology_build_last_removals', 'profile_ontology_bundle_v2', 'ontology_release_v2',
    'ontology_published_head', 'ontology_changes', 'ontology_data_validation_receipt'
);
DELETE FROM NL2SQL_ONTOLOGY_JOBS WHERE JOB_TYPE IN ('build', 'publish', 'markdown_prepare', 'definition_validation');
DELETE FROM NL2SQL_ONTOLOGY_IDEMPOTENCY WHERE OPERATION IN ('build_ontology', 'build_ontology_profile_active');
DELETE FROM NL2SQL_ONTOLOGY_PROPOSALS;
DELETE FROM NL2SQL_ONTOLOGY_PROFILE_VIEW_REVISIONS;
DELETE FROM NL2SQL_ONTOLOGY_PROFILE_VIEWS;
DELETE FROM NL2SQL_ONTOLOGY_EDGES;
DELETE FROM NL2SQL_ONTOLOGY_NODES;
DELETE FROM NL2SQL_ONTOLOGY_REVISIONS;
