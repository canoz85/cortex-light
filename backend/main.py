from typing import Annotated

from fastapi import Depends, FastAPI

from knowledge.models import KnowledgeFragment
from providers.base import KnowledgeProvider
from providers.static_provider import StaticKnowledgeProvider

app = FastAPI(title="CortexLight Knowledge API")
_provider: KnowledgeProvider = StaticKnowledgeProvider()


def get_provider() -> KnowledgeProvider:
    return _provider


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/knowledge/search", response_model=KnowledgeFragment)
async def search(
    provider: Annotated[KnowledgeProvider, Depends(get_provider)], q: str = ""
) -> KnowledgeFragment:
    return await provider.search(q)


@app.get("/api/knowledge/expand/{nodeId}", response_model=KnowledgeFragment)
async def expand(
    nodeId: str, provider: Annotated[KnowledgeProvider, Depends(get_provider)]
) -> KnowledgeFragment:
    return await provider.expand(nodeId)
