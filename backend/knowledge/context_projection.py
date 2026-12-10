from typing import TypedDict

from knowledge.models import GraphContext


class SemanticConcept(TypedDict):
    label: str
    description: str


class SemanticRelationship(TypedDict):
    source: str
    label: str
    target: str


class SemanticContext(TypedDict):
    anchor: SemanticConcept
    relatedConcepts: list[SemanticConcept]
    relationships: list[SemanticRelationship]


def project_semantic_context(context: GraphContext) -> SemanticContext:
    """Preserve context order and direction while omitting internal identifiers."""
    labels = {node.id: node.label for node in [context.anchor, *context.relatedConcepts]}
    relationships: list[SemanticRelationship] = []
    for edge in context.relationships:
        if edge.sourceId not in labels or edge.targetId not in labels:
            raise ValueError(f"Context relationship {edge.id} has an unresolved endpoint")
        relationships.append({"source": labels[edge.sourceId], "label": edge.label, "target": labels[edge.targetId]})
    return {
        "anchor": {"label": context.anchor.label, "description": context.anchor.description},
        "relatedConcepts": [{"label": node.label, "description": node.description} for node in context.relatedConcepts],
        "relationships": relationships,
    }
