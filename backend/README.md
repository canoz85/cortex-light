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

Resolution reuses an existing normalized-label identity or registers the exact requested label. New registrations have `description: ""`, explicitly meaning unavailable, and no relationships. It performs no inference. The static provider can expand a registered label to the node itself with no edges. Ollama uses the same normalized-label hash and in-memory registry as generated candidates, so the returned ID supports subsequent inference through `/api/knowledge/expand/{nodeId}`. First-seen labels and descriptions remain stable, including an initially empty description. Registration shares the existing process-local lifetime and single-worker limitation; it is not persisted.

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

### Ollama observability and generation options

The server logs the operation, model, inference duration, and available `prompt_eval_count` and `eval_count` token statistics. Schema and semantic validation failures are logged as structured details without model input values by default.

Set `CORTEXLIGHT_LOG_RAW_LLM=true` to additionally log the complete system prompt, user prompt, and raw Ollama response. Raw logging is disabled by default; when enabled, logs can contain search queries, concept descriptions, and generated content. Accepted boolean values are `true`/`false`, `1`/`0`, `yes`/`no`, and `on`/`off` (case-insensitive).

Set `OLLAMA_TEMPERATURE` to a non-negative finite number and/or `OLLAMA_SEED` to an integer to send those generation options to Ollama. Unset options are omitted, so Ollama retains its model defaults. For example:

```powershell
$env:CORTEXLIGHT_LOG_RAW_LLM = 'true'
$env:OLLAMA_TEMPERATURE = '0.2'
$env:OLLAMA_SEED = '42'
```
