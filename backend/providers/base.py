from typing import Protocol

from knowledge.models import KnowledgeFragment


class KnowledgeProvider(Protocol):
    async def search(self, query: str) -> KnowledgeFragment: ...

    async def expand(self, node_id: str) -> KnowledgeFragment: ...
