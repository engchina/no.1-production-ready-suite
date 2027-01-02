"""業務別サンプルの API、対象分離、SQL の関係整合性を検証する。"""

import re
from unittest.mock import MagicMock

import httpx
import pytest

from app.features.nl2sql import router as nl2sql_router
from app.features.nl2sql.incremental_store import (
    MemoryIncrementalNl2SqlRepository,
    OracleIncrementalNl2SqlRepository,
)
from app.features.nl2sql.models import (
    Nl2SqlProfile,
    SampleDataMutationRequest,
    SampleDataset,
    SampleDataStep,
    SchemaCatalog,
    SchemaColumn,
    SchemaRefreshJobStatus,
    SchemaTable,
)
from app.features.nl2sql.sample_datasets import (
    SAMPLE_DATA_CONFIRMATION,
    SAMPLE_DATA_ROOT,
    SAMPLE_DATASETS,
)
from app.features.nl2sql.service import (
    Nl2SqlService,
    SchemaRefreshMutationSync,
    _split_sql_statements,
)
from app.features.nl2sql.store import MemoryNl2SqlStore
from app.main import app
from app.security.service import SecurityApiError
from app.settings import get_settings

_LEGACY_CONFIRMATIONS = ("SQL_ASSIST_SAMPLE", "NL2SQL_SALES_SAMPLE", "NL2SQL_INQUIRY_SAMPLE")


def make_service() -> Nl2SqlService:
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    service._catalog = SchemaCatalog(
        current_owner="APP", tables=[], refreshed_at="2026-09-13T00:00:00Z"
    )
    return service


def sample_catalog(service: Nl2SqlService, dataset: SampleDataset) -> SchemaCatalog:
    """サンプルの manifest と同じ種類・列構成のオブジェクトを持つ Oracle catalog。"""

    return SchemaCatalog(
        current_owner="APP",
        refreshed_at="2026-09-13T00:00:00Z",
        tables=service._sample_schema_tables(SampleDataStep.ALL, dataset),
    )


@pytest.mark.parametrize("dataset", list(SampleDataset))
async def test_api_dataset_preview_import_and_delete(
    dataset: SampleDataset, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = make_service()
    monkeypatch.setattr(nl2sql_router, "nl2sql_service", service)
    definition = SAMPLE_DATASETS[dataset]
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        # HR は既存 caller と同様に dataset を省略しても同じ SQL になる。確認語は全種類で共通。
        params = {} if dataset == SampleDataset.HR else {"dataset": dataset.value}
        preview = await client.get("/api/nl2sql/sample-data", params=params)
        assert preview.status_code == 200
        info = preview.json()["data"]
        assert info["dataset"] == dataset.value
        assert info["objects"] == list(definition.objects)
        assert info["confirmation"] == "ADMIN_EXECUTE"
        assert info["imported_objects"] == []
        payload = {**params, "confirmation": SAMPLE_DATA_CONFIRMATION}
        imported = await client.post("/api/nl2sql/sample-data/import", json=payload)
        assert imported.status_code == 200
        assert imported.json()["data"]["executed"] is True
        assert imported.json()["data"]["dataset"] == dataset.value
        info = (await client.get("/api/nl2sql/sample-data", params=params)).json()["data"]
        assert info["imported_objects"] == list(definition.objects)
        deleted = await client.post("/api/nl2sql/sample-data/delete", json=payload)
        assert deleted.status_code == 200
        assert deleted.json()["data"]["executed"] is True
        assert deleted.json()["data"]["dataset"] == dataset.value
        assert service.sample_data_info(dataset).imported_objects == []


@pytest.mark.parametrize("dataset", ["unknown", "../sql_assist_sample", "", "SALES"])
async def test_invalid_dataset_is_rejected_without_mutation(
    dataset: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = make_service()
    monkeypatch.setattr(nl2sql_router, "nl2sql_service", service)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/api/nl2sql/sample-data", params={"dataset": dataset})
        assert response.status_code == 422
        for operation in ("import", "delete"):
            response = await client.post(
                f"/api/nl2sql/sample-data/{operation}",
                json={"dataset": dataset, "confirmation": SAMPLE_DATA_CONFIRMATION},
            )
            assert response.status_code == 422
    assert service.get_catalog().tables == []


@pytest.mark.parametrize("incremental", [False, True])
@pytest.mark.parametrize("dataset", list(SampleDataset))
def test_dataset_and_owner_isolation(dataset: SampleDataset, incremental: bool) -> None:
    service = make_service()
    if incremental:
        service._incremental_repository = MemoryIncrementalNl2SqlRepository()
    for item in SAMPLE_DATASETS:
        service.import_sample_data(
            SampleDataMutationRequest(dataset=item, confirmation=SAMPLE_DATA_CONFIRMATION)
        )
    service._catalog.tables.extend(
        table.model_copy(update={"owner": "OTHER"}) for table in list(service._catalog.tables)
    )
    service._catalog.tables.append(
        SchemaTable(owner="APP", table_name="USER_TABLE", logical_name="利用者の表")
    )
    service._persist_local_catalog()
    before = service.get_catalog().model_copy(deep=True)
    definition = SAMPLE_DATASETS[dataset]
    # 種類ごとの旧確認語は受け付けず、ADMIN_EXECUTE だけで実行できる。
    for wrong_phrase in (*_LEGACY_CONFIRMATIONS, "WRONG", "admin_execute"):
        for operation in (service.import_sample_data, service.delete_sample_data):
            rejected = operation(
                SampleDataMutationRequest(dataset=dataset, confirmation=wrong_phrase)
            )
            assert rejected.executed is False
            assert {item.status for item in rejected.statements} == {"confirmation_required"}
            assert "ADMIN_EXECUTE" in rejected.warnings[0]
            assert service.get_catalog() == before

    result = service.delete_sample_data(
        SampleDataMutationRequest(dataset=dataset, confirmation=SAMPLE_DATA_CONFIRMATION)
    )
    assert result.executed
    after = {(t.owner, t.table_name): t for t in service.get_catalog().tables}
    expected = {
        (t.owner, t.table_name): t
        for t in before.tables
        if not (t.owner == "APP" and t.table_name in definition.objects)
    }
    assert after == expected
    assert service.sample_data_info(dataset).imported_objects == []


@pytest.mark.parametrize("dataset", [SampleDataset.SALES, SampleDataset.INQUIRIES])
def test_new_dataset_keeps_legacy_profile_and_has_independent_steps(dataset: SampleDataset) -> None:
    service = make_service()
    service._profiles["sql_assist_sample"] = Nl2SqlProfile(id="sql_assist_sample", name="人事")
    definition = SAMPLE_DATASETS[dataset]
    for step in (SampleDataStep.DATA, SampleDataStep.VIEWS):
        blocked = service.import_sample_data(
            SampleDataMutationRequest(
                dataset=dataset, step=step, confirmation=SAMPLE_DATA_CONFIRMATION
            )
        )
        assert not blocked.executed
        assert {item.status for item in blocked.statements} == {"missing_sample_tables"}
    for step in (SampleDataStep.TABLES, SampleDataStep.VIEWS, SampleDataStep.DATA):
        result = service.import_sample_data(
            SampleDataMutationRequest(
                dataset=dataset, step=step, confirmation=SAMPLE_DATA_CONFIRMATION
            )
        )
        assert result.executed
        if step == SampleDataStep.TABLES:
            assert all(t.row_count == 0 for t in service.get_catalog().tables)
    assert service.sample_data_info(dataset).imported_objects == list(definition.objects)
    counts = {t.table_name: t.row_count for t in service.get_catalog().tables}
    assert [counts[name] for name in definition.tables] == [
        item["row_count"] for item in definition.manifest if item["kind"] == "table"
    ]
    service.delete_sample_data(
        SampleDataMutationRequest(dataset=dataset, confirmation=SAMPLE_DATA_CONFIRMATION)
    )
    assert not service._profiles["sql_assist_sample"].archived


@pytest.mark.parametrize("dataset", list(SampleDataset))
@pytest.mark.parametrize("step", list(SampleDataStep))
def test_oracle_uses_selected_sql_status_scope_and_refresh_targets(
    dataset: SampleDataset, step: SampleDataStep, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = make_service()
    adapter = MagicMock()
    definition = SAMPLE_DATASETS[dataset]
    adapter.fetch_object_columns.return_value = sample_catalog(service, dataset)
    adapter.fetch_domain_types.return_value = dict(definition.domains)
    adapter.execute_admin_statements.side_effect = lambda statements, **kwargs: [
        {"index": i, "statement_type": sql.split()[0], "status": "success", "sql": sql}
        for i, sql in enumerate(statements, 1)
    ]
    monkeypatch.setattr(service, "_oracle_adapter", adapter)
    monkeypatch.setattr(service, "_use_oracle_runtime", lambda: True)
    sync = MagicMock(return_value=SchemaRefreshMutationSync(job_id="sample-refresh"))
    monkeypatch.setattr(service, "_submit_schema_refresh_after_admin_mutation", sync)
    audit = MagicMock()
    monkeypatch.setattr(service, "_record_admin_audit", audit)
    info = service.sample_data_info(dataset)
    assert info.imported_objects == list(definition.objects)
    adapter.fetch_object_columns.assert_called_once_with(
        {("APP", name) for name in definition.objects},
    )
    # 状態の確認で、制約・注釈まで読む重い取得を使わない（#7408）。
    adapter.fetch_catalog.assert_not_called()
    request = SampleDataMutationRequest(
        dataset=dataset, step=step, confirmation=SAMPLE_DATA_CONFIRMATION
    )
    result = service.import_sample_data(request)
    assert result.executed and result.schema_refresh_job_id == "sample-refresh"
    sections = ["tables", "views", "data"] if step == SampleDataStep.ALL else [step.value]
    adapter.execute_admin_statements.assert_called_once_with(
        [sql for section in sections for sql in info.sql[section]],
        atomic=False,
        ignored_error_codes=frozenset({"ORA-00955", "ORA-00001"}),
    )
    targets = sync.call_args.kwargs["target_objects"]
    expected = definition.views if step == SampleDataStep.VIEWS else definition.tables
    if step == SampleDataStep.ALL:
        expected = definition.objects
    assert {t.object_name for t in targets} == set(expected)
    assert all(t.owner == "APP" and t.expected_state == "present" for t in targets)
    assert audit.call_args.kwargs["detail"]["dataset"] == dataset.value
    adapter.execute_admin_statements.reset_mock()
    result = service.delete_sample_data(request)
    assert result.executed
    adapter.execute_admin_statements.assert_called_once_with(
        info.sql["delete"], atomic=False, ignored_error_codes=frozenset({"ORA-00942"})
    )
    targets = sync.call_args.kwargs["target_objects"]
    assert {t.object_name for t in targets} == set(definition.objects)
    assert all(t.expected_state == "absent" for t in targets)
    # 削除（DROP）も取り込みと同じく実行の監査を残す（#948）。
    delete_audit = audit.call_args.kwargs
    assert delete_audit["operation"] == "sample_data_delete"
    assert delete_audit["executed"] is True
    assert delete_audit["detail"]["dataset"] == dataset.value
    assert delete_audit["detail"]["success_count"] == len(info.sql["delete"])
    assert set(definition.objects) <= set(delete_audit["target"].split(","))


@pytest.mark.parametrize("dropped", ["success", "skipped"])
@pytest.mark.parametrize("local", ["empty", "latest", "stale"])
@pytest.mark.parametrize("dataset", list(SampleDataset))
def test_oracle_delete_leaves_stored_catalog_to_the_refresh_job(
    dataset: SampleDataset, local: str, dropped: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#7705: プロセスの中の一覧が空・最新・古いのどれでも、消した対象だけが一覧から外れる。"""

    service = make_service()
    repository = MemoryIncrementalNl2SqlRepository()
    service._incremental_repository = service._refresh_job_repository = repository
    user_tables = [
        SchemaTable(owner="APP", table_name=name, logical_name=name, comment=f"{name} の注釈")
        for name in ("USER_TABLE_A", "USER_TABLE_B")
    ]
    stored = [
        *user_tables,
        *(table for item in SAMPLE_DATASETS for table in sample_catalog(service, item).tables),
    ]
    manifest = {(table.owner, table.table_name): "ddl-1" for table in stored}
    repository.apply_schema_refresh(
        catalog=SchemaCatalog(current_owner="APP", refreshed_at="t1", tables=stored),
        manifest=manifest,
        changed_keys=set(manifest),
        deleted_keys=set(),
    )
    service._catalog.tables = {
        "empty": [],
        "latest": list(stored),
        "stale": [user_tables[0].model_copy(update={"comment": "古い注釈"})],
    }[local]
    adapter = MagicMock()
    adapter.fetch_object_columns.return_value = sample_catalog(service, dataset)
    adapter.fetch_domain_types.return_value = dict(SAMPLE_DATASETS[dataset].domains)
    adapter.execute_admin_statements.side_effect = lambda statements, **kwargs: [
        {"index": i, "statement_type": sql.split()[0], "status": dropped, "sql": sql}
        for i, sql in enumerate(statements, 1)
    ]
    adapter.fetch_schema_manifest.return_value = {}
    adapter.fetch_catalog_objects.return_value = SchemaCatalog(refreshed_at="t2", tables=[])
    adapter.catalog_fingerprint.return_value = "fingerprint"
    monkeypatch.setattr(service, "_oracle_adapter", adapter)
    monkeypatch.setattr(service, "_use_oracle_runtime", lambda: True)
    monkeypatch.setattr(service, "_record_admin_audit", MagicMock())
    monkeypatch.setattr(get_settings(), "nl2sql_schema_refresh_worker_mode", "external")
    version = repository.get_catalog_head().catalog_version

    result = service.delete_sample_data(
        SampleDataMutationRequest(dataset=dataset, confirmation=SAMPLE_DATA_CONFIRMATION)
    )

    assert result.executed and result.schema_refresh_job_id
    # 版が進むと、採取の途中の job が「採取中にカタログが更新されました」で失敗する。
    assert repository.get_catalog_head().catalog_version == version
    assert service.run_next_schema_refresh_job()
    job = service.get_schema_refresh_job(result.schema_refresh_job_id)
    assert job is not None and job.status == SchemaRefreshJobStatus.DONE
    expected = [t for t in stored if t.table_name not in SAMPLE_DATASETS[dataset].objects]
    after = {table.table_name: table for table in repository.load_catalog().tables}
    assert after == {table.table_name: table for table in expected}


def test_local_catalog_is_never_saved_over_the_oracle_catalog(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    connect = MagicMock()
    service = make_service()
    service._incremental_repository = OracleIncrementalNl2SqlRepository(connection_factory=connect)
    monkeypatch.setattr(service, "_use_oracle_runtime", lambda: True)
    service._persist_local_catalog()
    connect.assert_not_called()


@pytest.mark.parametrize("operation", ["import_sample_data", "delete_sample_data"])
def test_domain_checks_current_permission_before_mutation(
    operation: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = make_service()
    monkeypatch.setattr(get_settings(), "auth_mode", "authenticated")
    security = MagicMock()
    security.principal_for_worker.return_value.has_permission.return_value = False
    monkeypatch.setattr("app.security.service.get_security_service", lambda: security)
    with pytest.raises(SecurityApiError) as caught:
        getattr(service, operation)(
            SampleDataMutationRequest(
                dataset=SampleDataset.SALES, confirmation=SAMPLE_DATA_CONFIRMATION
            )
        )
    assert caught.value.status_code == 403
    assert service.get_catalog().tables == []


@pytest.mark.parametrize("dataset", list(SampleDataset))
def test_manifest_matches_sample_sql(dataset: SampleDataset) -> None:
    # manifest は開発の ADB に入れたサンプルの目録から作る。SQL を変えたら作り直す
    # （docs/sample-data.md）。
    # ここでは SQL と manifest の食い違い（オブジェクト・列・作成と削除の順）を確かめる。
    definition = SAMPLE_DATASETS[dataset]
    sections = make_service().sample_data_info(dataset).sql
    created = [
        match.group(1)
        for section in ("tables", "views")
        for statement in sections[section]
        if (match := re.match(r"CREATE (?:OR REPLACE )?(?:TABLE|VIEW) (\w+)", statement))
    ]
    assert created == list(definition.objects)
    for item in definition.manifest:
        ddl = next(
            statement
            for statement in sections["views" if item["kind"] == "view" else "tables"]
            if re.match(rf"CREATE (?:OR REPLACE )?(?:TABLE|VIEW) {item['name']}\b", statement)
        )
        for column in item["columns"]:
            assert re.search(rf"\b{column['name']}\b", ddl), (item["name"], column["name"])
        if item["kind"] != "view":
            assert item["row_count"] > 0
    dropped = [
        match.group(1)
        for statement in sections["delete"]
        if (match := re.match(r"DROP (?:TABLE|VIEW) (\w+)", statement))
    ]
    assert dropped == list(reversed(definition.objects))
    # 何度入れても同じ値になるよう、日付と値は固定にする（#6456）。
    data = "\n".join(sections["data"]).upper()
    for word in ("SYSDATE", "SYSTIMESTAMP", "CURRENT_DATE", "DBMS_RANDOM", "SYS_GUID"):
        assert word not in data


def test_sample_domains_are_created_and_dropped_idempotently() -> None:
    for definition in SAMPLE_DATASETS.values():
        sql = {
            part: (SAMPLE_DATA_ROOT / definition.directory / f"{part}.sql").read_text(
                encoding="utf-8"
            )
            for part in ("tables", "delete")
        }
        domains = re.findall(r"CREATE DOMAIN IF NOT EXISTS (\w+)", sql["tables"])
        assert len(domains) == 1
        # ドメインは表を消した後に消す。使われている間は Oracle が削除を拒む。
        statements = _split_sql_statements(sql["delete"])
        assert statements[-1] == f"DROP DOMAIN IF EXISTS {domains[0]}"


def test_sample_object_names_have_no_legacy_prefix() -> None:
    service = make_service()
    for dataset, definition in SAMPLE_DATASETS.items():
        assert not any(name.startswith(("SAMPLE_", "NL2SQL_")) for name in definition.objects)
        sections = service.sample_data_info(dataset).sql
        assert "SAMPLE_NL2SQL_" not in "\n".join(s for items in sections.values() for s in items)


def _oracle_service(
    monkeypatch: pytest.MonkeyPatch, catalog: SchemaCatalog
) -> tuple[Nl2SqlService, MagicMock]:
    service = make_service()
    adapter = MagicMock()
    adapter.fetch_object_columns.return_value = catalog
    adapter.fetch_domain_types.return_value = {}
    adapter.execute_admin_statements.side_effect = lambda statements, **kwargs: [
        {"index": i, "statement_type": sql.split()[0], "status": "success", "sql": sql}
        for i, sql in enumerate(statements, 1)
    ]
    monkeypatch.setattr(service, "_oracle_adapter", adapter)
    monkeypatch.setattr(service, "_use_oracle_runtime", lambda: True)
    monkeypatch.setattr(
        service,
        "_submit_schema_refresh_after_admin_mutation",
        MagicMock(return_value=SchemaRefreshMutationSync(job_id="sample-refresh")),
    )
    monkeypatch.setattr(service, "_record_admin_audit", MagicMock())
    return service, adapter


@pytest.mark.parametrize("dataset", list(SampleDataset))
def test_oracle_same_name_user_object_blocks_import_and_delete(
    dataset: SampleDataset, monkeypatch: pytest.MonkeyPatch
) -> None:
    # 接頭辞がないため利用者の同名表と衝突し得る。構成が異なる表には DROP / INSERT を実行しない。
    definition = SAMPLE_DATASETS[dataset]
    user_table = SchemaTable(
        owner="APP",
        table_name=definition.tables[-1],
        logical_name="利用者の表",
        columns=[SchemaColumn(column_name="ID", logical_name="ID", data_type="NUMBER")],
    )
    service, adapter = _oracle_service(
        monkeypatch,
        SchemaCatalog(
            current_owner="APP", refreshed_at="2026-09-13T00:00:00Z", tables=[user_table]
        ),
    )
    info = service.sample_data_info(dataset)
    assert info.imported_objects == []
    assert info.conflicting_objects == [definition.tables[-1]]
    assert any(definition.tables[-1] in warning for warning in info.warnings)
    request = SampleDataMutationRequest(dataset=dataset, confirmation=SAMPLE_DATA_CONFIRMATION)
    for operation in (service.import_sample_data, service.delete_sample_data):
        result = operation(request)
        assert result.executed is False
        assert {item.status for item in result.statements} == {"blocked"}
        assert definition.tables[-1] in result.warnings[0]
    adapter.execute_admin_statements.assert_not_called()


def test_oracle_view_with_table_columns_is_not_treated_as_sample(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = make_service()
    catalog = sample_catalog(service, SampleDataset.SALES)
    catalog.tables[0] = catalog.tables[0].model_copy(update={"table_type": "view"})
    service, adapter = _oracle_service(monkeypatch, catalog)
    info = service.sample_data_info(SampleDataset.SALES)
    assert info.conflicting_objects == [catalog.tables[0].table_name]
    result = service.delete_sample_data(
        SampleDataMutationRequest(
            dataset=SampleDataset.SALES, confirmation=SAMPLE_DATA_CONFIRMATION
        )
    )
    assert not result.executed
    adapter.execute_admin_statements.assert_not_called()


def test_oracle_metadata_failure_fails_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.features.nl2sql.oracle_adapter import OracleAdapterError

    service, adapter = _oracle_service(monkeypatch, SchemaCatalog(refreshed_at="", tables=[]))
    adapter.fetch_object_columns.side_effect = OracleAdapterError("ORA-12541")
    request = SampleDataMutationRequest(
        dataset=SampleDataset.SALES, confirmation=SAMPLE_DATA_CONFIRMATION
    )
    for operation in (service.import_sample_data, service.delete_sample_data):
        result = operation(request)
        assert result.executed is False
        assert {item.status for item in result.statements} == {"error"}
    adapter.execute_admin_statements.assert_not_called()


@pytest.mark.parametrize("dataset", list(SampleDataset))
def test_oracle_previous_sample_version_is_not_treated_as_sample(
    dataset: SampleDataset, monkeypatch: pytest.MonkeyPatch
) -> None:
    # 旧版のサンプル（同名で列が少ない表）は今の manifest と構成が違うため、利用者の表として扱い、
    # 取り込み・削除を実行しない。旧版は利用者が消してから入れ直す（docs/sample-data.md）。
    service = make_service()
    catalog = sample_catalog(service, dataset)
    first = catalog.tables[0]
    catalog.tables[0] = first.model_copy(update={"columns": first.columns[:-1]})
    service, adapter = _oracle_service(monkeypatch, catalog)
    info = service.sample_data_info(dataset)
    assert info.conflicting_objects == [first.table_name]
    request = SampleDataMutationRequest(dataset=dataset, confirmation=SAMPLE_DATA_CONFIRMATION)
    for operation in (service.import_sample_data, service.delete_sample_data):
        assert operation(request).executed is False
    adapter.execute_admin_statements.assert_not_called()


@pytest.mark.parametrize("dataset", list(SampleDataset))
def test_oracle_same_name_user_domain_blocks_import_and_delete(
    dataset: SampleDataset, monkeypatch: pytest.MonkeyPatch
) -> None:
    # サンプルが作る DOMAIN と同名で型の違う DOMAIN は利用者のものとみなし、削除の
    # DROP DOMAIN で消さないよう、取り込み・削除を止める。表が無くても止める。
    definition = SAMPLE_DATASETS[dataset]
    (domain,) = definition.domains
    service, adapter = _oracle_service(
        monkeypatch, SchemaCatalog(current_owner="APP", refreshed_at="", tables=[])
    )
    adapter.fetch_domain_types.return_value = {domain: "DATE"}
    info = service.sample_data_info(dataset)
    assert info.conflicting_objects == [domain]
    request = SampleDataMutationRequest(dataset=dataset, confirmation=SAMPLE_DATA_CONFIRMATION)
    for operation in (service.import_sample_data, service.delete_sample_data):
        result = operation(request)
        assert result.executed is False
        assert {item.status for item in result.statements} == {"blocked"}
    adapter.execute_admin_statements.assert_not_called()
    adapter.fetch_domain_types.assert_called_with([domain])
    # 同じ型の DOMAIN（サンプルが作ったもの）は止めない。
    adapter.fetch_domain_types.return_value = dict(definition.domains)
    assert service.delete_sample_data(request).executed


def test_deterministic_same_name_user_object_is_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_service()
    user_table = SchemaTable(
        owner="APP",
        table_name="SALES_ORDER",
        logical_name="利用者の受注",
        columns=[SchemaColumn(column_name="ID", logical_name="ID", data_type="NUMBER")],
    )
    service._catalog.tables.append(user_table)
    request = SampleDataMutationRequest(
        dataset=SampleDataset.SALES, confirmation=SAMPLE_DATA_CONFIRMATION
    )
    for operation in (service.import_sample_data, service.delete_sample_data):
        result = operation(request)
        assert result.executed is False
        assert {item.status for item in result.statements} == {"blocked"}
    assert service._catalog.tables == [user_table]
    # 他の種類のサンプルは名前が重ならないため操作できる。
    assert service.import_sample_data(
        SampleDataMutationRequest(
            dataset=SampleDataset.INQUIRIES, confirmation=SAMPLE_DATA_CONFIRMATION
        )
    ).executed


@pytest.mark.parametrize("dataset", list(SampleDataset))
def test_sample_quality_evaluation_workbook_parses_and_uses_own_objects(
    dataset: SampleDataset,
) -> None:
    # 各サンプルの問題集は品質評価にそのまま取り込め、期待SQLはそのサンプルの
    # オブジェクトだけを使う。
    # 期待SQLの実行結果は開発の ADB で確かめる（docs/sample-data.md）。
    from app.features.nl2sql.quality_evaluation_service import QualityEvaluationService
    from app.features.nl2sql.quality_evaluation_store import MemoryQualityEvaluationRepository

    definition = SAMPLE_DATASETS[dataset]
    path = SAMPLE_DATA_ROOT / definition.directory / "quality_evaluation.xlsx"
    service = QualityEvaluationService(
        make_service(), repository=MemoryQualityEvaluationRepository()
    )
    cases = service.parse_cases(path.read_bytes(), path.name)
    assert 10 <= len(cases) <= 15
    others = {
        name for other, item in SAMPLE_DATASETS.items() if other != dataset for name in item.objects
    } - set(definition.objects)
    for case in cases:
        names = set(re.findall(r"\b(?:FROM|JOIN)\s+(\w+)", case.expected_sql, flags=re.I))
        assert names and names <= set(definition.objects), (case.case_id, names)
        assert not names & others


def test_domain_type_keeps_byte_and_char_length_apart() -> None:
    # BYTE 長の利用者の DOMAIN を、サンプルの CHAR 長の DOMAIN と同じ型にしない。
    from app.features.nl2sql.oracle_adapter import _domain_column_type

    assert _domain_column_type(("VARCHAR2", 200, 200, None, None)) == "VARCHAR2(200)"
    assert _domain_column_type(("VARCHAR2", 800, 200, None, None)) == "VARCHAR2(200 CHAR)"
    assert _domain_column_type(("NUMBER", 22, 0, 4, 3)) == "NUMBER(4,3)"
