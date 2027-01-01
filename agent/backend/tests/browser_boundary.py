"""ブラウザのチャットから、使い捨ての Oracle に実行履歴を保存する合成検査。"""

from __future__ import annotations

import asyncio
import re
from contextvars import ContextVar
from importlib import import_module
from pathlib import Path
from typing import Any

from agents.testing import ModelStep, ScriptedModel, assistant_message, function_call
from fastapi import FastAPI
from http_boundary import WRITE, _model
from http_boundary import build_app as build_http_app
from pytest import MonkeyPatch

from app.features.agent import builtin_runtime, storage_bootstrap
from app.features.agent.config import runtime_config_store
from app.features.agent.run_claim import RunClaim
from app.features.agent.runtime import runtime_repository
from app.security.permissions import APPROVALS_DECIDE
from app.settings import get_settings

# 同時の検査の質問に入れる語（`concurrent.browser.mjs` と同じ形）。
MARK = re.compile(r"同時-[0-9a-f]{8}")


def _marked_model(directory: Path, mark: str, run_id: str, *, search: bool) -> ScriptedModel:
    # 始めた実行を語ごとに数え、画面に出ない二重の実行も見つける。
    with (directory / f"runs-{mark}").open("a", encoding="utf-8") as stream:
        stream.write(run_id + "\n")

    async def answer(call: Any) -> Any:
        (directory / f"answering-{mark}").touch()
        while (directory / f"hold-{mark}").exists():
            await asyncio.sleep(0.02)
        # モデルに届いた語をすべて返す。ほかの人の質問が混ざれば、画面の回答の照合で分かる。
        found = sorted(set(MARK.findall(str(call.input))))
        return [assistant_message("確認しました。" + "、".join(found))]

    if not search:
        return ScriptedModel([ModelStep.respond(answer)])
    query = {"query": "合成項目", "search_answer_profile_id": "bv-1"}
    return ScriptedModel(
        [[function_call("rag__rag_search", query, call_id="search")], ModelStep.respond(answer)]
    )


def build_app() -> FastAPI:
    directory: Path = import_module("boundary_support").shared_dir()
    assert get_settings().agent_runtime_repository_backend == "oracle_checkpoint"
    # Agent の設定は Wallet 専用。使い捨ての Oracle Free では Wallet なしの設定判定を使い、
    # DB ゲートによる実接続・システムテーブルの確認はそのまま通す。
    MonkeyPatch().setattr(type(get_settings()), "oracle_connection_security", "walletless_tls")
    storage_bootstrap.ensure_ready()
    app = build_http_app(backend="oracle_checkpoint", extra_permissions=(APPROVALS_DECIDE,))
    execute = builtin_runtime.execute_run
    resume = builtin_runtime.resume_run
    # 同時に動く Run が、ほかの Run の台本を取らないように分ける。
    models: dict[str, ScriptedModel] = {}
    current: ContextVar[str] = ContextVar("boundary_run")
    builtin_runtime.model_factory = lambda _: models[current.get()]

    async def start(run_id: str, *, claim: RunClaim | None = None) -> None:
        goal = runtime_repository.get_run(run_id).goal
        mark = MARK.search(goal)
        # 取消の検査では書き込みを許可し、続く承認の検査でだけ同じ操作に判断を求める。
        if mark:
            model = _marked_model(directory, mark.group(), run_id, search="合成項目" in goal)
        elif (directory / "approval").exists():
            runtime_config_store.patch_tool_policy(allow=[], ask=[WRITE])
            model = ScriptedModel(
                [[function_call(WRITE, {}, call_id="write")], [assistant_message("記録しました。")]]
            )
        else:
            model = _model(directory, read_only=not (directory / "hold_reads").exists())
        models[run_id] = model
        current.set(run_id)
        await execute(run_id, claim=claim)

    async def restart(run_id: str, *, claim: RunClaim | None = None) -> None:
        # 再開時は中断した台本の続きから返す。
        current.set(run_id)
        await resume(run_id, claim=claim)

    builtin_runtime.execute_run = start
    builtin_runtime.resume_run = restart
    return app
