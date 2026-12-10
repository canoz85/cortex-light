from pydantic import BaseModel, ConfigDict, Field, model_validator


class KnowledgeNode(BaseModel):
    id: str
    label: str
    description: str


class ResolveRequest(BaseModel):
    query: str = Field(min_length=1, pattern=r"\S")


class KnowledgeEdge(BaseModel):
    id: str
    sourceId: str
    targetId: str
    label: str


class KnowledgeFragment(BaseModel):
    nodes: list[KnowledgeNode] = Field(default_factory=list)
    edges: list[KnowledgeEdge] = Field(default_factory=list)


class ContextNode(KnowledgeNode):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: str = Field(min_length=1, pattern=r"\S")
    label: str = Field(min_length=1, pattern=r"\S")


class ContextEdge(KnowledgeEdge):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: str = Field(min_length=1, pattern=r"\S")
    sourceId: str = Field(min_length=1, pattern=r"\S")
    targetId: str = Field(min_length=1, pattern=r"\S")
    label: str = Field(min_length=1, pattern=r"\S")


class GraphContext(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    anchor: ContextNode
    relatedConcepts: list[ContextNode]
    relationships: list[ContextEdge]

    @model_validator(mode="after")
    def validate_neighborhood(self):
        nodes = [self.anchor, *self.relatedConcepts]
        ids = {node.id for node in nodes}
        if len(ids) != len(nodes):
            raise ValueError("Context concept IDs must be unique")
        edge_ids = set()
        for edge in self.relationships:
            if edge.id in edge_ids:
                raise ValueError("Context relationship IDs must be unique")
            edge_ids.add(edge.id)
            if edge.sourceId not in ids or edge.targetId not in ids:
                raise ValueError("Context relationship has an unknown endpoint")
            if self.anchor.id not in (edge.sourceId, edge.targetId):
                raise ValueError("Context relationships must touch the anchor")
        connected = {endpoint for edge in self.relationships for endpoint in (edge.sourceId, edge.targetId)}
        if any(node.id not in connected for node in self.relatedConcepts):
            raise ValueError("Context concepts must be direct neighbors")
        return self
