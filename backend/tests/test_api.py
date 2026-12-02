import pytest
from fastapi.testclient import TestClient

from knowledge.models import KnowledgeEdge, KnowledgeFragment, KnowledgeNode
from main import app, get_provider


@pytest.fixture
def client():
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()


def test_health_and_no_unrestricted_cors(client):
    response = client.get("/api/health", headers={"Origin": "https://example.com"})
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert "access-control-allow-origin" not in response.headers


def test_search_matches_case_insensitive_substrings_and_unknowns(client):
    result = client.get("/api/knowledge/search", params={"q": "learning"}).json()
    assert client.get("/api/knowledge/search", params={"q": "  LeArNiNg  "}).json() == result
    assert {node["id"] for node in result["nodes"]} == {
        "machine-learning", "supervised-learning", "reinforcement-learning"
    }
    assert result["edges"] == []
    for query in ("", "  ", "unknown concept"):
        assert client.get("/api/knowledge/search", params={"q": query}).json() == {"nodes": [], "edges": []}
    assert client.get("/api/knowledge/search").json() == {"nodes": [], "edges": []}


def test_expand_returns_direct_incoming_outgoing_edges_and_all_endpoints(client):
    response = client.get("/api/knowledge/expand/reinforcement-learning")
    assert response.status_code == 200
    result = response.json()
    assert [(edge["id"], edge["sourceId"], edge["targetId"]) for edge in result["edges"]] == [
        ("ml-rl", "machine-learning", "reinforcement-learning"),
        ("rl-agent", "reinforcement-learning", "agent"),
    ]
    node_ids = {node["id"] for node in result["nodes"]}
    assert node_ids == {"machine-learning", "reinforcement-learning", "agent"}
    assert all(edge["sourceId"] in node_ids and edge["targetId"] in node_ids for edge in result["edges"])
    assert client.get("/api/knowledge/expand/reinforcement-learning").json() == result
    assert client.get("/api/knowledge/expand/unknown").json() == {"nodes": [], "edges": []}
    assert client.get("/api/knowledge/expand/policy").json() == {
        "nodes": [{"id": "policy", "label": "Policy", "description": "A rule for selecting actions from states or observations."}],
        "edges": [],
    }


def test_routes_accept_an_independent_async_provider(client):
    class FakeProvider:
        async def search(self, query: str) -> KnowledgeFragment:
            return KnowledgeFragment(nodes=[KnowledgeNode(id=query, label="Fake", description="Test")])

        async def expand(self, node_id: str) -> KnowledgeFragment:
            return KnowledgeFragment(
                nodes=[KnowledgeNode(id=node_id, label="Fake", description="Test")],
                edges=[KnowledgeEdge(id="self", sourceId=node_id, targetId=node_id, label="is")],
            )

    app.dependency_overrides[get_provider] = lambda: FakeProvider()
    assert client.get("/api/knowledge/search", params={"q": "custom"}).json()["nodes"][0]["id"] == "custom"
    assert client.get("/api/knowledge/expand/custom").json()["edges"] == [
        {"id": "self", "sourceId": "custom", "targetId": "custom", "label": "is"}
    ]


def test_openapi_preserves_typescript_field_names(client):
    schema = client.get("/openapi.json").json()["components"]["schemas"]
    assert set(schema["KnowledgeNode"]["properties"]) == {"id", "label", "description"}
    assert set(schema["KnowledgeEdge"]["properties"]) == {"id", "sourceId", "targetId", "label"}
    assert set(schema["KnowledgeFragment"]["properties"]) == {"nodes", "edges"}
