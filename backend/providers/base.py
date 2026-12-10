from typing import Protocol

from knowledge.models import GraphContext, KnowledgeFragment, KnowledgeNode


class KnowledgeProviderError(Exception):
    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


class KnowledgeProvider(Protocol):
    async def search(self, query: str) -> KnowledgeFragment: ...

    async def resolve(self, query: str) -> KnowledgeNode: ...

    async def expand(self, node_id: str, context: GraphContext | None = None) -> KnowledgeFragment: ...
