"""Graph 設定の保存。親 KB のロックで初回を含む更新を直列化する。"""

from app.clients.oracle import (
    OracleClient,
    OracleConnectionProtocol,
    _execute,
    _fetch_one,
    _int_value,
    _json_bind,
    _json_input_sizes,
    _json_loads,
    _oracle_knowledge_base_access_predicate_sql,
    _with_tenant_bind,
)
from app.rag.graph_build_config import (
    GraphBuildConfig,
    GraphConfigRevision,
    GraphDisplayConfig,
    next_config_revision,
)
from app.rag.request_context import current_audit_request_context
from app.schemas.graph_config import GraphConfigData, GraphConfigUpdate
from app.schemas.graph_transfer import GraphTransferPreview, GraphTransferRequest, compare_settings
from app.security.permissions import GRAPH_DISPLAY, GRAPH_EDIT, GRAPH_PUBLISH


def _authorize_update(
    current: GraphConfigData, update: GraphConfigUpdate, actions: frozenset[str]
) -> None:
    if GRAPH_EDIT not in actions and (not current.revision or update.config != current.config):
        raise PermissionError
    if update.config.publication != current.config.publication and GRAPH_PUBLISH not in actions:
        raise PermissionError
    if GRAPH_DISPLAY not in actions:
        # 型の削除に伴う色の除去と、新しい型の初期色だけを許可する。
        old = current.display.for_types(current.config)
        colors = update.display.for_types(update.config)
        if any(role != old.get(key, "primary") for key, role in colors.items()):
            raise PermissionError


class GraphConfigConflict(Exception):
    """読み出した後に抽出か表示の設定が変わった。"""


class ArchivedKnowledgeBase(Exception):
    """アーカイブ済みの KB は変更できない。"""


def _settings(row: dict[str, object]) -> GraphConfigData:
    if row["revision"] is None:
        return GraphConfigData(
            config=GraphBuildConfig(schema_version=1, mode="automatic"),
            display=GraphDisplayConfig(),
            revision=0,
            display_revision=0,
        )
    data = GraphConfigData.model_validate(_json_loads(row["config_json"]))
    if data.revision != _int_value(row["revision"]) or data.config.digest != row["config_digest"]:
        raise RuntimeError("Graph の保存済み設定の版を確認できません。")
    return data


def _read_sql() -> str:
    return f"""SELECT kb.status,kb.tenant_id_hash,c.revision, c.config_digest,
        c.config_json
        FROM rag_knowledge_bases kb
        OUTER APPLY (
            SELECT revision, config_digest, config_json FROM rag_kb_graph_configs
            WHERE knowledge_base_id=kb.knowledge_base_id
            ORDER BY revision DESC FETCH FIRST 1 ROW ONLY
        ) c
        WHERE kb.knowledge_base_id=:kb_id
          AND {_oracle_knowledge_base_access_predicate_sql(alias="kb")}"""


class GraphConfigStore:
    def __init__(self, oracle: OracleClient) -> None:
        self.oracle = oracle

    async def get(self, kb_id: str) -> GraphConfigData | None:
        row = await self.oracle._fetch_one(_read_sql(), _with_tenant_bind({"kb_id": kb_id}))
        return _settings(row) if row else None

    async def preview(
        self, kb_id: str, request: GraphTransferRequest
    ) -> GraphTransferPreview | None:
        def operation(connection: OracleConnectionProtocol) -> GraphTransferPreview | None:
            def read(key: str) -> dict[str, object] | None:
                return _fetch_one(connection, _read_sql(), _with_tenant_bind({"kb_id": key}))

            target = read(kb_id)
            if not target:
                return None
            if target["status"] != "ACTIVE":
                raise ArchivedKnowledgeBase
            source = request.settings
            if source is None:
                assert request.source_knowledge_base_id
                row = read(request.source_knowledge_base_id)
                if not row or row["tenant_id_hash"] != target["tenant_id_hash"]:
                    return None
                source = _settings(row)
            return compare_settings(_settings(target), source)

        return await self.oracle._run_transaction(operation)

    async def save(self, kb_id: str, update: GraphConfigUpdate) -> GraphConfigData | None:
        actor = current_audit_request_context().user_uuid
        if not actor:
            raise PermissionError("操作する利用者を確認できません。")

        def operation(connection: OracleConnectionProtocol) -> GraphConfigData | None:
            binds = _with_tenant_bind({"kb_id": kb_id})
            kb = _fetch_one(
                connection,
                f"""SELECT status FROM rag_knowledge_bases WHERE knowledge_base_id=:kb_id
                    AND {_oracle_knowledge_base_access_predicate_sql()} FOR UPDATE""",
                binds,
            )
            if not kb:
                return None
            if kb["status"] != "ACTIVE":
                raise ArchivedKnowledgeBase
            # ロック取得を待った後の版を別の文で読む。
            row = _fetch_one(connection, _read_sql(), binds)
            if not row:
                return None
            current = _settings(row)
            if (update.expected_revision, update.expected_display_revision) != (
                current.revision,
                current.display_revision,
            ):
                raise GraphConfigConflict
            _authorize_update(current, update, current_audit_request_context().graph_actions)
            candidate = next_config_revision(
                kb_id,
                update.config,
                expected_revision=update.expected_revision,
                current=GraphConfigRevision(kb_id, current.revision, current.config)
                if current.revision
                else None,
            )
            result = GraphConfigData(
                config=candidate.config,
                revision=candidate.revision,
                display=update.display,
                display_revision=current.display_revision + (update.display != current.display),
            )
            if result == current:
                return current
            # 色だけの変更では抽出設定の版・指紋・作成者と、構築の履歴を保つ。
            statement = (
                """UPDATE rag_kb_graph_configs SET config_json=:payload
                WHERE knowledge_base_id=:kb_id AND revision=:rev"""
                if result.revision == current.revision
                else """INSERT INTO rag_kb_graph_configs
                (knowledge_base_id, revision, config_digest, config_json, actor_uuid)
                VALUES (:kb_id, :rev, :digest, :payload, :actor)"""
            )
            _execute(
                connection,
                statement,
                {
                    "kb_id": kb_id,
                    "rev": result.revision,
                    "actor": actor,
                    "digest": candidate.config.digest,
                    "payload": _json_bind(result.model_dump(mode="json")),
                },
                input_sizes=_json_input_sizes("payload"),
            )
            return result

        return await self.oracle._run_transaction(operation)
