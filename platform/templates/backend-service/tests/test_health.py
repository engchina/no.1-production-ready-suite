"""health / 業務 ping の疎通テスト（Oracle 不要）。"""

import pytest
from fastapi.testclient import TestClient


@pytest.fixture(scope="module")
def client() -> TestClient:
    from app.main import app

    return TestClient(app)


def test_health(client: TestClient) -> None:
    resp = client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json()["data"]["status"] == "ok"


def test_ready(client: TestClient) -> None:
    resp = client.get("/api/ready")
    assert resp.status_code == 200
    assert resp.json()["data"]["status"] == "ok"


def test_example_ping(client: TestClient) -> None:
    resp = client.get("/api/example/ping")
    assert resp.status_code == 200
    assert resp.json()["data"]["message"] == "pong"
