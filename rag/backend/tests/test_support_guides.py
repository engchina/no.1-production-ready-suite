"""業務ガイド（SupportGuide。#1237・D-7229）の内容の検証と API（保存はメモリの偽物）。

内容は架空の「サンプル業務ポータル」の例だけを使う。
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest
from pr_system_settings.auth.errors import ROUTE_FORBIDDEN_CODE
from pydantic import ValidationError

from app.api.routes import search as search_route
from app.api.routes import support_guides as route
from app.clients.support_guide_store import SupportGuideConflictError, SupportGuideNotFoundError
from app.main import app
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.rag.support_guide import content_sha256, reference_issues, validate_content
from app.rag.support_guide_runtime import (
    GUIDE_PREVIEW_KEY,
    GUIDE_PREVIEW_TRACE_PREFIX,
    GuidePreview,
)
from app.schemas.document import FileStatus
from app.schemas.search import SearchDiagnostics, SearchRequest, SearchResponse
from app.schemas.support_guide import (
    SupportGuideContent,
    SupportGuideRevision,
    SupportGuideRevisionSummary,
    SupportGuideSummary,
)
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient
from tests.support_guide_support import grant_payload as guide

client = AsgiTestClient(app)
BASE = "/api/search-answer-profiles/bv-1/support-guides"


def content(**overrides: Any) -> SupportGuideContent:
    return SupportGuideContent.model_validate(guide(**overrides))


# ---- 内容の検証 ----------------------------------------------------------------------------


def test_publishable_guide_has_no_issue_and_required_parts_are_reported() -> None:
    assert validate_content(content()) == []
    # 下書きは途中でも保存できるので、足りない項目は公開の前に示す。
    assert validate_content(SupportGuideContent(title="途中")) == [
        "「どんなときに使うか」を入れてください。",
        "手順を 1 つ以上入れてください。",
    ]


def test_duplicate_ids_and_unknown_cases_are_reported() -> None:
    step = {"id": "s1", "instruction": "操作する"}
    question = guide()["questions"][0]
    assert validate_content(content(steps=[step, step])) == ["手順の id が重複しています。"]
    assert "利用者への確認の id が重複しています。" in validate_content(
        content(questions=[question, question])
    )
    unknown = {**step, "cases": [{"question_id": "q1", "option_id": "gone"}]}
    assert validate_content(content(steps=[unknown])) == [
        "手順 1 の「この場合だけ」が、利用者への確認の選択肢にありません。"
    ]


def _question(**values: Any) -> list[dict[str, Any]]:
    return [{**guide()["questions"][0], **values}]


@pytest.mark.parametrize(
    "overrides",
    [
        {"schema_version": 2},
        {"description": "消した項目"},
        {"title": ""},
        {"steps": [{"id": "1 step", "instruction": "x"}]},
        {"steps": [{"id": "s1", "instruction": ""}]},
        {"questions": _question(options=[{"id": "o1", "label": "1 つだけ"}])},
        {"questions": _question(options=[{"id": f"o{i}", "label": "同じ"} for i in (1, 2)])},
    ],
)
def test_content_model_rejects_invalid_values(overrides: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        content(**overrides)


@pytest.mark.parametrize(
    "location",
    [
        {"page_ranges": [{"page_start": 5, "page_end": 2}]},
        {"sheet_ranges": [{"sheet_name": "シートA", "row_start": 5, "row_end": 2}]},
        {"sheet_ranges": [{"sheet_name": "シートA", "row_end": 2}]},
        {"page_ranges": [{"page_start": 1}], "sheet_ranges": [{"sheet_name": "シートA"}]},
    ],
)
def test_reference_location_is_validated(location: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        content(
            steps=[
                {
                    "id": "s1",
                    "instruction": "x",
                    "references": [{"document_id": "doc-1", **location}],
                }
            ]
        )


def test_content_fingerprint_follows_the_content() -> None:
    assert content_sha256(content()) == content_sha256(content())
    assert content_sha256(content()) != content_sha256(content(title="別"))


async def test_reference_issues_name_the_step_and_document() -> None:
    async def lookup(document_id: str) -> str | None:
        return "文書が見つかりません。"

    assert await reference_issues(content(), lookup) == [
        "手順 2 の資料「運用手順書」: 文書が見つかりません。"
    ]


# ---- API ---------------------------------------------------------------------------------


class FakeStore:
    """SupportGuideStore のメモリの偽物（楽観ロック・公開の版・アーカイブ）。"""

    def __init__(self) -> None:
        self.heads: dict[str, dict[str, Any]] = {}
        self.revisions: dict[str, list[SupportGuideRevision]] = {}

    def _summary(self, guide_id: str) -> SupportGuideSummary:
        head = self.heads[guide_id]
        published = head["published_revision"]
        published_sha = (
            self.revisions[guide_id][published - 1].content_sha256 if published else None
        )
        return SupportGuideSummary(
            guide_id=guide_id,
            search_answer_profile_id=head["profile"],
            status=head["status"],
            title=head["draft"].title,
            draft_revision=head["draft_revision"],
            published_revision=published,
            has_unpublished_changes=published_sha != content_sha256(head["draft"]),
            updated_at=datetime(2026, 10, 7, tzinfo=UTC),
            updated_by=head["user"],
        )

    def _head(self, profile: str, guide_id: str) -> dict[str, Any]:
        head = self.heads.get(guide_id)
        if head is None or head["profile"] != profile:
            raise SupportGuideNotFoundError(guide_id)
        return head

    async def list_guides(
        self, profile: str, *, include_archived: bool = False
    ) -> list[SupportGuideSummary]:
        return [
            self._summary(guide_id)
            for guide_id, head in self.heads.items()
            if head["profile"] == profile and (include_archived or head["status"] == "active")
        ]

    async def get_guide(
        self, profile: str, guide_id: str
    ) -> tuple[SupportGuideSummary, SupportGuideContent]:
        head = self._head(profile, guide_id)
        return self._summary(guide_id), head["draft"]

    async def list_revisions(self, guide_id: str) -> list[SupportGuideRevisionSummary]:
        return [
            SupportGuideRevisionSummary(**revision.model_dump(exclude={"content"}))
            for revision in reversed(self.revisions.get(guide_id, []))
        ]

    async def get_revision(self, guide_id: str, revision: int) -> SupportGuideRevision:
        items = self.revisions.get(guide_id, [])
        if not 1 <= revision <= len(items):
            raise SupportGuideNotFoundError(guide_id)
        return items[revision - 1]

    async def published_contents(self, profile: str) -> list[tuple[str, int, SupportGuideContent]]:
        return [
            (
                guide_id,
                head["published_revision"],
                self.revisions[guide_id][head["published_revision"] - 1].content,
            )
            for guide_id, head in self.heads.items()
            if head["profile"] == profile
            and head["status"] == "active"
            and head["published_revision"]
        ]

    async def create_guide(
        self, profile: str, draft: SupportGuideContent, *, user: str | None
    ) -> str:
        guide_id = f"g{len(self.heads) + 1}"
        self.heads[guide_id] = {
            "profile": profile,
            "status": "active",
            "draft": draft,
            "draft_revision": 1,
            "published_revision": None,
            "user": user,
        }
        return guide_id

    async def save_draft(
        self,
        profile: str,
        guide_id: str,
        draft: SupportGuideContent,
        *,
        base_revision: int,
        user: str | None,
    ) -> int:
        head = self._head(profile, guide_id)
        if head["draft_revision"] != base_revision:
            raise SupportGuideConflictError(head["draft_revision"])
        head.update(draft=draft, draft_revision=head["draft_revision"] + 1, user=user)
        return int(head["draft_revision"])

    async def publish(
        self,
        profile: str,
        guide_id: str,
        draft: SupportGuideContent,
        *,
        base_revision: int,
        user: str | None,
        rollback_from: int | None = None,
    ) -> int:
        head = self._head(profile, guide_id)
        if head["draft_revision"] != base_revision:
            raise SupportGuideConflictError(head["draft_revision"])
        items = self.revisions.setdefault(guide_id, [])
        revision = len(items) + 1
        items.append(
            SupportGuideRevision(
                revision=revision,
                title=draft.title,
                content_sha256=content_sha256(draft),
                published_at=datetime(2026, 10, 7, tzinfo=UTC),
                published_by=user,
                rollback_from=rollback_from,
                content=draft,
            )
        )
        head["published_revision"] = revision
        if rollback_from is not None:
            head.update(draft=draft, draft_revision=head["draft_revision"] + 1)
        return revision

    async def set_status(
        self, profile: str, guide_id: str, status: str, *, user: str | None
    ) -> None:
        self._head(profile, guide_id)["status"] = status


class FakeOracle:
    def __init__(self) -> None:
        self.documents = {"doc-1": (FileStatus.INDEXED, ["kb-1"])}

    async def get_search_answer_profile(self, profile_id: str) -> Any:
        if profile_id != "bv-1":
            return None
        return SimpleNamespace(config=SearchAnswerProfileConfig(knowledge_base_ids=["kb-1"]))

    async def get_document(self, document_id: str) -> Any:
        found = self.documents.get(document_id)
        return SimpleNamespace(status=found[0]) if found else None

    async def list_document_knowledge_bases(self, document_id: str) -> list[Any]:
        return [SimpleNamespace(id=kb) for kb in self.documents.get(document_id, (None, []))[1]]


@pytest.fixture
def fakes(monkeypatch: pytest.MonkeyPatch) -> tuple[FakeStore, FakeOracle]:
    store, oracle = FakeStore(), FakeOracle()
    monkeypatch.setattr(route, "OracleClient", lambda: oracle)
    monkeypatch.setattr(route, "SupportGuideStore", lambda _oracle=None: store)
    return store, oracle


def test_draft_publish_conflict_and_history(fakes: tuple[FakeStore, FakeOracle]) -> None:
    created = client.post(BASE, json={"draft": guide()})
    assert created.status_code == 201
    detail = created.json()["data"]
    guide_id = detail["guide_id"]
    assert (detail["draft_revision"], detail["published_revision"]) == (1, None)
    assert detail["has_unpublished_changes"] is True

    # 下書きの保存は版を照合する。
    saved = client.put(
        f"{BASE}/{guide_id}", json={"draft": guide(title="改訂"), "base_revision": 1}
    )
    assert saved.json()["data"]["draft_revision"] == 2
    stale = client.put(f"{BASE}/{guide_id}", json={"draft": guide(), "base_revision": 1})
    assert stale.status_code == 409
    assert "版 2" in stale.json()["error_messages"][0]

    assert client.post(f"{BASE}/{guide_id}/publish", json={"base_revision": 1}).status_code == 409
    published = client.post(f"{BASE}/{guide_id}/publish", json={"base_revision": 2}).json()["data"]
    assert published["published_revision"] == 1
    assert published["title"] == "改訂"
    assert published["has_unpublished_changes"] is False
    # 公開の履歴に残す版の数（RAG_SUPPORT_GUIDE_MAX_PUBLISHED_REVISIONS。画面の案内に出す。#2356）。
    assert published["max_published_revisions"] == 5

    client.put(f"{BASE}/{guide_id}", json={"draft": guide(title="三訂"), "base_revision": 2})
    second = client.post(f"{BASE}/{guide_id}/publish", json={"base_revision": 3}).json()["data"]
    assert [item["revision"] for item in second["revisions"]] == [2, 1]
    assert client.get(f"{BASE}/{guide_id}/revisions/1").json()["data"]["content"]["title"] == "改訂"

    # 古い版を新しい版として公開し直す（下書きもその内容になる）。下書きを置き換えるので、
    # 読み込んだ下書きの版を照合する（ほかの人の保存した下書きを黙って失わない。#1278）。
    client.put(
        f"{BASE}/{guide_id}", json={"draft": guide(title="別の人の下書き"), "base_revision": 3}
    )
    stale_rollback = client.post(
        f"{BASE}/{guide_id}/rollback", json={"revision": 1, "base_revision": 3}
    )
    assert stale_rollback.status_code == 409
    assert "版 4" in stale_rollback.json()["error_messages"][0]
    assert "読み込み直してから戻してください" in stale_rollback.json()["error_messages"][0]
    kept = client.get(f"{BASE}/{guide_id}").json()["data"]
    assert (kept["draft"]["title"], kept["published_revision"]) == ("別の人の下書き", 2)
    # 照合の版は必須（省略は 422）。
    assert client.post(f"{BASE}/{guide_id}/rollback", json={"revision": 1}).status_code == 422
    rolled = client.post(
        f"{BASE}/{guide_id}/rollback", json={"revision": 1, "base_revision": 4}
    ).json()["data"]
    assert rolled["published_revision"] == 3
    assert rolled["draft_revision"] == 5
    assert rolled["revisions"][0]["rollback_from"] == 1
    assert (rolled["draft"]["title"], rolled["revisions"][0]["title"]) == ("改訂", "改訂")
    assert client.get(f"{BASE}/{guide_id}/revisions/9").status_code == 404


def test_refused_publish_and_rollback_keep_the_published_revision(
    fakes: tuple[FakeStore, FakeOracle],
) -> None:
    store, oracle = fakes
    guide_id = client.post(BASE, json={"draft": guide()}).json()["data"]["guide_id"]
    assert client.post(f"{BASE}/{guide_id}/publish", json={"base_revision": 1}).status_code == 200

    # 必須の項目が無い下書きは保存できるが、公開できない。
    draft = guide(when_to_use="", steps=[])
    client.put(f"{BASE}/{guide_id}", json={"draft": draft, "base_revision": 1})
    refused = client.post(f"{BASE}/{guide_id}/publish", json={"base_revision": 2})
    assert refused.status_code == 422
    assert refused.json()["error_messages"] == [
        "次を直してから公開してください。",
        "「どんなときに使うか」を入れてください。",
        "手順を 1 つ以上入れてください。",
    ]

    # 資料が使えなくなったら、公開も前の版に戻す操作も断る。
    client.put(f"{BASE}/{guide_id}", json={"draft": guide(), "base_revision": 2})
    for state, reason in (
        (
            (FileStatus.INDEXED, ["kb-other"]),
            "このプロファイルのナレッジベースに含まれていません。",
        ),
        ((FileStatus.REVIEW, ["kb-1"]), "索引が済んでいません。"),
        (None, "文書が見つかりません。"),
    ):
        if state is None:
            del oracle.documents["doc-1"]
        else:
            oracle.documents["doc-1"] = state
        publish = client.post(f"{BASE}/{guide_id}/publish", json={"base_revision": 3})
        rollback = client.post(
            f"{BASE}/{guide_id}/rollback", json={"revision": 1, "base_revision": 3}
        )
        for response in (publish, rollback):
            assert response.status_code == 422
            assert response.json()["error_messages"][1:] == [
                f"手順 2 の資料「運用手順書」: {reason}"
            ]
    assert store.heads[guide_id]["published_revision"] == 1
    assert len(store.revisions[guide_id]) == 1


def test_archive_restore_and_list(fakes: tuple[FakeStore, FakeOracle]) -> None:
    guide_id = client.post(BASE, json={"draft": guide()}).json()["data"]["guide_id"]
    client.post(f"{BASE}/{guide_id}/publish", json={"base_revision": 1})
    assert [item["guide_id"] for item in client.get(BASE).json()["data"]] == [guide_id]

    archived = client.post(f"{BASE}/{guide_id}/archive").json()["data"]
    assert archived["status"] == "archived"
    assert client.get(BASE).json()["data"] == []
    assert client.get(f"{BASE}?include_archived=true").json()["data"][0]["status"] == "archived"
    assert client.post(f"{BASE}/{guide_id}/publish", json={"base_revision": 1}).status_code == 409
    assert client.post(f"{BASE}/{guide_id}/restore").json()["data"]["status"] == "active"
    assert client.get("/api/search-answer-profiles/missing/support-guides").status_code == 404
    assert client.get(f"{BASE}/unknown").status_code == 404


# ---- 下書きで試す（#1288） ----------------------------------------------------------------


def _preview_response(preview: GuidePreview, *, used: bool = True) -> SearchResponse:
    guide_summary = {
        "guide_id": preview.guide_id if used else "other",
        "revision": preview.draft_revision if used else 3,
        "title": preview.content.title,
        "decision": "branch",
        "known_conditions": [],
        "unknown_conditions": [{"id": "guide:g1:q1", "label": "付与先"}],
        **({"draft": True} if used else {}),
        # 回答の記録の業務ガイドの記録に移した手順ごとの充足と embedding の呼び出し（#2686）。
        "step_coverage": [
            {"step_id": "s1", "status": "explained", "required": True},
            {"step_id": "s2", "status": "reference_only", "required": True},
            {"step_id": "s3", "status": "unused", "required": False},
            {"step_id": "removed", "status": "future_status", "required": True},
        ],
        "step_embedding": {"calls": 1, "texts": 12, "elapsed_ms": 250, "failed": False},
    }
    return SearchResponse(
        answer="権限は詳細画面の権限タブで付与します。",
        notice="変更前に管理窓口へ確認してください。",
        citations=[],
        trace_id=GUIDE_PREVIEW_TRACE_PREFIX + "0" * 32,
        elapsed_ms=12.0,
        diagnostics=SearchDiagnostics(
            answer={
                "outcome": "conditional",
                "guide": guide_summary,
                "envelope": {
                    "clarifications": [{"condition_id": "guide:g1:q1", "options": ["個別"]}]
                },
                GUIDE_PREVIEW_KEY: preview.marker(),
            }
        ),
    )


async def _async(value: Any) -> Any:
    return value


def test_try_draft_answers_with_the_draft_and_leaves_published_unchanged(
    fakes: tuple[FakeStore, FakeOracle], monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[tuple[SearchRequest, GuidePreview]] = []

    async def fake_preview(request: SearchRequest, preview: GuidePreview) -> SearchResponse:
        calls.append((request, preview))
        return _preview_response(preview)

    monkeypatch.setattr(search_route, "run_guide_preview", fake_preview)
    guide_id = client.post(BASE, json={"draft": guide()}).json()["data"]["guide_id"]
    client.post(f"{BASE}/{guide_id}/publish", json={"base_revision": 1})
    client.put(f"{BASE}/{guide_id}", json={"draft": guide(title="改訂"), "base_revision": 1})

    response = client.post(
        f"{BASE}/{guide_id}/try",
        json={"query": "検証用アカウントに権限を付けたい", "draft_revision": 2},
    )
    assert response.status_code == 200
    data = response.json()["data"]
    assert (data["guide_used"], data["draft_revision"], data["published_revision"]) == (
        True,
        2,
        1,
    )
    assert data["trace_id"].startswith(GUIDE_PREVIEW_TRACE_PREFIX)
    assert data["outcome"] == "conditional"
    assert data["notice"] == "変更前に管理窓口へ確認してください。"
    assert data["guide"]["decision"] == "branch"
    assert data["clarifications"][0]["condition_id"] == "guide:g1:q1"
    # 手順ごとの充足に下書きの手順の題名を付けて返す（#2686。知らない状態の手順は返さない）。
    assert data["steps"] == [
        {
            "step_id": "s1",
            "title": "詳細画面の権限タブを開く",
            "status": "explained",
            "required": True,
        },
        {
            "step_id": "s2",
            "title": "部門長の承認を得る",
            "status": "reference_only",
            "required": True,
        },
        {"step_id": "s3", "title": "権限を選んで付与する", "status": "unused", "required": False},
    ]
    assert data["guide"]["step_embedding"]["calls"] == 1
    request, preview = calls[0]
    assert request.search_answer_profile_id == "bv-1"
    assert request.query == "検証用アカウントに権限を付けたい"
    assert (preview.guide_id, preview.draft_revision, preview.content.title) == (
        guide_id,
        2,
        "改訂",
    )
    assert preview.published_revision == 1

    # 公開の版・下書きの版は変わらない（試しは保存しない）。
    detail = client.get(f"{BASE}/{guide_id}").json()["data"]
    assert (detail["published_revision"], detail["draft_revision"]) == (1, 2)
    assert [(item["revision"], item["title"]) for item in detail["revisions"]] == [
        (1, "アクセス権限を付与する")
    ]

    # 別のガイドで答えたときは「使われなかった」と返す。
    monkeypatch.setattr(
        search_route,
        "run_guide_preview",
        lambda request, preview: _async(_preview_response(preview, used=False)),
    )
    unused = client.post(
        f"{BASE}/{guide_id}/try", json={"query": "別の質問", "draft_revision": 2}
    ).json()["data"]
    assert unused["guide_used"] is False
    # 別のガイドの手順の充足は、この下書きの手順として返さない。
    assert unused["steps"] == []


def test_try_draft_refuses_stale_broken_or_archived_drafts(
    fakes: tuple[FakeStore, FakeOracle], monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fake_preview(request: SearchRequest, preview: GuidePreview) -> SearchResponse:
        raise AssertionError("回答を作らない")

    monkeypatch.setattr(search_route, "run_guide_preview", fake_preview)
    guide_id = client.post(BASE, json={"draft": guide()}).json()["data"]["guide_id"]
    stale = client.post(f"{BASE}/{guide_id}/try", json={"query": "権限", "draft_revision": 9})
    assert stale.status_code == 409
    assert "読み込み直してから試してください" in stale.json()["error_messages"][0]
    empty = client.post(f"{BASE}/{guide_id}/try", json={"query": "", "draft_revision": 1})
    assert empty.status_code == 422

    broken = guide(steps=[])
    broken_id = client.post(BASE, json={"draft": broken}).json()["data"]["guide_id"]
    refused = client.post(f"{BASE}/{broken_id}/try", json={"query": "権限", "draft_revision": 1})
    assert refused.status_code == 422
    assert refused.json()["error_messages"][0] == "次を直してから試してください。"

    client.post(f"{BASE}/{guide_id}/archive")
    archived = client.post(f"{BASE}/{guide_id}/try", json={"query": "権限", "draft_revision": 1})
    assert archived.status_code == 409
    missing = client.post(f"{BASE}/missing/try", json={"query": "権限", "draft_revision": 1})
    assert missing.status_code == 404


def test_try_draft_returns_the_ai_api_failure_reason_instead_of_500(
    fakes: tuple[FakeStore, FakeOracle], monkeypatch: pytest.MonkeyPatch
) -> None:
    """回答の作成で AI の割り当てを使い切ったら、定型の 500 でなく理由・目安・工程を返す（#2667）。

    呼び先の例外は合成の SDK の例外（HTTP status 無し、本文の JSON の文字列に割り当ての超過）。
    """
    import json

    import httpx
    import openai
    from rag_engine.generation.execution_record import AnswerExecutionError

    text = json.dumps(
        {"error": {"code": 429, "status": "resource-exhausted", "message": "synthetic quota"}}
    )

    class QuotaPipeline:
        def __init__(self, **_kwargs: object) -> None:
            pass

        async def run(self, *_args: object, **_kwargs: object) -> SearchResponse:
            cause = openai.APIError(
                text,
                httpx.Request("POST", "https://ai.invalid/v1/responses"),
                body={"code": None, "message": text},
            )
            error = AnswerExecutionError(str(cause), "質問")
            error.execution_steps = (  # type: ignore[attr-defined]
                {"name": "回答の作成", "status": "エラーで中断"},
            )
            raise error from cause

    async def resolved(request: SearchRequest, settings: Any, **_kwargs: Any) -> tuple[Any, ...]:
        if (gate := _kwargs.get("question_gate")) is not None:
            request = await gate(request, settings) or request
        return request, settings, None, None

    monkeypatch.setattr(search_route, "_resolve_query_context", resolved)
    monkeypatch.setattr(search_route, "RagPipeline", QuotaPipeline)
    guide_id = client.post(BASE, json={"draft": guide()}).json()["data"]["guide_id"]

    response = client.post(f"{BASE}/{guide_id}/try", json={"query": "権限", "draft_revision": 1})

    assert response.status_code == 503
    [message] = response.json()["error_messages"]
    assert "割り当ての使い切り。中断した工程: 回答の作成" in message
    assert "割り当てが戻るまで時間をおいて再試行" in message
    assert "synthetic" not in response.text


def test_try_draft_requires_the_guide_management_permission(
    fakes: tuple[FakeStore, FakeOracle], monkeypatch: pytest.MonkeyPatch
) -> None:
    """検索・チャットの権限だけの利用者は試せない（403）。業務ガイドの管理者は試せる。"""
    store, _ = fakes

    async def fake_preview(request: SearchRequest, preview: GuidePreview) -> SearchResponse:
        return _preview_response(preview)

    monkeypatch.setattr(search_route, "run_guide_preview", fake_preview)
    guide_id = asyncio.run(store.create_guide("bv-1", content(), user=None))
    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("searcher", ["menu.search", "menu.chat"])
    auth.user_with_permissions("guide-admin", ["menu.search_answer_profiles"])
    body = {"query": "検証用アカウントに権限を付けたい", "draft_revision": 1}

    denied = client.post(f"{BASE}/{guide_id}/try", json=body, headers=login(client, "searcher"))
    assert denied.status_code == 403
    assert denied.json()["error_code"] == ROUTE_FORBIDDEN_CODE
    admin = login(client, "guide-admin")
    allowed = client.post(f"{BASE}/{guide_id}/try", json=body, headers=admin)
    assert allowed.status_code == 200
    assert allowed.json()["data"]["guide_used"] is True


@pytest.mark.parametrize(
    "status",
    ["explained", "partial", "unknown", "reference_only", "unused", "no_evidence", "not_searched"],
)
def test_preview_preserves_guide_coverage_status(status: str) -> None:
    draft = content()
    values = route._try_steps(
        {"step_coverage": [{"step_id": "s1", "status": status, "required": True}]}, draft
    )
    assert len(values) == 1 and values[0].status == status
