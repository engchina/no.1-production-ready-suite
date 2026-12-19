"""ブラウザのチャットから、使い捨ての Oracle に実行履歴を保存する合成検査。"""

from __future__ import annotations

from importlib import import_module
from pathlib import Path

from agents.testing import ScriptedModel, assistant_message, function_call
from fastapi import FastAPI
from http_boundary import WRITE, _model
from http_boundary import build_app as build_http_app
from pytest import MonkeyPatch

from app.features.agent import builtin_runtime, storage_bootstrap
from app.features.agent.config import runtime_config_store
from app.features.agent.run_claim import RunClaim
from app.security.permissions import APPROVALS_DECIDE
from app.settings import get_settings


def build_app() -> FastAPI:
    directory: Path = import_module("boundary_support").shared_dir()
    assert get_settings().agent_runtime_repository_backend == "oracle_checkpoint"
    # Agent の設定は Wallet 専用。使い捨ての Oracle Free では Wallet なしの設定判定を使い、
    # DB ゲートによる実接続・システムテーブルの確認はそのまま通す。
    MonkeyPatch().setattr(type(get_settings()), "oracle_connection_security", "walletless_tls")
    storage_bootstrap.ensure_ready()
    app = build_http_app(backend="oracle_checkpoint", extra_permissions=(APPROVALS_DECIDE,))
    execute = builtin_runtime.execute_run

    async def start(run_id: str, *, claim: RunClaim | None = None) -> None:
        # 取消の検査では書き込みを許可し、続く承認の検査でだけ同じ操作に判断を求める。
        if (directory / "approval").exists():
            runtime_config_store.patch_tool_policy(allow=[], ask=[WRITE])
            model = ScriptedModel(
                [[function_call(WRITE, {}, call_id="write")], [assistant_message("記録しました。")]]
            )
        else:
            model = _model(directory, read_only=not (directory / "hold_reads").exists())
        # 再開時は中断した台本の続きから返す。各検査の実行は直列。
        builtin_runtime.model_factory = lambda _: model
        await execute(run_id, claim=claim)

    builtin_runtime.execute_run = start
    return app
