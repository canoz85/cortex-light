from pydantic import BaseModel, Field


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
