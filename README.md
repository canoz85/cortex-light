# CortexLight

A visual-first, local-first experiment for exploring information spaces.

```sh
npm install
npm run dev
```

Run `npm run build` to create a production build, or `npm run preview` to preview it locally.

Run `npm test` for the test suite. The production build also runs TypeScript checks.

The frontend uses its local provider by default. To use the Python knowledge API, first follow the setup in [backend/README.md](backend/README.md), then start the backend in one PowerShell window:

```powershell
cd backend
.\.venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

In another window at the repository root, start Vite with the remote provider:

```powershell
$env:VITE_KNOWLEDGE_PROVIDER = 'remote'
npm run dev
```

Use `static` or omit `VITE_KNOWLEDGE_PROVIDER` to use the default local dataset. Vite proxies `/api` to `http://127.0.0.1:8000` during development; a production deployment must provide its own same-origin `/api` proxy. Remote request failures are shown in the existing search and expansion feedback and do not switch providers. The backend's static sample is smaller than the frontend static dataset.

## Runtime graph

`createGraphStore(initial)` in `src/graphStore.ts` owns the runtime graph independently of the sample in `src/graph.ts`. `getGraph()` returns a copy, and `addNode(node)`, `addEdge(edge)`, and `merge({ nodes, edges })` return the entities actually added. Identical IDs and contents are ignored; conflicting IDs or edges with missing endpoints throw before any part of the fragment is applied. `subscribe(listener)` reports added fragments and returns an unsubscribe function.

`createSimulation(graph)` owns the mutable particle state, pins, parameters, and accumulated time. Its `addGraph(fragment)` method validates and incorporates additions without replacing existing particles or resetting the simulation. New particles start at their visual coordinates and those coordinates are also used by `resetLayout()`.

The app starts with an empty store, subscribes the existing simulation to additions, and reads the current graph for rendering and interaction. Search for a concept and select a result to add it near the camera center; the first appears at the center. Click a node to load its direct connections; dragging a node moves it without expanding it.

## Knowledge providers

`KnowledgeNode`, `KnowledgeEdge`, and `KnowledgeFragment` in `src/knowledge.ts` represent semantic data without visual or physical properties. The asynchronous `KnowledgeProvider` interface exposes `search(query)` and `expand(nodeId)`, each returning a fragment.

`StaticKnowledgeProvider` in `src/staticKnowledgeProvider.ts` uses the local sample dataset. Search matches case-insensitive substrings of concept labels after trimming whitespace and returns nodes without edges; an empty query returns an empty fragment. Expansion returns the requested node, all direct incoming and outgoing edges, and their endpoints. Unknown IDs return an empty fragment. Results are copies with stable IDs and can be modified by callers without changing later results.

`RemoteKnowledgeProvider` in `src/remoteKnowledgeProvider.ts` uses the same interface through the backend API. It validates responses and applies a 150-second timeout to each request, including the response body. The backend can optionally use a local Ollama model; its generated concepts and relationships are not externally verified. See [backend/README.md](backend/README.md) for configuration and limitations.

`createExploration` in `src/exploration.ts` coordinates the provider and runtime graph without React or Canvas. It converts semantic nodes to visual nodes, places newly discovered nodes deterministically around the expanded particle's current world position, and tracks unexplored, loading, expanded, and failed states. Concurrent requests for the same node share a request; failed expansions can be retried by clicking the node again. Existing visual properties and simulation state are preserved. Expansion is manual and does not persist between sessions.
