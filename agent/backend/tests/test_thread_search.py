"""Agent のチャットの会話の検索（#7301）。

本人の会話を、会話名・質問・回答の語で探す。system_admin も本人の会話だけ（決定 D-3244）。
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from urllib.parse import unquote

import pytest
import test_admin_operates_others
import test_chat_branches
from security_support import client, login
from test_admin_operates_others import People
from test_admin_operates_others import _ask as _ask_by_api
from test_chat_branches import USER, _ask, _open, _retry_first

from app.features.agent import router
from app.features.agent.confirmation import WITHDRAWN_METADATA_KEY
from app.features.agent.runtime import AgentRuntimeRepository, runtime_repository

# ほかのテストの fixture を使う。
people = test_admin_operates_others.people
repository = test_chat_branches.repository


def _found(repository: AgentRuntimeRepository, query: str, **values: Any) -> list[str]:
    return [
        item.thread_id for item in repository.search_threads(query, **{"user_uuid": USER, **values})
    ]


def test_finds_title_question_and_answer(repository: AgentRuntimeRepository) -> None:
    first = _ask(repository, "在庫の差を 50% で見る")
    second = _ask(repository, "Index の設計")
    assert first.thread_id and second.thread_id
    assert _found(repository, "index") == [second.thread_id]
    # 新しい順。回答（「… の回答」）の語でも見つかる。
    assert _found(repository, "の回答") == [second.thread_id, first.thread_id]
    assert _found(repository, "50%") == [first.thread_id]
    assert _found(repository, "5_%") == []
    repository.rename_thread(first.thread_id, user_uuid=USER, title="棚卸しの相談")
    [renamed] = repository.search_threads("棚卸し", user_uuid=USER)
    assert renamed.match is not None
    assert (renamed.match.title_ranges, renamed.match.excerpt) == ([(0, 3)], "")
    # 会話の詳細も同じ名前を返す（一覧に無い会話の見出し）。
    assert (_open(repository, first).title, _open(repository, second).title) == (
        "棚卸しの相談",
        "Index の設計",
    )


def test_excludes_other_users_deleted_and_unfinished(repository: AgentRuntimeRepository) -> None:
    run = _ask(repository, "在庫の差")
    assert run.thread_id is not None
    assert _found(repository, "在庫", user_uuid="someone-else") == []
    assert _found(repository, "在庫", user_uuid=None) == []
    assert _found(repository, "在庫", agent_id="agent-other") == []
    assert _found(repository, "在庫", draft=True) == []
    # 回答の作成中の会話も、質問の語では見つかる。
    pending = _ask(repository, "出荷の遅れ", answer=False)
    assert _found(repository, "出荷") == [pending.thread_id]
    repository.delete_thread(run.thread_id, user_uuid=USER)
    assert _found(repository, "在庫") == []


def test_match_opens_the_branch_that_has_the_word(repository: AgentRuntimeRepository) -> None:
    """最後に使った分岐に無い語でも見つかり、`item_id` でその分岐が開く。"""
    first = _ask(repository, "質問 1")
    second = _ask(repository, "希少な語の質問", first)
    _retry_first(repository, "質問 1 の直し", first)
    [found] = repository.search_threads("希少な語", user_uuid=USER)
    assert found.match is not None and found.match.item_id == second.id
    assert second.id not in [run.id for run in _open(repository, first).runs]
    opened = _open(repository, first, found.match.item_id)
    assert second.id in [run.id for run in opened.runs]


def test_api_is_for_own_threads_and_ignores_history_days(
    people: People, monkeypatch: pytest.MonkeyPatch
) -> None:
    """期間の外の会話も返し、system_admin にも他の利用者の会話を返さない。"""
    alice = login(people.alice_login)
    asked = _ask_by_api(alice, people.agent_id, "在庫の差を調べる").json()["data"]
    # どの会話も期間の外にする。
    monkeypatch.setattr(
        router, "chat_history_cutoff", lambda _days: datetime.max.replace(tzinfo=UTC)
    )
    assert client.get("/api/threads", headers=alice).json()["data"]["total"] == 0

    def search(headers: dict[str, str], **params: Any) -> dict[str, Any]:
        response = client.post(
            "/api/threads/search", headers=headers, params=params, json={"query": " 在庫 "}
        )
        assert response.status_code == 200, response.text
        data: dict[str, Any] = response.json()["data"]
        return data

    page = search(alice)
    assert [item["thread_id"] for item in page["items"]] == [asked["thread_id"]]
    assert (page["total"], page["history_days"], page["items"][0]["owned"]) == (1, 0, True)
    assert "在庫" in page["items"][0]["match"]["excerpt"]
    assert search(alice, offset=1)["items"] == []
    # 一覧に無い会話でも、詳細が（変えた後の）名前を返す。
    path = f"/api/threads/{asked['thread_id']}"
    assert client.get(path, headers=alice).json()["data"]["title"] == "在庫の差を調べる"
    client.patch(path, headers=alice, json={"title": "棚卸しの相談"})
    assert client.get(path, headers=alice).json()["data"]["title"] == "棚卸しの相談"
    assert search(login(people.admin_login))["total"] == 0
    assert search(login(people.bob_login))["total"] == 0


@pytest.mark.parametrize("rename_first", [True, False])
def test_renamed_title_survives_withdrawing_the_first_question(
    people: People, rename_first: bool
) -> None:
    """最初の質問を外す前に変えた名前も、外した後に変えた名前も、どこにも同じに出る（#7329）。"""
    alice = login(people.alice_login)
    first = _ask_by_api(alice, people.agent_id, "在庫の差を調べる").json()["data"]
    thread_id = first["thread_id"]
    second = _ask_by_api(alice, people.agent_id, "出荷の遅れを調べる", thread_id).json()["data"]
    path = f"/api/threads/{thread_id}"

    def withdraw() -> None:
        store: Any = runtime_repository  # 遅延の proxy。API には「外す」だけの操作が無い。
        store._runs[first["id"]].metadata[WITHDRAWN_METADATA_KEY] = True

    def titles() -> set[str]:
        """一覧・詳細・検索・書き出し（ファイルの名前）に出る会話名。"""
        [listed] = client.get("/api/threads", headers=alice).json()["data"]["items"]
        [found] = client.post("/api/threads/search", headers=alice, json={"query": "出荷"}).json()[
            "data"
        ]["items"]
        detail = client.get(path, headers=alice).json()["data"]
        assert [run["id"] for run in detail["runs"]] == [second["id"]]
        export = client.get(f"{path}/export", headers=alice, params={"format": "xlsx"})
        name = unquote(export.headers["content-disposition"].split("filename*=UTF-8''")[1])
        return {listed["title"], found["title"], detail["title"], name.removesuffix(".xlsx")}

    if not rename_first:
        withdraw()
        # 変えた名前が無ければ、外していない最初の質問。
        assert titles() == {"出荷の遅れを調べる"}
    renamed = client.patch(path, headers=alice, json={"title": "棚卸しの相談"}).json()["data"]
    assert renamed["title"] == "棚卸しの相談"
    if rename_first:
        withdraw()
    assert titles() == {"棚卸しの相談"}


@pytest.mark.parametrize("query", ["", "  ", "あ" * 201])
def test_api_rejects_blank_and_long_words(people: People, query: str) -> None:
    response = client.post(
        "/api/threads/search", headers=login(people.alice_login), json={"query": query}
    )
    assert response.status_code == 422
