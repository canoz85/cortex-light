import asyncio
import json
import logging

import httpx
import pytest
from fastapi.testclient import TestClient

from main import app, create_provider, get_provider
from providers.base import KnowledgeProviderError
from providers.ollama_provider import OllamaKnowledgeProvider
from providers.static_provider import StaticKnowledgeProvider


def run(coro):
    return asyncio.run(coro)


def concept(label, description="A description"):
    return {"label": label, "description": description}


def relationship(source, target, label="uses"):
    return {"source": source, "target": target, "label": label}


def mock_provider(outputs, requests=None, **options):
    pending = iter(outputs)

    def handler(request):
        if requests is not None:
            requests.append(json.loads(request.content))
        return httpx.Response(200, json={"message": {"role": "assistant", "content": json.dumps(next(pending))}, "done": True})

    return OllamaKnowledgeProvider("http://ollama.test", "test-model", transport=httpx.MockTransport(handler), **options)


def test_search_expand_stable_identity_schema_and_unverified_prompt(caplog):
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    requests = []
    provider = mock_provider([
        {"concepts": [concept("Machine Learning", "First description")]},
        {"concepts": [concept("Agent", "Agent first")], "relationships": [relationship("Machine Learning", "Agent")]},
        {"concepts": [concept("  machine   LEARNING ", "Changed"), concept("agent", "Changed")]},
        {"concepts": [concept("MACHINE LEARNING", "Changed")], "relationships": [relationship("machine learning", "AGENT", "USES")]},
    ], requests)
    root = run(provider.search("learning")).nodes[0]
    first = run(provider.expand(root.id))
    again = run(provider.search("learning"))
    assert again.nodes[0] == root
    agent = next(node for node in first.nodes if node.label == "Agent")
    assert again.nodes[1] == agent
    inverse = run(provider.expand(agent.id))
    assert inverse.edges == first.edges
    assert inverse.nodes[1] == root
    assert root.id.startswith("concept-") and first.edges[0].id.startswith("relationship-")
    assert run(provider.search(" ")).nodes == []
    assert run(provider.expand("unknown")).nodes == []
    assert len(requests) == 4
    for request in requests:
        assert request["model"] == "test-model"
        assert request["stream"] is False
        assert request["format"]["type"] == "object"
        assert "not verified facts" in request["messages"][0]["content"]
    assert "relationships" not in requests[0]["format"]["properties"]
    assert requests[1]["format"]["properties"]["concepts"]["maxItems"] == 5
    assert "model=test-model" in caplog.text


@pytest.mark.parametrize("payload", [
    {"concepts": [concept("Agent")], "relationships": [relationship("Root", "Unknown")]},
    {"concepts": [concept("Agent")], "relationships": [relationship("Root", "Root")]},
    {"concepts": [concept("Agent"), concept("agent")], "relationships": []},
    {"concepts": [concept("Agent"), concept("World")], "relationships": [relationship("Agent", "World")]},
    {"concepts": [concept("Agent")], "relationships": [relationship("Root", "Agent"), relationship("root", "agent", "USES")]},
    {"concepts": [concept("Root")], "relationships": []},
    {"concepts": [concept(str(i)) for i in range(6)], "relationships": []},
    {"concepts": [concept("Agent")], "relationships": [{"source": "Root", "target": "Agent"}]},
])
def test_invalid_expansion_rejected_atomically(payload):
    provider = mock_provider([{"concepts": [concept("Root")]}, payload])
    root = run(provider.search("root")).nodes[0]
    with pytest.raises(KnowledgeProviderError):
        run(provider.expand(root.id))
    assert set(provider._nodes) == {root.id}
    assert provider._edges == {}


@pytest.mark.parametrize("failure,status,match", [
    ("timeout", 504, "timed out"),
    ("connection", 503, "server is unavailable"),
    ("model", 503, "model 'test-model' is unavailable"),
    ("http", 502, "HTTP 500"),
    ("malformed", 502, "invalid structured response"),
    ("invalid_json", 502, "invalid structured response"),
])
def test_failures_are_clear_and_do_not_fallback(failure, status, match):
    def handler(request):
        if failure == "timeout":
            raise httpx.ReadTimeout("slow", request=request)
        if failure == "connection":
            raise httpx.ConnectError("offline", request=request)
        if failure == "model":
            return httpx.Response(404, json={"error": "model not found"})
        if failure == "http":
            return httpx.Response(500)
        if failure == "invalid_json":
            return httpx.Response(200, text="not json")
        return httpx.Response(200, json={"message": {"role": "assistant", "content": "{}"}, "done": True})

    provider = OllamaKnowledgeProvider("http://ollama.test", "test-model", transport=httpx.MockTransport(handler))
    with pytest.raises(KnowledgeProviderError, match=match) as captured:
        run(provider.search("root"))
    assert captured.value.status_code == status
    assert provider._nodes == {}


def test_api_provider_override_returns_generated_results_and_error_details():
    provider = mock_provider([{"concepts": [concept("Root")]}, {"concepts": [concept("Agent")], "relationships": [relationship("Root", "Missing")]}])
    app.dependency_overrides[get_provider] = lambda: provider
    try:
        with TestClient(app) as client:
            search = client.get("/api/knowledge/search", params={"q": "root"})
            assert search.status_code == 200
            node_id = search.json()["nodes"][0]["id"]
            failure = client.get(f"/api/knowledge/expand/{node_id}")
            assert failure.status_code == 502
            assert "unknown endpoint" in failure.json()["detail"]
    finally:
        app.dependency_overrides.clear()


def test_configuration_selects_static_or_ollama_without_fallback(monkeypatch):
    monkeypatch.delenv("CORTEXLIGHT_KNOWLEDGE_PROVIDER", raising=False)
    assert isinstance(create_provider(), StaticKnowledgeProvider)
    monkeypatch.setenv("CORTEXLIGHT_KNOWLEDGE_PROVIDER", "ollama")
    monkeypatch.setenv("OLLAMA_MODEL", "test-model")
    monkeypatch.setenv("OLLAMA_BASE_URL", "http://example.test")
    monkeypatch.setenv("OLLAMA_TIMEOUT_SECONDS", "42")
    provider = create_provider()
    assert isinstance(provider, OllamaKnowledgeProvider)
    assert (provider.model, provider.base_url, provider.timeout_seconds) == ("test-model", "http://example.test", 42)
    monkeypatch.setenv("OLLAMA_MODEL", "")
    with pytest.raises(ValueError, match="OLLAMA_MODEL"):
        create_provider()
    monkeypatch.setenv("CORTEXLIGHT_KNOWLEDGE_PROVIDER", "typo")
    with pytest.raises(ValueError, match="Unknown knowledge provider"):
        create_provider()


def test_generation_options_are_only_sent_when_configured():
    requests = []
    default = mock_provider([{"concepts": []}], requests)
    run(default.search("a"))
    assert "options" not in requests[0]
    configured = mock_provider([{"concepts": []}], requests, temperature=0.25, seed=17)
    run(configured.search("a"))
    assert requests[1]["options"] == {"temperature": 0.25, "seed": 17}
    seeded = mock_provider([{"concepts": []}], requests, seed=0)
    run(seeded.search("a"))
    assert requests[2]["options"] == {"seed": 0}


def test_environment_configures_logging_and_generation(monkeypatch):
    monkeypatch.setenv("CORTEXLIGHT_KNOWLEDGE_PROVIDER", "ollama")
    monkeypatch.setenv("OLLAMA_MODEL", "test-model")
    for name in ("CORTEXLIGHT_LOG_RAW_LLM", "OLLAMA_TEMPERATURE", "OLLAMA_SEED"):
        monkeypatch.delenv(name, raising=False)
    default = create_provider()
    assert default.log_raw_llm is False
    assert default.options == {}
    monkeypatch.setenv("CORTEXLIGHT_LOG_RAW_LLM", "TrUe")
    monkeypatch.setenv("OLLAMA_TEMPERATURE", "0.25")
    monkeypatch.setenv("OLLAMA_SEED", "17")
    configured = create_provider()
    assert configured.log_raw_llm is True
    assert configured.options == {"temperature": 0.25, "seed": 17}
    monkeypatch.setenv("CORTEXLIGHT_LOG_RAW_LLM", "invalid")
    with pytest.raises(ValueError, match="CORTEXLIGHT_LOG_RAW_LLM"):
        create_provider()
    monkeypatch.setenv("CORTEXLIGHT_LOG_RAW_LLM", "false")
    monkeypatch.setenv("OLLAMA_TEMPERATURE", "nan")
    with pytest.raises(ValueError, match="OLLAMA_TEMPERATURE"):
        create_provider()
    monkeypatch.setenv("OLLAMA_TEMPERATURE", "0.2")
    monkeypatch.setenv("OLLAMA_SEED", "not-an-integer")
    with pytest.raises(ValueError):
        create_provider()


@pytest.mark.parametrize("enabled", [False, True])
def test_raw_logging_is_opt_in_and_metrics_are_logged(caplog, enabled):
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    raw_content = json.dumps({"concepts": [concept("Private model result")]})
    def handler(request):
        return httpx.Response(200, json={"message": {"role": "assistant", "content": raw_content},
                                         "done": True, "prompt_eval_count": 23, "eval_count": 7})
    provider = OllamaKnowledgeProvider("http://ollama.test", "test-model", transport=httpx.MockTransport(handler), log_raw_llm=enabled)
    run(provider.search("private search query"))
    output = caplog.text
    assert "operation=search" in output and "model=test-model" in output and "duration_seconds=" in output
    assert '"prompt_eval_count": 23' in output and '"eval_count": 7' in output
    if enabled:
        assert "system_prompt=" in output and "user_prompt=" in output and "private search query" in output
        assert "Ollama raw response" in output and "Private model result" in output
    else:
        assert "private search query" not in output and "Private model result" not in output
        assert "system_prompt=" not in output and "Ollama raw response" not in output


def test_validation_logs_are_structured_without_raw_inputs_by_default(caplog):
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    provider = mock_provider([{"concepts": [{"label": "sensitive result"}]}])
    with pytest.raises(KnowledgeProviderError):
        run(provider.search("sensitive query"))
    record = next(record for record in caplog.records if "validation failed" in record.message)
    details = json.loads(record.message.split("errors=", 1)[1])
    assert details[0]["loc"] == ["concepts", 0, "description"]
    assert details[0]["type"] == "missing"
    assert "input" not in details[0]
    assert "sensitive query" not in caplog.text and "sensitive result" not in caplog.text


def test_expand_operation_and_semantic_failures_are_logged(caplog):
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    provider = mock_provider([{"concepts": [concept("Root")]},
                              {"concepts": [concept("Agent")], "relationships": [relationship("Root", "Missing")]}])
    root = run(provider.search("root")).nodes[0]
    with pytest.raises(KnowledgeProviderError):
        run(provider.expand(root.id))
    assert "Ollama inference operation=expand model=test-model" in caplog.text
    record = next(record for record in caplog.records if "semantic_validation" in record.message)
    assert json.loads(record.message.split("errors=", 1)[1])[0]["type"] == "semantic_validation"


def test_raw_invalid_response_is_logged_before_validation(caplog):
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    def handler(request):
        return httpx.Response(200, text='{"message": "invalid raw response"}')
    provider = OllamaKnowledgeProvider("http://ollama.test", "test-model", transport=httpx.MockTransport(handler), log_raw_llm=True)
    with pytest.raises(KnowledgeProviderError):
        run(provider.search("query"))
    messages = [record.message for record in caplog.records]
    raw_index = next(i for i, message in enumerate(messages) if "invalid raw response" in message)
    validation_index = next(i for i, message in enumerate(messages) if "validation failed" in message)
    assert raw_index < validation_index


def test_requested_concept_registration_after_alternatives_then_expansion_preserves_identity_and_prompts():
    from providers.ollama_provider import EXPAND_PROMPT, SEARCH_PROMPT, normalized, identifier

    requests = []
    provider = mock_provider([
        {"concepts": [concept("Alternative candidate")]},
        {"concepts": [concept("Related")], "relationships": [relationship("Requested concept", "Related")]},
        {"concepts": [concept("REQUESTED CONCEPT", "Later generated description")]},
    ], requests)
    candidates = run(provider.search("Requested concept"))
    assert all(node.label != "Requested concept" for node in candidates.nodes)
    requested = run(provider.resolve(" Requested concept "))
    assert requested.id == identifier("concept", normalized("Requested concept"))
    assert requested.label == "Requested concept"
    assert requested.description == ""
    assert provider._edges == {}
    assert len(requests) == 1  # Registration does not trigger inference or relationship expansion.
    assert run(provider.resolve("REQUESTED   CONCEPT")) == requested
    expanded = run(provider.expand(requested.id))
    assert expanded.nodes[0] == requested
    assert expanded.edges[0].sourceId == requested.id
    assert run(provider.search("Requested concept")).nodes == [requested]
    assert requests[0]["messages"][1]["content"] == SEARCH_PROMPT + json.dumps("Requested concept")
    assert requests[1]["messages"][1]["content"] == EXPAND_PROMPT + json.dumps({
        "label": requested.label, "description": ""
    })
    requested.label = "Mutated caller copy"
    assert run(provider.resolve("Requested concept")).label == "Requested concept"


def test_resolve_reuses_generated_description_and_rejects_blank_without_inference():
    requests = []
    provider = mock_provider([{"concepts": [concept("Machine Learning", "Original description")]}], requests)
    existing = run(provider.search("learning")).nodes[0]
    assert run(provider.resolve(" MACHINE   LEARNING ")) == existing
    for query in ("", " \t\n "):
        with pytest.raises(KnowledgeProviderError) as error:
            run(provider.resolve(query))
        assert error.value.status_code == 422
    assert len(requests) == 1


def test_api_resolves_requested_label_then_expands_registered_ollama_node():
    provider = mock_provider([
        {"concepts": [concept("Alternative")]},
        {"concepts": [concept("Related")], "relationships": [relationship("Requested", "Related")]},
    ])
    app.dependency_overrides[get_provider] = lambda: provider
    try:
        with TestClient(app) as client:
            assert client.get("/api/knowledge/search", params={"q": "Requested"}).json()["nodes"][0]["label"] == "Alternative"
            response = client.post("/api/knowledge/resolve", json={"query": "Requested"})
            assert response.status_code == 200
            node = response.json()
            assert node["description"] == ""
            result = client.get(f"/api/knowledge/expand/{node['id']}")
            assert result.status_code == 200
            assert result.json()["nodes"][0] == node
            assert result.json()["edges"][0]["sourceId"] == node["id"]
    finally:
        app.dependency_overrides.clear()
