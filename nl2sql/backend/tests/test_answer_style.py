"""利用者に合わせた回答の書き方（#7304。D-7304）を、チャットの説明の文だけに使う。

SQL・実行の結果・モデルへの SQL の生成の入力は、書き方を使うか使わないかで変わらない。
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import pytest
from test_nl2sql_job_runtime import _repository, _request, _worker
from test_sql_chat import RecordingClient
from test_sql_chat_job_execution import chat_turn, run

from app.features.nl2sql import service as service_module
from app.features.nl2sql.models import JobStatus, Nl2SqlResult
from app.security.service import get_security_service, reset_security_service
from app.settings import get_settings

PROFILE = "合成の在庫管理を担当。結論を先に、短く読みたい。"
STYLED = "注文の番号です。"


class StyleClient(RecordingClient):
    """SQL の生成と説明の書き直しを、指示の文で分けて記録する。"""

    def __init__(self) -> None:
        super().__init__()
        self.calls: list[dict[str, object]] = []
        self.rewrites: list[dict[str, object]] = []
        self.rewritten: str | Exception = STYLED

    def generate(self, **kwargs: object) -> str:
        if "<answer_style>" not in str(kwargs["system_prompt"]):
            self.calls.append(kwargs)
            return super().generate(**kwargs)
        self.rewrites.append(kwargs)
        if isinstance(self.rewritten, Exception):
            raise self.rewritten
        return json.dumps({"answer": self.rewritten}, ensure_ascii=False)


@pytest.fixture(autouse=True)
def _fresh_security_service(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(get_settings(), "nl2sql_job_worker_mode", "external")
    monkeypatch.setattr(service_module.answer_style_updater, "notify", lambda _user: None)
    reset_security_service()
    yield
    reset_security_service()


def _turn_on(user: str = "user-1", text: str = PROFILE) -> None:
    store = get_security_service().answer_style.store
    now = datetime.now(UTC)
    store.set_feature_enabled(True)
    store.set_enabled(user, True, now)
    if text:
        assert store.save_edited(user, text, expected_version=1, now=now)


def _ask(client: StyleClient) -> Nl2SqlResult:
    job = run(_worker(_repository(), client), chat_turn())
    assert job.status == JobStatus.DONE, job.error_message
    assert job.result is not None
    return job.result


def test_only_the_explanation_changes() -> None:
    before, after = StyleClient(), StyleClient()
    plain = _ask(before)
    _turn_on()
    styled = _ask(after)

    assert plain.explanation == "注文 ID"
    assert styled.explanation == STYLED
    # SQL の生成に渡す内容は 1 文字も変わらず、SQL と結果も同じ。
    assert after.calls == before.calls and before.rewrites == []
    for name in ("generated_sql", "executable_sql", "rewritten_question", "results"):
        assert getattr(styled, name) == getattr(plain, name)

    [rewrite] = after.rewrites
    assert PROFILE in str(rewrite["system_prompt"])
    # 書き直しに渡すのは質問と説明だけ（結果の表の値は送らない）。
    assert json.loads(str(rewrite["prompt"])) == {"question": "注文一覧", "answer": "注文 ID"}
    assert rewrite["context"] == ""


@pytest.mark.parametrize("off", ["feature", "user", "empty", "other_user"])
def test_nothing_is_added_while_it_is_off_or_empty(off: str) -> None:
    baseline, client = StyleClient(), StyleClient()
    _ask(baseline)
    _turn_on("other" if off == "other_user" else "user-1", "" if off == "empty" else PROFILE)
    store = get_security_service().answer_style.store
    if off == "feature":
        store.set_feature_enabled(False)
    elif off == "user":
        store.set_enabled("user-1", False, datetime.now(UTC))
    result = _ask(client)
    assert client.calls == baseline.calls
    assert client.rewrites == []
    assert result.explanation == "注文 ID"


@pytest.mark.parametrize("rewritten", [RuntimeError("合成の失敗"), "", "[1] に根拠があります。"])
def test_the_original_explanation_is_used_when_rewriting_fails(
    rewritten: str | Exception,
) -> None:
    _turn_on()
    client = StyleClient()
    client.rewritten = rewritten
    result = _ask(client)
    assert len(client.rewrites) == 1
    assert result.explanation == "注文 ID"


def test_the_sql_generation_page_does_not_use_it() -> None:
    _turn_on()
    client = StyleClient()
    job = run(_worker(_repository(), client), _request())
    assert job.status == JobStatus.DONE, job.error_message
    assert client.rewrites == []


def test_only_own_chat_questions_that_are_not_deleted_become_material() -> None:
    client = StyleClient()
    service = _worker(_repository(), client)
    start = datetime.now(UTC) - timedelta(minutes=1)
    kept = run(service, chat_turn("残す質問"))
    deleted = run(service, chat_turn("消す質問"))
    run(service, chat_turn("ほかの人の質問"), actor="user-2")
    run(service, _request().model_copy(update={"question": "SQL 生成の画面の質問"}))
    service.delete_sql_chat(deleted.conversation_id, actor="user-1")

    asked = service.own_chat_questions("user-1", after=start)
    assert [item.text for item in asked] == ["残す質問"]
    assert kept.status == JobStatus.DONE
    assert service.own_chat_questions("user-1", after=datetime.now(UTC)) == []


def test_a_finished_chat_turn_starts_the_background_update(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    notified: list[str] = []
    monkeypatch.setattr(service_module.answer_style_updater, "notify", notified.append)
    service = _worker(_repository(), StyleClient())
    run(service, _request())
    assert notified == []
    run(service, chat_turn())
    assert notified == ["user-1"]
