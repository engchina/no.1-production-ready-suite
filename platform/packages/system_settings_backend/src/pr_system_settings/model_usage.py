"""登録モデルを使っている所の一覧と、後継のモデルへの切り替え（3 製品共通。#7235）。

- 全体の既定のモデル（テキスト・画像対応・判定）は共通の設定なので、ここが読み書きする
- 製品の中の参照（検索・回答プロファイル・業務 Agent など）は、製品が `ModelUsageSource` で渡す。
  platform は製品を import せず、製品どうしも呼び合わないので、一覧に出るのは動いている製品の分だけ
- 登録に無いモデルを指定したままの所も一緒に返し、同じ操作で切り替えられるようにする
- 切り替えは 1 件ずつ行い、失敗した件の理由を返す。自動では切り替えない
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final, Literal

from fastapi import APIRouter, HTTPException, Query, Request, params
from pr_backend_core.observability.audit_target import set_audit_target
from pr_backend_core.schemas import ApiResponse
from pydantic import BaseModel, Field, field_validator
from starlette.concurrency import run_in_threadpool

from .model import (
    ENTERPRISE_AI_JUDGE_SAME_AS_ANSWER,
    ModelSettingsStore,
    enterprise_ai_model_catalog,
    model_payload,
    model_settings_data,
    save_model_settings,
)

logger = logging.getLogger(__name__)

DEFAULT_MODEL_KIND: Final = "default_model"
_DEFAULT_MODEL_LABEL: Final = "全体の既定"
_VISION_FIELD: Final = "default_vision_model_id"
_DEFAULT_MODEL_NAMES: Final[dict[str, str]] = {
    "default_text_model_id": "既定のテキストモデル",
    _VISION_FIELD: "既定の画像対応モデル",
    "default_judge_model_id": "既定の判定モデル",
}
_NOT_FOUND_MESSAGE: Final = "この場所では、もうこのモデルを使っていません。"
_SUCCESSOR_MISSING_MESSAGE: Final = "後継のモデルは登録モデルにありません。"
_FAILED_MESSAGE: Final = "切り替えられませんでした。もう一度お試しください。"


class ModelSwitchError(Exception):
    """切り替えられない理由（利用者に見せる文）。"""


@dataclass(frozen=True, slots=True)
class ModelUsage:
    """モデルを使っている 1 か所。"""

    id: str
    name: str
    model_id: str
    # まとめての切り替えの対象にできない理由（手で直す方法）。空なら切り替えられる。
    blocked_reason: str = ""
    # 登録モデルから選ぶ所か。False は、登録に無い値でも誤りにしない。
    registered_only: bool = True


@dataclass(frozen=True, slots=True)
class ModelUsageSource:
    """製品の中の参照の 1 種類。

    - `list_usages(request)`：使っている所の全部。見る権限が無ければ None（名前を出さない）
    - `switch(request, usage, successor_model_id)`：1 件を切り替える。直前に読んだ `usage` から
      変わっていたら `ModelSwitchError`。渡さない種類は、全件に `blocked_reason` を付ける
    """

    kind: str
    label: str
    list_usages: Callable[[Request], Awaitable[Sequence[ModelUsage] | None]]
    switch: Callable[[Request, ModelUsage, str], Awaitable[None]] | None = None
    # 切り替えたときの影響（確認のダイアログに出す。画面が「、」でつなぎ、「されます。」を付ける）。
    # 例: 「業務 Agent は新しい版で公開」
    switch_note: str = ""


class ModelUsageItem(BaseModel):
    kind: str
    kind_label: str
    id: str
    name: str
    model_id: str
    # False は、登録に無いモデルを指定したままの所。
    registered: bool
    blocked_reason: str = ""
    switch_note: str = ""


class ModelUsagesData(BaseModel):
    items: list[ModelUsageItem]
    # 権限が無くて見られない種類の名前。
    restricted_labels: list[str]


class ModelUsageRef(BaseModel):
    kind: str = Field(min_length=1, max_length=64)
    id: str = Field(min_length=1, max_length=256)
    model_id: str = Field(min_length=1, max_length=256)


class ModelUsageSwitchRequest(BaseModel):
    model_id: str = Field(min_length=1, max_length=256)
    successor_model_id: str = Field(min_length=1, max_length=256)
    items: list[ModelUsageRef] = Field(min_length=1, max_length=1000)

    @field_validator("model_id", "successor_model_id")
    @classmethod
    def strip_text(cls, value: str) -> str:
        return value.strip()


class ModelUsageSwitchResult(ModelUsageRef):
    status: Literal["switched", "failed"]
    message: str = ""


class ModelUsageSwitchData(BaseModel):
    results: list[ModelUsageSwitchResult]


type _UsageKey = tuple[str, str, str]


def _default_model_usages(settings: Any) -> list[ModelUsage]:
    enterprise = model_payload(settings).enterprise_ai
    return [
        ModelUsage(id=field, name=name, model_id=model_id)
        for field, name in _DEFAULT_MODEL_NAMES.items()
        if (model_id := getattr(enterprise, field))
        and model_id != ENTERPRISE_AI_JUDGE_SAME_AS_ANSWER
    ]


def _switch_default_models(
    settings: Any, store: ModelSettingsStore, targets: Mapping[str, str], successor_model_id: str
) -> dict[str, str]:
    """選んだ既定のモデル（欄 → 今のモデル）を 1 回の保存で切り替え、失敗した欄の理由を返す。

    既定のモデルは保存のたびに全部を検証するので、1 つずつ保存すると、2 つとも登録に無いときに
    直せない。製品の切り替えの間に別の人が保存していることがあるので、最新の値を読み直して比べ、
    変わった欄は上書きしない。
    """
    store.reload_if_changed(settings)
    # 値と版は同じ 1 回の読み取りから作る（間に保存されたら、保存のときの版の検査で止まる）。
    current = model_settings_data(settings)
    enterprise = current.settings.enterprise_ai
    successor = next(
        (model for model in enterprise.models if model.model_id == successor_model_id), None
    )
    if successor is None:
        return dict.fromkeys(targets, _SUCCESSOR_MISSING_MESSAGE)
    failures: dict[str, str] = {}
    for field, model_id in targets.items():
        if getattr(enterprise, field) != model_id:
            failures[field] = "ほかの操作で変更されています。"
        elif field == _VISION_FIELD and not successor.vision_enabled:
            failures[field] = "後継のモデルは画像入力に対応していません。"
        else:
            setattr(enterprise, field, successor_model_id)
    changed = [field for field in targets if field not in failures]
    if not changed:
        return failures
    try:
        save_model_settings(settings, store, current.settings, base_revision=current.revision)
    except HTTPException as exc:
        failures.update(dict.fromkeys(changed, str(exc.detail)))
    return failures


def build_model_usage_router(
    *,
    get_settings: Callable[[], Any],
    store: ModelSettingsStore,
    sources: Sequence[ModelUsageSource],
    write_dependencies: Sequence[params.Depends] = (),
) -> APIRouter:
    """`/model/usages*` の router を作る。`build_model_router` と同じ所に include する。"""
    router = APIRouter()
    source_by_kind = {source.kind: source for source in sources}
    notes = {
        DEFAULT_MODEL_KIND: "全体の既定は 3 製品に反映",
        **{source.kind: source.switch_note for source in sources},
    }
    labels = {
        DEFAULT_MODEL_KIND: _DEFAULT_MODEL_LABEL,
        **{source.kind: source.label for source in sources},
    }

    async def usages_for(
        request: Request, settings: Any, model_id: str
    ) -> tuple[dict[_UsageKey, ModelUsage], list[str]]:
        """このモデルと、登録に無いモデルを使っている所（既定 → 製品の種類の順）。"""
        found: list[tuple[str, ModelUsage]] = [
            (DEFAULT_MODEL_KIND, usage) for usage in _default_model_usages(settings)
        ]
        restricted: list[str] = []
        for source in sources:
            usages = await source.list_usages(request)
            if usages is None:
                restricted.append(source.label)
                continue
            found += [(source.kind, usage) for usage in usages]
        registered = {model.model_id for model in enterprise_ai_model_catalog(settings)}
        return {
            (kind, usage.id, usage.model_id): usage
            for kind, usage in found
            if usage.model_id == model_id
            or (usage.registered_only and usage.model_id not in registered)
        }, restricted

    @router.get("/model/usages", response_model=ApiResponse[ModelUsagesData])
    async def list_model_usages(
        request: Request, model_id: str = Query(min_length=1, max_length=256)
    ) -> ApiResponse[ModelUsagesData]:
        settings = get_settings()
        usages, restricted = await usages_for(request, settings, model_id)
        registered = {model.model_id for model in enterprise_ai_model_catalog(settings)}
        return ApiResponse(
            data=ModelUsagesData(
                items=[
                    ModelUsageItem(
                        kind=kind,
                        kind_label=labels[kind],
                        id=usage.id,
                        name=usage.name,
                        model_id=usage.model_id,
                        registered=usage.model_id in registered or not usage.registered_only,
                        blocked_reason=usage.blocked_reason,
                        switch_note=notes.get(kind, ""),
                    )
                    for (kind, _, _), usage in usages.items()
                ],
                restricted_labels=restricted,
            )
        )

    @router.post(
        "/model/usages/switch",
        response_model=ApiResponse[ModelUsageSwitchData],
        dependencies=list(write_dependencies),
    )
    async def switch_model_usages(
        request: Request, payload: ModelUsageSwitchRequest
    ) -> ApiResponse[ModelUsageSwitchData]:
        settings = get_settings()
        successor = payload.successor_model_id
        if successor == payload.model_id:
            raise HTTPException(status_code=422, detail="後継には別のモデルを選んでください。")
        if not _is_registered(settings, successor):
            raise HTTPException(status_code=422, detail=_SUCCESSOR_MISSING_MESSAGE)
        usages, _ = await usages_for(request, settings, payload.model_id)
        keys: list[_UsageKey] = list(
            dict.fromkeys((item.kind, item.id, item.model_id) for item in payload.items)
        )
        failures: dict[_UsageKey, str] = {}
        defaults: list[_UsageKey] = []
        for key in keys:
            usage = usages.get(key)
            if usage is None:
                failures[key] = _NOT_FOUND_MESSAGE
            elif usage.blocked_reason:
                failures[key] = usage.blocked_reason
            elif key[0] == DEFAULT_MODEL_KIND:
                defaults.append(key)
            else:
                # 前の件を切り替えている間に、後継の登録が消えることがある。
                await run_in_threadpool(store.reload_if_changed, settings)
                message = (
                    await _switch_one(request, source_by_kind[key[0]], usage, successor)
                    if _is_registered(settings, successor)
                    else _SUCCESSOR_MISSING_MESSAGE
                )
                if message:
                    failures[key] = message
        if defaults:
            failed_fields = await run_in_threadpool(
                _switch_default_models,
                settings,
                store,
                {field: model_id for _, field, model_id in defaults},
                successor,
            )
            failures.update(
                {key: failed_fields[key[1]] for key in defaults if key[1] in failed_fields}
            )
        _audit(payload, keys, usages, failures)
        return ApiResponse(
            data=ModelUsageSwitchData(
                results=[
                    ModelUsageSwitchResult(
                        kind=key[0],
                        id=key[1],
                        model_id=key[2],
                        status="failed" if key in failures else "switched",
                        message=failures.get(key, ""),
                    )
                    for key in keys
                ]
            )
        )

    return router


def _is_registered(settings: Any, model_id: str) -> bool:
    return any(model.model_id == model_id for model in enterprise_ai_model_catalog(settings))


async def _switch_one(
    request: Request, source: ModelUsageSource, usage: ModelUsage, successor_model_id: str
) -> str:
    """1 件を切り替え、失敗の理由を返す（成功なら空）。ほかの件は続ける。"""
    if source.switch is None:
        return _FAILED_MESSAGE
    try:
        await source.switch(request, usage, successor_model_id)
    except ModelSwitchError as exc:
        return str(exc)
    except Exception:
        logger.exception("model_usage_switch_failed", extra={"kind": source.kind})
        return _FAILED_MESSAGE
    return ""


def _audit(
    payload: ModelUsageSwitchRequest,
    keys: Sequence[_UsageKey],
    usages: dict[_UsageKey, ModelUsage],
    failures: dict[_UsageKey, str],
) -> None:
    """監査ログの対象に、切り替えたモデルと所の名前を残す（1 件でも失敗したら失敗）。"""

    def names(failed: bool) -> str:
        return "、".join(
            usages[key].name if key in usages else key[1]
            for key in keys
            if (key in failures) is failed
        )

    parts = [f"{payload.model_id} → {payload.successor_model_id}"]
    if failures:
        parts.append(f"失敗: {names(True)}")
    if len(failures) < len(keys):
        parts.append(f"切り替え: {names(False)}")
    set_audit_target(
        target_id=payload.successor_model_id, name=" / ".join(parts), failed=bool(failures)
    )
