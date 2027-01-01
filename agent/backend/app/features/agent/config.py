"""Agent Runtime 用の実効設定。

`.env` / pydantic-settings を初期値にし、UI からの PATCH はプロセス内 override として保持する。
本番では Secret / DB 永続化へ置き換える。
"""

from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from contextlib import ExitStack, contextmanager
from threading import Lock
from typing import Literal

from pr_backend_core.api.edit_version import edit_etag, ensure_edit_version
from pydantic import BaseModel, Field

from app.features.agent.approval_transaction import approval_stack
from app.features.agent.mcp_url import mask_url_credentials
from app.settings import get_settings

# 認証方式。`oci_signature` は「システム設定 › OCI 認証」の API キーでリクエストに署名する（#5932。
# 接続ごとの secret を持たない）。A2A の接続は `service_token`（3 製品の間の token）を使えない。
McpAuthMode = Literal[
    "none", "api_key", "oauth_client_credentials", "service_token", "oci_signature"
]
# 接続のプロトコル（#5932）。`mcp` は MCP のサーバー（ツールは `tools/list`）、`a2a` は外部の Agent
# （A2A。Agent card を読み、1 つの Agent を 1 つのツールにする。`features/agent/a2a.py`）。
McpConnectionProtocol = Literal["mcp", "a2a"]

# RAG / NL2SQL の MCP 接続（#757）。各製品の `POST /api/mcp` を、Run の利用者を `sub` にした
# サービストークン（aud は製品名）で呼ぶ（#233）。URL は terraform・init_script が書く
# `AGENT_EXTERNAL_RAG_MCP_URL` / `AGENT_EXTERNAL_NL2SQL_MCP_URL` を初期値にする。
# 接続 ID はツール名の接頭辞（`rag__` / `nl2sql__`）と評価・記録が使うため変えない。
PRODUCT_MCP_CONNECTION_IDS: tuple[str, ...] = ("rag", "nl2sql")
# 標準の接続の表示名（#1325）。製品の略称だけでは用途が伝わらないため、用途の名前に製品名を添える。
# 名前は配備が決め、画面・API では変えない（保存した名前も復元しない）。
PRODUCT_MCP_CONNECTION_LABELS: dict[str, str] = {
    "rag": "ナレッジ検索（RAG）",
    "nl2sql": "データ問い合わせ（NL2SQL）",
}
# 標準の接続の呼び先の製品名（失敗の案内の「〜のサービスが起動しているか」に使う）。
PRODUCT_MCP_SERVICE_NAMES: dict[str, str] = {"rag": "RAG", "nl2sql": "NL2SQL"}

# Oracle AI Data Platform（AIDP）の Agent の組み込みの接続（#5932）。AIDP を配備した構成
# （`PLATFORM_AIDP_OCID` がある）にだけ出す。プロトコル（A2A）と認証（OCI 署名）は固定で、管理者が
# Agent の endpoint の URL を 1 回入れる。接続 ID は組み込みのスキルの宣言とツール名の接頭辞
# （`aidp__`）が使うため、AIDP を配備していない構成でも画面・API・宣言の接続には使わせない。
AIDP_CONNECTION_ID = "aidp"
AIDP_CONNECTION_LABEL = "AI Data Platform の Agent"
# AIDP の Agent は応答までに LLM とデータの処理を挟むため、既定の待ち時間は MCP の既定より長くする
# （画面で変えられる）。
AIDP_DEFAULT_TIMEOUT_SECONDS = 120.0


def aidp_deployed() -> bool:
    """AIDP を配備した構成か（共通の設定 `PLATFORM_AIDP_OCID` がある。#5917）。"""
    return bool(get_settings().aidp_ocid.strip())


def aidp_gateway_host() -> str | None:
    """AIDP の Agent の gateway の host（`PLATFORM_AIDP_REGION` から決まる）。

    AIDP を配備していない・リージョンが未設定なら None。
    """
    region = get_settings().aidp_region.strip()
    if not aidp_deployed() or not region:
        return None
    return f"gateway.aidp.{region}.oci.oraclecloud.com"


class McpConnectionConfig(BaseModel):
    """MCP 接続（#757。旧「外部 MCP」のサーバー・外部 RAG・外部 NL2SQL をまとめたもの）。"""

    server_id: str
    label: str | None = None
    # プロトコル（#5932）。保存した値の無い接続は MCP。
    protocol: McpConnectionProtocol = "mcp"
    # MCP の endpoint の URL。A2A の接続では Agent の endpoint の URL（`message/send` の送り先）。
    base_url: str | None = None
    # A2A の Agent card の URL。空なら endpoint から決める（`a2a.agent_card_url`）。
    agent_card_url: str | None = None
    # 認証方式。未指定なら設定された資格情報から推定する（OAuth > API キー > なし）。
    auth_mode: McpAuthMode | None = None
    api_key: str | None = None
    session_id: str | None = None
    oauth_token_url: str | None = None
    oauth_client_id: str | None = None
    oauth_client_secret: str | None = None
    oauth_scope: str | None = None
    # サービストークンの aud（呼び先の製品名）。未指定なら server_id。
    service_audience: str | None = None
    timeout_seconds: float = 10.0
    # 由来層: builtin(RAG / NL2SQL) / env(JSON 宣言) / runtime(UI/API 追加)
    source: str = "runtime"
    # 配備（環境変数）が URL を決めた標準の接続か（#1325）。True なら URL を画面・API で変えられず、
    # 保存した URL も復元しない。起動のたびに設定から決める（保存した値は使わない）。
    base_url_locked: bool = False
    # ツールの注釈（`readOnlyHint`）を既定の判定に使うか（#1832・#1875）。外部の接続は既定でオフで、
    # 管理者が接続の画面で確かめてからオンにする。オフの接続では `readOnlyHint=true` のツールも、
    # ポリシーで個別に決めなければ既定の動作にする（MCP の仕様: 信頼しないサーバーの注釈は
    # untrusted）。保存した値の無い既存の外部の接続もオフ（未リリースのため互換は持たない）。
    # 標準の接続（RAG / NL2SQL）は Agent がツールの性質を知っているので、この値によらず常に使う。
    trust_tool_annotations: bool = False

    def annotations_trusted(self) -> bool:
        """ツールの注釈（readOnlyHint）を既定の判定に使うか（標準の接続は常に使う。#1832）。

        A2A の接続（#5932）では「この接続の Agent を承認なしに呼ぶか」（組み込みの `aidp` は常に
        呼ぶ。外部の接続は管理者が信頼にしたときだけ）。A2A のツールは注釈を持たないので、信頼しても
        送信後の失敗では再送しない（`tools.mcp_tool_definition`）。
        """
        return self.source == "builtin" or self.trust_tool_annotations

    def display_name(self) -> str:
        """利用者に見せる失敗の文の中の接続の呼び方（MCP 接続「…」/ 外部の Agent「…」）。"""
        kind = "外部の Agent" if self.protocol == "a2a" else "MCP 接続"
        return f"{kind}「{self.label or self.server_id}」"

    def effective_auth_mode(self) -> McpAuthMode:
        if self.auth_mode is not None:
            return self.auth_mode
        if self.oauth_token_url and self.oauth_client_id and self.oauth_client_secret:
            return "oauth_client_credentials"
        if self.api_key:
            return "api_key"
        return "none"

    def audience(self) -> str:
        return (self.service_audience or self.server_id).strip()


class ToolPolicyRuntimeConfig(BaseModel):
    default_mode: str = "approval"
    allow: set[str] = Field(default_factory=set)
    ask: set[str] = Field(default_factory=set)
    deny: set[str] = Field(default_factory=set)

    def etag(self) -> str:
        """「ツール権限」の画面の編集の版（#7588）。"""
        return edit_etag(
            {
                "default_mode": self.default_mode,
                "allow": sorted(self.allow),
                "ask": sorted(self.ask),
                "deny": sorted(self.deny),
            }
        )


class SandboxRuntimeConfig(BaseModel):
    """Sandbox の設定（#5128。「実行環境」の画面で管理者が変える。既定はオフ）。"""

    enabled: bool = False
    project_ocid: str = ""
    region: str = ""

    def etag(self) -> str:
        """「Sandbox」の欄の編集の版（#7588）。"""
        return edit_etag(self.model_dump(mode="json"))


def mcp_connection_etag(config: McpConnectionConfig) -> str:
    """MCP 接続の編集の版（#7588）。秘密の値は入れず、URL の資格情報は伏せる。"""
    return edit_etag(
        {
            "label": config.label,
            "protocol": config.protocol,
            "base_url": mask_url_credentials(config.base_url),
            "agent_card_url": mask_url_credentials(config.agent_card_url),
            "auth_mode": config.effective_auth_mode(),
            "timeout_seconds": config.timeout_seconds,
            "oauth_token_url": mask_url_credentials(config.oauth_token_url),
            "oauth_client_id": config.oauth_client_id,
            "oauth_scope": config.oauth_scope,
            "service_audience": config.service_audience,
            "trust_tool_annotations": config.annotations_trusted(),
        }
    )


def _product_connections() -> list[McpConnectionConfig]:
    """標準の接続（RAG / NL2SQL）。配備が URL を与えたら、その URL に固定する（#1325）。

    URL の環境変数が無い構成（ローカルの開発など）は、画面で URL を設定できる。
    """
    settings = get_settings()
    targets = (
        ("rag", settings.agent_external_rag_mcp_url, settings.agent_external_rag_timeout_seconds),
        (
            "nl2sql",
            settings.agent_external_nl2sql_mcp_url,
            settings.agent_external_nl2sql_timeout_seconds,
        ),
    )
    connections: list[McpConnectionConfig] = []
    for server_id, raw_url, timeout_seconds in targets:
        url = (raw_url or "").strip() or None
        connections.append(
            McpConnectionConfig(
                server_id=server_id,
                label=PRODUCT_MCP_CONNECTION_LABELS[server_id],
                base_url=url,
                auth_mode="service_token",
                service_audience=server_id,
                timeout_seconds=timeout_seconds,
                source="builtin",
                base_url_locked=url is not None,
            )
        )
    return connections


def _aidp_connections() -> list[McpConnectionConfig]:
    """AIDP の Agent の組み込みの接続（AIDP を配備した構成だけ。#5932）。

    URL は配備では決まらない（Agent は AIDP の画面で作る）ので、管理者が画面で入れる。
    """
    if not aidp_deployed():
        return []
    return [
        McpConnectionConfig(
            server_id=AIDP_CONNECTION_ID,
            label=AIDP_CONNECTION_LABEL,
            protocol="a2a",
            auth_mode="oci_signature",
            timeout_seconds=AIDP_DEFAULT_TIMEOUT_SECONDS,
            source="builtin",
        )
    ]


class AgentRuntimeConfigStore:
    def __init__(self) -> None:
        self._lock = Lock()
        self._mcp_servers, self._tool_policy = _declared_state()
        self._sandbox = SandboxRuntimeConfig()

    def get_sandbox(self) -> SandboxRuntimeConfig:
        with self._lock:
            return self._sandbox.model_copy()

    def set_sandbox(self, config: SandboxRuntimeConfig) -> None:
        with self._lock:
            self._sandbox = config.model_copy()

    def get_mcp(self, server_id: str) -> McpConnectionConfig:
        with self._lock:
            config = self._mcp_servers.get(server_id)
            if config is None:
                raise KeyError(server_id)
            return config.model_copy(deep=True)

    def list_mcp_servers(self) -> list[McpConnectionConfig]:
        with self._lock:
            return [
                config.model_copy(deep=True)
                for config in sorted(self._mcp_servers.values(), key=lambda item: item.server_id)
            ]

    def upsert_mcp_server(
        self,
        server_id: str,
        *,
        label: str | None = None,
        protocol: McpConnectionProtocol | None = None,
        base_url: str | None = None,
        agent_card_url: str | None = None,
        auth_mode: McpAuthMode | None = None,
        api_key: str | None = None,
        timeout_seconds: float | None = None,
        session_id: str | None = None,
        oauth_token_url: str | None = None,
        oauth_client_id: str | None = None,
        oauth_client_secret: str | None = None,
        oauth_scope: str | None = None,
        service_audience: str | None = None,
        trust_tool_annotations: bool | None = None,
        expected_etag: str | None = None,
        persist: Callable[[McpConnectionConfig], None] | None = None,
    ) -> McpConnectionConfig:
        """接続を追加・更新する。None は「変えない」、空文字は「消す」。

        組み込みの接続のプロトコルは変えない（何を変えてよいかの検証は API の層）。
        `expected_etag` が今の版と違えば保存せずに `EditConflictError`（#7588）。`persist` は
        保存先への書き込みで、失敗したら今の接続を変えない。
        """
        sid = server_id.strip()
        if not sid:
            raise ValueError("server_id is required")
        with self._lock:
            current = self._mcp_servers.get(sid)
            ensure_edit_version(expected_etag, mcp_connection_etag(current) if current else "")
            config = (
                current.model_copy(deep=True)
                if current is not None
                else McpConnectionConfig(server_id=sid, source="runtime")
            )
            if label is not None:
                config.label = label or None
            if protocol is not None and config.source != "builtin":
                config.protocol = protocol
            if base_url is not None:
                config.base_url = base_url or None
            if agent_card_url is not None:
                config.agent_card_url = agent_card_url or None
            if auth_mode is not None:
                config.auth_mode = auth_mode
            if api_key is not None:
                config.api_key = api_key or None
            if timeout_seconds is not None:
                config.timeout_seconds = timeout_seconds
            if session_id is not None:
                config.session_id = session_id or None
            if oauth_token_url is not None:
                config.oauth_token_url = oauth_token_url or None
            if oauth_client_id is not None:
                config.oauth_client_id = oauth_client_id or None
            if oauth_client_secret is not None:
                config.oauth_client_secret = oauth_client_secret or None
            if oauth_scope is not None:
                config.oauth_scope = oauth_scope or None
            if service_audience is not None:
                config.service_audience = service_audience or None
            if trust_tool_annotations is not None and config.source != "builtin":
                config.trust_tool_annotations = trust_tool_annotations
            if persist is not None:
                persist(config)
            self._mcp_servers[sid] = config
            return config.model_copy(deep=True)

    def restore_mcp_server(self, stored: McpConnectionConfig) -> None:
        """保存した接続を重ねる（#764）。

        RAG / NL2SQL・宣言の接続は、画面で変えた項目だけを上書きする。標準の接続（RAG / NL2SQL）の
        名前・認証と、配備が決めた URL は保存した値で上書きしない（#1325）。
        """
        with self._lock:
            _overlay_mcp_server(self._mcp_servers, stored)

    def replace_restored(
        self,
        mcp_servers: list[McpConnectionConfig],
        tool_policy: ToolPolicyRuntimeConfig | None,
        sandbox: SandboxRuntimeConfig | None = None,
    ) -> None:
        """宣言（RAG / NL2SQL・`.env`）に、保存先の接続とツール権限を重ねた状態へ置き換える。

        データを書き換える migration の後の読み直し（#1844）。保存先から消えた接続・変更は宣言の
        値に戻る。途中の状態を見せないよう、作り終えてから入れ替える。
        """
        servers, policy = _declared_state()
        for stored in mcp_servers:
            _overlay_mcp_server(servers, stored)
        with self._lock:
            self._mcp_servers = servers
            self._tool_policy = tool_policy.model_copy(deep=True) if tool_policy else policy
            self._sandbox = sandbox.model_copy() if sandbox else SandboxRuntimeConfig()

    def remove_mcp_server(self, server_id: str) -> None:
        """画面・API で追加した接続だけを削除する（RAG / NL2SQL・宣言の接続は不可）。"""
        with self._lock:
            config = self._mcp_servers.get(server_id)
            if config is None:
                raise KeyError(server_id)
            if config.source != "runtime":
                raise ValueError(f"{config.source} connection cannot be removed")
            del self._mcp_servers[server_id]

    def get_tool_policy(self) -> ToolPolicyRuntimeConfig:
        with self._lock:
            return self._tool_policy.model_copy(deep=True)

    def allow_tool(
        self, name: str, *, persist: Callable[[ToolPolicyRuntimeConfig], None] | None = None
    ) -> ToolPolicyRuntimeConfig:
        """ツールを「自動実行」（allow）にする（承認の画面の「今後は自動で実行」。#1832）。

        「承認を要求」（ask）に入っていれば外す。拒否（deny）のツールは承認に出ないので変えない。
        """
        # Oracle の承認では commit まで、ほかは設定の保存まで待ってから公開する。
        with ExitStack() as immediate:
            stack = approval_stack() or immediate
            candidate = stack.enter_context(self._pending_allow(name))
            if persist is not None:
                persist(candidate)
            return candidate.model_copy(deep=True)

    @contextmanager
    def _pending_allow(self, name: str) -> Iterator[ToolPolicyRuntimeConfig]:
        with self._lock:
            candidate = self._tool_policy.model_copy(deep=True)
            candidate.ask.discard(name)
            candidate.allow.add(name)
            yield candidate
            self._tool_policy = candidate

    def patch_tool_policy(
        self,
        *,
        default_mode: str | None = None,
        allow: list[str] | None = None,
        ask: list[str] | None = None,
        deny: list[str] | None = None,
        expected_etag: str | None = None,
        persist: Callable[[ToolPolicyRuntimeConfig], None] | None = None,
    ) -> ToolPolicyRuntimeConfig:
        """ツール権限を変える（`expected_etag`・`persist` は `upsert_mcp_server` と同じ）。"""
        with self._lock:
            ensure_edit_version(expected_etag, self._tool_policy.etag())
            candidate = self._tool_policy.model_copy(deep=True)
            if default_mode is not None:
                candidate.default_mode = default_mode
            if allow is not None:
                candidate.allow = set(allow)
            if ask is not None:
                candidate.ask = set(ask)
            if deny is not None:
                candidate.deny = set(deny)
            if persist is not None:
                persist(candidate)
            self._tool_policy = candidate
            return candidate.model_copy(deep=True)


def _declared_state() -> tuple[dict[str, McpConnectionConfig], ToolPolicyRuntimeConfig]:
    """設定から決まる接続とツール権限（保存先の定義を重ねる前の状態）。

    RAG / NL2SQL は常駐し（削除できない）、AGENT_EXTERNAL_MCP_SERVERS_JSON の宣言を重ねる。
    AIDP を配備した構成では、AIDP の Agent の接続 `aidp` も常駐する（#5932）。
    """
    settings = get_settings()
    servers: dict[str, McpConnectionConfig] = {
        config.server_id: config for config in (*_product_connections(), *_aidp_connections())
    }
    for declared in _mcp_servers_from_json(settings.agent_external_mcp_servers_json):
        if declared.server_id in (*PRODUCT_MCP_CONNECTION_IDS, AIDP_CONNECTION_ID):
            continue
        servers[declared.server_id] = declared
    return servers, ToolPolicyRuntimeConfig(default_mode=settings.agent_permission_default_mode)


def _overlay_mcp_server(
    servers: dict[str, McpConnectionConfig], stored: McpConnectionConfig
) -> None:
    """保存した接続を重ねる（呼び出し側が lock を持つ。規則は `restore_mcp_server`）。"""
    current = servers.get(stored.server_id)
    if current is None:
        if stored.server_id == AIDP_CONNECTION_ID:
            # AIDP を配備しなくなった構成では、保存した組み込みの接続 `aidp` を出さない（#5932。
            # 保存先の値は消さないので、配備し直せば URL が戻る）。
            return
        servers[stored.server_id] = stored.model_copy(
            deep=True, update={"source": "runtime", "base_url_locked": False}
        )
        return
    fields = {
        "label": stored.label,
        "base_url": stored.base_url,
        "timeout_seconds": stored.timeout_seconds,
        "session_id": stored.session_id,
        "api_key": stored.api_key,
        "oauth_token_url": stored.oauth_token_url,
        "oauth_client_id": stored.oauth_client_id,
        "oauth_client_secret": stored.oauth_client_secret,
        "oauth_scope": stored.oauth_scope,
    }
    if current.source == "builtin":
        del fields["label"]
        if current.base_url_locked:
            del fields["base_url"]
    else:
        fields["protocol"] = stored.protocol
        fields["agent_card_url"] = stored.agent_card_url
        fields["auth_mode"] = stored.auth_mode
        fields["service_audience"] = stored.service_audience
        fields["trust_tool_annotations"] = stored.trust_tool_annotations
    servers[stored.server_id] = current.model_copy(update=fields)


def _mcp_servers_from_json(raw: str | None) -> list[McpConnectionConfig]:
    """`AGENT_EXTERNAL_MCP_SERVERS_JSON` を MCP 接続の宣言として読む。

    list でも `{"servers": [...]}` でも受ける。不正項目は warning ではなく単に
    スキップして安全側に倒す(parser fallback 方針に倣う)。
    """
    if not raw or not raw.strip():
        return []
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return []
    items: object
    if isinstance(data, list):
        items = data
    elif isinstance(data, dict):
        items = data.get("servers")
    else:
        items = None
    if not isinstance(items, list):
        return []
    servers: list[McpConnectionConfig] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        server_id = str(item.get("server_id") or item.get("id") or "").strip()
        if not server_id:
            continue
        try:
            servers.append(
                McpConnectionConfig(
                    server_id=server_id,
                    label=item.get("label"),
                    protocol=item.get("protocol") or "mcp",
                    base_url=item.get("base_url"),
                    agent_card_url=item.get("agent_card_url"),
                    auth_mode=item.get("auth_mode"),
                    api_key=item.get("api_key"),
                    session_id=item.get("session_id"),
                    oauth_token_url=item.get("oauth_token_url"),
                    oauth_client_id=item.get("oauth_client_id"),
                    oauth_client_secret=item.get("oauth_client_secret"),
                    oauth_scope=item.get("oauth_scope"),
                    service_audience=item.get("service_audience"),
                    timeout_seconds=float(item.get("timeout_seconds", 10.0)),
                    source="env",
                )
            )
        except (TypeError, ValueError):
            continue
    return servers


runtime_config_store = AgentRuntimeConfigStore()
