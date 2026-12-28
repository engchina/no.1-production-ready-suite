"""依頼を分けた手順の一覧を画面に出すツール `task_steps_write`（#7266。D-7266）。

- 書くのはモデル。コードは手順を作らず、順番を決めず、一覧を読んで実行を進めない（D-5154）。
  状態（完了など）は持たない。実際の進みは、処理の経過（実行したツールの記録）が示す。
- 渡し方: スキルが `control-plane:task_steps_write` を宣言した業務 Agent の Run にだけ渡る。
  外への影響は無いので、既定では承認が要らない。
- 呼び直すと一覧の全体を置き換える（冪等）。別の保存先は持たず、Run の step に残る引数がそのまま
  記録になる。画面は最後に成功した呼び出しの引数を「処理の経過」の上に出す
  （`platform/packages/system-settings/src/agent-chat/task-steps.ts`）。
- 作業ではないので、処理の経過の行（span）・ツールの呼び出しの予算・回答の経路・ツールの失敗の
  シグナル・会話の履歴の「使ったツール」・MCP の `tools_used`・品質評価のツールの呼び出しには
  数えない（`is_work_call`）。進展の無い呼び出しの判定は、間に作業を挟めば数え直す。拒否されても、
  同じ応答の後ろの呼び出しを止めない。監査（Run の step とイベント）には残る。
"""

from __future__ import annotations

from typing import Any, TypeGuard

from app.features.agent.tools import (
    ToolCall,
    ToolDefinition,
    ToolHandler,
    ToolInvocationContext,
)

TASK_STEPS_TOOL = "task_steps_write"
# 1 つの手順で済む依頼には一覧が要らない。上限は、画面で畳まずに出せる行の数。
MIN_TASK_STEPS = 2
MAX_TASK_STEPS = 10
TASK_STEP_MAX_CHARS = 60

TASK_STEPS_DEFINITION = ToolDefinition(
    name=TASK_STEPS_TOOL,
    title="手順の一覧",
    description=(
        "依頼を分けた手順の一覧を、利用者の画面に出す。2 つ以上の手順に分けて進める依頼で、作業を"
        "始める前に 1 回呼ぶ。1 つのことを確かめて答えるだけの依頼では、検索を何回か繰り返すとして"
        "も使わない（条件の整理や、回答を書くことは手順に数えない）。\n\n"
        "呼び直すのは、手順を変えたときだけ。一覧は画面に出るので、回答には書かない。"
    ),
    input_schema={
        "type": "object",
        "properties": {
            "steps": {
                "type": "array",
                "minItems": MIN_TASK_STEPS,
                "maxItems": MAX_TASK_STEPS,
                "description": "すべての手順（行う順）。前の一覧を置き換える",
                "items": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": TASK_STEP_MAX_CHARS,
                    "description": (
                        "手順の短い名前。何をするかを利用者の言葉で書く（ツールの名前は書かない）"
                    ),
                },
            },
        },
        "required": ["steps"],
        "additionalProperties": False,
    },
    output_schema={
        "type": "object",
        "properties": {"shown": {"type": "integer", "description": "画面に出した手順の数"}},
    },
    # 画面に見せる一覧を置き換えるだけで、外部へ書かない。
    side_effects=False,
    timeout_seconds=10.0,
    audit_tags=["output"],
)


def _write_task_steps(arguments: dict[str, Any], _: ToolInvocationContext) -> dict[str, Any]:
    return {"shown": len(arguments["steps"])}


def is_work_call(call: ToolCall | None) -> TypeGuard[ToolCall]:
    """作業として数えるツールの呼び出しか（手順の一覧は数えない）。

    予算・使ったツールの一覧・評価などで Run の呼び出しを数える所は、この判定を使う。
    """
    return call is not None and call.name != TASK_STEPS_TOOL


def task_steps_tool() -> tuple[ToolDefinition, ToolHandler]:
    """`tool_registry` に登録する `task_steps_write`（定義と handler）。"""
    return TASK_STEPS_DEFINITION, _write_task_steps


__all__ = [
    "MAX_TASK_STEPS",
    "MIN_TASK_STEPS",
    "TASK_STEPS_DEFINITION",
    "TASK_STEPS_TOOL",
    "TASK_STEP_MAX_CHARS",
    "is_work_call",
    "task_steps_tool",
]
