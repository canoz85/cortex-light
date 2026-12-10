from evaluation.models import EvaluationRun


def metric(verdicts: list[str]) -> dict:
    positive = verdicts.count("yes")
    negative = verdicts.count("no")
    reviewed = positive + negative
    return {"value": positive / reviewed if reviewed else None, "reviewed": reviewed,
            "positive": positive, "negative": negative, "unreviewed": verdicts.count("unreviewed")}


def summarize(run: EvaluationRun) -> dict:
    relevance, correctness, direction = [], [], []
    normalized_concepts = sum(operation.normalization.normalized_concepts
                              for case in run.results for operation in case.operations)
    enriched_descriptions = sum(operation.normalization.enriched_descriptions
                                for case in run.results for operation in case.operations)
    for result in run.results:
        if result.status != "success":
            continue
        for concept in result.concepts:
            # The requested anchor is input, not an independently proposed candidate.
            if result.resolved is None or concept.node.id != result.resolved.id:
                relevance.append(concept.annotation.relevance)
        for relationship in result.relationships:
            correctness.append(relationship.annotation.correctness)
            direction.append(relationship.annotation.direction_correctness)
    return {
        "run_id": run.run_id,
        "counts": {"cases": len(run.results), "successful": sum(case.status == "success" for case in run.results),
                   "failed": sum(case.status == "failed" for case in run.results), "discovered_concepts": len(relevance)},
        "normalization": {"normalized_concepts": normalized_concepts, "enriched_descriptions": enriched_descriptions},
        "metrics": {"concept_relevance": metric(relevance), "relationship_correctness": metric(correctness),
                    "direction_correctness": metric(direction)},
    }
