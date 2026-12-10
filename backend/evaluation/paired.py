import hashlib
import time
import uuid
from collections.abc import Callable
from typing import Literal

from pydantic import Field, model_validator

from evaluation.models import (DatasetConcept, EvaluationModel, EvaluatedConcept, EvaluatedRelationship,
                               NormalizationCounts, OperationResult, RunConfiguration)
from evaluation.report import metric
from evaluation.runner import hash_json, utc_timestamp
from evaluation.telemetry import capture_inference
from knowledge.models import GraphContext, KnowledgeEdge, KnowledgeNode
from providers.ollama_provider import (CONTEXT_EXPAND_PROMPT_V1, SEARCH_PROMPT, SYSTEM_PROMPT,
                                       ExpansionResponse, OllamaKnowledgeProvider, SearchResponse,
                                       get_expand_prompt, identifier, normalized)


class SeedNode(EvaluationModel):
    label: str = Field(min_length=1, max_length=200, pattern=r"\S")
    description: str = Field(min_length=1, max_length=1000, pattern=r"\S")


class SeedEdge(EvaluationModel):
    source: str = Field(min_length=1, max_length=200, pattern=r"\S")
    target: str = Field(min_length=1, max_length=200, pattern=r"\S")
    label: str = Field(min_length=1, max_length=200, pattern=r"\S")


class SeedCase(SeedNode):
    id: str = Field(min_length=1, pattern=r"\S")
    neighbors: list[SeedNode]
    relationships: list[SeedEdge]

    @model_validator(mode="after")
    def valid_graph(self):
        labels = [normalized(node.label) for node in [self, *self.neighbors]]
        if len(set(labels)) != len(labels):
            raise ValueError("Seed concept labels must be unique")
        seen, used = set(), set()
        for edge in self.relationships:
            source, target = normalized(edge.source), normalized(edge.target)
            key = (source, target, normalized(edge.label))
            if source not in labels or target not in labels or source == target or labels[0] not in (source, target):
                raise ValueError("Seed relationships must connect the anchor and a known neighbor")
            if key in seen:
                raise ValueError("Seed relationships must be unique")
            seen.add(key)
            used.update((source, target))
        if set(labels[1:]) - used:
            raise ValueError("Every seed neighbor must be connected to the anchor")
        return self


class ContextDataset(EvaluationModel):
    version: str = Field(min_length=1)
    concepts: list[SeedCase] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_cases(self):
        if len({case.id.casefold() for case in self.concepts}) != len(self.concepts) or len({normalized(case.label) for case in self.concepts}) != len(self.concepts):
            raise ValueError("Seed cases must have unique IDs and labels")
        return self


class ConditionResult(EvaluationModel):
    expansion_mode: Literal["context-free", "context-aware"]
    supplied_context: GraphContext | None = None
    model_context: dict | None = None
    status: Literal["success", "failed"]
    concepts: list[EvaluatedConcept] = Field(default_factory=list)
    relationships: list[EvaluatedRelationship] = Field(default_factory=list)
    operation: OperationResult


class PairedCase(EvaluationModel):
    case: DatasetConcept
    seed_context: GraphContext
    conditions: list[ConditionResult]


class PairedRun(EvaluationModel):
    artifact_type: Literal["context-paired"] = "context-paired"
    schema_version: Literal["1"] = "1"
    run_id: str = Field(pattern=r"^[A-Za-z0-9_-]+$")
    started_at: str
    finished_at: str
    configuration: RunConfiguration
    context_representation: Literal["original", "semantic"] = "original"
    dataset: ContextDataset
    dataset_sha256: str
    prompt_hashes: dict[str, str]
    schema_hashes: dict[str, str]
    results: list[PairedCase]


def make_context(case: SeedCase) -> GraphContext:
    nodes = [KnowledgeNode(id=identifier("concept", normalized(node.label)), label=node.label, description=node.description)
             for node in [case, *case.neighbors]]
    by_label = {normalized(node.label): node for node in nodes}
    edges = []
    for edge in case.relationships:
        source, target = by_label[normalized(edge.source)], by_label[normalized(edge.target)]
        edges.append(KnowledgeEdge(id=identifier("relationship", source.id, target.id, normalized(edge.label)),
                                   sourceId=source.id, targetId=target.id, label=edge.label))
    return GraphContext.model_validate({"anchor": nodes[0].model_dump(),
        "relatedConcepts": [node.model_dump() for node in sorted(nodes[1:], key=lambda n: n.id)],
        "relationships": [edge.model_dump() for edge in sorted(edges, key=lambda e: e.id)]})


def initialize_registry(provider: OllamaKnowledgeProvider, context: GraphContext) -> None:
    if provider._nodes or provider._edges:
        raise ValueError("Paired evaluation requires a fresh provider registry")
    nodes = [context.anchor, *context.relatedConcepts]
    # Seed identities use the same canonical identity and edge rules as the provider.
    provider._nodes = {node.id: KnowledgeNode.model_validate(node.model_dump()) for node in nodes}
    provider._edges = {edge.id: KnowledgeEdge.model_validate(edge.model_dump()) for edge in context.relationships}


async def evaluate_paired(dataset: ContextDataset, selected: list[SeedCase], configuration: RunConfiguration,
                          provider_factory: Callable[[str], OllamaKnowledgeProvider], *,
                          context_representation: Literal["original", "semantic"] = "original",
                          timestamp=utc_timestamp, timer=time.perf_counter, run_id=None, on_case=None) -> PairedRun:
    from config import validate_context_representation
    validate_context_representation(context_representation)
    if not selected or any(case not in dataset.concepts for case in selected) or len({case.id for case in selected}) != len(selected):
        raise ValueError("Select unique cases from the context dataset")
    started_at = timestamp()
    results = []
    for case in selected:
        context = make_context(case)
        conditions = []
        for mode in ("context-free", "context-aware"):
            began = timer()
            normalization = NormalizationCounts()
            measurements = []
            model_contexts = []
            concepts, relationships = [], []
            status, error = "success", None
            supplied_context = None
            try:
                provider = provider_factory(mode)
                if (provider.expansion_mode != mode or provider.concept_normalization != configuration.concept_normalization
                    or provider.context_representation != context_representation
                    or provider.expand_prompt_version != configuration.expand_prompt_version
                    or provider.expand_prompt != get_expand_prompt(configuration.expand_prompt_version)
                    or provider.model != configuration.model or provider.base_url != configuration.base_url
                    or provider.timeout_seconds != configuration.timeout_seconds
                    or provider.options != {k: v for k, v in (("temperature", configuration.temperature), ("seed", configuration.seed)) if v is not None}):
                    raise ValueError("Provider configuration does not match paired evaluation configuration")
                initialize_registry(provider, context)
                with capture_inference(normalization, model_contexts) as measurements:
                    supplied_context = context.model_copy(deep=True) if mode == "context-aware" else None
                    fragment = await provider.expand(context.anchor.id, supplied_context)
                concepts = [EvaluatedConcept(node=node) for node in fragment.nodes]
                relationships = [EvaluatedRelationship(edge=edge) for edge in fragment.edges]
            except Exception as exc:
                status, error = "failed", exc
            operation = OperationResult(operation="expand", status=status, elapsed_seconds=timer() - began,
                inference=list(measurements), normalization=normalization,
                error_type=type(error).__name__ if error else None, error=str(error) if error else None,
                status_code=getattr(error, "status_code", None))
            conditions.append(ConditionResult(expansion_mode=mode, supplied_context=supplied_context,
                model_context=model_contexts[0] if model_contexts else None,
                status=status, concepts=concepts, relationships=relationships, operation=operation))
        result = PairedCase(case=DatasetConcept(id=case.id, label=case.label), seed_context=context, conditions=conditions)
        results.append(result)
        if on_case:
            on_case(result)
    return PairedRun(run_id=run_id or uuid.uuid4().hex, started_at=started_at, finished_at=timestamp(),
        configuration=configuration.model_copy(deep=True), context_representation=context_representation,
        dataset=dataset.model_copy(deep=True), dataset_sha256=hash_json(dataset.model_dump()),
        prompt_hashes={name: hashlib.sha256(prompt.encode("utf-8")).hexdigest() for name, prompt in {
            "system": SYSTEM_PROMPT, "search": SEARCH_PROMPT, "context-free": get_expand_prompt(configuration.expand_prompt_version),
            "context-aware": CONTEXT_EXPAND_PROMPT_V1}.items()},
        schema_hashes={"search": hash_json(SearchResponse.model_json_schema()), "expand": hash_json(ExpansionResponse.model_json_schema())},
        results=results)


def summarize_paired(run: PairedRun) -> dict:
    report = {}
    for mode in ("context-free", "context-aware"):
        novel, repeated, new_concepts, existing_novel = 0, 0, 0, 0
        correctness, direction, durations, prompt_tokens, output_tokens = [], [], [], [], []
        success, failed = 0, 0
        for case in run.results:
            condition = next(item for item in case.conditions if item.expansion_mode == mode)
            for measurement in condition.operation.inference:
                durations.append(measurement.duration_seconds)
                if "prompt_eval_count" in measurement.token_stats:
                    prompt_tokens.append(measurement.token_stats["prompt_eval_count"])
                if "eval_count" in measurement.token_stats:
                    output_tokens.append(measurement.token_stats["eval_count"])
            if condition.status != "success":
                failed += 1
                continue
            success += 1
            seed_nodes = {case.seed_context.anchor.id, *(node.id for node in case.seed_context.relatedConcepts)}
            seed_edges = {(edge.sourceId, edge.targetId, normalized(edge.label)) for edge in case.seed_context.relationships}
            new_concepts += len({node.node.id for node in condition.concepts} - seed_nodes)
            for relationship in condition.relationships:
                edge = relationship.edge
                if (edge.sourceId, edge.targetId, normalized(edge.label)) in seed_edges:
                    repeated += 1
                else:
                    novel += 1
                    existing_novel += int(edge.sourceId in seed_nodes and edge.targetId in seed_nodes)
                    correctness.append(relationship.annotation.correctness)
                    direction.append(relationship.annotation.direction_correctness)
        total = novel + repeated
        report[mode] = {"successful_cases": success, "failed_cases": failed, "novel_relationship_count": novel,
            "repeated_relationship_count": repeated, "repeated_relationship_rate": repeated / total if total else None,
            "new_concept_count": new_concepts, "novel_relationships_involving_existing_concepts": existing_novel,
            "correct_novel_relationship_count": correctness.count("yes"), "novel_relationship_correctness": metric(correctness),
            "novel_relationship_direction_correctness": metric(direction),
            "inference": {"duration_seconds_total": sum(durations) if durations else None, "duration_measurements": len(durations),
                "prompt_tokens_total": sum(prompt_tokens) if prompt_tokens else None, "prompt_token_measurements": len(prompt_tokens),
                "output_tokens_total": sum(output_tokens) if output_tokens else None, "output_token_measurements": len(output_tokens)}}
    return {"run_id": run.run_id, "conditions": report}
