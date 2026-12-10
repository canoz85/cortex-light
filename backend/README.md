# CortexLight Python backend

The backend is independent of the frontend and defaults to a small static knowledge dataset. It requires Python 3.10 or newer.

From PowerShell in the repository root, create a virtual environment and install the dependencies:

```powershell
py -3.12 -m venv backend\.venv
.\backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
```

Start the development server on the loopback interface:

```powershell
cd backend
.\.venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

In a separate PowerShell window, run the backend tests from the repository root:

```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest -q tests
```

The API provides `GET /api/health`, `GET /api/knowledge/search?q=...`, and `GET /api/knowledge/expand/{nodeId}`. Search trims whitespace and matches concept labels case-insensitively; expansion includes direct incoming and outgoing relationships and their endpoints. Empty or unknown searches and unknown node IDs return empty fragments. No CORS middleware is enabled. To use the API with the frontend, select the remote provider and run Vite's same-origin development proxy as described in the [root README](../README.md).

Routes receive the asynchronous `KnowledgeProvider` contract through the `get_provider` FastAPI dependency. The default implementation is `StaticKnowledgeProvider`; another provider can be supplied by overriding that dependency.

### Requested-concept registration

`POST /api/knowledge/resolve` accepts `{"query": "Requested concept"}` and returns a single `KnowledgeNode` with `id`, `label`, and `description`. Empty or whitespace-only labels return HTTP 422. The provider contract now includes `resolve(query) -> KnowledgeNode`; search and expansion response contracts are unchanged.

Resolution reuses an existing normalized-label identity or registers the exact requested label. New registrations have `description: ""`, explicitly meaning unavailable, and no relationships. It performs no inference. The static provider can expand a registered label to the node itself with no edges. Ollama uses the same normalized-label hash and in-memory registry as generated candidates, so the returned ID supports subsequent inference through `/api/knowledge/expand/{nodeId}`. First-seen labels and non-empty descriptions remain stable. Strict mode also preserves empty descriptions; enriched mode can fill an empty anchor description during expansion. Registration shares the existing process-local lifetime and single-worker limitation; it is not persisted.

The frontend submits searches only through Enter or Search, then uses this endpoint when adding the requested concept. Candidate insertion and requested-concept insertion do not trigger expansion. No semantic prompts were changed for registration.

## Ollama provider

Ollama output is generated knowledge and is **not externally verified**. The application may show incorrect or invented concepts and relationships. The in-memory registry is shared by requests served by one backend process, not isolated per browser. Restarting the process clears it; multiple worker processes do not share a registry. Use one worker for a consistent exploration session.

Install and start Ollama separately, and make sure the desired chat model is available locally. From the repository root, start the backend with:

```powershell
cd backend
$env:CORTEXLIGHT_KNOWLEDGE_PROVIDER = 'ollama'
$env:OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
$env:OLLAMA_MODEL = 'llama3.1:latest'
$env:OLLAMA_TIMEOUT_SECONDS = '120'
.\.venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000
```

`CORTEXLIGHT_KNOWLEDGE_PROVIDER` defaults to `static`; `OLLAMA_MODEL` is required for `ollama`. The base URL and timeout default to the values above. Start the frontend separately with `VITE_KNOWLEDGE_PROVIDER=remote` as described in the root README. The frontend timeout is 150 seconds; if the backend timeout is increased beyond that, a corresponding frontend timeout adjustment is needed.

In another PowerShell window, verify search and then expand a returned ID:

```powershell
$result = Invoke-RestMethod 'http://127.0.0.1:8000/api/knowledge/search?q=reinforcement%20learning'
$result | ConvertTo-Json -Depth 10
$nodeId = $result.nodes[0].id
Invoke-RestMethod "http://127.0.0.1:8000/api/knowledge/expand/$nodeId" | ConvertTo-Json -Depth 10
```

The provider sends non-streaming `/api/chat` requests with a JSON Schema in `format`. Search asks for up to five concepts; expansion asks for up to five directly related concepts and directed relationships. The model supplies labels and descriptions, not IDs. Python validates the response and constructs IDs from normalized labels and relationship fields; the registry keeps first-seen descriptions and relationship labels. Invalid responses fail without partial registry updates. Inference model and duration are logged. Unavailable servers or models, timeouts, and malformed results return API error details; there is no static fallback.

### Versioned expansion prompts (Phase 7.3.1)

`CORTEXLIGHT_EXPAND_PROMPT_VERSION` selects the expansion template: `v1` (the default) preserves the original prompt verbatim; `v2` uses more explicit instructions about specificity, meaningful statements, semantic direction, and omitting uncertain relationships. Set it before starting the backend:

```powershell
$env:CORTEXLIGHT_EXPAND_PROMPT_VERSION = 'v2'
```

Only the exact lowercase values `v1` and `v2` are accepted. Empty values, other versions, capitalization changes, and surrounding whitespace raise a configuration error at startup, including with the static provider. The static provider performs no inference and does not use the template. Restart the backend after changing the variable. Direct Python callers can pass `expand_prompt_version="v2"` to `OllamaKnowledgeProvider`; its default remains `"v1"`.

Both versions permit the anchor at either endpoint, with no minimum number of incoming or outgoing relationships. V2 adds no concept-specific examples. System and search prompts, structured output schemas, generation options, identity construction, and response validation are unchanged. V2 still generates unverified knowledge; its instructions do not guarantee correctness or improved quality. There are no extra inference calls, retrieval, embeddings, or conversation history.

### Anchor enrichment and concept normalization (Phase 7.3.3)

`CORTEXLIGHT_CONCEPT_NORMALIZATION` accepts exactly `strict` or `enriched`. The default is `strict` for experimental backward compatibility: an anchor repeated in the generated concepts list still fails as a self-referencing concept, and first-seen descriptions remain unchanged. Invalid values (including capitalization or surrounding whitespace) fail at startup, including with the static provider. Set the mode before starting the server and restart after changing it:

```powershell
$env:CORTEXLIGHT_CONCEPT_NORMALIZATION = 'enriched'
```

Direct Python callers can pass `concept_normalization="enriched"` to `OllamaKnowledgeProvider`; it defaults to `"strict"`. Static knowledge is unaffected by the selected mode.

In enriched mode, the provider recognizes the anchor using the existing NFKC, whitespace, case-folding, and hash identity rules. It reuses the canonical label and ID, returns the anchor only once, and fills an empty description from a non-empty generated description. Existing non-empty descriptions win, even if the model proposes something different. A repeated anchor is not a new discovery. Other generated concepts retain existing first-seen behavior. Search and resolution do not perform enrichment.

Nodes, descriptions, and edges are staged together. Nothing is committed if any part fails validation. Duplicate concepts within one response (including conflicting duplicate anchor definitions), duplicate relationships, true self-loop edges, unknown endpoints, and relationships between two non-anchor concepts remain invalid. Committed anchor normalizations and description enrichments are logged separately from inference, without description contents unless raw logging is enabled.

V1/V2 prompts, model parameters, generated-response schemas, and the API fragment contract (`nodes`, `edges`) are unchanged. The five-item concepts limit still includes any repeated anchor, so a response containing the anchor has room for four additional concepts. Enrichment adds no inference calls and performs no external verification. An accepted description is still generated, unverified knowledge, and an existing non-empty description is never corrected automatically.

### Context-aware expansion (Phase 8.2)

`CORTEXLIGHT_EXPANSION_MODE` accepts `context-free` (default) or `context-aware`. To send the current graph neighborhood from the remote frontend, also set `VITE_CORTEXLIGHT_EXPANSION_MODE` to `context-aware` before starting Vite:

```powershell
# Backend shell
$env:CORTEXLIGHT_EXPANSION_MODE = 'context-aware'
# Frontend shell, before starting Vite
$env:VITE_CORTEXLIGHT_EXPANSION_MODE = 'context-aware'
```

Restart both processes after changing these settings. The default frontend continues to use the existing GET request, and the default backend uses the existing selected V1/V2 prompt unchanged. Context-aware frontend requests use POST `/api/knowledge/expand/{nodeId}` with `{ "anchor": ..., "relatedConcepts": [...], "relationships": [...] }`. The context contains semantic IDs, labels, descriptions, and directed edges from the graph snapshot taken when expansion starts; visual and history data are excluded. The legacy GET endpoint remains supported. If the backend is context-aware but receives GET, it uses an empty neighborhood; if it is context-free, a valid POST context is validated but omitted from the original prompt.

The backend validates the context structure, anchor, unique IDs, one-hop endpoints, and Ollama registry identities and existing relationships before inference without changing the registry. Empty stale descriptions are accepted; non-empty conflicting descriptions are rejected. Context-aware generation uses `CONTEXT_EXPAND_PROMPT_V1`, a separate versioned template, and sends the context as JSON data. The model is asked to treat existing knowledge as unverified, avoid repeated relationships and unsupported assumptions, and include existing endpoint concepts in the response's concepts list when suggesting new relationships. Existing output schemas, anchor-only relationship validation, normalization, identities, and model options remain in force. Avoiding repeats is an instruction, not an additional semantic filter. Generated knowledge and supplied context remain unverified.

The provider logs the selected mode and counts of context concepts and relationships. Context must match the current backend process registry, so a frontend graph retained across a backend restart or routed to another worker can be rejected; restart the exploration or use a consistent backend process. The evaluation CLI's existing `run` command remains a context-free baseline; its separate [`paired` command](evaluation/README.md#controlled-paired-context-evaluation-phase-83) evaluates both modes against fixed seed graphs.

### Semantic context projection (Phase 8.4)

`CORTEXLIGHT_CONTEXT_REPRESENTATION` selects `original` (default) or `semantic` for context-aware model requests. Set it before starting the backend:

```powershell
$env:CORTEXLIGHT_CONTEXT_REPRESENTATION = 'semantic'
```

The semantic representation preserves anchor and neighbor labels and descriptions, maps each directed edge's endpoint IDs to canonical context labels, and includes only `source`, `label`, and `target` for relationships. It preserves context ordering and rejects unresolved endpoints. Internal IDs remain in API transport and registry validation, but are omitted from model-facing context. This setting does not alter context-free requests, the prompts, model response schemas, or graph validation. `original` preserves the previous ID-bearing JSON. Only exact lowercase values are accepted. The representation controls context serialization; it does not verify generated knowledge.

### Ollama observability and generation options

The server logs the operation, model, inference duration, and available `prompt_eval_count` and `eval_count` token statistics. Schema and semantic validation failures are logged as structured details without model input values by default.

Set `CORTEXLIGHT_LOG_RAW_LLM=true` to additionally log the complete system prompt, user prompt, and raw Ollama response. Raw logging is disabled by default; when enabled, logs can contain search queries, concept descriptions, and generated content. Accepted boolean values are `true`/`false`, `1`/`0`, `yes`/`no`, and `on`/`off` (case-insensitive).

The [evaluation CLI](evaluation/README.md#raw-prompt-and-response-logging) honors the same setting and displays provider logs on stderr without requiring Uvicorn. Received raw responses are logged before parsing and schema/semantic validation, including rejected responses; raw logging does not change evaluation artifacts or validation rules.

Set `OLLAMA_TEMPERATURE` to a non-negative finite number and/or `OLLAMA_SEED` to an integer to send those generation options to Ollama. Unset options are omitted, so Ollama retains its model defaults. For example:

```powershell
$env:CORTEXLIGHT_LOG_RAW_LLM = 'true'
$env:OLLAMA_TEMPERATURE = '0.2'
$env:OLLAMA_SEED = '42'
```

## Baseline evaluation

The independent [evaluation framework](evaluation/README.md) resolves and expands a versioned concept dataset through the existing provider, writes a separate JSON artifact for each run, and supports manual annotations and reviewed-only quality metrics. Run `python -m evaluation --help` from `backend` using its virtual environment. It does not run another LLM as a judge or send evaluation annotations to the production API.
