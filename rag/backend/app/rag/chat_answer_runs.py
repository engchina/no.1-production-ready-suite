"""チャットの回答の作成（HTTP の要求から切り離したタスク。#1175）。

回答の作成は、SSE の接続（`POST .../messages/stream`）の寿命に結び付けない。接続が切れても
作成を最後まで続け、利用者が再接続・再読込で回答を受け取れるようにする（ChatGPT・Claude の
再接続、Vercel AI SDK の resumable streams、OpenAI の background mode と同じ考え方）。

実行と保存（品質評価の job（#390。`app/rag/evaluation_jobs.py`）と同じ形）:
- 作成は送信を受けた backend のプロセスの中で `asyncio` の task として動く。task は送信の要求の
  文脈（利用者・対象範囲。監査にも使う）を引き継ぐ。取込の worker（別プロセスの batch）は
  使わない（チャットは低遅延と段階の配信が要るため）。
- 状態は会話のメッセージ（`rag_messages`）に保存する。`start` の前に ASSISTANT のメッセージ
  を `STREAMING` で作り、処理の経過の記録（`progress_json`。共通の span の表の trace id と工
  程の詳細。`app.rag.trace_store.TraceRecord`。#3226）・実行中のプロセス（`lease_owner`）・
  heartbeat（`heartbeat_at`）を書く。最終の回答・失敗・停止は同じメッセージを更新して保存す
  る。処理の経過の終端はメッセージの状態（正本）で、span は共通の表にある。
- SSE は task の event の記録（`ChatAnswerRun.events`）を購読するだけ。event には連番を付け、
  再購読（`Last-Event-ID`）では続きから送る。購読が切れても task は止めない。終わった run の
  記録は `CHAT_ANSWER_RETENTION_SECONDS` だけ残す（作成が終わった直後の再購読に応える）。
- 実行中のプロセスは `CHAT_ANSWER_HEARTBEAT_SECONDS` ごとに heartbeat を DB の時刻で書く。
  プロセスが止まって heartbeat が `CHAT_ANSWER_STALE_SECONDS` を超えて途絶えた `STREAMING`
  のメッセージは、会話の取得のときに失敗（中断）にする（別のプロセスは引き継がない）。
- 正常に保存されなかった回答は、取消・停止・時間切れ・例外・最終の保存なし・heartbeat の途絶えを
  分けて、原因のコードを処理の経過の記録に保存する（確かめていない原因を断定しない。#4319）。
- 停止は明示の取消（`cancel`）だけ。同じプロセスなら task をすぐ止めてメッセージを
  `CANCELLED` にする。別のプロセスへの取消は次の heartbeat で確認する。自分が保存した
  `COMPLETE` の回答は終端まで配信する。接続の切断は取消ではない。
- 同じ利用者が同時に作成できる回答の数は `rag_chat_max_active_answers_per_user`（プロセスごと）。
  task 全体の時間は回答の上限（`rag_answer_timeout_seconds`）に余裕を足したもので打ち切る。
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import socket
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Any, Protocol

from pr_backend_core.observability.audit_target import set_audit_target

if TYPE_CHECKING:
    from app.clients.oracle import StoredMessage

logger = logging.getLogger(__name__)

# 実行中のプロセスが heartbeat を書く間隔（秒）。
CHAT_ANSWER_HEARTBEAT_SECONDS = 15.0
# heartbeat がこれを超えて途絶えた `STREAMING` のメッセージは、プロセスが止まったとみなす（秒）。
CHAT_ANSWER_STALE_SECONDS = 60.0
# 終わった run の event の記録を残す時間（秒）。作成が終わった直後の再購読に応える。
CHAT_ANSWER_RETENTION_SECONDS = 180.0
# 開始の前に届いた取消を覚えておく時間（秒）。送信の直後（`start` の前）の停止に使う。
CHAT_ANSWER_EARLY_CANCEL_SECONDS = 300.0
# task 全体の時間の上限に足す余裕（秒）。回答の生成は `rag_answer_timeout_seconds` で打ち切る。
CHAT_ANSWER_TIMEOUT_MARGIN_SECONDS = 60.0
# lease_owner の列（VARCHAR2(128)）に収める。
_WORKER_ID_HOST_MAX_CHARS = 80

CHAT_ANSWER_CANCELLED_MESSAGE = "回答の作成を停止しました。"
CHAT_ANSWER_UNKNOWN_MESSAGE = (
    "回答が正常に終了しませんでした。原因の記録はありません。もう一度送信してください。"
)
# 原因を分ける前の記録の本文。実際の原因を問わず保存されていたので、原因不明として表示する
# （#4319）。
_UNCLASSIFIED_INTERRUPTED_MESSAGE = (
    "回答を作成していたサービスが停止・再起動したため、回答の作成を中断しました。"
    "もう一度送信してください。"
)
CHAT_ANSWER_LIMIT_MESSAGE = (
    "回答を作成中の質問が上限の {limit} 件に達しています。"
    "作成中の回答が終わってから、もう一度送信してください。"
)


@dataclass(frozen=True, slots=True)
class ChatAnswerTermination:
    """回答が正常に保存されなかった終わり方。``reason`` は処理の経過の記録に保存する（#4319）。"""

    reason: str
    error_type: str
    message: str


CHAT_ANSWER_SERVICE_STOPPED = ChatAnswerTermination(
    "service_stopped",
    "ServiceStopped",
    "回答を作成していたサービスが停止したため、回答の作成を中断しました。もう一度送信してください。",
)
CHAT_ANSWER_TASK_CANCELLED = ChatAnswerTermination(
    "task_cancelled",
    "TaskCancelled",
    "回答の作成が途中で打ち切られました。もう一度送信してください。",
)
CHAT_ANSWER_TIMED_OUT = ChatAnswerTermination(
    "timed_out",
    "TimedOut",
    "回答の作成が時間の上限を超えたため、中断しました。もう一度送信してください。",
)
CHAT_ANSWER_FAILED = ChatAnswerTermination(
    "failed",
    "AnswerFailed",
    "回答の作成中にエラーが発生しました。もう一度送信してください。",
)
CHAT_ANSWER_NOT_SAVED = ChatAnswerTermination(
    "not_saved",
    "AnswerNotSaved",
    "回答の作成が最終の保存の前に終わりました。もう一度送信してください。",
)
CHAT_ANSWER_HEARTBEAT_LOST = ChatAnswerTermination(
    "heartbeat_lost",
    "HeartbeatLost",
    "回答を作成している処理の応答が途絶えたため、中断として扱いました。もう一度送信してください。",
)
CHAT_ANSWER_USER_CANCELLED = ChatAnswerTermination(
    "cancelled", "Cancelled", CHAT_ANSWER_CANCELLED_MESSAGE
)


def chat_answer_termination_progress(
    progress: dict[str, Any] | None, termination: ChatAnswerTermination
) -> dict[str, Any]:
    """処理の経過の記録に、終わり方の原因を足す。例外の本文は入れない。"""
    return {
        **(progress or {}),
        "termination_reason": termination.reason,
        "termination_error_type": termination.error_type,
    }


def chat_answer_display_content(status: str, content: str) -> str:
    """保存した回答の本文の表示。原因を分ける前の中断の記録は、原因を推測しない（#4319）。"""
    if status == "ERROR" and content == _UNCLASSIFIED_INTERRUPTED_MESSAGE:
        return CHAT_ANSWER_UNKNOWN_MESSAGE
    return content


class ChatAnswerProgress(Protocol):
    """作成中のメッセージの処理の経過の記録（`app.rag.trace_store.AnswerTrace`）。"""

    def record(self) -> dict[str, Any]: ...


class ChatAnswerStore(Protocol):
    """作成中の回答（`STREAMING` の ASSISTANT のメッセージ）の保存先（`OracleClient`）。"""

    async def update_chat_message_progress(
        self, message_id: str, *, lease_owner: str, progress: dict[str, Any]
    ) -> bool: ...

    async def heartbeat_chat_message(self, message_id: str, *, lease_owner: str) -> bool: ...

    async def get_chat_message(
        self, conversation_id: str, message_id: str
    ) -> StoredMessage | None: ...

    async def close_streaming_chat_message(
        self,
        message_id: str,
        *,
        status: str,
        content: str,
        lease_owner: str | None = None,
        stale_seconds: float | None = None,
        scoped: bool = True,
        progress: dict[str, Any] | None = None,
    ) -> bool: ...


class ChatAnswerLimitError(RuntimeError):
    """同じ利用者の作成中の回答が上限に達した。"""


@dataclass(frozen=True, slots=True)
class ChatAnswerEvent:
    """SSE の 1 event（連番は `id:` になり、再購読の `Last-Event-ID` で続きを指す）。"""

    seq: int
    name: str
    payload: dict[str, Any]


@dataclass
class ChatAnswerRun:
    """1 つの質問（USER のメッセージ）に対する回答の作成（モデルごとに 1 つのメッセージ）。"""

    run_id: str
    conversation_id: str
    tenant_id_hash: str | None
    user_id_hash: str | None
    store: ChatAnswerStore
    # model_id → 作成中の ASSISTANT のメッセージの id。
    message_ids: dict[str, str] = field(default_factory=dict)
    # 作成中のメッセージの id → 処理の経過の記録（閉じるときに保存する。#3226）。
    progress: dict[str, ChatAnswerProgress] = field(default_factory=dict)
    events: list[ChatAnswerEvent] = field(default_factory=list)
    # start に出す資料名と対になる再購読時の照合用 ID。配信はしない。
    selected_document_ids: tuple[str, ...] = ()
    done: bool = False
    finished_at: float | None = None
    cancel_requested: bool = False
    # 最終の状態を保存した（または保存を試みた）メッセージの id。
    closed_message_ids: set[str] = field(default_factory=set)
    task: asyncio.Task[None] | None = None
    _wake: asyncio.Event = field(default_factory=asyncio.Event)

    def publish(self, name: str, payload: dict[str, Any]) -> ChatAnswerEvent:
        """event を記録し、購読している接続を起こす。"""
        event = ChatAnswerEvent(seq=len(self.events) + 1, name=name, payload=payload)
        self.events.append(event)
        self._notify()
        return event

    def mark_closed(self, message_id: str) -> None:
        self.closed_message_ids.add(message_id)

    def open_message_ids(self) -> dict[str, str]:
        """まだ最終の状態を保存していないメッセージ（model_id → message_id）。"""
        return {
            model_id: message_id
            for model_id, message_id in self.message_ids.items()
            if message_id not in self.closed_message_ids
        }

    def finish(self) -> None:
        self.done = True
        self.finished_at = time.monotonic()
        self._notify()

    def _notify(self) -> None:
        wake = self._wake
        self._wake = asyncio.Event()
        wake.set()

    async def subscribe(
        self, *, after: int = 0, heartbeat_seconds: float
    ) -> AsyncIterator[ChatAnswerEvent | None]:
        """`after` より後の event を順に返し、作成が終わるまで待つ。

        event の無い間は `heartbeat_seconds` ごとに None を返す（SSE のコメントにする）。
        購読をやめても（接続が切れても）作成は止めない。
        """
        index = max(0, after)
        while True:
            while index < len(self.events):
                event = self.events[index]
                index += 1
                yield event
            if self.done:
                return
            wake = self._wake
            try:
                await asyncio.wait_for(wake.wait(), timeout=heartbeat_seconds)
            except TimeoutError:
                yield None


type ChatAnswerExecutor = Callable[[ChatAnswerRun], Awaitable[None]]


def new_chat_answer_worker_id() -> str:
    """lease_owner に使う、backend のプロセスごとに一意な識別子（host:pid:乱数）。"""
    host = (socket.gethostname() or "backend")[:_WORKER_ID_HOST_MAX_CHARS]
    return f"{host}:{os.getpid()}:{uuid.uuid4().hex[:12]}"


class ChatAnswerRunService:
    """回答の作成の task の開始・購読・取消・停止（プロセスの中）。"""

    def __init__(
        self,
        *,
        heartbeat_seconds: float = CHAT_ANSWER_HEARTBEAT_SECONDS,
        stale_seconds: float = CHAT_ANSWER_STALE_SECONDS,
        retention_seconds: float = CHAT_ANSWER_RETENTION_SECONDS,
        worker_id: str | None = None,
    ) -> None:
        self.heartbeat_seconds = heartbeat_seconds
        self.stale_seconds = stale_seconds
        self.retention_seconds = retention_seconds
        self._fixed_worker_id = worker_id
        self._worker_id: str | None = None
        self._worker_pid: int | None = None
        self._runs: dict[str, ChatAnswerRun] = {}
        self._stopping = False
        # 開始の前に届いた取消（(run_id, 会話) → 届いた時刻）。会話に結び付け、別の会話の
        # 質問の ID を混ぜた取消をその会話の回答に当てない（#3302）。
        self._early_cancels: dict[tuple[str, str], float] = {}

    @property
    def worker_id(self) -> str:
        """このプロセスの lease_owner。fork した後はプロセスごとに作り直す。"""
        if self._fixed_worker_id is not None:
            return self._fixed_worker_id
        if self._worker_id is None or self._worker_pid != os.getpid():
            self._worker_id = new_chat_answer_worker_id()
            self._worker_pid = os.getpid()
        return self._worker_id

    def _purge(self) -> None:
        now = time.monotonic()
        for run_id, run in list(self._runs.items()):
            if (
                run.done
                and run.finished_at is not None
                and now - run.finished_at > self.retention_seconds
            ):
                self._runs.pop(run_id, None)
        for key, at in list(self._early_cancels.items()):
            if now - at > CHAT_ANSWER_EARLY_CANCEL_SECONDS:
                self._early_cancels.pop(key, None)

    def get(self, run_id: str | None) -> ChatAnswerRun | None:
        """このプロセスの run（作成中か、終わって間もないもの）。"""
        self._purge()
        if not run_id:
            return None
        return self._runs.get(run_id)

    def is_running(self, run_id: str | None) -> bool:
        run = self.get(run_id)
        return run is not None and not run.done

    def active_count(self, *, tenant_id_hash: str | None, user_id_hash: str | None) -> int:
        self._purge()
        return sum(
            1
            for run in self._runs.values()
            if not run.done
            and run.tenant_id_hash == tenant_id_hash
            and run.user_id_hash == user_id_hash
        )

    def ensure_capacity(
        self, *, tenant_id_hash: str | None, user_id_hash: str | None, limit: int
    ) -> None:
        """同じ利用者の作成中の回答が上限なら `ChatAnswerLimitError`。"""
        if self.active_count(tenant_id_hash=tenant_id_hash, user_id_hash=user_id_hash) >= limit:
            raise ChatAnswerLimitError(CHAT_ANSWER_LIMIT_MESSAGE.format(limit=limit))

    def register(
        self,
        *,
        run_id: str,
        conversation_id: str,
        tenant_id_hash: str | None,
        user_id_hash: str | None,
        store: ChatAnswerStore,
    ) -> ChatAnswerRun:
        """run を作って登録する（作成中のメッセージを保存する前に呼ぶ）。

        先に登録するのは、会話の取得（中断の判定）が、保存したばかりの `STREAMING` の
        メッセージを「このプロセスで動いていない」と誤って中断にしないため。
        """
        self._purge()
        run = ChatAnswerRun(
            run_id=run_id,
            conversation_id=conversation_id,
            tenant_id_hash=tenant_id_hash,
            user_id_hash=user_id_hash,
            store=store,
        )
        # 開始の前に届いた取消（送信の直後の停止）は、作成を始めずに停止として保存する。
        if self._early_cancels.pop((run_id, conversation_id), None) is not None:
            run.cancel_requested = True
        self._runs[run_id] = run
        return run

    def discard(self, run: ChatAnswerRun) -> None:
        """開始できなかった run を外す（作成中のメッセージの保存に失敗したときなど）。"""
        if self._runs.get(run.run_id) is run:
            self._runs.pop(run.run_id, None)

    def start(
        self, run: ChatAnswerRun, executor: ChatAnswerExecutor, *, timeout_seconds: float
    ) -> None:
        """作成の task を始める。task は呼び出し元（送信の要求）の文脈を引き継ぐ。"""
        run.task = asyncio.create_task(
            self._run(run, executor, timeout_seconds), name=f"rag-chat-answer-{run.run_id[:8]}"
        )

    def remember_early_cancel(self, run_id: str, conversation_id: str) -> None:
        """まだ始まっていない run への取消を覚えておく（同じ会話の run が始まったら停止にする）。

        取消を受けた会話に結び付ける（会話を開ける利用者が、別の会話の質問の ID を混ぜても、
        その会話の回答は止まらない。#3302）。
        """
        self._purge()
        self._early_cancels[(run_id, conversation_id)] = time.monotonic()

    async def cancel(self, run: ChatAnswerRun, *, wait_seconds: float = 10.0) -> None:
        """このプロセスの run を止め、作成中のメッセージを `CANCELLED` にするまで待つ。"""
        if run.done:
            return
        run.cancel_requested = True
        task = run.task
        if task is None:
            return
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError, TimeoutError, Exception):
            await asyncio.wait_for(asyncio.shield(task), timeout=wait_seconds)

    async def cancel_conversation(self, conversation_id: str) -> None:
        """このプロセスで作成中の、会話のすべての回答を止める（会話の削除。D-7300）。"""
        runs = [run for run in self._runs.values() if run.conversation_id == conversation_id]
        await asyncio.gather(*(self.cancel(run) for run in runs))

    async def shutdown(self) -> None:
        """backend の停止で、このプロセスの作成を打ち切り、中断として保存する。"""
        self._stopping = True
        tasks = [run.task for run in self._runs.values() if run.task is not None and not run.done]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    async def wait_for(self, run_id: str) -> None:
        """テスト用: このプロセスの run の task が終わるまで待つ。"""
        run = self._runs.get(run_id)
        if run is not None and run.task is not None:
            with contextlib.suppress(asyncio.CancelledError):
                await run.task

    async def _run(
        self, run: ChatAnswerRun, executor: ChatAnswerExecutor, timeout_seconds: float
    ) -> None:
        run_task = asyncio.current_task()
        heartbeat_task = asyncio.create_task(self._heartbeat_loop(run, run_task))
        cancelled = False
        deadline = asyncio.timeout(timeout_seconds)
        # executor が例外なしに戻ったのに開いたままのメッセージは、最終の保存が無かったもの。
        termination = CHAT_ANSWER_NOT_SAVED
        try:
            if not run.cancel_requested:
                async with deadline:
                    await executor(run)
        except asyncio.CancelledError:
            # 利用者の取消（`cancel`）・別のプロセスの取消（heartbeat で知る）・backend の停止。
            cancelled = True
            termination = (
                CHAT_ANSWER_SERVICE_STOPPED if self._stopping else CHAT_ANSWER_TASK_CANCELLED
            )
            logger.info(
                "chat_answer_stopped",
                extra={"run_id": run.run_id, "cancel_requested": run.cancel_requested},
            )
        except Exception as exc:  # noqa: BLE001 - 作成中のメッセージを失敗として保存する
            # 回答の処理の中の TimeoutError は、task 全体の時間切れと分ける。
            termination = (
                CHAT_ANSWER_TIMED_OUT
                if isinstance(exc, TimeoutError) and deadline.expired()
                else replace(CHAT_ANSWER_FAILED, error_type=type(exc).__name__)
            )
            logger.warning(
                "chat_answer_failed",
                extra={"run_id": run.run_id, "error_type": type(exc).__name__},
                exc_info=True,
            )
        finally:
            heartbeat_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await heartbeat_task
            # 最終の状態を保存していないメッセージ（取消・停止・時間切れ・予期しない失敗）を閉じる。
            stopped = run.cancel_requested
            if stopped:
                termination = CHAT_ANSWER_USER_CANCELLED
            for model_id, message_id in run.open_message_ids().items():
                run.mark_closed(message_id)
                # 処理の経過の記録（trace id・工程の詳細・書けなかった数）も一緒に保存する（
                # #3226）。
                progress = run.progress.get(message_id)
                logger.info(
                    "chat_answer_terminated",
                    extra={
                        "run_id": run.run_id,
                        "termination_reason": termination.reason,
                        "error_type": termination.error_type,
                    },
                )
                with contextlib.suppress(Exception):
                    await asyncio.shield(
                        run.store.close_streaming_chat_message(
                            message_id,
                            status="CANCELLED" if stopped else "ERROR",
                            content=termination.message,
                            lease_owner=self.worker_id,
                            scoped=False,
                            progress=chat_answer_termination_progress(
                                progress.record() if progress is not None else None, termination
                            ),
                        )
                    )
                if not stopped:
                    set_audit_target(failed=True)
                run.publish(
                    "error",
                    {
                        "model_id": model_id,
                        "message_id": message_id,
                        "message": termination.message,
                        "error_type": termination.error_type,
                        "cancelled": stopped,
                        "stage": None,
                    },
                )
            run.publish("all_done", {"conversation_id": run.conversation_id})
            run.finish()
        if cancelled and not run.cancel_requested and run_task is not None:
            # backend の停止など、外からの cancel は呼び出し元へ伝える。
            raise asyncio.CancelledError

    async def _heartbeat_loop(self, run: ChatAnswerRun, run_task: asyncio.Task[Any] | None) -> None:
        while True:
            await asyncio.sleep(self.heartbeat_seconds)
            open_ids = list(run.open_message_ids().values())
            if not open_ids:
                return
            alive = False
            failed = False
            for message_id in open_ids:
                try:
                    if await run.store.heartbeat_chat_message(
                        message_id, lease_owner=self.worker_id
                    ):
                        alive = True
                    elif message_id not in run.closed_message_ids:
                        # 保存の commit と SSE の done の間は heartbeat の更新が 0 行になる。
                        saved = await run.store.get_chat_message(run.conversation_id, message_id)
                        if (
                            saved
                            and saved.status == "COMPLETE"
                            and saved.lease_owner == self.worker_id
                        ):
                            alive = True
                except Exception as exc:  # noqa: BLE001 - 一時的な DB の失敗では止めない
                    failed = True
                    logger.warning(
                        "chat_answer_heartbeat_failed",
                        extra={"run_id": run.run_id, "error_type": type(exc).__name__},
                    )
            if not run.open_message_ids():
                return
            if not alive and not failed:
                # 別のプロセスへの取消か、中断として失敗にされた。作成を止める（メッセージの
                # 状態は書き換えない。閉じる更新は `STREAMING` の行だけに当たる）。
                run.cancel_requested = True
                if run_task is not None:
                    run_task.cancel()
                return


_SERVICE = ChatAnswerRunService()


def get_chat_answer_run_service() -> ChatAnswerRunService:
    """プロセスで 1 つの回答の作成の service。"""
    return _SERVICE
