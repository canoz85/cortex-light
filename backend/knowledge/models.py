from pydantic import BaseModel, Field


class KnowledgeNode(BaseModel):
    id: str
    label: str
    description: str


class KnowledgeEdge(BaseModel):
    id: str
    sourceId: str
    targetId: str
    label: str


class KnowledgeFragment(BaseModel):
    nodes: list[KnowledgeNode] = Field(default_factory=list)
    edges: list[KnowledgeEdge] = Field(default_factory=list)
