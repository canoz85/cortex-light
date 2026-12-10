import hashlib
import json
import time
import uuid
from collections.abc import Callable, Sequence
from datetime import datetime, timezone

from evaluation.models import (CaseResult, Dataset, DatasetConcept, EvaluatedConcept,
                               EvaluatedRelationship, EvaluationRun, NormalizationCounts,
                               OperationResult, RunConfiguration)
from evaluation.telemetry import capture_inference
from providers.base import KnowledgeProvider
from providers.ollama_provider import (SEARCH_PROMPT, SYSTEM_PROMPT, ExpansionResponse,
                                       OllamaKnowledgeProvider, SearchResponse, get_expand_prompt)


def utc_timestamp() -> str:
    return datetime.now(timezone.utc).isoformat()


def hash_json(value) -> str:
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


async def evaluate(
    dataset: Dataset,
    selected: Sequence[DatasetConcept],
    provider_factory: Callable[[], KnowledgeProvider],
    configuration: RunConfiguration,
    *,
    timestamp: Callable[[], str] = utc_timestamp,
    timer: Callable[[], float] = time.perf_counter,
    run_id: str | None = None,
    on_case: Callable[[CaseResult], None] | None = None,
) -> EvaluationRun:
    if not selected or any(case not in dataset.concepts for case in selected):
        raise ValueError("Select at least one concept from the dataset")
    if len({case.id for case in selected}) != len(selected):
        raise ValueError("Selected concept IDs must be unique")
    expand_prompt = get_expand_prompt(configuration.expand_prompt_version)
    started_at = timestamp()
    results = []
    for case in selected:
        result = CaseResult(case=case.model_copy(), started_at=timestamp())
        try:
            # A fresh registry for every case prevents first-seen descriptions and
            # earlier generated concepts from influencing subsequent cases.
            provider = provider_factory()
            if isinstance(provider, OllamaKnowledgeProvider) and (
                provider.expand_prompt_version != configuration.expand_prompt_version
                or provider.expand_prompt != expand_prompt
            ):
                raise ValueError("Evaluation configuration and provider expansion prompts must match")
            if isinstance(provider, OllamaKnowledgeProvider) and provider.concept_normalization != configuration.concept_normalization:
                raise ValueError("Evaluation configuration and provider concept normalization modes must match")
            for operation in ("resolve", "expand"):
                started = timer()
                normalization = NormalizationCounts()
                with capture_inference(normalization) as measurements:
                    try:
                        if operation == "resolve":
                            result.resolved = await provider.resolve(case.label)
                        else:
                            fragment = await provider.expand(result.resolved.id)
                            result.concepts = [EvaluatedConcept(node=node) for node in fragment.nodes]
                            result.relationships = [EvaluatedRelationship(edge=edge) for edge in fragment.edges]
                    except Exception as error:
                        result.operations.append(OperationResult(
                            operation=operation, status="failed", elapsed_seconds=timer() - started,
                            inference=list(measurements), error_type=type(error).__name__, error=str(error),
                            normalization=normalization,
                            status_code=getattr(error, "status_code", None),
                        ))
                        raise
                    else:
                        result.operations.append(OperationResult(
                            operation=operation, status="success", elapsed_seconds=timer() - started,
                            inference=list(measurements),
                            normalization=normalization,
                        ))
        except Exception as error:
            result.status = "failed"
            result.error_type = type(error).__name__
            result.error = str(error)
        results.append(result)
        if on_case is not None:
            on_case(result)
    return EvaluationRun(
        run_id=run_id or uuid.uuid4().hex, started_at=started_at, finished_at=timestamp(),
        configuration=configuration.model_copy(deep=True), dataset=dataset.model_copy(deep=True),
        dataset_sha256=hash_json(dataset.model_dump()),
        prompt_hashes={name: hashlib.sha256(prompt.encode("utf-8")).hexdigest() for name, prompt in {
            "system": SYSTEM_PROMPT, "search": SEARCH_PROMPT, "expand": expand_prompt,
        }.items()},
        schema_hashes={"search": hash_json(SearchResponse.model_json_schema()),
                       "expand": hash_json(ExpansionResponse.model_json_schema())},
        results=results,
    )
