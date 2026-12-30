# NL2SQL Manual Integration

`nl2sql_manual_integration.py` is a local smoke test for real Oracle Select AI wiring. It uses the shared `platform/.env` (`PLATFORM_*`) and
`backend/.env` (`NL2SQL_*`) through the existing FastAPI settings (#211) and does
not print secret values.

Safe preview-only check:

```bash
uv run python scripts/nl2sql_manual_integration.py
```

Oracle diagnostics has an outer timeout guard. If the driver/network does not
return quickly, the script stops before previewing SQL:

```bash
uv run python scripts/nl2sql_manual_integration.py --require-oracle --diagnostics-timeout 8
```

Diagnostics-only mode exits after the first diagnostics step. It does not
refresh assets, preview SQL, execute jobs, or mutate Oracle state:

```bash
uv run python scripts/nl2sql_manual_integration.py --diagnostics-only --json-report reports/nl2sql-diagnostics.json
```

OCI Enterprise AI-required check (DB admin chat, SQL analysis, clarification and
other LLM calls outside SQL generation). This fails fast when
`PLATFORM_OCI_ENTERPRISE_AI_ENDPOINT`, `PLATFORM_OCI_ENTERPRISE_AI_API_KEY`, or an Enterprise AI
model is missing:

```bash
uv run python scripts/nl2sql_manual_integration.py --require-enterprise-ai
```

Oracle-required check with asset refresh:

```bash
uv run python scripts/nl2sql_manual_integration.py --require-oracle --refresh-catalog --refresh-assets
```

Production persistence-required check. This fails when NL2SQL state is still
process-local memory instead of the Oracle JSON state table:

```bash
uv run python scripts/nl2sql_manual_integration.py --require-oracle --require-oracle-persistence
```

Cross-process asset metadata check. First refresh assets once, then run the
second command in a new process to prove Select AI profile metadata
was restored from Oracle persistence rather than process memory:

```bash
uv run python scripts/nl2sql_manual_integration.py --require-oracle --require-oracle-persistence --refresh-assets --allowed-table YOUR_TABLE
uv run python scripts/nl2sql_manual_integration.py --require-oracle --require-oracle-persistence --require-refreshed-assets --allowed-table YOUR_TABLE
```

When the default profile still points at local mock tables, pass one or more
real Oracle tables. The script creates/updates a `manual_integration` profile
for the smoke test:

```bash
uv run python scripts/nl2sql_manual_integration.py --require-oracle --refresh-catalog --refresh-assets --allowed-table YOUR_TABLE
```

Full smoke including generated SQL execution:

```bash
uv run python scripts/nl2sql_manual_integration.py --require-oracle --refresh-assets --execute
```

One-command production smoke. This runs asset refresh, post-refresh diagnostics,
preview, generated SQL execution, and supporting feature checks in sequence:

```bash
uv run python scripts/nl2sql_manual_integration.py --require-oracle --require-oracle-persistence --full-smoke --allowed-table YOUR_TABLE
```

Production release gate alias. This expands to full smoke, requires Oracle
runtime, requires Oracle-backed NL2SQL state persistence, and verifies refreshed
Select AI profiles after refresh:

```bash
uv run python scripts/nl2sql_manual_integration.py --release-gate --allowed-table YOUR_TABLE
uv run python scripts/nl2sql_manual_integration.py --release-gate --allowed-table YOUR_TABLE --json-report reports/nl2sql-release-gate.json
```

`--json-report` writes a machine-readable artifact with `ok`, `exit_code`,
profile/table inputs, summary counts, and every step result for CI or
operations dashboards. The report also includes `started_at`, `finished_at`,
and `elapsed_ms`.

Real-schema smoke after catalog refresh. Replace the table/question with a known
table from the configured Oracle schema:

```bash
uv run python scripts/nl2sql_manual_integration.py --require-oracle --refresh-catalog --refresh-assets --execute --debug-raw-preview --allowed-table YOUR_TABLE --question "YOUR_TABLE から主要な列を一覧して"
```

Support checks for the absorbed No.1-SQL-Assist features (comment suggestions,
COMMENT ON SQL generation, synthetic cases, deterministic evaluation, persisted
evaluation sets/run history). This does not run DDL
against business tables; it creates and archives one temporary NL2SQL evaluation
set and records one deterministic evaluation run in the NL2SQL state store:

```bash
uv run python scripts/nl2sql_manual_integration.py --require-oracle --check-supporting-features
```

Raw response troubleshooting for Select AI preview. This prints
truncated DBMS_CLOUD_AI return values only; it does not
print environment variables or secrets:

```bash
uv run python scripts/nl2sql_manual_integration.py --require-oracle --debug-raw-preview
```

Cleanup manual Oracle assets after explicit confirmation:

```bash
uv run python scripts/nl2sql_manual_integration.py --cleanup-assets --confirm-cleanup --profile-id manual_integration
```

Confirmed cleanup:

```bash
uv run python scripts/nl2sql_manual_integration.py --require-oracle --cleanup-assets --confirm-cleanup --profile-id manual_integration
```

`--refresh-assets` creates/replaces the Oracle Select AI profile. `--execute`
runs the generated `SELECT` SQL and writes a history item through the normal
NL2SQL job path. `--require-oracle` enforces Oracle runtime;
`--require-enterprise-ai` enforces real OCI Enterprise AI readiness;
`--require-feedback-embedding` enforces OCI GenAI embedding readiness for the
classifier; `--require-oracle-persistence` enforces Oracle-backed NL2SQL state
persistence; `--require-refreshed-assets` enforces a ready Select AI profile.
Each diagnostics / preview / job line prints non-secret readiness metadata,
including runtime and Select AI profile.
When `--refresh-assets` is used, the script prints `diagnostics_after_refresh`
so the initial pre-refresh readiness warning can be distinguished from the
post-refresh state.
`--check-supporting-features` does not run DDL against business tables; it
validates metadata suggestions, COMMENT ON SQL generation, evaluation helper
flows, persisted evaluation set create/update/archive, and evaluation run
history.
`--debug-raw-preview` is for troubleshooting live Oracle package responses when
the normalized preview path falls back because no SQL could be extracted.
`--cleanup-assets` only prints the target assets unless `--confirm-cleanup` is
also passed.
`--full-smoke` is a mutating smoke mode: it refreshes Oracle assets,
writes job/history records, and executes generated SELECT SQL
when the runtime is configured.
`--release-gate` is the production gate alias for `--full-smoke` plus Oracle
runtime and Oracle persistence requirements.
