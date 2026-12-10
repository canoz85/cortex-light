import asyncio
import hashlib
import json
import logging

import httpx
import pytest
from pydantic import ValidationError

from evaluation.__main__ import DEFAULT_DATASET, load_dataset, main, select_concepts
from evaluation.artifacts import load_run, save_run
from evaluation.models import Dataset, EvaluationRun, RunConfiguration
from evaluation.report import summarize
from evaluation.runner import evaluate, hash_json
from knowledge.models import KnowledgeEdge, KnowledgeFragment, KnowledgeNode
from providers.base import KnowledgeProviderError
from providers.ollama_provider import (EXPAND_PROMPT, SYSTEM_PROMPT, OllamaKnowledgeProvider,
                                       get_expand_prompt)


@pytest.fixture(autouse=True)
def clean_evaluation_environment(monkeypatch):
    for name in ("CORTEXLIGHT_KNOWLEDGE_PROVIDER", "OLLAMA_MODEL", "OLLAMA_TEMPERATURE", "OLLAMA_SEED",
                 "OLLAMA_BASE_URL", "OLLAMA_TIMEOUT_SECONDS", "CORTEXLIGHT_LOG_RAW_LLM",
                 "CORTEXLIGHT_EXPAND_PROMPT_VERSION", "CORTEXLIGHT_CONCEPT_NORMALIZATION"):
        monkeypatch.delenv(name, raising=False)


def dataset():
    return Dataset.model_validate({"version": "test-1", "concepts": [
        {"id": "first", "label": "First"}, {"id": "second", "label": "Second"},
    ]})


class FakeProvider:
    def __init__(self, calls):
        self.calls = calls
        self.anchor = None

    async def resolve(self, query):
        self.calls.append(("resolve", query))
        assert self.anchor is None
        self.anchor = KnowledgeNode(id=f"provider-{query}", label=query, description="")
        return self.anchor

    async def expand(self, node_id):
        self.calls.append(("expand", node_id))
        assert node_id == self.anchor.id
        other = KnowledgeNode(id=f"related-{node_id}", label="Generated candidate", description="Provider description")
        return KnowledgeFragment(nodes=[self.anchor, other], edges=[
            KnowledgeEdge(id=f"edge-{node_id}", sourceId=other.id, targetId=node_id, label="relates to"),
        ])


def evaluate_fake(factory=None, **kwargs):
    calls = []
    instances = []

    def default_factory():
        provider = FakeProvider(calls)
        instances.append(provider)
        return provider

    ticks = iter(index * 0.25 for index in range(100))
    data = dataset()
    run = asyncio.run(evaluate(data, data.concepts, factory or default_factory,
        RunConfiguration(provider="mock", model="test-model", temperature=0.0, seed=0),
        timestamp=lambda: "2026-12-05T12:00:00+00:00", timer=lambda: next(ticks), run_id="test-run", **kwargs))
    return run, calls, instances


def test_dataset_has_requested_labels_without_fabricated_reference_answers():
    data = load_dataset(DEFAULT_DATASET)
    assert [case.label for case in data.concepts] == [
        "Cat", "Currency", "Mammal", "EMV Contactless", "Deep Q-Network", "Token", "Paris", "Gravity", "Harry Potter", "TCP",
    ]
    assert all(set(case.model_dump()) == {"id", "label"} for case in data.concepts)
    assert len(select_concepts(data, None)) == 10
    assert [case.id for case in select_concepts(data, ["TCP", "cat", "Cat"])] == ["cat", "tcp"]
    with pytest.raises(ValueError, match="Unknown concepts"):
        select_concepts(data, ["invented"])
    with pytest.raises(ValidationError, match="unique"):
        Dataset.model_validate({"version": "1", "concepts": [{"id": "a", "label": "A"}, {"id": "a", "label": "B"}]})


def test_resolve_expand_use_fresh_providers_preserve_outputs_and_record_metadata_deterministically():
    run, calls, instances = evaluate_fake()
    assert len(instances) == 2
    assert calls == [("resolve", "First"), ("expand", "provider-First"),
                     ("resolve", "Second"), ("expand", "provider-Second")]
    assert run.started_at == run.finished_at == "2026-12-05T12:00:00+00:00"
    assert run.configuration.model == "test-model"
    assert run.configuration.temperature == 0 and run.configuration.seed == 0
    assert run.configuration.expand_prompt_version == "v1"
    assert run.dataset_sha256 == hash_json(dataset().model_dump())
    assert run.prompt_hashes["system"] == hashlib.sha256(SYSTEM_PROMPT.encode()).hexdigest()
    assert run.prompt_hashes["expand"] == hashlib.sha256(EXPAND_PROMPT.encode()).hexdigest()
    assert run.schema_hashes == {
        "search": "686d98859420f3d9a16a12bbe94b4e549339a3d8597c80fb55fbbde76cca303c",
        "expand": "0190e2994d4a8162652869a744762b3aefd6c2ff172abdc82af12123a23b141c",
    }
    for result in run.results:
        assert result.status == "success"
        assert result.resolved.description == ""
        assert result.concepts[0].node.description == ""
        assert result.concepts[1].node.description == "Provider description"
        assert result.relationships[0].edge.sourceId == result.concepts[1].node.id
        assert result.relationships[0].edge.targetId == result.resolved.id
        assert all(operation.elapsed_seconds == 0.25 and operation.inference == [] for operation in result.operations)
    assert evaluate_fake()[0] == run


@pytest.mark.parametrize("stage", ["factory", "resolve", "expand"])
def test_individual_failures_are_recorded_and_later_cases_continue(stage):
    count = 0

    class FailingProvider(FakeProvider):
        async def resolve(self, query):
            if query == "First" and stage == "resolve":
                raise KnowledgeProviderError("Resolution unavailable", 503)
            return await super().resolve(query)

        async def expand(self, node_id):
            if node_id == "provider-First" and stage == "expand":
                raise KnowledgeProviderError("Inference timed out", 504)
            return await super().expand(node_id)

    def factory():
        nonlocal count
        count += 1
        if count == 1 and stage == "factory":
            raise ValueError("Cannot initialize provider")
        return FailingProvider([])

    run, _, _ = evaluate_fake(factory)
    failed, success = run.results
    assert failed.status == "failed" and success.status == "success"
    assert len(failed.operations) == {"factory": 0, "resolve": 1, "expand": 2}[stage]
    if stage != "factory":
        assert failed.operations[-1].status == "failed"
        assert failed.operations[-1].status_code == (503 if stage == "resolve" else 504)
    assert failed.resolved is not None if stage == "expand" else failed.resolved is None
    assert summarize(run)["counts"] == {"cases": 2, "successful": 1, "failed": 1, "discovered_concepts": 1}


def test_metrics_use_only_reviewed_annotations_and_report_counts_per_dimension():
    run, _, _ = evaluate_fake()
    for value in summarize(run)["metrics"].values():
        assert value == {"value": None, "reviewed": 0, "positive": 0, "negative": 0, "unreviewed": 2}
    run.results[0].concepts[0].annotation.relevance = "yes"  # Anchor must not inflate relevance.
    run.results[0].concepts[1].annotation.relevance = "yes"
    run.results[1].concepts[1].annotation.relevance = "no"
    run.results[0].relationships[0].annotation.correctness = "yes"
    run.results[0].relationships[0].annotation.direction_correctness = "no"
    run.results[1].relationships[0].annotation.direction_correctness = "yes"
    metrics = summarize(run)["metrics"]
    assert metrics["concept_relevance"] == {"value": 0.5, "reviewed": 2, "positive": 1, "negative": 1, "unreviewed": 0}
    assert metrics["relationship_correctness"] == {"value": 1.0, "reviewed": 1, "positive": 1, "negative": 0, "unreviewed": 1}
    assert metrics["direction_correctness"]["value"] == 0.5
    assert metrics["direction_correctness"]["reviewed"] == 2
    run.results[1].status = "failed"
    assert summarize(run)["metrics"]["concept_relevance"]["reviewed"] == 1


def test_run_artifacts_are_separate_exclusive_round_trip_and_allow_unreviewed_annotations(tmp_path):
    run, _, _ = evaluate_fake()
    first = save_run(run, tmp_path)
    assert load_run(first) == run
    second_run = run.model_copy(update={"run_id": "another-run"})
    second = save_run(second_run, tmp_path)
    assert first != second
    with pytest.raises(FileExistsError):
        save_run(run, tmp_path)
    payload = json.loads(first.read_text(encoding="utf-8"))
    payload["results"][0]["concepts"][1]["annotation"] = {"relevance": "yes", "reviewer": "Human", "notes": "Test judgement only"}
    first.write_text(json.dumps(payload), encoding="utf-8")
    assert summarize(load_run(first))["metrics"]["concept_relevance"]["reviewed"] == 1
    payload["results"][0]["concepts"][1]["annotation"]["relevance"] = True
    with pytest.raises(ValidationError):
        EvaluationRun.model_validate(payload)


@pytest.mark.parametrize("version", ["v1", "v2"])
def test_real_ollama_provider_captures_inference_duration_tokens_and_failures_with_selected_prompt(version):
    requests = []
    expand_prompt = get_expand_prompt(version)

    def handler(request):
        payload = json.loads(request.content)
        requests.append(payload)
        assert payload["messages"][0]["content"] == SYSTEM_PROMPT
        prompt = payload["messages"][1]["content"]
        assert prompt.startswith(expand_prompt)
        anchor = json.loads(prompt[len(expand_prompt):])
        assert anchor["description"] == ""
        concepts = [{"label": "Candidate", "description": "Generated description"}]
        if anchor["label"] == "First":
            concepts = [{"label": "Invalid candidate without description"}]
        return httpx.Response(200, json={"message": {"role": "assistant", "content": json.dumps({
            "concepts": concepts, "relationships": [{"source": anchor["label"], "target": "Candidate", "label": "uses"}],
        })}, "done": True, "prompt_eval_count": 23, "eval_count": 7})

    logger = logging.getLogger("uvicorn.error")
    previous_level, previous_handlers = logger.level, logger.handlers.copy()
    data = dataset()
    run = asyncio.run(evaluate(data, data.concepts, lambda: OllamaKnowledgeProvider(
        "http://ollama.test", "test-model", transport=httpx.MockTransport(handler), temperature=0.2, seed=42,
        expand_prompt_version=version),
        RunConfiguration(provider="ollama", model="test-model", temperature=0.2, seed=42,
                         expand_prompt_version=version)))
    assert [result.status for result in run.results] == ["failed", "success"]
    assert len(requests) == 2
    assert run.configuration.expand_prompt_version == version
    assert run.prompt_hashes["expand"] == hashlib.sha256(expand_prompt.encode("utf-8")).hexdigest()
    assert requests[0]["options"] == {"temperature": 0.2, "seed": 42}
    assert logger.level == previous_level and logger.handlers == previous_handlers
    for result in run.results:
        assert result.operations[0].inference == []
        measurement = result.operations[1].inference[0]
        assert measurement.operation == "expand" and measurement.model == "test-model"
        assert measurement.duration_seconds >= 0
        assert measurement.token_stats == {"prompt_eval_count": 23, "eval_count": 7}
    assert run.results[0].operations[1].status_code == 502


def test_telemetry_ignores_other_tasks_and_preserves_absent_token_counters():
    class MeasuredProvider(FakeProvider):
        async def expand(self, node_id):
            def log(model):
                logging.getLogger("uvicorn.error").info("Test inference", extra={"inference": {
                    "operation": "expand", "model": model, "duration_seconds": 0.5, "token_stats": {},
                }})

            async def other_task():
                log("unrelated")

            await asyncio.create_task(other_task())
            log("test-model")
            return await super().expand(node_id)

    run, _, _ = evaluate_fake(lambda: MeasuredProvider([]))
    for result in run.results:
        assert len(result.operations[1].inference) == 1
        assert result.operations[1].inference[0].model == "test-model"
        assert result.operations[1].inference[0].token_stats == {}


def test_cli_static_run_and_report_work_without_model_server(tmp_path, monkeypatch, capsys):
    for name in ("OLLAMA_MODEL", "OLLAMA_TEMPERATURE", "OLLAMA_SEED"):
        monkeypatch.delenv(name, raising=False)
    assert main(["run", "--provider", "static", "--concept", "cat", "--output-dir", str(tmp_path)]) == 0
    artifact = next(tmp_path.glob("run-*.json"))
    run = load_run(artifact)
    assert run.configuration.provider == "static" and run.configuration.model is None
    assert [case.case.id for case in run.results] == ["cat"]
    assert all(operation.inference == [] for operation in run.results[0].operations)
    assert main(["run", "--provider", "static", "--all", "--output-dir", str(tmp_path)]) == 0
    artifacts = list(tmp_path.glob("run-*.json"))
    assert len(artifacts) == 2
    all_cases = load_run(next(path for path in artifacts if path != artifact))
    assert len(all_cases.results) == 10
    capsys.readouterr()
    assert main(["report", str(artifact)]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["metrics"]["concept_relevance"]["value"] is None


def test_cli_unknown_selection_and_invalid_provider_fail_before_run(tmp_path, monkeypatch):
    with pytest.raises(SystemExit) as error:
        main(["run", "--concept", "not-in-dataset", "--output-dir", str(tmp_path)])
    assert error.value.code == 2 and not list(tmp_path.iterdir())
    monkeypatch.setenv("CORTEXLIGHT_KNOWLEDGE_PROVIDER", "invalid")
    with pytest.raises(SystemExit) as error:
        main(["run", "--concept", "Cat", "--output-dir", str(tmp_path)])
    assert error.value.code == 2 and not list(tmp_path.iterdir())


def test_cli_saves_partial_run_and_returns_failure_status(tmp_path, monkeypatch):
    import evaluation.__main__ as cli

    class Provider(FakeProvider):
        def __init__(self, **kwargs):
            super().__init__([])

        async def resolve(self, query):
            if query == "Cat":
                raise KnowledgeProviderError("Unavailable", 503)
            return await super().resolve(query)

    monkeypatch.setattr(cli, "OllamaKnowledgeProvider", Provider)
    assert main(["run", "--provider", "ollama", "--model", "test-model", "--concept", "Cat", "--concept", "Currency",
                 "--output-dir", str(tmp_path)]) == 1
    run = load_run(next(tmp_path.glob("run-*.json")))
    assert [case.status for case in run.results] == ["failed", "success"]


def test_empty_or_duplicate_programmatic_selections_are_rejected():
    data = dataset()
    for selection in ([], [data.concepts[0], data.concepts[0]]):
        with pytest.raises(ValueError, match="Select|unique"):
            asyncio.run(evaluate(data, selection, lambda: FakeProvider([]), RunConfiguration(provider="mock")))


def test_cli_environment_configuration_and_flag_precedence_are_recorded(tmp_path, monkeypatch):
    import evaluation.__main__ as cli

    options = []

    class Provider(FakeProvider):
        def __init__(self, **kwargs):
            options.append(kwargs)
            super().__init__([])

    monkeypatch.setattr(cli, "OllamaKnowledgeProvider", Provider)
    monkeypatch.setenv("OLLAMA_MODEL", "  env-model  ")
    monkeypatch.setenv("OLLAMA_TEMPERATURE", "0.75")
    monkeypatch.setenv("OLLAMA_SEED", "9")
    monkeypatch.setenv("OLLAMA_BASE_URL", "http://ollama.test/")
    monkeypatch.setenv("OLLAMA_TIMEOUT_SECONDS", "60")
    assert main(["run", "--concept", "Cat", "--temperature", "0", "--output-dir", str(tmp_path)]) == 0
    run = load_run(next(tmp_path.glob("run-*.json")))
    assert run.configuration.model == "env-model"
    assert run.configuration.temperature == 0 and run.configuration.seed == 9
    assert run.configuration.base_url == "http://ollama.test"
    assert run.configuration.timeout_seconds == 60
    assert all(item == {"base_url": "http://ollama.test", "model": "env-model", "timeout_seconds": 60,
                        "temperature": 0, "seed": 9, "expand_prompt_version": "v1",
                        "log_raw_llm": False, "concept_normalization": "strict"} for item in options)


def test_legacy_artifacts_default_to_v1_without_changing_hashes_annotations_or_reports(tmp_path, monkeypatch):
    run, _, _ = evaluate_fake()
    run.results[0].concepts[1].annotation.relevance = "yes"
    run.results[0].relationships[0].annotation.correctness = "no"
    run.results[0].relationships[0].annotation.notes = "Keep the original review"
    payload = run.model_dump()
    del payload["configuration"]["expand_prompt_version"]
    del payload["configuration"]["concept_normalization"]
    for result in payload["results"]:
        for operation in result["operations"]:
            del operation["normalization"]
    legacy_path = tmp_path / "legacy.json"
    legacy_path.write_text(json.dumps(payload), encoding="utf-8")
    monkeypatch.setenv("CORTEXLIGHT_EXPAND_PROMPT_VERSION", "v2")
    monkeypatch.setenv("CORTEXLIGHT_CONCEPT_NORMALIZATION", "enriched")
    restored = load_run(legacy_path)
    assert restored.schema_version == "1"
    assert restored.configuration.expand_prompt_version == "v1"
    assert restored.configuration.concept_normalization == "strict"
    assert summarize(restored)["normalization"] == {"normalized_concepts": 0, "enriched_descriptions": 0}
    assert restored.prompt_hashes == payload["prompt_hashes"]
    assert restored.results == run.results
    assert summarize(restored) == summarize(run)
    assert load_run(save_run(restored, tmp_path)) == restored


@pytest.mark.parametrize("version", ["", "V1", "v3", None])
def test_artifact_configuration_rejects_invalid_explicit_prompt_versions(version):
    with pytest.raises(ValidationError):
        RunConfiguration(expand_prompt_version=version)


@pytest.mark.parametrize("environment,flag,expected", [
    (None, None, "v1"), ("v2", None, "v2"), ("v2", "v1", "v1"),
    ("v1", "v2", "v2"), ("invalid", "v1", "v1"),
])
def test_cli_selects_and_hashes_actual_expansion_prompt(tmp_path, monkeypatch, environment, flag, expected):
    import evaluation.__main__ as cli

    requests = []

    def handler(request):
        requests.append(json.loads(request.content))
        return httpx.Response(200, json={"message": {"role": "assistant", "content": json.dumps({
            "concepts": [], "relationships": [],
        })}, "done": True})

    def factory(**kwargs):
        return OllamaKnowledgeProvider(**kwargs, transport=httpx.MockTransport(handler))

    monkeypatch.setattr(cli, "OllamaKnowledgeProvider", factory)
    if environment is not None:
        monkeypatch.setenv("CORTEXLIGHT_EXPAND_PROMPT_VERSION", environment)
    arguments = ["run", "--model", "test-model", "--concept", "Cat", "--output-dir", str(tmp_path)]
    if flag is not None:
        arguments += ["--expand-prompt-version", flag]
    assert main(arguments) == 0
    artifact = next(tmp_path.glob("run-*.json"))
    run = load_run(artifact)
    assert run.configuration.expand_prompt_version == expected
    assert len(requests) == 1
    actual_template = requests[0]["messages"][1]["content"].removesuffix(json.dumps({
        "label": "Cat", "description": "",
    }))
    assert actual_template == get_expand_prompt(expected)
    assert run.prompt_hashes["expand"] == hashlib.sha256(actual_template.encode("utf-8")).hexdigest()
    assert json.loads(artifact.read_text(encoding="utf-8"))["configuration"]["expand_prompt_version"] == expected


@pytest.mark.parametrize("provider", ["static", "ollama"])
@pytest.mark.parametrize("version", ["", "V2", "v3"])
@pytest.mark.parametrize("source", ["environment", "flag"])
def test_cli_rejects_invalid_prompt_selection_before_creating_artifacts(
    tmp_path, monkeypatch, capsys, provider, version, source,
):
    arguments = ["run", "--provider", provider, "--concept", "Cat", "--output-dir", str(tmp_path)]
    if provider == "ollama":
        arguments += ["--model", "test-model"]
    if source == "environment":
        monkeypatch.setenv("CORTEXLIGHT_EXPAND_PROMPT_VERSION", version)
    else:
        arguments += ["--expand-prompt-version", version]
    with pytest.raises(SystemExit) as error:
        main(arguments)
    assert error.value.code == 2
    message = capsys.readouterr().err
    assert "CORTEXLIGHT_EXPAND_PROMPT_VERSION" in message or "--expand-prompt-version" in message
    assert not list(tmp_path.iterdir())


def test_evaluation_rejects_mismatched_provider_prompt_before_inference():
    data = dataset()

    def unexpected_request(request):
        raise AssertionError("Mismatched prompt configuration must not call the model")

    run = asyncio.run(evaluate(data, data.concepts, lambda: OllamaKnowledgeProvider(
        "http://ollama.test", "test-model", transport=httpx.MockTransport(unexpected_request)),
        RunConfiguration(provider="ollama", model="test-model", expand_prompt_version="v2")))
    assert all(result.status == "failed" and result.operations == [] for result in run.results)
    assert all(result.error_type == "ValueError" and "prompts must match" in result.error for result in run.results)


def test_static_evaluation_records_selected_template_without_inference(tmp_path, monkeypatch):
    monkeypatch.setenv("CORTEXLIGHT_EXPAND_PROMPT_VERSION", "v2")
    assert main(["run", "--provider", "static", "--concept", "Cat", "--output-dir", str(tmp_path)]) == 0
    run = load_run(next(tmp_path.glob("run-*.json")))
    assert run.configuration.expand_prompt_version == "v2"
    assert run.prompt_hashes["expand"] == hashlib.sha256(get_expand_prompt("v2").encode("utf-8")).hexdigest()
    assert all(operation.inference == [] for operation in run.results[0].operations)


@pytest.mark.parametrize("setting,expected", [
    (None, False), ("false", False), ("true", True), (" YeS ", True), ("OFF", False),
    ("1", True), ("0", False), ("on", True), ("no", False),
])
def test_cli_propagates_raw_logging_environment_to_every_provider(tmp_path, monkeypatch, setting, expected):
    import evaluation.__main__ as cli

    options = []

    class Provider(FakeProvider):
        def __init__(self, **kwargs):
            options.append(kwargs)
            super().__init__([])

    monkeypatch.setattr(cli, "OllamaKnowledgeProvider", Provider)
    if setting is not None:
        monkeypatch.setenv("CORTEXLIGHT_LOG_RAW_LLM", setting)
    assert main(["run", "--model", "test-model", "--concept", "Cat", "--concept", "Currency",
                 "--output-dir", str(tmp_path)]) == 0
    assert len(options) == 3  # Configuration validation plus one provider per case.
    assert all(item["log_raw_llm"] is expected for item in options)


def test_cli_rejects_invalid_raw_logging_setting_before_initializing_provider(tmp_path, monkeypatch, capsys):
    import evaluation.__main__ as cli

    def unexpected_provider(**kwargs):
        raise AssertionError("Invalid logging configuration must fail before provider initialization")

    monkeypatch.setattr(cli, "OllamaKnowledgeProvider", unexpected_provider)
    monkeypatch.setenv("CORTEXLIGHT_LOG_RAW_LLM", "invalid")
    with pytest.raises(SystemExit) as error:
        main(["run", "--model", "test-model", "--concept", "Cat", "--output-dir", str(tmp_path)])
    assert error.value.code == 2
    assert "CORTEXLIGHT_LOG_RAW_LLM must be a boolean" in capsys.readouterr().err
    assert not list(tmp_path.iterdir())


def test_cli_restores_logging_configuration_when_evaluation_raises(tmp_path, monkeypatch, capsys):
    import evaluation.__main__ as cli

    async def failed_evaluation(*args, **kwargs):
        raise ValueError("Evaluation interrupted")

    monkeypatch.setattr(cli, "evaluate", failed_evaluation)
    logger = logging.getLogger("uvicorn.error")
    existing_handler = logging.NullHandler()
    monkeypatch.setattr(logger, "handlers", [existing_handler])
    monkeypatch.setattr(logger, "level", logging.ERROR)
    root = logging.getLogger()
    root_level, root_handlers = root.level, root.handlers.copy()
    with pytest.raises(SystemExit) as error:
        main(["run", "--provider", "static", "--concept", "Cat", "--output-dir", str(tmp_path)])
    assert error.value.code == 2 and "Evaluation interrupted" in capsys.readouterr().err
    assert logger.level == logging.ERROR and logger.handlers == [existing_handler]
    assert root.level == root_level and root.handlers == root_handlers
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize("enabled", [False, True])
@pytest.mark.parametrize("response_kind", ["valid", "json", "envelope", "content", "schema", "semantic", "http"])
def test_cli_displays_opt_in_raw_logs_before_validation_and_preserves_results(
    tmp_path, monkeypatch, capsys, enabled, response_kind,
):
    import evaluation.__main__ as cli

    private_marker = "Private response marker"
    generated = {"concepts": [{"label": "Candidate", "description": private_marker}],
                 "relationships": [{"source": "Cat", "target": "Candidate", "label": "uses"}]}
    if response_kind == "schema":
        del generated["concepts"][0]["description"]
        generated["concepts"][0]["label"] = private_marker
    elif response_kind == "semantic":
        generated["relationships"][0]["target"] = "Unknown endpoint"
    if response_kind in ("json", "http"):
        raw_response = private_marker
    elif response_kind == "envelope":
        raw_response = json.dumps({"message": private_marker})
    else:
        raw_response = json.dumps({"message": {"role": "assistant", "content": (
            private_marker if response_kind == "content" else json.dumps(generated)
        )}, "done": True, "prompt_eval_count": 23, "eval_count": 7})
    requests, providers = [], []

    def handler(request):
        requests.append(json.loads(request.content))
        return httpx.Response(500 if response_kind == "http" else 200, text=raw_response)

    def factory(**kwargs):
        provider = OllamaKnowledgeProvider(**kwargs, transport=httpx.MockTransport(handler))
        providers.append(provider)
        return provider

    monkeypatch.setattr(cli, "OllamaKnowledgeProvider", factory)
    monkeypatch.setenv("CORTEXLIGHT_LOG_RAW_LLM", "true" if enabled else "false")
    # Mimic a standalone invocation without a console handler or INFO configuration.
    logger = logging.getLogger("uvicorn.error")
    monkeypatch.setattr(logger, "handlers", [])
    monkeypatch.setattr(logger, "propagate", False)
    monkeypatch.setattr(logger, "level", logging.WARNING)
    expected_exit = 0 if response_kind == "valid" else 1
    arguments = ["run", "--model", "test-model", "--concept", "Cat", "--expand-prompt-version", "v2",
                 "--temperature", "0.2", "--seed", "42", "--output-dir", str(tmp_path)]
    # Repeated embedded invocations must not accumulate console handlers.
    for index in range(2):
        assert main(arguments) == expected_exit
        output = capsys.readouterr()
        assert output.err.count("Ollama inference operation=expand") == 1
        assert "system_prompt=" not in output.out and private_marker not in output.out
        if enabled:
            assert output.err.count("Ollama prompts operation=expand") == 1
            assert output.err.count("Ollama raw response operation=expand") == 1
            assert SYSTEM_PROMPT in output.err and get_expand_prompt("v2") in output.err
            assert "response=" + raw_response in output.err
            if response_kind not in ("valid", "http"):
                assert output.err.index("Ollama raw response") < output.err.index("Ollama validation failed")
        else:
            assert "system_prompt=" not in output.err and "Ollama raw response" not in output.err
            assert private_marker not in output.err
        assert logger.level == logging.WARNING and logger.handlers == [] and logger.propagate is False
        artifacts = list(tmp_path.glob("run-*.json"))
        assert len(artifacts) == index + 1
    assert len(requests) == 2
    assert all(request["options"] == {"temperature": 0.2, "seed": 42} for request in requests)
    runs = [load_run(path) for path in artifacts]
    for run in runs:
        result = run.results[0]
        assert result.status == ("success" if response_kind == "valid" else "failed")
        assert result.operations[0].inference == []
        assert len(result.operations[1].inference) == 1
        assert "raw_response" not in run.model_dump()
        if response_kind != "valid":
            assert result.concepts == [] and result.relationships == []
            assert all(not provider._edges for provider in providers)
            assert all(all(node.label == "Cat" for node in provider._nodes.values()) for provider in providers)
            assert result.operations[1].status_code == 502
            assert private_marker not in run.model_dump_json()


@pytest.mark.parametrize("version", ["v1", "v2"])
@pytest.mark.parametrize("mode", ["strict", "enriched"])
def test_cat_evaluation_counts_enrichment_separately_from_discovery_and_relevance(cat_expansion, mode, version):
    data = Dataset.model_validate({"version": "cat-regression", "concepts": [{"id": "cat", "label": "Cat"}]})
    requests = []

    def handler(request):
        requests.append(json.loads(request.content))
        return httpx.Response(200, json={"message": {"role": "assistant", "content": json.dumps(cat_expansion)}, "done": True})

    run = asyncio.run(evaluate(data, data.concepts, lambda: OllamaKnowledgeProvider(
        "http://ollama.test", "test-model", transport=httpx.MockTransport(handler), concept_normalization=mode,
        expand_prompt_version=version),
        RunConfiguration(provider="ollama", model="test-model", concept_normalization=mode, expand_prompt_version=version)))
    assert len(requests) == 1
    assert requests[0]["messages"][1]["content"] == get_expand_prompt(version) + json.dumps({"label": "Cat", "description": ""})
    assert run.prompt_hashes["expand"] == hashlib.sha256(get_expand_prompt(version).encode("utf-8")).hexdigest()
    case = run.results[0]
    assert case.resolved.description == ""
    report = summarize(run)
    assert report["counts"]["discovered_concepts"] == (4 if mode == "enriched" else 0)
    assert report["normalization"] == {"normalized_concepts": int(mode == "enriched"),
                                        "enriched_descriptions": int(mode == "enriched")}
    if mode == "enriched":
        assert case.status == "success"
        assert case.concepts[0].node.id == case.resolved.id and case.concepts[0].node.description
        case.concepts[0].annotation.relevance = "yes"
        relevance = summarize(run)["metrics"]["concept_relevance"]
        assert relevance == {"value": None, "reviewed": 0, "positive": 0, "negative": 0, "unreviewed": 4}
    else:
        assert case.status == "failed" and "self-referencing concept" in case.error
    assert EvaluationRun.model_validate_json(run.model_dump_json()) == run


@pytest.mark.parametrize("environment,flag,expected", [
    (None, None, "strict"), ("enriched", None, "enriched"), ("enriched", "strict", "strict"),
    ("strict", "enriched", "enriched"), ("invalid", "strict", "strict"),
])
def test_cli_normalization_selection_reaches_provider_and_artifact(tmp_path, monkeypatch, cat_expansion, environment, flag, expected):
    import evaluation.__main__ as cli

    providers = []

    def handler(request):
        return httpx.Response(200, json={"message": {"role": "assistant", "content": json.dumps(cat_expansion)}, "done": True})

    def factory(**kwargs):
        provider = OllamaKnowledgeProvider(**kwargs, transport=httpx.MockTransport(handler))
        providers.append(provider)
        return provider

    monkeypatch.setattr(cli, "OllamaKnowledgeProvider", factory)
    if environment is not None:
        monkeypatch.setenv("CORTEXLIGHT_CONCEPT_NORMALIZATION", environment)
    arguments = ["run", "--model", "test-model", "--concept", "Cat", "--output-dir", str(tmp_path)]
    if flag is not None:
        arguments += ["--concept-normalization", flag]
    assert main(arguments) == (0 if expected == "enriched" else 1)
    assert all(provider.concept_normalization == expected for provider in providers)
    artifact = next(tmp_path.glob("run-*.json"))
    run = load_run(artifact)
    assert run.configuration.concept_normalization == expected
    assert summarize(run)["counts"]["discovered_concepts"] == (4 if expected == "enriched" else 0)
    assert "concept_normalization" in json.loads(artifact.read_text(encoding="utf-8"))["configuration"]


@pytest.mark.parametrize("provider", ["static", "ollama"])
@pytest.mark.parametrize("source", ["environment", "flag"])
@pytest.mark.parametrize("mode", ["", "Enriched", " enriched ", "invalid"])
def test_cli_rejects_invalid_normalization_before_inference(tmp_path, monkeypatch, capsys, provider, source, mode):
    arguments = ["run", "--provider", provider, "--output-dir", str(tmp_path)]
    if source == "environment":
        monkeypatch.setenv("CORTEXLIGHT_CONCEPT_NORMALIZATION", mode)
    else:
        arguments += ["--concept-normalization", mode]
    with pytest.raises(SystemExit) as error:
        main(arguments)
    assert error.value.code == 2
    message = capsys.readouterr().err
    assert "CORTEXLIGHT_CONCEPT_NORMALIZATION" in message or "--concept-normalization" in message
    assert not list(tmp_path.iterdir())


def test_normalization_telemetry_ignores_other_asyncio_tasks():
    class MeasuredProvider(FakeProvider):
        async def expand(self, node_id):
            def log(count):
                logging.getLogger("uvicorn.error").info("Test normalization", extra={"normalization": {
                    "normalized_concepts": count, "enriched_descriptions": count,
                }})

            async def other_task():
                log(99)

            await asyncio.create_task(other_task())
            log(1)
            return await super().expand(node_id)

    run, _, _ = evaluate_fake(lambda: MeasuredProvider([]))
    assert summarize(run)["normalization"] == {"normalized_concepts": 2, "enriched_descriptions": 2}


def test_normalization_mode_mismatch_is_rejected_before_inference():
    data = dataset()

    def unexpected_request(request):
        raise AssertionError("Mode mismatches must not call the model")

    run = asyncio.run(evaluate(data, data.concepts, lambda: OllamaKnowledgeProvider(
        "http://ollama.test", "test-model", transport=httpx.MockTransport(unexpected_request)),
        RunConfiguration(provider="ollama", model="test-model", concept_normalization="enriched")))
    assert all(case.status == "failed" and case.operations == [] for case in run.results)
    assert all("normalization modes must match" in case.error for case in run.results)


def test_failed_enrichment_has_no_committed_counts_or_discoveries(cat_expansion):
    data = Dataset.model_validate({"version": "cat-regression", "concepts": [{"id": "cat", "label": "Cat"}]})
    cat_expansion["relationships"].append({"source": "Cat", "target": "Cat", "label": "is"})

    def handler(request):
        return httpx.Response(200, json={"message": {"role": "assistant", "content": json.dumps(cat_expansion)}, "done": True})

    run = asyncio.run(evaluate(data, data.concepts, lambda: OllamaKnowledgeProvider(
        "http://ollama.test", "test-model", transport=httpx.MockTransport(handler), concept_normalization="enriched"),
        RunConfiguration(provider="ollama", model="test-model", concept_normalization="enriched")))
    report = summarize(run)
    assert report["counts"]["failed"] == 1 and report["counts"]["discovered_concepts"] == 0
    assert report["normalization"] == {"normalized_concepts": 0, "enriched_descriptions": 0}
