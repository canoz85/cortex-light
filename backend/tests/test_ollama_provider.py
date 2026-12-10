import asyncio
import hashlib
import json
import logging

import httpx
import pytest
from fastapi.testclient import TestClient

from main import app, create_provider, get_provider
from providers.base import KnowledgeProviderError
from providers.ollama_provider import (EXPAND_PROMPT, EXPAND_PROMPT_V1, EXPAND_PROMPT_V2,
                                       SEARCH_PROMPT, SYSTEM_PROMPT, ExpansionResponse,
                                       OllamaKnowledgeProvider, SearchResponse, get_expand_prompt)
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


@pytest.mark.parametrize("version", ["v1", "v2"])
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
def test_invalid_expansion_rejected_atomically(payload, version):
    provider = mock_provider([{"concepts": [concept("Root")]}, payload], expand_prompt_version=version)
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


def test_versioned_templates_preserve_exact_text_and_legacy_import():
    assert EXPAND_PROMPT == EXPAND_PROMPT_V1
    assert hashlib.sha256(EXPAND_PROMPT_V1.encode("utf-8")).hexdigest() == (
        "7e505e2094374daf431da9889a02307b79d3fe38aae07cab155065ab08982c14"
    )
    assert hashlib.sha256(EXPAND_PROMPT_V2.encode("utf-8")).hexdigest() == (
        "50755e3b4e36cee1d129bcbeb2056a1dd7740ac6d7d007985c731a7d1adc6241"
    )
    assert hashlib.sha256(SYSTEM_PROMPT.encode("utf-8")).hexdigest() == (
        "8f339edcef9e6fcfcdc96fd5286330ea09954448baf3568ff488bd6d1d251942"
    )
    assert hashlib.sha256(SEARCH_PROMPT.encode("utf-8")).hexdigest() == (
        "b230e4173712145cc8af658fb13a5740556ca2ba46865e615e608c5e68387131"
    )
    assert get_expand_prompt("v1") == EXPAND_PROMPT_V1
    assert get_expand_prompt("v2") == EXPAND_PROMPT_V2
    default = mock_provider([])
    assert default.expand_prompt_version == "v1" and default.expand_prompt == EXPAND_PROMPT_V1


@pytest.mark.parametrize("direction", ["incoming", "outgoing", "both", "none"])
def test_prompt_selection_changes_only_expansion_template_and_allows_either_direction(direction):
    requests_by_version, fragments = [], []
    for version in ("v1", "v2"):
        requests = []
        edges = []
        if direction in ("outgoing", "both"):
            edges.append(relationship("Root", "Related", "uses"))
        if direction in ("incoming", "both"):
            edges.append(relationship("Related", "Root", "supports"))
        provider = mock_provider([
            {"concepts": [concept("Root")]},
            {"concepts": [concept("Related")], "relationships": edges},
        ], requests, expand_prompt_version=version, temperature=0.2, seed=42)
        anchor = run(provider.search("Root")).nodes[0]
        fragments.append(run(provider.expand(anchor.id)))
        assert requests[1]["messages"] == [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": get_expand_prompt(version) + json.dumps({
                "label": "Root", "description": "A description",
            })},
        ]
        assert requests[0]["format"] == SearchResponse.model_json_schema()
        assert requests[1]["format"] == ExpansionResponse.model_json_schema()
        assert requests[1]["options"] == {"temperature": 0.2, "seed": 42}
        requests_by_version.append(requests)
    # The same generated output keeps its identities regardless of template version.
    assert fragments[0] == fragments[1]
    assert len(fragments[0].edges) == {"incoming": 1, "outgoing": 1, "both": 2, "none": 0}[direction]
    assert requests_by_version[0][0] == requests_by_version[1][0]
    for request in (requests_by_version[0][1], requests_by_version[1][1]):
        request.pop("messages")
    assert requests_by_version[0][1] == requests_by_version[1][1]


@pytest.mark.parametrize("version", ["", "V1", " v2", "v2 ", "v3", "yes", None])
def test_invalid_prompt_versions_are_rejected_before_inference(version):
    with pytest.raises(ValueError, match="CORTEXLIGHT_EXPAND_PROMPT_VERSION"):
        get_expand_prompt(version)
    with pytest.raises(ValueError, match="CORTEXLIGHT_EXPAND_PROMPT_VERSION"):
        mock_provider([], expand_prompt_version=version)


@pytest.mark.parametrize("version", [None, "v1", "v2"])
def test_backend_environment_selects_expansion_template(monkeypatch, version):
    monkeypatch.setenv("CORTEXLIGHT_KNOWLEDGE_PROVIDER", "ollama")
    monkeypatch.setenv("OLLAMA_MODEL", "test-model")
    if version is None:
        monkeypatch.delenv("CORTEXLIGHT_EXPAND_PROMPT_VERSION", raising=False)
    else:
        monkeypatch.setenv("CORTEXLIGHT_EXPAND_PROMPT_VERSION", version)
    provider = create_provider()
    assert provider.expand_prompt_version == (version or "v1")
    assert provider.expand_prompt == get_expand_prompt(version or "v1")


@pytest.mark.parametrize("mode", ["static", "ollama"])
@pytest.mark.parametrize("version", ["", "V2", "v3"])
def test_backend_rejects_invalid_prompt_environment(monkeypatch, mode, version):
    monkeypatch.setenv("CORTEXLIGHT_KNOWLEDGE_PROVIDER", mode)
    monkeypatch.setenv("OLLAMA_MODEL", "test-model")
    monkeypatch.setenv("CORTEXLIGHT_EXPAND_PROMPT_VERSION", version)
    with pytest.raises(ValueError, match="CORTEXLIGHT_EXPAND_PROMPT_VERSION"):
        create_provider()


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


def test_strict_mode_preserves_rejection_of_repeated_anchor(cat_expansion):
    provider = mock_provider([cat_expansion])
    assert provider.concept_normalization == "strict"
    anchor = run(provider.resolve("Cat"))
    with pytest.raises(KnowledgeProviderError, match="self-referencing concept"):
        run(provider.expand(anchor.id))
    assert provider._nodes == {anchor.id: anchor} and provider._edges == {}


@pytest.mark.parametrize("version", ["v1", "v2"])
@pytest.mark.parametrize("label", ["Cat", "cAt", " ＣＡＴ ", "cat\t"])
def test_enriched_mode_normalizes_anchor_identity_and_enriches_only_once(cat_expansion, caplog, version, label):
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    cat_expansion["concepts"][0]["label"] = label
    provider = mock_provider([cat_expansion, cat_expansion], concept_normalization="enriched", expand_prompt_version=version)
    anchor = run(provider.resolve("Cat"))
    first = run(provider.expand(anchor.id))
    assert first.nodes[0].id == anchor.id and first.nodes[0].label == "Cat"
    assert first.nodes[0].description == "A small domesticated carnivorous mammal."
    assert anchor.description == ""  # Caller copies are not changed by registry enrichment.
    assert [node.label for node in first.nodes] == ["Cat", "Animal", "Pet", "Feline", "Whiskers"]
    assert len({node.id for node in first.nodes}) == 5
    assert len(first.edges) == 4 and all(edge.sourceId == anchor.id for edge in first.edges)
    assert run(provider.resolve("ＣＡＴ")) == first.nodes[0]
    assert run(provider.expand(anchor.id)) == first
    events = [record.normalization for record in caplog.records if hasattr(record, "normalization")]
    assert events == [{"normalized_concepts": 1, "enriched_descriptions": 1},
                      {"normalized_concepts": 1, "enriched_descriptions": 0}]
    assert sum("Ollama anchor enriched" in record.message for record in caplog.records) == 1
    first.nodes[0].description = "Caller mutation"
    assert run(provider.resolve("Cat")).description == "A small domesticated carnivorous mammal."


def test_enriched_mode_preserves_existing_description_and_canonical_label(cat_expansion, caplog):
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    provider = mock_provider([{"concepts": [concept("CAT", "Existing description")]}, cat_expansion],
                             concept_normalization="enriched")
    anchor = run(provider.search("cat")).nodes[0]
    fragment = run(provider.expand(anchor.id))
    assert fragment.nodes[0] == anchor
    event = next(record.normalization for record in caplog.records if hasattr(record, "normalization"))
    assert event == {"normalized_concepts": 1, "enriched_descriptions": 0}
    assert "Ollama anchor enriched" not in caplog.text


def test_enrichment_alone_is_valid_without_relationships_or_discoveries(cat_expansion):
    provider = mock_provider([{"concepts": cat_expansion["concepts"][:1], "relationships": []}],
                             concept_normalization="enriched")
    anchor = run(provider.resolve("Cat"))
    fragment = run(provider.expand(anchor.id))
    assert len(fragment.nodes) == 1 and fragment.edges == []
    assert fragment.nodes[0].id == anchor.id and fragment.nodes[0].description


def test_enriched_mode_does_not_require_an_anchor_definition(cat_expansion, caplog):
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    cat_expansion["concepts"] = cat_expansion["concepts"][1:]
    provider = mock_provider([cat_expansion], concept_normalization="enriched")
    anchor = run(provider.resolve("Cat"))
    fragment = run(provider.expand(anchor.id))
    assert fragment.nodes[0] == anchor and len(fragment.nodes) == 5 and len(fragment.edges) == 4
    assert not any(hasattr(record, "normalization") for record in caplog.records)


def test_enriched_anchor_is_returned_through_unchanged_api_fragment_contract(cat_expansion):
    provider = mock_provider([cat_expansion], concept_normalization="enriched")
    app.dependency_overrides[get_provider] = lambda: provider
    try:
        with TestClient(app) as client:
            anchor = client.post("/api/knowledge/resolve", json={"query": "Cat"}).json()
            assert anchor["description"] == ""
            response = client.get(f"/api/knowledge/expand/{anchor['id']}")
            assert response.status_code == 200
            fragment = response.json()
            assert set(fragment) == {"nodes", "edges"}
            enriched = fragment["nodes"][0]
            assert set(enriched) == {"id", "label", "description"}
            assert enriched["id"] == anchor["id"] and enriched["label"] == anchor["label"]
            assert enriched["description"] == cat_expansion["concepts"][0]["description"]
            assert client.post("/api/knowledge/resolve", json={"query": "cat"}).json() == enriched
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize("failure", ["self_loop", "unknown", "off_anchor", "duplicate_edge",
                                     "duplicate_concept", "duplicate_anchor", "schema", "empty_description"])
def test_enrichment_rolls_back_on_any_invalid_part_of_response(cat_expansion, caplog, failure):
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    if failure == "self_loop":
        cat_expansion["relationships"].append(relationship("cat", "ＣＡＴ", "is"))
    elif failure == "unknown":
        cat_expansion["relationships"].append(relationship("Cat", "Missing"))
    elif failure == "off_anchor":
        cat_expansion["relationships"].append(relationship("Animal", "Pet"))
    elif failure == "duplicate_edge":
        cat_expansion["relationships"].append(relationship("cat", "ANIMAL", "IS AN"))
    elif failure == "duplicate_concept":
        cat_expansion["concepts"][-1] = concept("animal", "Conflicting duplicate")
    elif failure == "duplicate_anchor":
        cat_expansion["concepts"][-1] = concept("cat", "Conflicting anchor duplicate")
    elif failure == "schema":
        del cat_expansion["concepts"][-1]["description"]
    else:
        cat_expansion["concepts"][0]["description"] = " \t "
    provider = mock_provider([cat_expansion], concept_normalization="enriched")
    anchor = run(provider.resolve("Cat"))
    before_nodes, before_edges = provider._nodes.copy(), provider._edges.copy()
    with pytest.raises(KnowledgeProviderError):
        run(provider.expand(anchor.id))
    assert provider._nodes == before_nodes and provider._edges == before_edges
    assert run(provider.resolve("Cat")).description == ""
    assert not any(hasattr(record, "normalization") for record in caplog.records)
    assert "Ollama anchor enriched" not in caplog.text


@pytest.mark.parametrize("mode", [None, "strict", "enriched"])
def test_backend_selects_concept_normalization(monkeypatch, mode):
    monkeypatch.setenv("CORTEXLIGHT_KNOWLEDGE_PROVIDER", "ollama")
    monkeypatch.setenv("OLLAMA_MODEL", "test-model")
    if mode is None:
        monkeypatch.delenv("CORTEXLIGHT_CONCEPT_NORMALIZATION", raising=False)
    else:
        monkeypatch.setenv("CORTEXLIGHT_CONCEPT_NORMALIZATION", mode)
    assert create_provider().concept_normalization == (mode or "strict")


@pytest.mark.parametrize("mode", ["", "Enriched", " enriched ", "invalid"])
@pytest.mark.parametrize("provider_mode", ["static", "ollama"])
def test_invalid_normalization_is_rejected_in_configuration_and_provider(monkeypatch, mode, provider_mode):
    monkeypatch.setenv("CORTEXLIGHT_KNOWLEDGE_PROVIDER", provider_mode)
    monkeypatch.setenv("OLLAMA_MODEL", "test-model")
    monkeypatch.setenv("CORTEXLIGHT_CONCEPT_NORMALIZATION", mode)
    with pytest.raises(ValueError, match="CORTEXLIGHT_CONCEPT_NORMALIZATION"):
        create_provider()
    with pytest.raises(ValueError, match="CORTEXLIGHT_CONCEPT_NORMALIZATION"):
        mock_provider([], concept_normalization=mode)
