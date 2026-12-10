from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from knowledge.models import KnowledgeEdge, KnowledgeNode

Verdict = Literal["unreviewed", "yes", "no"]


class EvaluationModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class DatasetConcept(EvaluationModel):
    id: str = Field(min_length=1, pattern=r"\S")
    label: str = Field(min_length=1, pattern=r"\S")


class Dataset(EvaluationModel):
    version: str = Field(min_length=1)
    concepts: list[DatasetConcept] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_concepts(self):
        if len({item.id for item in self.concepts}) != len(self.concepts):
            raise ValueError("Dataset concept IDs must be unique")
        if len({item.label.strip().casefold() for item in self.concepts}) != len(self.concepts):
            raise ValueError("Dataset concept labels must be unique")
        return self


class RunConfiguration(EvaluationModel):
    provider: Literal["ollama", "static", "mock"] = "ollama"
    # Artifacts written before prompt versioning used V1 exclusively.
    expand_prompt_version: Literal["v1", "v2"] = "v1"
    concept_normalization: Literal["strict", "enriched"] = "strict"
    model: str | None = None
    temperature: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    seed: int | None = None
    base_url: str | None = None
    timeout_seconds: float | None = Field(default=None, gt=0, allow_inf_nan=False)


class InferenceMeasurement(EvaluationModel):
    operation: str
    model: str
    duration_seconds: float = Field(ge=0, allow_inf_nan=False)
    token_stats: dict[str, int] = Field(default_factory=dict)

    @model_validator(mode="after")
    def valid_token_counts(self):
        if any(value < 0 for value in self.token_stats.values()):
            raise ValueError("Token statistics must be non-negative")
        return self


class NormalizationCounts(EvaluationModel):
    normalized_concepts: int = Field(default=0, ge=0)
    enriched_descriptions: int = Field(default=0, ge=0)


class OperationResult(EvaluationModel):
    operation: Literal["resolve", "expand"]
    status: Literal["success", "failed"]
    elapsed_seconds: float = Field(ge=0, allow_inf_nan=False)
    inference: list[InferenceMeasurement] = Field(default_factory=list)
    normalization: NormalizationCounts = Field(default_factory=NormalizationCounts)
    error_type: str | None = None
    error: str | None = None
    status_code: int | None = None


class ConceptAnnotation(EvaluationModel):
    relevance: Verdict = "unreviewed"
    reviewer: str = ""
    notes: str = ""


class RelationshipAnnotation(EvaluationModel):
    correctness: Verdict = "unreviewed"
    direction_correctness: Verdict = "unreviewed"
    reviewer: str = ""
    notes: str = ""


class EvaluatedConcept(EvaluationModel):
    node: KnowledgeNode
    annotation: ConceptAnnotation = Field(default_factory=ConceptAnnotation)


class EvaluatedRelationship(EvaluationModel):
    edge: KnowledgeEdge
    annotation: RelationshipAnnotation = Field(default_factory=RelationshipAnnotation)


class CaseResult(EvaluationModel):
    case: DatasetConcept
    started_at: str
    status: Literal["success", "failed"] = "success"
    resolved: KnowledgeNode | None = None
    concepts: list[EvaluatedConcept] = Field(default_factory=list)
    relationships: list[EvaluatedRelationship] = Field(default_factory=list)
    operations: list[OperationResult] = Field(default_factory=list)
    error_type: str | None = None
    error: str | None = None


class EvaluationRun(EvaluationModel):
    schema_version: Literal["1"] = "1"
    run_id: str = Field(pattern=r"^[A-Za-z0-9_-]+$")
    started_at: str
    finished_at: str
    configuration: RunConfiguration
    dataset: Dataset
    dataset_sha256: str
    prompt_hashes: dict[str, str]
    schema_hashes: dict[str, str]
    results: list[CaseResult]
