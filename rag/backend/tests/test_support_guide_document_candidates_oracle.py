"""業務ガイドの資料に選べる文書の範囲を、実 Oracle AI Database で確かめる（#7644・D-7644）。"""

import asyncio
from uuid import uuid4

import pytest

from app.clients.oracle import OracleClient
from app.main import app
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.security.permissions import MENU_SEARCH_ANSWER_PROFILES
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient
from tests.test_answer_scope_oracle import _chunk, _indexed_document

client = AsgiTestClient(app)


async def _seed(token: str) -> tuple[dict[str, str], dict[str, str], dict[str, str]]:
    """ナレッジベースごとに文書を 1 件作る。（ナレッジベース, 文書, プロファイル）を返す。

    プロファイル「ab」はナレッジベース a と b、「c」は c を使う。
    """
    oracle = OracleClient()
    bases, documents, profiles = {}, {}, {}
    for label in ("a", "b", "c"):
        base = await oracle.create_knowledge_base(name=f"候補 {label} {token}")
        bases[label] = base.id
        documents[label] = await _indexed_document(
            oracle,
            file_name=f"{label}-{token}.pdf",
            chunks=[_chunk(0, label)],
            knowledge_base_ids=[base.id],
        )
    for labels in ("ab", "c"):
        profile = await oracle.create_search_answer_profile(
            name=f"候補 {labels} {token}",
            config=SearchAnswerProfileConfig(knowledge_base_ids=[bases[item] for item in labels]),
        )
        profiles[labels] = profile.id
    return bases, documents, profiles


@pytest.mark.usefixtures("oracle_db")
def test_candidates_stay_in_the_profile_and_the_users_scope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    token = uuid4().hex[:12]
    bases, documents, profiles = asyncio.run(_seed(token))
    auth = enable_production_auth(monkeypatch)
    for name, labels in (("all", "abc"), ("only-a", "a"), ("none", "")):
        auth.user_with_permissions(
            name,
            [MENU_SEARCH_ANSWER_PROFILES],
            search_answer_profile_ids=[profiles["ab"]],
            knowledge_base_ids=[bases[item] for item in labels],
        )
    headers = {name: login(client, name) for name in ("all", "only-a", "none")}

    def listed(who: str, **params: str | int) -> list[str]:
        response = client.get(
            f"/api/search-answer-profiles/{profiles['ab']}/document-candidates",
            headers=headers[who],
            params=params,
        )
        assert response.status_code == 200, response.text
        return [item["id"] for item in response.json()["data"]["items"]]

    # 名前の順。プロファイルの外のナレッジベースの文書は、使える人にも、指定しても出ない。
    assert listed("all") == [documents["a"], documents["b"]]
    assert listed("all", knowledge_base_id=bases["c"]) == [documents["a"], documents["b"]]
    assert listed("all", q=f"b-{token}") == [documents["b"]]
    assert listed("all", q=f"c-{token}") == []
    assert listed("all", limit=1, offset=1) == [documents["b"]]
    # 利用者のデータの範囲も、文書の一覧と同じに効く。
    assert listed("only-a") == [documents["a"]]
    assert listed("none") == []

    # 使えないプロファイルは、無いプロファイルと同じ応答にする。
    hidden, absent = (
        client.get(
            f"/api/search-answer-profiles/{profile}/document-candidates", headers=headers["all"]
        )
        for profile in (profiles["c"], uuid4().hex)
    )
    assert hidden.status_code == absent.status_code == 404
    assert hidden.json()["error_messages"] == absent.json()["error_messages"]
