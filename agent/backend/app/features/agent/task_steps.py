"""手順の一覧と進み具合を画面に出すツール `task_steps_update`（#7266。D-7266）。

- 書くのも進めるのもモデル。コードは手順を作らず、順番を決めず、状態を補わない（D-5154）。一覧で
  実行を制御する仕組み（planner・workflow engine）ではなく、モデルが自分の進み具合を利用者に
  見せるだけのもの。
- 渡し方: スキルが `control-plane:task_steps_update` を宣言した業務 Agent の Run にだけ渡る。
  外への影響は無いので、既定では承認が要らない。
- 呼ぶたびに一覧の全体を置き換える（冪等）。別の保存先は持たず、Run の step に残る引数がそのまま
  記録になる。画面は最後に成功した呼び出しの引数を「処理の経過」の上に出す
  （`agent/frontend/src/lib/task-steps.ts`）。終わった Run に残る、終わっていない手順の見せ方も
  画面が決める。
- 作業ではないので、処理の経過の行（span）・ツールの呼び出しの予算・回答の経路・ツールの失敗の
  シグナル・会話の履歴の「使ったツール」・MCP の `tools_used`・品質評価のツールの呼び出しには
  数えない（`is_work_call`）。拒否されても、同じ応答の後ろの呼び出しを止めない。監査（Run の step と
  イベント）には残る。
"""

from __future__ import annotations

from typing import Any, TypeGuard

from app.features.agent.tool_arguments import INVALID_ARGUMENTS_CODE
from app.features.agent.tools import (
    ExternalToolError,
    ToolCall,
    ToolDefinition,
    ToolHandler,
    ToolInvocationContext,
)

TASK_STEPS_TOOL = "task_steps_update"
# 1 つの手順で済む依頼には一覧が要らない。上限は、画面で畳まずに出せる行の数。
MIN_TASK_STEPS = 2
MAX_TASK_STEPS = 10
TASK_STEP_TITLE_MAX_CHARS = 60

TASK_STEPS_INPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "steps": {
            "type": "array",
            "minItems": MIN_TASK_STEPS,
            "maxItems": MAX_TASK_STEPS,
            "description": "すべての手順（行う順）。前の一覧を置き換える",
            "items": {
                "type": "object",
                "properties": {
                    "title": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": TASK_STEP_TITLE_MAX_CHARS,
                        "description": (
                            "手順の短い名前。何をするかを利用者の言葉で書く"
                            "（ツールの名前は書かない）"
                        ),
                    },
                    "status": {
                        "type": "string",
                        "enum": ["pending", "in_progress", "completed", "cancelled"],
                        "description": (
                            "pending は未着手、in_progress は実行中（同時に 1 つまで）、"
                            "completed は完了、cancelled は取りやめ"
                        ),
                    },
                },
                "required": ["title", "status"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["steps"],
    "additionalProperties": False,
}

TASK_STEPS_DEFINITION = ToolDefinition(
    name=TASK_STEPS_TOOL,
    title="手順の一覧の更新",
    description=(
        "依頼を分けた手順の一覧と進み具合を、利用者の画面に出す。2 つ以上の手順に分けて進める"
        "依頼で使う。1 つのことを確かめて答えるだけの依頼では、検索を何回か繰り返すとしても"
        "使わない（条件の整理や、回答を書くことは手順に数えない）。\n\n"
        "## Step 1: 始める前に手順を並べる\n"
        "依頼を終えるまでの手順を行う順に並べ、最初の手順を in_progress、残りを pending に"
        "する。\n\n"
        "## Step 2: 進むたびに更新する\n"
        "- 手順を終えたら completed にし、次の手順を in_progress にする。次の手順で使うツールと"
        "同じ応答で呼んでよい。\n"
        "- 途中で要ると分かった手順は足し、要らなくなった手順は消さずに cancelled にする。\n\n"
        "## Step 3: 回答を書く前に最後の状態にする\n"
        "実際に終えた手順だけを completed にする。一覧は画面に出るので、回答には書かない。"
    ),
    input_schema=TASK_STEPS_INPUT_SCHEMA,
    output_schema={
        "type": "object",
        "properties": {
            "remaining": {
                "type": "integer",
                "description": "終わっていない手順（未着手と実行中）の数",
            }
        },
    },
    # 画面に見せる一覧を置き換えるだけで、外部へ書かない。
    side_effects=False,
    timeout_seconds=10.0,
    audit_tags=["output"],
)


def _update_task_steps(arguments: dict[str, Any], _: ToolInvocationContext) -> dict[str, Any]:
    """schema で表せない条件（空白だけの名前・実行中は 1 つまで）を確かめ、残りの数を返す。"""
    steps: list[dict[str, Any]] = arguments["steps"]
    errors = [
        {
            "argument": f"steps.{index}.title",
            "code": "blank",
            "message": "手順の名前を書いてください。",
        }
        for index, step in enumerate(steps)
        if not step["title"].strip()
    ]
    if sum(step["status"] == "in_progress" for step in steps) > 1:
        errors.append(
            {
                "argument": "steps",
                "code": "multiple_in_progress",
                "message": (
                    "in_progress は 1 つだけにし、これから行う手順は pending にしてください。"
                ),
            }
        )
    if errors:
        raise ExternalToolError(
            INVALID_ARGUMENTS_CODE,
            "手順の一覧は更新していません。argument_errors の場所と直し方に従って呼び直して"
            "ください。",
            {"argument_errors": errors},
        )
    return {"remaining": sum(step["status"] in {"pending", "in_progress"} for step in steps)}


def is_work_call(call: ToolCall | None) -> TypeGuard[ToolCall]:
    """作業として数えるツールの呼び出しか（手順の一覧の更新は数えない）。

    予算・使ったツールの一覧・評価などで Run の呼び出しを数える所は、この判定を使う。
    """
    return call is not None and call.name != TASK_STEPS_TOOL


def task_steps_tool() -> tuple[ToolDefinition, ToolHandler]:
    """`tool_registry` に登録する `task_steps_update`（定義と handler）。"""
    return TASK_STEPS_DEFINITION, _update_task_steps


__all__ = [
    "MAX_TASK_STEPS",
    "MIN_TASK_STEPS",
    "TASK_STEPS_DEFINITION",
    "TASK_STEPS_INPUT_SCHEMA",
    "TASK_STEPS_TOOL",
    "is_work_call",
    "task_steps_tool",
]
