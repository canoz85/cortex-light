import os
from typing import Annotated

from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse

from config import raw_logging_enabled, validate_concept_normalization, validate_context_representation, validate_expansion_mode
from knowledge.models import GraphContext, KnowledgeFragment, KnowledgeNode, ResolveRequest
from providers.base import KnowledgeProvider, KnowledgeProviderError
from providers.ollama_provider import OllamaKnowledgeProvider, get_expand_prompt
from providers.static_provider import StaticKnowledgeProvider


def create_provider() -> KnowledgeProvider:
    expand_prompt_version = os.getenv("CORTEXLIGHT_EXPAND_PROMPT_VERSION", "v1")
    get_expand_prompt(expand_prompt_version)
    concept_normalization = validate_concept_normalization(os.getenv("CORTEXLIGHT_CONCEPT_NORMALIZATION", "strict"))
    expansion_mode = validate_expansion_mode(os.getenv("CORTEXLIGHT_EXPANSION_MODE", "context-free"))
    context_representation = validate_context_representation(os.getenv("CORTEXLIGHT_CONTEXT_REPRESENTATION", "original"))
    mode = os.getenv("CORTEXLIGHT_KNOWLEDGE_PROVIDER", "static")
    if mode == "static":
        return StaticKnowledgeProvider()
    if mode == "ollama":
        temperature = os.getenv("OLLAMA_TEMPERATURE")
        seed = os.getenv("OLLAMA_SEED")
        return OllamaKnowledgeProvider(
            base_url=os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434"),
            model=os.getenv("OLLAMA_MODEL", ""),
            timeout_seconds=float(os.getenv("OLLAMA_TIMEOUT_SECONDS", "120")),
            log_raw_llm=raw_logging_enabled(),
            temperature=float(temperature) if temperature is not None else None,
            seed=int(seed) if seed is not None else None,
            expand_prompt_version=expand_prompt_version,
            concept_normalization=concept_normalization,
            expansion_mode=expansion_mode,
            context_representation=context_representation,
        )
    raise ValueError(f"Unknown knowledge provider: {mode}")


app = FastAPI(title="CortexLight Knowledge API")
_provider = create_provider()


@app.exception_handler(KnowledgeProviderError)
async def provider_error(_request: Request, error: KnowledgeProviderError) -> JSONResponse:
    return JSONResponse(status_code=error.status_code, content={"detail": str(error)})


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


@app.post("/api/knowledge/expand/{nodeId}", response_model=KnowledgeFragment)
async def expand_with_context(
    nodeId: str, body: GraphContext, provider: Annotated[KnowledgeProvider, Depends(get_provider)]
) -> KnowledgeFragment:
    if body.anchor.id != nodeId:
        raise KnowledgeProviderError("Context anchor does not match requested node", 422)
    return await provider.expand(nodeId, body)


@app.post("/api/knowledge/resolve", response_model=KnowledgeNode)
async def resolve(
    body: ResolveRequest, provider: Annotated[KnowledgeProvider, Depends(get_provider)]
) -> KnowledgeNode:
    return await provider.resolve(body.query)
