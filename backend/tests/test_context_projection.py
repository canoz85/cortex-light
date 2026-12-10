import asyncio
import json

import httpx
import pytest

from evaluation.models import RunConfiguration
from evaluation.paired import ContextDataset, PairedRun, evaluate_paired, make_context
from knowledge.context_projection import project_semantic_context
from knowledge.models import ContextEdge, ContextNode, GraphContext
from main import create_provider
from providers.ollama_provider import CONTEXT_EXPAND_PROMPT_V1, EXPAND_PROMPT_V1, OllamaKnowledgeProvider
from test_paired_evaluation import load_data


def test_projection_preserves_order_direction_content_and_does_not_mutate():
    context = make_context(load_data().concepts[0])
    before = context.model_dump()
    projected = project_semantic_context(context)
    labels = {node.id: node.label for node in [context.anchor, *context.relatedConcepts]}
    assert projected == {
        "anchor": {"label": context.anchor.label, "description": context.anchor.description},
        "relatedConcepts": [{"label": n.label, "description": n.description} for n in context.relatedConcepts],
        "relationships": [{"source": labels[e.sourceId], "label": e.label, "target": labels[e.targetId]} for e in context.relationships],
    }
    assert any(edge["source"] == context.anchor.label for edge in projected["relationships"])
    assert any(edge["target"] == context.anchor.label for edge in projected["relationships"])
    assert not any(key in json.dumps(projected) for key in ('"id"', '"sourceId"', '"targetId"'))
    assert project_semantic_context(context) == projected
    projected["anchor"]["label"] = "Changed"
    assert context.model_dump() == before


def test_projection_preserves_multiple_relationships_and_isolated_anchor():
    anchor = ContextNode(id="a", label="Anchor", description="")
    other = ContextNode(id="b", label="Neighbor", description="Other")
    context = GraphContext(anchor=anchor, relatedConcepts=[other], relationships=[
        ContextEdge(id="x", sourceId="a", targetId="b", label="uses"),
        ContextEdge(id="y", sourceId="b", targetId="a", label="supports"),
        ContextEdge(id="z", sourceId="a", targetId="b", label="contains"),
    ])
    assert project_semantic_context(context)["relationships"] == [
        {"source": "Anchor", "label": "uses", "target": "Neighbor"},
        {"source": "Neighbor", "label": "supports", "target": "Anchor"},
        {"source": "Anchor", "label": "contains", "target": "Neighbor"},
    ]
    assert project_semantic_context(GraphContext(anchor=anchor, relatedConcepts=[], relationships=[])) == {
        "anchor": {"label": "Anchor", "description": ""}, "relatedConcepts": [], "relationships": []}


def test_projection_explicitly_rejects_unresolved_endpoints():
    anchor = ContextNode(id="a", label="Anchor", description="")
    edge = ContextEdge(id="x", sourceId="missing", targetId="a", label="uses")
    invalid = GraphContext.model_construct(anchor=anchor, relatedConcepts=[], relationships=[edge])
    with pytest.raises(ValueError, match="unresolved endpoint"):
        project_semantic_context(invalid)


@pytest.mark.parametrize("representation", ["original", "semantic"])
def test_paired_artifact_records_exact_model_context_and_unchanged_free_prompt(representation):
    data = load_data()
    requests = []

    def handler(request):
        requests.append(json.loads(request.content))
        return httpx.Response(200, json={"message": {"role": "assistant", "content": json.dumps({
            "concepts": [], "relationships": []})}, "done": True})

    config = RunConfiguration(provider="ollama", model="model", base_url="http://test", timeout_seconds=120)
    run = asyncio.run(evaluate_paired(data, data.concepts[:1], config, lambda mode: OllamaKnowledgeProvider(
        "http://test", "model", expansion_mode=mode, context_representation=representation,
        transport=httpx.MockTransport(handler)), context_representation=representation))
    free, aware = run.results[0].conditions
    assert run.context_representation == representation
    assert free.model_context is None and free.supplied_context is None
    assert requests[0]["messages"][1]["content"] == EXPAND_PROMPT_V1 + json.dumps({
        "label": "Cat", "description": data.concepts[0].description})
    assert aware.supplied_context == run.results[0].seed_context
    actual = json.loads(requests[1]["messages"][1]["content"][len(CONTEXT_EXPAND_PROMPT_V1):])
    assert aware.model_context == actual
    assert actual == (project_semantic_context(aware.supplied_context) if representation == "semantic" else aware.supplied_context.model_dump())
    assert PairedRun.model_validate_json(run.model_dump_json()) == run


def test_empty_context_is_projected_in_production_without_ids():
    requests = []
    def handler(request):
        requests.append(json.loads(request.content))
        return httpx.Response(200, json={"message": {"role": "assistant", "content": '{"concepts":[],"relationships":[]}'}, "done": True})
    provider = OllamaKnowledgeProvider("http://test", "model", expansion_mode="context-aware",
        context_representation="semantic", transport=httpx.MockTransport(handler))
    anchor = asyncio.run(provider.resolve("Cat"))
    asyncio.run(provider.expand(anchor.id))
    prompt = requests[0]["messages"][1]["content"]
    assert json.loads(prompt[len(CONTEXT_EXPAND_PROMPT_V1):]) == {
        "anchor": {"label": "Cat", "description": ""}, "relatedConcepts": [], "relationships": []}


@pytest.mark.parametrize("value", ["original", "semantic"])
def test_representation_environment_configuration(monkeypatch, value):
    monkeypatch.setenv("CORTEXLIGHT_KNOWLEDGE_PROVIDER", "ollama")
    monkeypatch.setenv("OLLAMA_MODEL", "model")
    monkeypatch.setenv("CORTEXLIGHT_CONTEXT_REPRESENTATION", value)
    assert create_provider().context_representation == value


def test_invalid_representation_rejected(monkeypatch):
    monkeypatch.setenv("CORTEXLIGHT_CONTEXT_REPRESENTATION", "Semantic")
    with pytest.raises(ValueError, match="CORTEXLIGHT_CONTEXT_REPRESENTATION"):
        create_provider()
    with pytest.raises(ValueError, match="CORTEXLIGHT_CONTEXT_REPRESENTATION"):
        OllamaKnowledgeProvider("http://test", "model", context_representation="bad")


def test_legacy_paired_artifact_loads_without_representation_fields():
    data = load_data()
    config = RunConfiguration(provider="ollama", model="model", base_url="http://test", timeout_seconds=120)
    def factory(mode):
        raise ValueError("Offline")
    run = asyncio.run(evaluate_paired(data, data.concepts[:1], config, factory))
    payload = run.model_dump()
    del payload["context_representation"]
    for condition in payload["results"][0]["conditions"]:
        del condition["model_context"]
    restored = PairedRun.model_validate(payload)
    assert restored.context_representation == "original"
    assert all(condition.model_context is None for condition in restored.results[0].conditions)
    assert isinstance(restored.dataset, ContextDataset)


@pytest.mark.parametrize("environment,flag,expected", [
    (None, None, "original"), ("semantic", None, "semantic"),
    ("semantic", "original", "original"), ("invalid", "semantic", "semantic"),
])
def test_paired_cli_selects_representation_and_records_serialized_context(
    tmp_path, monkeypatch, capsys, environment, flag, expected,
):
    import evaluation.__main__ as cli

    requests = []
    def handler(request):
        requests.append(json.loads(request.content))
        return httpx.Response(200, json={"message": {"role": "assistant", "content": '{"concepts":[],"relationships":[]}'}, "done": True})
    monkeypatch.setattr(cli, "OllamaKnowledgeProvider", lambda **kwargs: OllamaKnowledgeProvider(
        **kwargs, transport=httpx.MockTransport(handler)))
    for name in ("OLLAMA_TEMPERATURE", "OLLAMA_SEED", "CORTEXLIGHT_LOG_RAW_LLM",
                 "CORTEXLIGHT_CONCEPT_NORMALIZATION", "CORTEXLIGHT_EXPAND_PROMPT_VERSION"):
        monkeypatch.delenv(name, raising=False)
    if environment is None:
        monkeypatch.delenv("CORTEXLIGHT_CONTEXT_REPRESENTATION", raising=False)
    else:
        monkeypatch.setenv("CORTEXLIGHT_CONTEXT_REPRESENTATION", environment)
    args = ["paired", "--model", "model", "--concept", "Cat", "--output-dir", str(tmp_path)]
    if flag:
        args += ["--context-representation", flag]
    assert cli.main(args) == 0
    run = PairedRun.model_validate_json(next(tmp_path.glob("run-*.json")).read_text(encoding="utf-8"))
    assert run.context_representation == expected
    actual = json.loads(requests[1]["messages"][1]["content"][len(CONTEXT_EXPAND_PROMPT_V1):])
    assert run.results[0].conditions[1].model_context == actual
    capsys.readouterr()
    assert cli.main(["report", str(next(tmp_path.glob("run-*.json")))]) == 0


def test_paired_cli_rejects_invalid_representation_before_inference(tmp_path, monkeypatch, capsys):
    from evaluation.__main__ import main
    monkeypatch.setenv("CORTEXLIGHT_CONTEXT_REPRESENTATION", "unknown")
    with pytest.raises(SystemExit) as error:
        main(["paired", "--model", "model", "--concept", "Cat", "--output-dir", str(tmp_path)])
    assert error.value.code == 2
    assert "CORTEXLIGHT_CONTEXT_REPRESENTATION" in capsys.readouterr().err
    assert not list(tmp_path.iterdir())


def test_paired_provider_representation_mismatch_fails_before_inference():
    data = load_data()
    config = RunConfiguration(provider="ollama", model="model", base_url="http://test", timeout_seconds=120)
    run = asyncio.run(evaluate_paired(data, data.concepts[:1], config,
        lambda mode: OllamaKnowledgeProvider("http://test", "model", expansion_mode=mode),
        context_representation="semantic"))
    assert all(c.status == "failed" and c.supplied_context is None and c.model_context is None
               for c in run.results[0].conditions)
