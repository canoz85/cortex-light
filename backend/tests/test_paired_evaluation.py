import asyncio
import hashlib
import json
from pathlib import Path

import httpx
import pytest

from evaluation.__main__ import main
from evaluation.models import Dataset, RunConfiguration
from evaluation.paired import ContextDataset, PairedRun, evaluate_paired, make_context, summarize_paired
from evaluation.runner import hash_json
from providers.ollama_provider import CONTEXT_EXPAND_PROMPT_V1, EXPAND_PROMPT_V1, OllamaKnowledgeProvider


DATASET = Path(__file__).parents[1] / "evaluation" / "context_dataset.json"


def load_data():
    return ContextDataset.model_validate_json(DATASET.read_text(encoding="utf-8-sig"))


def test_fixture_is_separate_versioned_and_covers_baseline_with_bidirectional_seeds():
    data = load_data()
    baseline = Dataset.model_validate_json((DATASET.parent / "dataset.json").read_text(encoding="utf-8"))
    assert data.version == "context-seeds-1"
    assert [(case.id, case.label) for case in data.concepts] == [(case.id, case.label) for case in baseline.concepts]
    for case in data.concepts:
        context = make_context(case)
        assert len(context.relatedConcepts) == 2 and len(context.relationships) == 2
        assert any(edge.sourceId == context.anchor.id for edge in context.relationships)
        assert any(edge.targetId == context.anchor.id for edge in context.relationships)


def test_paired_run_seeds_isolated_registries_uses_real_validation_and_collects_novelty(tmp_path):
    data = load_data()
    case = data.concepts[0]
    contexts, requests, providers = [], [], []
    payload = {"concepts": [
        {"label": "Mammal", "description": "Alternative description"},
        {"label": "Claw", "description": "A curved structure on a digit."}],
        "relationships": [
            {"source": "Cat", "target": "Mammal", "label": "is a"},
            {"source": "Mammal", "target": "Cat", "label": "includes"},
            {"source": "Cat", "target": "Claw", "label": "has"}]}

    def handler(request):
        requests.append(json.loads(request.content))
        return httpx.Response(200, json={"message": {"role": "assistant", "content": json.dumps(payload)},
                                         "done": True, "prompt_eval_count": 12, "eval_count": 7})

    class InspectProvider(OllamaKnowledgeProvider):
        async def expand(self, node_id, context=None):
            contexts.append((self.expansion_mode, context, self._nodes.copy(), self._edges.copy()))
            return await super().expand(node_id, context)

    def factory(mode):
        provider = InspectProvider("http://model.test", "test-model", expansion_mode=mode,
            transport=httpx.MockTransport(handler), temperature=0.2, seed=42)
        providers.append(provider)
        return provider

    config = RunConfiguration(provider="ollama", model="test-model", base_url="http://model.test",
                              timeout_seconds=120, temperature=0.2, seed=42)
    ticks = iter(range(20))
    run = asyncio.run(evaluate_paired(data, [case], config, factory, timestamp=lambda: "fixed", timer=lambda: next(ticks), run_id="fixed"))
    assert len(providers) == 2 and providers[0] is not providers[1]
    assert contexts[0][1] is None and contexts[1][1] == run.results[0].seed_context
    assert contexts[0][2:] == contexts[1][2:]
    assert len(requests) == 2
    assert requests[0]["messages"][1]["content"] == EXPAND_PROMPT_V1 + json.dumps({"label": "Cat", "description": case.description})
    prompt = requests[1]["messages"][1]["content"]
    assert prompt.startswith(CONTEXT_EXPAND_PROMPT_V1)
    assert json.loads(prompt[len(CONTEXT_EXPAND_PROMPT_V1):]) == run.results[0].seed_context.model_dump()
    assert all(req["options"] == {"temperature": 0.2, "seed": 42} for req in requests)
    assert run.dataset_sha256 == hash_json(data.model_dump())
    assert run.prompt_hashes["context-aware"] == hashlib.sha256(CONTEXT_EXPAND_PROMPT_V1.encode()).hexdigest()
    for condition in run.results[0].conditions:
        assert condition.status == "success"
        existing = next(item.node for item in condition.concepts if item.node.label == "Mammal")
        assert existing.description == case.neighbors[0].description
        assert all(item.annotation.correctness == "unreviewed" for item in condition.relationships)
        by_label = {item.edge.label: item for item in condition.relationships}
        by_label["includes"].annotation.correctness = "yes"
        by_label["includes"].annotation.direction_correctness = "no"
        by_label["has"].annotation.correctness = "no"
    report = summarize_paired(run)
    for mode in ("context-free", "context-aware"):
        metrics = report["conditions"][mode]
        assert metrics["novel_relationship_count"] == 2
        assert metrics["repeated_relationship_count"] == 1 and metrics["repeated_relationship_rate"] == 1 / 3
        assert metrics["new_concept_count"] == 1 and metrics["novel_relationships_involving_existing_concepts"] == 1
        assert metrics["correct_novel_relationship_count"] == 1
        assert metrics["novel_relationship_correctness"]["value"] == 0.5
        assert metrics["novel_relationship_direction_correctness"]["value"] == 0
        assert metrics["novel_relationship_direction_correctness"]["unreviewed"] == 1
        assert metrics["inference"]["prompt_tokens_total"] == 12 and metrics["inference"]["output_tokens_total"] == 7
    path = tmp_path / "paired.json"
    path.write_text(run.model_dump_json(), encoding="utf-8")
    assert PairedRun.model_validate_json(path.read_text(encoding="utf-8")) == run
    assert main(["report", str(path)]) == 0


def test_both_conditions_continue_after_rejected_output_and_missing_telemetry_is_not_zero():
    data = load_data()
    calls = []
    def handler(request):
        calls.append(request)
        return httpx.Response(200, json={"message": {"role": "assistant", "content": json.dumps({"concepts": [], "relationships": [{"source": "Cat", "target": "Cat", "label": "is"}]})}, "done": True})
    config = RunConfiguration(provider="ollama", model="model", base_url="http://test", timeout_seconds=120)
    run = asyncio.run(evaluate_paired(data, data.concepts[:1], config, lambda mode: OllamaKnowledgeProvider(
        "http://test", "model", expansion_mode=mode, transport=httpx.MockTransport(handler))))
    assert len(calls) == 2 and all(c.status == "failed" for c in run.results[0].conditions)
    for result in summarize_paired(run)["conditions"].values():
        assert result["failed_cases"] == 1 and result["repeated_relationship_rate"] is None
        assert result["inference"]["prompt_tokens_total"] is None


def test_seed_validation_rejects_conflicting_nodes_and_non_anchor_edges():
    payload = load_data().model_dump()
    payload["concepts"][0]["neighbors"][0]["label"] = "CAT"
    with pytest.raises(ValueError, match="unique"):
        ContextDataset.model_validate(payload)
    payload = load_data().model_dump()
    payload["concepts"][0]["relationships"][0]["source"] = "Whiskers"
    with pytest.raises(ValueError, match="anchor"):
        ContextDataset.model_validate(payload)


def test_paired_cli_writes_one_reviewable_artifact_and_report(tmp_path, monkeypatch, capsys):
    import evaluation.__main__ as cli

    requests = []

    def handler(request):
        requests.append(json.loads(request.content))
        return httpx.Response(200, json={"message": {"role": "assistant", "content": json.dumps({
            "concepts": [], "relationships": []})}, "done": True})

    def factory(**kwargs):
        return OllamaKnowledgeProvider(**kwargs, transport=httpx.MockTransport(handler))

    monkeypatch.setattr(cli, "OllamaKnowledgeProvider", factory)
    for name in ("OLLAMA_MODEL", "OLLAMA_SEED", "OLLAMA_TEMPERATURE", "CORTEXLIGHT_LOG_RAW_LLM",
                 "CORTEXLIGHT_CONCEPT_NORMALIZATION", "CORTEXLIGHT_EXPAND_PROMPT_VERSION"):
        monkeypatch.delenv(name, raising=False)
    assert main(["paired", "--model", "test-model", "--concept", "Cat", "--temperature", "0.2", "--seed", "42",
                 "--output-dir", str(tmp_path)]) == 0
    assert len(requests) == 2
    artifact = next(tmp_path.glob("run-*.json"))
    run = PairedRun.model_validate_json(artifact.read_text(encoding="utf-8"))
    assert run.configuration.model == "test-model" and run.configuration.temperature == 0.2 and run.configuration.seed == 42
    assert [case.case.id for case in run.results] == ["cat"]
    capsys.readouterr()
    assert main(["report", str(artifact)]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["conditions"]["context-aware"]["novel_relationship_correctness"]["value"] is None


def test_failed_initialization_does_not_claim_context_was_supplied():
    data = load_data()
    config = RunConfiguration(provider="ollama", model="model", base_url="http://test", timeout_seconds=120)
    def factory(mode):
        raise ValueError("Cannot initialize")
    run = asyncio.run(evaluate_paired(data, data.concepts[:1], config, factory))
    assert all(condition.status == "failed" and condition.supplied_context is None for condition in run.results[0].conditions)
