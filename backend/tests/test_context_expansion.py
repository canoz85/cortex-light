import asyncio
import json
import logging

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from knowledge.models import GraphContext
from main import app, create_provider, get_provider
from providers.base import KnowledgeProviderError
from providers.ollama_provider import (CONTEXT_EXPAND_PROMPT_V1, EXPAND_PROMPT_V1,
                                       ExpansionResponse, OllamaKnowledgeProvider)


def setup_provider(mode="context-aware"):
    requests = []
    outputs = iter([
        {"concepts": [{"label": "Neighbor", "description": "Existing description"}],
         "relationships": [{"source": "Neighbor", "target": "Anchor", "label": "supports"}]},
        {"concepts": [{"label": "Neighbor", "description": "New proposal"}],
         "relationships": [{"source": "Anchor", "target": "Neighbor", "label": "uses"}]},
    ])

    def handler(request):
        requests.append(json.loads(request.content))
        return httpx.Response(200, json={"message": {"role": "assistant", "content": json.dumps(next(outputs))}, "done": True})

    provider = OllamaKnowledgeProvider("http://ollama.test", "model", expansion_mode=mode,
                                       transport=httpx.MockTransport(handler))
    return provider, requests


def run(coro):
    return asyncio.run(coro)


def context_for(anchor, fragment):
    return GraphContext.model_validate({"anchor": anchor.model_dump(),
        "relatedConcepts": [node.model_dump() for node in fragment.nodes if node.id != anchor.id],
        "relationships": [edge.model_dump() for edge in fragment.edges]})


def test_context_aware_reuses_existing_identity_and_assembles_structured_prompt(caplog):
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    provider, requests = setup_provider()
    anchor = run(provider.resolve("Anchor"))
    first = run(provider.expand(anchor.id))
    empty_data = json.loads(requests[0]["messages"][1]["content"][len(CONTEXT_EXPAND_PROMPT_V1):])
    assert empty_data == {"anchor": anchor.model_dump(), "relatedConcepts": [], "relationships": []}
    context = context_for(anchor, first)
    before_nodes, before_edges = provider._nodes.copy(), provider._edges.copy()
    result = run(provider.expand(anchor.id, context))
    assert requests[1]["messages"][1]["content"] == CONTEXT_EXPAND_PROMPT_V1 + json.dumps(context.model_dump(), ensure_ascii=False)
    assert requests[1]["format"] == ExpansionResponse.model_json_schema()
    assert len(requests) == 2
    assert result.nodes[1] == first.nodes[1]
    assert result.nodes[1].description == "Existing description"
    assert result.edges[0].sourceId == anchor.id and result.edges[0].targetId == first.nodes[1].id
    assert before_nodes == provider._nodes and all(provider._edges[key] == value for key, value in before_edges.items())
    assert "mode=context-aware context_concepts=1 context_relationships=1" in caplog.text


def test_context_free_prompt_is_unchanged_even_if_valid_context_is_supplied():
    provider, requests = setup_provider("context-free")
    anchor = run(provider.resolve("Anchor"))
    first = run(provider.expand(anchor.id))
    run(provider.expand(anchor.id, context_for(anchor, first)))
    expected = EXPAND_PROMPT_V1 + json.dumps({"label": "Anchor", "description": ""})
    assert all(request["messages"][1]["content"] == expected for request in requests)


@pytest.mark.parametrize("invalid", ["anchor", "concept", "description", "edge", "endpoint", "duplicate"])
def test_invalid_context_rejected_before_inference_without_registry_mutation(invalid):
    provider, requests = setup_provider()
    anchor = run(provider.resolve("Anchor"))
    first = run(provider.expand(anchor.id))
    data = context_for(anchor, first).model_dump()
    if invalid == "anchor":
        data["anchor"]["id"] = "wrong"
    elif invalid == "concept":
        data["relatedConcepts"][0]["label"] = "Wrong"
    elif invalid == "description":
        data["relatedConcepts"][0]["description"] = "Invented"
    elif invalid == "edge":
        data["relationships"][0]["label"] = "invented"
    elif invalid == "endpoint":
        data["relationships"][0]["targetId"] = "missing"
    else:
        data["relatedConcepts"].append(data["relatedConcepts"][0])
    nodes, edges = provider._nodes.copy(), provider._edges.copy()
    with pytest.raises((KnowledgeProviderError, ValidationError)):
        run(provider.expand(anchor.id, GraphContext.model_validate(data)))
    assert len(requests) == 1 and provider._nodes == nodes and provider._edges == edges


def test_context_post_and_legacy_get_through_api():
    provider, requests = setup_provider()
    app.dependency_overrides[get_provider] = lambda: provider
    try:
        with TestClient(app) as client:
            anchor = client.post('/api/knowledge/resolve', json={"query": "Anchor"}).json()
            first = client.get(f"/api/knowledge/expand/{anchor['id']}").json()
            context = {"anchor": anchor, "relatedConcepts": first["nodes"][1:], "relationships": first["edges"]}
            assert client.post(f"/api/knowledge/expand/{anchor['id']}", json=context).status_code == 200
            context["anchor"]["id"] = "other"
            assert client.post(f"/api/knowledge/expand/{anchor['id']}", json=context).status_code == 422
            assert len(requests) == 2
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize("mode", ["context-free", "context-aware"])
def test_environment_selects_mode(monkeypatch, mode):
    monkeypatch.setenv("CORTEXLIGHT_KNOWLEDGE_PROVIDER", "ollama")
    monkeypatch.setenv("OLLAMA_MODEL", "model")
    monkeypatch.setenv("CORTEXLIGHT_EXPANSION_MODE", mode)
    assert create_provider().expansion_mode == mode


def test_invalid_environment_mode_rejected(monkeypatch):
    monkeypatch.setenv("CORTEXLIGHT_EXPANSION_MODE", "bad")
    with pytest.raises(ValueError, match="CORTEXLIGHT_EXPANSION_MODE"):
        create_provider()


def provider_with_expansion(output, mode="context-aware"):
    outputs = iter([
        {"concepts": [{"label": "Neighbor", "description": "Existing description"}],
         "relationships": [{"source": "Anchor", "target": "Neighbor", "label": "knows"}]}, output,
    ])

    def handler(request):
        return httpx.Response(200, json={"message": {"role": "assistant", "content": json.dumps(next(outputs))}, "done": True})

    return OllamaKnowledgeProvider("http://ollama.test", "model", expansion_mode=mode,
                                   transport=httpx.MockTransport(handler))


def test_context_endpoints_and_non_anchor_chain_resolve_without_redefinition():
    provider = provider_with_expansion({
        "concepts": [{"label": "New", "description": "New concept"},
                     {"label": "Other", "description": "Another concept"}],
        "relationships": [{"source": "Other", "target": "New", "label": "relates to"},
                          {"source": "Neighbor", "target": "New", "label": "uses"}],
    })
    anchor = run(provider.resolve("Anchor"))
    first = run(provider.expand(anchor.id))
    neighbor = first.nodes[1]
    result = run(provider.expand(anchor.id, context_for(anchor, first)))
    nodes = {node.label: node for node in result.nodes}
    assert nodes["Neighbor"] == neighbor
    assert {(edge.sourceId, edge.targetId) for edge in result.edges} == {
        (nodes["Other"].id, nodes["New"].id), (neighbor.id, nodes["New"].id)}


@pytest.mark.parametrize("relationships, error", [
    ([{"source": "New", "target": "Other", "label": "uses"}], "disconnected"),
    ([{"source": "Neighbor", "target": "Missing", "label": "uses"}], "unknown endpoint"),
    ([{"source": "Neighbor", "target": "Neighbor", "label": "uses"}], "self-referencing"),
])
def test_invalid_context_aware_fragments_do_not_mutate_registry(relationships, error):
    provider = provider_with_expansion({
        "concepts": [{"label": "New", "description": "New concept"},
                     {"label": "Other", "description": "Another concept"}],
        "relationships": relationships,
    })
    anchor = run(provider.resolve("Anchor"))
    first = run(provider.expand(anchor.id))
    before_nodes, before_edges = provider._nodes.copy(), provider._edges.copy()
    with pytest.raises(KnowledgeProviderError, match=error):
        run(provider.expand(anchor.id, context_for(anchor, first)))
    assert provider._nodes == before_nodes and provider._edges == before_edges


def test_context_free_still_rejects_non_anchor_relationship():
    provider = provider_with_expansion({
        "concepts": [{"label": "Neighbor", "description": "New description"},
                     {"label": "New", "description": "New concept"}],
        "relationships": [{"source": "Neighbor", "target": "New", "label": "uses"}],
    }, mode="context-free")
    anchor = run(provider.resolve("Anchor"))
    first = run(provider.expand(anchor.id))
    before_nodes, before_edges = provider._nodes.copy(), provider._edges.copy()
    with pytest.raises(KnowledgeProviderError, match="self-referencing"):
        run(provider.expand(anchor.id, context_for(anchor, first)))
    assert provider._nodes == before_nodes and provider._edges == before_edges
