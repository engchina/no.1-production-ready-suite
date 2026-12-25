"""ASGI アプリとルーター等の連携を確認した既存テスト（#6958）。

集計専用。ファイル内に単体テストもあるため、確認済みの定義だけを列挙する。
新規のテストには関数の docstring に integration: component を指定する。
"""

COMPONENTS: dict[str, frozenset[str]] = {
    "agent/backend/tests/test_agent_editor_api.py": frozenset(
        {
            "test_agent_api_errors_are_japanese",
            "test_agent_name_must_not_be_blank",
            "test_unknown_skill_message_tells_how_to_fix",
        }
    ),
    "agent/backend/tests/test_agent_test_resources_cli.py": frozenset(
        {
            "test_changed_profile_ids_patch_the_draft_and_publish_a_new_version",
            "test_conflicting_agents_stop_without_writes",
            "test_creates_and_publishes_then_rerun_only_reads",
            "test_data_scope_refusal_is_reported_and_nothing_is_created",
            "test_disabled_agent_is_enabled_without_a_new_version",
            "test_publish_gate_refusal_keeps_the_draft_and_fails",
            "test_rag_state_supplies_profiles_and_namespace",
            "test_requires_agent_admin",
        }
    ),
    "agent/backend/tests/test_automation_agent_availability.py": frozenset(
        {
            "test_automation_can_be_disabled_after_agent_becomes_unavailable",
            "test_automation_with_missing_agent_is_422_not_500",
        }
    ),
    "agent/backend/tests/test_confirmation.py": frozenset(
        {
            "test_confirmation_api_checks_owner_answers_and_state",
            "test_mcp_chat_returns_the_confirmation_after_the_grounding_retry",
        }
    ),
    "agent/backend/tests/test_control_plane_store.py": frozenset(
        {
            "test_api_changes_are_saved_and_restored",
            "test_noop_skill_patch_preserves_metadata_but_actual_edit_advances_it",
            "test_secret_without_signing_key_is_not_saved",
        }
    ),
    "agent/backend/tests/test_field_validation.py": frozenset(
        {
            "test_mcp_connection_id_and_url_are_validated",
            "test_mcp_timeout_is_never_saved_as_zero",
            "test_run_with_empty_goal_is_rejected_with_field_message",
        }
    ),
    "agent/backend/tests/test_health.py": frozenset(
        {
            "test_adb_settings_save_writes_dedicated_region_env",
            "test_agent_profile_crud",
            "test_aidp_integration_checks_the_database_user_on_the_platform_pool",
            "test_aidp_integration_is_not_configured_without_ocid",
            "test_aidp_integration_reports_unknown_when_the_database_is_unreachable",
            "test_audit_uses_historical_attributes_in_memory_and_csv",
            "test_cancel_finished_run_keeps_result_and_returns_conflict",
            "test_cancelled_run_cancels_pending_approvals_and_blocks_late_approval",
            "test_database_connection_test_uses_oracledb_like_rag",
            "test_database_save_preserves_uploaded_wallet_and_writes_env_like_rag",
            "test_database_status_does_not_short_circuit_local_auth",
            "test_database_status_missing_settings_is_not_configured",
            "test_database_status_not_configured_skips_connection",
            "test_database_status_ok_after_connection",
            "test_database_status_requires_system_tables",
            "test_database_status_unreachable_does_not_leak_connection_details",
            "test_delete_agent_and_default_protection",
            "test_global_tool_call_audit_csv_is_excel_safe",
            "test_global_tool_call_audit_filters_and_exports_csv",
            "test_global_tool_call_audit_filters_guardrail_warnings",
            "test_global_tool_call_audit_lists_recorded_tool_names",
            "test_global_tool_call_audit_uses_oracle_projection",
            "test_health",
            "test_invoke_tool_echo",
            "test_invoke_unknown_tool",
            "test_list_tools_lists_control_plane_tools",
            "test_mcp_connections_api_crud_and_builtin_protection",
            "test_model_settings_save_persists_json_and_env_secret",
            "test_model_settings_test_uses_saved_secret_for_blank_key",
            "test_observability_status_and_metrics_endpoint",
            "test_observability_trace_events_are_filterable_and_sanitized",
            "test_observability_trace_policy_settings_control_sampling_buffer_and_retention",
            "test_oci_config_read_parses_default_profile_like_rag",
            "test_oci_config_test_checks_files_permissions_and_key_like_rag",
            "test_oci_object_storage_namespace_reads_from_sdk_like_rag",
            "test_oci_settings_defaults_match_rag_when_credentials_missing",
            "test_oci_settings_save_does_not_write_empty_defaults_like_rag",
            "test_oci_settings_save_writes_config_and_env_like_rag",
            "test_ready",
            "test_replay_run_creates_new_builtin_run_with_same_goal",
            "test_replay_run_does_not_inherit_source_markers",
            "test_run_and_approval_not_found_messages_are_japanese",
            "test_skill_registry_lists_builtin_skills",
            "test_skill_reload_endpoint_returns_counts",
            "test_skill_runtime_crud_and_builtin_protection",
            "test_sse_events_after_cursor_returns_later_events",
            "test_sse_events_disable_proxy_buffering",
            "test_sse_events_returns_recorded_events",
            "test_tool_policy_accepts_mcp_connection_tool_names",
            "test_tool_policy_settings_can_force_read_tool_approval",
            "test_tool_policy_settings_reject_unknown_tools",
            "test_trace_exporter_retry_queue_flushes_failed_events",
            "test_trace_sampling_is_consistent",
            "test_update_upload_storage_rejects_missing_bucket_without_saving",
            "test_upload_database_wallet_extracts_zip_like_rag",
            "test_upload_oci_private_key_writes_pem_like_rag",
            "test_upload_storage_check_reports_stages_without_saving",
            "test_upload_storage_save_failure_keeps_previous_values",
            "test_upload_storage_save_writes_env_like_rag",
        }
    ),
    "agent/backend/tests/test_run_api_messages.py": frozenset(
        {
            "test_capability_denied_message_is_japanese",
            "test_create_run_validation_error_is_not_agent_state",
            "test_create_run_value_error_is_japanese_and_keeps_reason_in_details",
        }
    ),
    "agent/backend/tests/test_run_list_paging.py": frozenset(
        {
            "test_approval_list_and_detail",
            "test_run_list_filters_by_kind_period_and_waiting",
            "test_run_list_filters_by_status_and_search",
            "test_run_list_hides_evaluation_runs_with_not_evaluation",
            "test_run_list_is_paged_summaries",
            "test_run_summary_has_duration_and_tokens",
        }
    ),
    "agent/backend/tests/test_skill_editor_api.py": frozenset(
        {
            "test_skill_api_errors_are_japanese",
            "test_skill_id_must_be_url_safe",
            "test_skill_used_by_agent_draft_cannot_be_deleted",
        }
    ),
    "agent/backend/tests/test_skill_order.py": frozenset(
        {
            "test_list_skills_puts_builtin_first_then_by_name",
        }
    ),
    "agent/backend/tests/test_skill_tool_boundary.py": frozenset(
        {
            "test_agent_api_rejects_direct_tool_fields",
        }
    ),
    "nl2sql/backend/tests/test_async_route_concurrency_contract.py": frozenset(
        {
            "test_blocked_database_ready_route_does_not_block_security_api",
            "test_blocked_nl2sql_db_admin_route_does_not_block_security_api",
            "test_blocked_schema_objects_route_does_not_block_security_api",
            "test_blocked_settings_namespace_route_does_not_block_security_api",
        }
    ),
    "nl2sql/backend/tests/test_chat_attachments.py": frozenset(
        {
            "test_job_api_does_not_show_validation_error_as_bad_request",
        }
    ),
    "nl2sql/backend/tests/test_database_persistence.py": frozenset(
        {
            "test_database_ready_allows_deterministic_memory_without_probe",
            "test_database_ready_classifies_incremental_store_check_errors",
            "test_database_ready_distinguishes_pending_migration_from_connection_settings",
            "test_database_ready_redacts_probe_failures",
            "test_database_ready_reports_not_configured_without_probe",
            "test_database_ready_reports_successful_oracle_probe",
            "test_database_ready_uses_system_settings_readiness",
            "test_database_ready_wallet_mtls_missing_files_skips_probe",
            "test_db_admin_objects_route_passes_owner_filter",
            "test_profile_api_returns_retryable_503_without_ghost_state",
            "test_repository_programming_error_returns_local_500_error_code",
            "test_workspace_context_changes_only_with_connection_identity",
        }
    ),
    "nl2sql/backend/tests/test_enterprise_ai_connections.py": frozenset(
        {
            "test_model_settings_test_calls_connection_of_tested_model",
        }
    ),
    "nl2sql/backend/tests/test_guardrail_entry_order.py": frozenset(
        {
            "test_http_entry_blocks_before_downstream",
            "test_http_entry_passes_masked_text_after_check",
            "test_job_entry_checks_before_requirement_match_and_does_not_recheck",
            "test_mcp_blocked_question_reaches_nothing",
            "test_mcp_query_checks_question_before_profile_recommendation",
            "test_mcp_recommend_profile_passes_masked_question",
            "test_route_wrapping_keeps_guardrail_code",
        }
    ),
    "nl2sql/backend/tests/test_guardrails.py": frozenset(
        {
            "test_blocked_job_api_returns_422_not_bad_request",
        }
    ),
    "nl2sql/backend/tests/test_health.py": frozenset(
        {
            "test_allowed_objects_rejects_unselected_columns",
            "test_allowed_objects_rejects_wildcard_when_columns_are_limited",
            "test_analyze_repairs_first_select_from_multi_statement",
            "test_analyze_reports_limit_clause_without_default_fetch_first",
            "test_asset_refresh",
            "test_auto_engine_is_not_accepted_by_preview_or_job_api",
            "test_demo_learning_seed_no_longer_creates_fixed_business_history",
            "test_diagnostics_reads_platform_env_file_not_current_working_directory",
            "test_execute_on_empty_catalog_returns_schema_empty_error_code",
            "test_execute_oracle_adapter_error_returns_http_502",
            "test_execute_rejects_unsafe_sql",
            "test_feedback_history_is_retrieved_as_similar_few_shot",
            "test_health",
            "test_nl2sql_starts_with_empty_business_catalog_and_profile",
            "test_profile_crud_create_update_archive_delete",
            "test_profile_training_examples_update",
            "test_public_preview_retrieves_by_question_and_ignores_historical_client_context",
            "test_ready",
            "test_recommend_profile_returns_business_profile_and_rewrite",
            "test_reverse_comments_and_diagnostics",
            "test_sample_import_enables_preview_and_delete",
            "test_schema_catalog_returns_tables_for_picker",
            "test_schema_import_csv_route_was_removed",
            "test_schema_refresh_sync_route_was_removed_from_runtime_and_openapi",
            "test_select_ai_overrides_require_select_ai_engine",
        }
    ),
    "nl2sql/backend/tests/test_mcp.py": frozenset(
        {
            "test_api_key_calls_mcp_as_the_user",
            "test_api_key_rejections",
            "test_blank_question_is_invalid_arguments",
            "test_cancel_job_annotations",
            "test_cancel_job_is_idempotent_and_records_the_entry",
            "test_failed_job_returns_error_code",
            "test_get_job_hides_other_users_jobs",
            "test_job_reads_and_cancel_are_authorized_against_the_current_scope",
            "test_list_profiles_returns_only_allowed_profiles",
            "test_local_mode_uses_local_debug_user_without_token",
            "test_missing_or_invalid_token_is_401",
            "test_profile_scope_claim_limits_query_list_and_recommend",
            "test_query_passes_row_limit_and_actor_and_returns_result",
            "test_query_records_the_api_key_as_mcp",
            "test_query_records_the_origin_from_the_service_token",
            "test_query_requires_generate_and_execute_permissions",
            "test_query_returns_pending_job_after_wait_and_get_job_continues",
            "test_query_selects_the_only_usable_profile_for_an_unusable_id",
            "test_query_uses_profile_default_engine",
            "test_query_with_sql_statement_runs_requirement_check_like_any_question",
            "test_query_without_a_decided_profile_returns_candidates",
            "test_query_without_profile_id_uses_the_recommended_profile",
            "test_recommend_profile_limits_to_requested_candidates",
            "test_recommend_profile_respects_scope_and_threshold",
            "test_requirement_session_is_continued_by_owner_and_closed_by_system_admin",
            "test_session_cookie_does_not_authenticate_mcp",
            "test_tools_list_follows_token_user_permissions",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_guided_clarification.py": frozenset(
        {
            "test_answer_and_apply_are_idempotent_over_http",
            "test_mcp_cancel_requirement_closes_session_and_rejects_answers",
            "test_mcp_query_answer_requires_session_and_an_answer",
            "test_mcp_query_asks_one_question_then_generates_after_answer",
            "test_mcp_query_does_not_generate_until_select_and_from_are_clear",
            "test_mcp_query_skip_clarification_cannot_be_combined_with_an_answer",
            "test_mcp_query_skip_clarification_generates_without_asking_after_a_question",
            "test_mcp_query_unanswerable_closes_session_without_sql",
            "test_mcp_query_with_assume_policy_does_not_apply_an_automatic_clear_draft",
            "test_mcp_query_with_assume_policy_does_not_ask_and_generates_without_check",
            "test_mcp_query_with_assume_policy_skips_check_when_select_and_from_are_unclear",
            "test_mcp_query_without_questions_generates_without_asking",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_history_paging.py": frozenset(
        {
            "test_history_route_returns_the_offset_page_shape",
            "test_offset_list_routes_reject_out_of_range_paging",
            "test_select_ai_feedback_route_returns_the_offset_page_with_default_limit",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_job_progress.py": frozenset(
        {
            "test_history_trace_reads_the_same_spans_as_the_job",
            "test_trace_route_checks_access_like_get_job",
            "test_trace_route_reports_a_read_failure",
            "test_trace_route_reports_bounded_read",
            "test_trace_route_returns_the_snapshot",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_legacy_absorption.py": frozenset(
        {
            "test_classifier_model_api_exposes_only_single_model_import",
            "test_classifier_training_data_replace_api_returns_422_without_deleting",
            "test_db_profile_drop_endpoint_rejects_legacy_execute_and_runs_with_confirmation",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_markdown_unification.py": frozenset(
        {
            "test_historical_diagnostics_api_enforces_profile_access",
            "test_removed_definition_import_api_is_not_exposed",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_ontology_router.py": frozenset(
        {
            "test_http_contract_accepts_frontend_confirmation_and_draft_payloads",
            "test_http_delete_profile_source_document_removes_only_matching_profile_file",
            "test_http_ontology_build_cleans_uploaded_sources_when_start_fails",
            "test_http_ontology_build_idempotent_replay_discards_new_uploads",
            "test_http_ontology_build_persists_current_form_inputs",
            "test_http_ontology_build_rejects_non_qa_upload_before_storage",
            "test_http_ontology_build_rejects_retired_uploads_without_saving_files",
            "test_http_ontology_build_replay_race_discards_uploads_not_used_by_returned_job",
            "test_ontology_proposals_does_not_block_unrelated_api",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_ontology_semantic_layer.py": frozenset(
        {
            "test_build_and_publish_semantic_layer",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_profile_sync.py": frozenset(
        {
            "test_profile_sync_router_returns_409_without_credential_and_202_with_it",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_quality_evaluation.py": frozenset(
        {
            "test_quality_evaluation_http_statuses_for_missing_workbook_and_bad_paging",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_requirement_failures.py": frozenset(
        {
            "test_api_returns_reason_and_details",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_row_limit_contract.py": frozenset(
        {
            "test_invalid_limits_never_reach_service",
            "test_synthetic_boundaries_are_not_silently_clamped",
            "test_synthetic_invalid_limits_do_not_fetch",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_sample_datasets.py": frozenset(
        {
            "test_api_dataset_preview_import_and_delete",
            "test_invalid_dataset_is_rejected_without_mutation",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_select_ai_credential_ops.py": frozenset(
        {
            "test_credential_readiness_api_reports_the_state",
            "test_quality_evaluation_with_select_ai_engine_returns_409_before_submit",
            "test_select_ai_asset_refresh_returns_409_without_credential",
            "test_synthetic_run_returns_409_before_creating_run",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_synthetic_preview.py": frozenset(
        {
            "test_review_api_checks_preview_ownership_and_confirmation",
        }
    ),
    "nl2sql/backend/tests/test_nl2sql_synthetic_runs.py": frozenset(
        {
            "test_api_returns_202_without_work_and_scopes_reads",
        }
    ),
    "nl2sql/backend/tests/test_ontology_publication_retirement.py": frozenset(
        {
            "test_global_revision_publish_route_is_removed",
        }
    ),
    "nl2sql/backend/tests/test_ontology_semantic_review.py": frozenset(
        {
            "test_publication_reviews_semantic_concepts_and_only_permitted_sample_columns",
        }
    ),
    "nl2sql/backend/tests/test_oracle_diagnostics.py": frozenset(
        {
            "test_settings_connection_test_logs_safe_diagnostics",
        }
    ),
    "nl2sql/backend/tests/test_schema_refresh_request.py": frozenset(
        {
            "test_empty_request_preserves_full_manifest_scan",
            "test_invalid_protocol_never_creates_a_job",
            "test_target_request_conflicts_with_active_job_without_mutation",
            "test_target_request_normalizes_and_deduplicates_identifiers",
        }
    ),
    "nl2sql/backend/tests/test_security.py": frozenset(
        {
            "test_api_enforces_menu_permissions",
            "test_archived_or_unassigned_role_removes_runtime_access",
            "test_archived_role_cannot_be_updated",
            "test_auth_api_sets_http_only_session_and_requires_csrf",
            "test_data_preparation_actions_enforce_policy_and_revalidate_roles",
            "test_db_admin_chat_requires_its_own_menu_permission",
            "test_deepsec_config_patch_sync_failure_returns_409_without_secret",
            "test_deepsec_config_patch_updates_runtime_without_restart",
            "test_deepsec_config_sync_password_endpoint_keeps_409_when_ora28007_probe_fails",
            "test_deepsec_config_sync_password_endpoint_treats_ora28007_as_success_when_login_works",
            "test_deepsec_config_sync_password_endpoint_uses_saved_secret_without_payload",
            "test_deepsec_target_object_detail_route_uses_registered_permission",
            "test_glossary_and_global_rules_menus_only_open_their_own_material",
            "test_history_api_scopes_items_to_actor_except_system_admin",
            "test_login_api_is_rate_limited_with_retry_after",
            "test_missing_users_table_uses_409_problem_contract_without_oracle_detail",
            "test_nested_synthetic_routes_use_authenticated_effective_path",
            "test_nl2sql_capability_boundaries_and_feedback_ownership",
            "test_nl2sql_profiles_are_filtered_and_profile_managers_use_all_profiles",
            "test_oci_settings_can_read_shared_storage_without_write_permission",
            "test_restore_role_api_rejects_invalid_targets",
            "test_restore_role_reactivates_existing_session_and_assigned_role_metadata",
            "test_role_manager_can_add_profile_manage_to_role_with_explicit_profiles",
            "test_role_manager_cannot_add_permissions_beyond_own",
            "test_role_manager_cannot_manage_users",
            "test_role_patch_preserves_deepsec_entitlements",
            "test_role_permission_change_reflects_on_existing_session_next_request",
            "test_role_restore_api_rejects_permission_escalation",
            "test_security_conflicts_and_validation_use_problem_contract",
            "test_security_delete_api_requires_csrf_and_if_match_and_deletes_targets",
            "test_security_users_api_accepts_one_character_login_user_id",
            "test_sql_use_roles_can_read_profile_usage_context_without_profile_management",
            "test_user_api_includes_archived_assigned_role_metadata_without_runtime_permission",
            "test_user_manager_can_assign_subset_role_and_runtime_access_matches",
            "test_user_manager_can_load_role_options_but_not_manage_roles",
            "test_user_manager_cannot_assign_role_outside_own_permissions",
        }
    ),
    "nl2sql/backend/tests/test_settings_api.py": frozenset(
        {
            "test_adb_info_failure_returns_safe_error_code",
            "test_adb_info_not_configured_returns_safe_code",
            "test_adb_start_failure_returns_safe_error_code",
            "test_adb_start_uses_oci_database_client",
            "test_adb_stop_failure_returns_safe_error_code",
            "test_aidp_integration_checks_the_database_user_on_the_state_pool",
            "test_aidp_integration_is_not_configured_without_ocid",
            "test_aidp_integration_reports_unknown_when_the_database_is_unreachable",
            "test_database_connection_test_rejects_deepsec_thick_driver_mode",
            "test_database_connection_test_rejects_dsn_missing_from_wallet",
            "test_database_connection_test_rejects_walletless_tls_wallet_alias",
            "test_database_wallet_config_persist_failure_rolls_back_existing_wallet",
            "test_database_wallet_install_failure_restores_existing_wallet",
            "test_database_wallet_install_lock_permission_error_is_structured",
            "test_database_wallet_install_lock_returns_conflict",
            "test_download_database_wallet_creates_missing_wallet_dir",
            "test_download_database_wallet_force_replaces_complete_wallet",
            "test_download_database_wallet_is_idempotent_when_complete",
            "test_download_database_wallet_maps_oci_error_without_leaking_details",
            "test_download_database_wallet_maps_stream_limit_to_413",
            "test_download_database_wallet_omits_generate_type_for_dedicated",
            "test_download_database_wallet_refreshes_when_wallet_password_is_invalid",
            "test_download_database_wallet_rejects_invalid_upstream_zip",
            "test_download_database_wallet_repairs_partial_serverless_wallet",
            "test_download_database_wallet_requires_adb_ocid",
            "test_download_database_wallet_requires_complete_oci_configuration",
            "test_download_database_wallet_requires_password_when_db_and_wallet_password_empty",
            "test_failed_settings_persistence_preserves_runtime",
            "test_model_settings_test_calls_enterprise_client",
            "test_model_settings_test_enterprise_vision_uses_smoke_image_payload",
            "test_oci_config_test_returns_elapsed_time_for_missing_config",
            "test_read_object_storage_namespace_refuses_encrypted_private_key_without_prompt",
            "test_read_object_storage_namespace_reports_oci_errors",
            "test_read_object_storage_namespace_uses_oci_sdk",
            "test_read_oci_config_reports_missing_profile",
            "test_reveal_database_password_reports_missing_without_secret",
            "test_reveal_database_password_returns_saved_secret_only_on_explicit_route",
            "test_select_ai_credential_create_and_recreate_persist_safe_settings",
            "test_select_ai_credential_create_reports_incomplete_oci_config",
            "test_select_ai_credential_create_succeeds_when_final_status_read_fails",
            "test_select_ai_credential_existing_requires_explicit_recreate",
            "test_select_ai_credential_rejects_private_key_with_broad_permissions",
            "test_select_ai_credential_rejects_wrong_confirmation_before_reading_key",
            "test_select_ai_credential_status_failure_returns_problem_contract",
            "test_select_ai_credential_status_reports_missing_or_invalid_key_without_secret",
            "test_update_adb_settings_persists_dedicated_region",
            "test_update_database_settings_persists_thin_wallet_dir_separately",
            "test_update_database_settings_preserves_client_lib_dir_in_env",
            "test_update_model_settings_persists_v2_json_and_env_secret",
            "test_update_oci_settings_does_not_write_empty_config_defaults",
            "test_update_oci_settings_writes_config_and_env",
            "test_update_upload_storage_persists_env_and_keeps_namespace",
            "test_update_upload_storage_persists_payload_region",
            "test_update_upload_storage_rejects_incomplete_oci_settings",
            "test_update_upload_storage_rejects_missing_bucket_without_saving",
            "test_upload_database_wallet_enforces_extracted_size_limit",
            "test_upload_database_wallet_extracts_to_thick_resolved_wallet_dir",
            "test_upload_database_wallet_rejects_symlink_member",
            "test_upload_database_wallet_rejects_zip_slip_without_overwriting",
            "test_upload_oci_private_key_saves_fixed_secure_path",
            "test_upload_storage_check_reports_stages_without_saving",
        }
    ),
    "platform/packages/backend_core/tests/test_app.py": frozenset(
        {
            "test_api_docs_are_not_exposed",
            "test_health_ok",
            "test_http_exception_envelope",
            "test_metrics_endpoint_exposed",
            "test_ready_degraded_when_check_fails",
            "test_ready_ok_when_all_checks_pass",
            "test_request_id_header_generated_and_preserved",
            "test_unhandled_exception_is_masked",
        }
    ),
    "platform/packages/backend_core/tests/test_chat_progress.py": frozenset(
        {
            "test_sse_response_streams_and_returns_204_when_finished",
        }
    ),
    "platform/packages/backend_core/tests/test_mcp.py": frozenset(
        {
            "test_client_disconnect_cancels_a_read_only_tool_before_the_next_stage",
            "test_client_disconnect_cancels_a_streaming_tool_without_waiting_for_heartbeat",
            "test_client_disconnect_does_not_stop_a_write_tool",
            "test_initialize_negotiates_protocol_version",
            "test_notifications_return_202_and_unknown_method_is_error",
            "test_rejects_bad_json_batch_and_protocol_header",
            "test_tool_finishing_before_disconnect_returns_its_result",
            "test_tools_call_can_add_content_blocks_outside_structured_content",
            "test_tools_call_errors",
            "test_tools_call_returns_structured_content",
            "test_tools_call_stays_json_without_progress_token_or_sse_accept",
            "test_tools_call_streams_progress_when_client_sends_progress_token",
            "test_tools_list_shows_only_permitted_tools_with_schema",
            "test_unlisted_tool_is_hidden_from_list_but_callable_with_the_same_permissions",
        }
    ),
    "platform/packages/backend_core/tests/test_pagination.py": frozenset(
        {
            "test_cursor_params_dependency_and_cursor_page",
            "test_default_page_limit_is_25",
            "test_offset_params_dependency_validates_range",
        }
    ),
    "platform/packages/backend_core/tests/test_validation.py": frozenset(
        {
            "test_builtin_errors_are_japanese_with_user_location",
            "test_custom_value_error_is_returned_as_written",
            "test_english_custom_message_and_pydantic_custom_error",
            "test_query_parameter_and_broken_json",
        }
    ),
    "platform/packages/system_settings_backend/tests/test_aidp.py": frozenset(
        {
            "test_check_timeout_reports_unknown",
            "test_configured_returns_the_values_to_register_the_external_catalog",
            "test_missing_user_is_reported",
            "test_not_configured_returns_only_the_flag_and_does_not_touch_the_database",
            "test_response_has_no_password",
            "test_unreachable_database_reports_unknown_without_failing",
            "test_url_is_returned_only_when_it_is_an_https_url",
            "test_user_is_not_checked_when_it_cannot_be",
        }
    ),
    "platform/packages/system_settings_backend/tests/test_answer_notice.py": frozenset(
        {
            "test_disabled_notice_is_not_attached",
            "test_get_returns_default_text_when_unset",
            "test_put_rejects_invalid_text",
            "test_put_rejects_too_long_contact",
            "test_put_resets_to_default_text",
            "test_put_saves_contact_and_composes_the_contact_line",
            "test_put_saves_custom_text_and_next_answer_uses_it",
            "test_settings_api_reports_missing_table_as_migration_required",
        }
    ),
    "platform/packages/system_settings_backend/tests/test_auth.py": frozenset(
        {
            "test_authorize_request_accepts_service_token_only_on_service_paths",
            "test_authorize_request_keeps_path_based_public_paths_without_open_operations",
            "test_authorize_request_keeps_route_error_codes",
            "test_authorize_request_opens_only_listed_operations_on_public_paths",
            "test_permission_route_path_drops_path_converter",
        }
    ),
    "platform/packages/system_settings_backend/tests/test_auth_api_keys.py": frozenset(
        {
            "test_api_key_routes_create_list_and_revoke",
            "test_authorize_request_accepts_api_key_only_on_mcp",
            "test_authorize_request_checks_api_key_even_in_local_mode",
            "test_authorize_request_ignores_api_keys_without_api_key_paths",
        }
    ),
    "platform/packages/system_settings_backend/tests/test_auth_timezone.py": frozenset(
        {
            "test_me_and_login_return_configured_timezone",
            "test_me_defaults_to_utc_when_setting_is_missing",
        }
    ),
    "platform/packages/system_settings_backend/tests/test_chat_attachments.py": frozenset(
        {
            "test_api_attaches_only_to_own_conversation_but_lists_visible_ones",
            "test_api_rejects_hidden_conversation_and_large_file",
            "test_api_upload_list_delete",
            "test_settings_api_and_oracle_sql",
        }
    ),
    "platform/packages/system_settings_backend/tests/test_database.py": frozenset(
        {
            "test_adb_failure_log_has_oci_diagnostics",
            "test_adb_settings_start_stop_and_hidden_errors",
            "test_connection_security_is_ignored_unless_enabled",
            "test_connection_test_uses_unsaved_values_and_explains_oracle_errors",
            "test_password_reveal_only_when_enabled",
            "test_patch_failure_keeps_runtime",
            "test_patch_persists_then_applies_and_keeps_secret_out_of_response",
            "test_patch_rejects_other_wallet_dir_so_wallet_install_cannot_replace_it",
            "test_readiness_values",
            "test_wallet_download_failure_is_logged_without_secrets",
            "test_wallet_download_invalid_zip_is_logged",
            "test_wallet_upload_installs_securely_and_lists_services",
            "test_wallet_upload_rejects_symlink",
            "test_wallet_upload_rejects_unsafe_files_and_keeps_previous_wallet",
            "test_wallet_upload_returns_409_while_another_install_runs",
        }
    ),
    "platform/packages/system_settings_backend/tests/test_database_status.py": frozenset(
        {
            "test_adb_lifecycle_is_added_only_when_unreachable",
            "test_cache_can_be_disabled",
            "test_cache_is_keyed_by_connection_and_credentials",
            "test_cache_still_checks_settings_every_time",
            "test_clear_database_status_cache",
            "test_context_fields_can_be_injected",
            "test_context_id_changes_only_with_connection_identity",
            "test_extra_readiness_runs_first",
            "test_failures_are_not_cached",
            "test_not_configured_skips_connection",
            "test_not_configured_uses_the_same_readiness_as_system_settings",
            "test_ok_is_cached_and_skips_connection_and_probe",
            "test_ok_runs_readiness_connection_and_probe_in_order",
            "test_ok_without_schema_probe",
            "test_schema_probe_can_override_check_and_status",
            "test_schema_probe_connection_error_is_unreachable",
            "test_schema_probe_error_is_setup_required_with_safe_detail",
            "test_setup_required_from_schema_probe",
            "test_short_circuit_none_continues",
            "test_short_circuit_skips_every_check",
            "test_unreachable_does_not_leak_connection_details",
            "test_walletless_tls_rejects_wallet_alias_dsn",
            "test_wrapped_pool_timeout_from_schema_probe_is_unreachable",
        }
    ),
    "platform/packages/system_settings_backend/tests/test_guardrails.py": frozenset(
        {
            "test_router_rejects_enabling_without_compartment",
            "test_router_saves_platform_env_after_readiness",
        }
    ),
    "platform/packages/system_settings_backend/tests/test_model.py": frozenset(
        {
            "test_blank_key_keeps_current_and_clear_removes_it",
            "test_get_without_models_returns_one_blank_row",
            "test_json_failure_restores_env_and_keeps_runtime",
            "test_judge_model_is_saved_and_reloaded",
            "test_legacy_json_key_is_used_until_saved_to_env",
            "test_model_test_failure_names_unreached_endpoint_cause",
            "test_model_test_reports_dropped_parameters",
            "test_model_test_requires_model_id",
            "test_model_test_uses_unsaved_payload_and_masks_secret",
            "test_other_worker_picks_up_saved_key_and_settings",
            "test_patch_accepts_vision_capable_text_model",
            "test_patch_rejects_duplicate_model_ids",
            "test_patch_rejects_invalid_default_models",
            "test_patch_saves_key_only_in_env",
            "test_patch_without_models_needs_no_vision_model",
            "test_saved_key_overrides_process_environment_key",
            "test_saving_legacy_json_writes_new_keys",
            "test_saving_other_sections_is_not_blocked_by_saved_duplicate_model_ids",
            "test_saving_other_sections_is_not_blocked_by_saved_invalid_defaults",
            "test_seed_is_not_kept",
            "test_shared_document_keeps_unknown_keys_and_loads_without_product_sections",
            "test_unregistered_judge_model_is_rejected_after_other_defaults",
        }
    ),
    "platform/packages/system_settings_backend/tests/test_oci.py": frozenset(
        {
            "test_get_oci_reports_unreadable_config_instead_of_empty_values",
            "test_get_oci_treats_missing_config_or_profile_as_unset",
            "test_object_storage_persist_failure_keeps_runtime",
            "test_patch_oci_rejects_malformed_values_without_writing",
            "test_patch_oci_writes_config_keeps_other_profiles_and_env",
            "test_read_namespace_uses_runtime_config_not_requested_path",
            "test_read_oci_config_uses_runtime_config_not_requested_path",
            "test_upload_private_key_rejects_unusable_files",
            "test_upload_private_key_saves_fixed_path_with_0600",
        }
    ),
    "platform/packages/system_settings_backend/tests/test_trace_recording.py": frozenset(
        {
            "test_api_persists_strict_boolean_and_keeps_metadata",
            "test_expired_cache_does_not_stop_the_event_loop_while_pool_lock_is_held",
            "test_unreachable_database_does_not_stop_health_and_stays_disabled",
            "test_write_dependency_blocks_an_unauthorized_change",
        }
    ),
    "platform/packages/system_settings_backend/tests/test_trusted_ca.py": frozenset(
        {
            "test_api_is_for_system_admin_only",
            "test_api_uploads_lists_and_deletes",
        }
    ),
    "platform/packages/system_settings_backend/tests/test_upload_storage.py": frozenset(
        {
            "test_check_endpoint_tests_unsaved_values_without_saving",
            "test_default_client_factory_is_resolved_at_call_time",
            "test_get_returns_runtime_values_and_falls_back_to_oci_region",
            "test_patch_keeps_runtime_when_env_write_fails",
            "test_patch_persists_only_upload_keys_and_mutates_runtime",
            "test_patch_rejects_bucket_or_permission_errors_without_saving",
            "test_patch_rejects_control_characters_in_local_storage_dir",
            "test_patch_rejects_incomplete_oci_settings_without_changes",
            "test_patch_rejects_unsafe_object_storage_names",
            "test_patch_rejects_unsafe_object_storage_region",
            "test_patch_saves_with_warning_when_check_is_temporarily_unavailable",
            "test_patch_to_local_does_not_call_object_storage",
            "test_write_dependencies_apply_only_to_patch",
        }
    ),
    "platform/templates/backend-service/tests/test_health.py": frozenset(
        {
            "test_example_ping",
            "test_health",
            "test_ready",
        }
    ),
    "rag/backend/tests/test_chat_answer_runs.py": frozenset(
        {
            "test_active_answers_per_user_are_limited",
            "test_cancel_before_start_cancels_when_the_answer_starts",
            "test_cancel_from_another_process_closes_streaming_answer",
            "test_cancel_stops_answer_and_marks_it_cancelled",
            "test_disconnect_does_not_stop_answer_and_saves_it",
            "test_duplicate_client_message_id_is_rejected",
            "test_heartbeat_during_committed_answer_delivers_saved_result",
            "test_heartbeat_stops_the_task_when_cancelled_elsewhere",
            "test_interrupted_streaming_answers_become_errors_on_get",
            "test_resume_stream_continues_after_last_event_id",
            "test_resume_stream_is_404_when_not_running_here",
            "test_saved_legacy_progress_is_shown_as_legacy",
            "test_shutdown_marks_running_answers_interrupted",
            "test_start_event_carries_the_streaming_message_ids",
        }
    ),
    "rag/backend/tests/test_evaluation_case_results.py": frozenset(
        {
            "test_compared_pass_is_saved_with_its_own_index_and_profile",
            "test_run_api_saves_cases_and_exports_partial_excel_after_failure",
        }
    ),
    "rag/backend/tests/test_evaluation_job_visibility.py": frozenset(
        {
            "test_detail_export_and_cancel_api_follow_visibility",
            "test_list_api_returns_page_with_names",
        }
    ),
    "rag/backend/tests/test_evaluation_jobs.py": frozenset(
        {
            "test_cancel_job_api",
            "test_job_api_rejects_when_running_limit_reached",
            "test_run_job_api_submits_and_returns_result",
        }
    ),
    "rag/backend/tests/test_evaluation_results_workbook.py": frozenset(
        {
            "test_export_falls_back_to_results_only_when_the_workbook_cannot_be_read",
            "test_export_uses_the_uploaded_workbook_and_names_the_file",
            "test_job_without_workbook_exports_the_results_only_file",
            "test_partial_export_marks_the_remaining_rows",
            "test_submit_rejects_a_workbook_of_another_user",
            "test_submit_rejects_cases_that_are_not_rows_of_the_workbook",
        }
    ),
    "rag/backend/tests/test_evaluation_testsets.py": frozenset(
        {
            "test_api_owner_save_reopen_export_and_conflict",
        }
    ),
    "rag/backend/tests/test_evaluation_testsets_flow.py": frozenset(
        {
            "test_explicit_answer_model_is_registered_and_reaches_the_runner",
            "test_export_unmodified_import_and_real_runner_job_completion",
            "test_manual_and_excel_create_pending_and_reject_foreign_revision",
            "test_saved_set_run_uses_confirmed_revision_and_persists_immutable_input",
            "test_snapshot_save_failure_prevents_evaluation",
            "test_workbook_snapshot_preserves_six_columns_and_survives_source_deletion",
        }
    ),
    "rag/backend/tests/test_graph_citations.py": frozenset(
        {
            "test_changed_before_response",
            "test_citation_source_key_is_returned",
            "test_full_scope_and_checked_question",
            "test_invalid_request",
            "test_manual_can_narrow_without_model",
            "test_no_guess_when_selection_invalid",
            "test_reject_before_selection",
            "test_revoked_during_selection",
        }
    ),
    "rag/backend/tests/test_graph_cross_kb_suggestions.py": frozenset(
        {
            "test_closed",
            "test_direct_only",
            "test_no_suggestion",
            "test_origin_selected_in_shared_source",
            "test_transient_publication",
        }
    ),
    "rag/backend/tests/test_graph_http.py": frozenset(
        {
            "test_archived_kb_denied_before_loading_an_unpublished_kb_is_empty",
            "test_citation_scope",
            "test_every_original_has_its_file_name_when_a_knowledge_base_is_unreadable",
            "test_expansion_checks_current_scope",
            "test_export_rechecks_content_and_scope",
            "test_graph_details_hide_admin_metrics",
            "test_graph_question_is_checked_before_lookup",
            "test_graph_run_failure_omits_inaccessible_profile",
            "test_graph_run_filter_and_aggregate_detail",
            "test_graph_run_records_method_only",
            "test_graph_runs_only_store_checked_questions_and_metrics",
            "test_history_rechecks_graph_paths_and_evidence",
            "test_input_validation",
            "test_kb_cannot_switch_to_profile",
            "test_kb_scope_lost_before_response",
            "test_old_graph_asks_for_a_rebuild",
            "test_one_failed_graph_keeps_the_others",
            "test_plan_only_on_explicit_profile_question",
            "test_plan_rechecks_access",
            "test_question_returns_originals_in_rank_order_without_an_answer",
            "test_removed_methods_are_rejected",
            "test_scope_and_selection",
            "test_scope_change_disappears",
            "test_source_changed_during_read",
            "test_unread_routes_are_reported",
        }
    ),
    "rag/backend/tests/test_graph_quality.py": frozenset(
        {
            "test_require_management_and_validate_parameters",
        }
    ),
    "rag/backend/tests/test_graph_recommend.py": frozenset(
        {
            "test_change_during_generation",
            "test_database_failure_does_not_retry",
            "test_failed_recommendation_records_only_category",
            "test_malformed_model_result_is_not_an_empty_answer",
            "test_model_order_does_not_accept_number_from_another_document",
            "test_no_generation_after_change",
            "test_only_selected_sources",
            "test_same_heading_in_two_documents_of_one_kb",
            "test_same_location_keeps_document_and_number",
            "test_scope_offers_only_available_recommendation",
            "test_separated_sources_in_same_document_share_group",
            "test_too_large_or_untrusted_input",
            "test_uses_the_shared_reasoning_effort",
        }
    ),
    "rag/backend/tests/test_graph_references.py": frozenset(
        {
            "test_empty_and_no_caller_control_of_filters",
            "test_only_selected_source_and_two_hops",
            "test_stale_and_unknown_return_same_error",
        }
    ),
    "rag/backend/tests/test_published_prompt_dependency.py": frozenset(
        {
            "test_failed_read_never_runs_downstream",
            "test_other_methods_do_not_read_configuration",
            "test_successful_empty_overrides_allow_builtin",
            "test_successful_overrides_are_isolated",
        }
    ),
    "rag/backend/tests/test_recipe_config_validation.py": frozenset(
        {
            "test_recipe_config_error_uses_safe_api_envelope",
        }
    ),
    "rag/backend/tests/test_service_logging.py": frozenset(
        {
            "test_service_factory_uses_common_wire_contract",
        }
    ),
    "rag/backend/tests/test_sheet_records.py": frozenset(
        {
            "test_preprocess_service_passes_options_only_to_converters_that_take_them",
        }
    ),
    "rag/backend/tests/test_wiki_api.py": frozenset(
        {
            "test_document_retry_preserves_kb_actor_and_does_not_notify_whole_kb",
        }
    ),
    "rag/backend/tests/test_wiki_graph_api.py": frozenset(
        {
            "test_explore_routes_serve_document_graph_connections_and_locate",
            "test_overview_prompts_unpaged_client_to_reload",
        }
    ),
    "rag/packages/rag_parser_core/tests/test_language_pack.py": frozenset(
        {
            "test_parse_service_binds_language_pack_from_request",
        }
    ),
    "rag/packages/rag_parser_core/tests/test_preprocess_contract.py": frozenset(
        {
            "test_convert_endpoint_roundtrip_with_stub_converter",
            "test_convert_runs_converter_in_worker",
            "test_converter_receives_options_by_keyword",
        }
    ),
    "rag/packages/rag_parser_core/tests/test_service_contract.py": frozenset(
        {
            "test_health_reports_backend_and_version",
            "test_health_reports_degraded_when_runtime_health_fails",
            "test_health_reports_ok_when_runtime_health_is_ready",
            "test_parse_roundtrips_structured_extraction",
            "test_parse_runs_external_adapter_in_worker",
        }
    ),
    "rag/services/parsers/docling/tests/test_extraction.py": frozenset(
        {
            "test_parse_endpoint_ignores_legacy_vision_options",
            "test_parse_ignores_malformed_progress_id",
            "test_parse_keeps_service_side_errors_as_unavailable",
            "test_parse_progress_is_readable_only_while_parsing",
            "test_parse_reports_broken_pdf_as_invalid_input",
        }
    ),
    "rag/services/parsers/docling/tests/test_runtime_models.py": frozenset(
        {
            "test_health_is_degraded_until_models_are_deployed",
            "test_parse_with_corrupt_models_fails_without_repairing",
            "test_parse_without_deployed_models_fails_without_downloading",
        }
    ),
    "rag/services/parsers/structured_records_jsonl/tests/test_main.py": frozenset(
        {
            "test_health_reports_backend",
            "test_parse_rejects_jsonl_outside_the_contract",
            "test_parse_returns_records_separated_by_boundaries",
        }
    ),
    "rag/services/parsers/unstructured/tests/test_runtime_models.py": frozenset(
        {
            "test_health_is_degraded_until_models_are_deployed",
        }
    ),
    "rag/services/parsers/xml_tree_json/tests/test_main.py": frozenset(
        {
            "test_health_reports_backend",
            "test_parse_rejects_json_that_is_not_supported_tree",
            "test_parse_returns_paragraph_elements_with_citation_labels",
        }
    ),
}


def is_component(path: str, name: str) -> bool:
    """リポジトリ相対パスと関数名（クラス内は Class.method）を完全一致で調べる。"""
    names = COMPONENTS.get(path)
    return names is not None and name in names
