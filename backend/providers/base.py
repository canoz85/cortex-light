from typing import Protocol

from knowledge.models import KnowledgeFragment


class KnowledgeProviderError(Exception):
    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


class KnowledgeProvider(Protocol):
    async def search(self, query: str) -> KnowledgeFragment: ...

    async def expand(self, node_id: str) -> KnowledgeFragment: ...
