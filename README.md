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

`createGraphStore(initial)` in `src/graphStore.ts` owns the runtime graph independently of the sample in `src/graph.ts`. `getGraph()` returns a copy, and `addNode(node)`, `addEdge(edge)`, and `merge({ nodes, edges })` return changed nodes (new or enriched) and newly added edges. Identical IDs and contents are ignored. An existing node's empty description can be filled with a nonblank description when its ID, canonical label, and all visual fields agree. Stale empty descriptions are ignored; different non-empty descriptions, other identity conflicts, and edges with missing endpoints throw before any part of the fragment is applied. Repeated enrichment is idempotent. `subscribe(listener)` reports changed fragments and returns an unsubscribe function.

`createSimulation(graph)` owns the mutable particle state, pins, parameters, and accumulated time. Its `addGraph(fragment)` method validates and incorporates additions and description updates without replacing existing particles or resetting the simulation. Enrichment never adds duplicate particles or springs, moves nodes, or changes reset coordinates. New particles start at their visual coordinates and those coordinates are also used by `resetLayout()`.

The app starts with an empty store, subscribes the existing simulation to additions, and reads the current graph for rendering and interaction. Search for a concept and select a result to add it near the camera center; the first appears at the center. Click a node to load its direct connections; dragging a node moves it without expanding it.

## Search experience

Typing edits the search field. Press Enter or click **Search** to submit a nonempty, trimmed query. Concurrent submissions of the same trimmed query share one request. The UI shows loading feedback, disables duplicate submissions for that query, and lets a different query supersede it. A submission version prevents older successes, failures, or pending additions from changing the current results or adding an obsolete node. Failed searches show the service error and a **Retry search** action.

Results separate the **Requested concept** from **Alternative concept candidates**. Add the requested label even if search returns only alternatives or no candidates. This calls the provider's `resolve(query)` operation before adding the returned node; it does not expand relationships. Existing identities and descriptions are reused. Unknown labels are registered by the active provider with an empty description, shown as **No description available**. Registration failures leave the Add action available for retry. Static registrations have no relationships; Ollama registrations can generate relationships on a later graph-node click.

With backend `CORTEXLIGHT_CONCEPT_NORMALIZATION=enriched`, expansion can also fill an empty anchor description while reusing its identity and canonical label. The selected details panel refreshes without adding another concept or history visit, changing the selection, or resetting visual state. Strict mode remains the backend default. Generated descriptions remain unverified; see [backend configuration](backend/README.md#anchor-enrichment-and-concept-normalization-phase-733).

## Visual experience

Nodes use bounded screen-space cores and restrained halos. Labels stay at 12 CSS pixels: unselected graphs show collision-filtered node labels from zoom 0.8 and relationship labels from zoom 1.15. Selecting a node keeps its label and direct incoming/outgoing neighbor labels visible at every zoom while suppressing unrelated labels. Canvas text is shortened to fit; the selected concept's full label and description appear in a scrollable HTML panel alongside its authoritative exploration state and unique connected concept count.

Relationship labels show only the relationship phrase. Arrowheads point toward targets; selected relationships are drawn above the background network. Deterministic label placement tries multiple positions around nodes and edges. Optional labels are omitted when they cannot fit; required neighborhood labels may overlap in extremely dense layouts. Offscreen nodes are not labeled.

Dashed rings indicate unexplored nodes, rotating partial rings indicate loading, solid green-tinted rings indicate expanded nodes, and warm dotted rings with a small cross indicate failures. The details panel and legend provide text equivalents. The knowledge notice warns that LLM-generated concepts and relationships are unverified; the existing API does not provide per-node provenance.

**Fit to View** frames current simulation positions with padding for visible panels. It safely handles empty and single-node graphs and never moves particles or runs automatically after expansion. Very large graphs may fit below the usual manual zoom minimum; wheel zoom can return smoothly from that scale. Graph motion continues after fitting unless paused.

## Exploration history

The compact history bar records successful concept additions and intentional graph-node selections by stable node ID. Each visit stores `visitedAt` as milliseconds since the Unix epoch; the label and local visit time appear in the entry tooltip. Consecutive visits to the current concept are ignored without changing its original timestamp. Non-consecutive revisits remain separate entries. Hovering, dragging, deselecting, search results, and automatic graph additions do not create visits. The Physics playground starts collapsed.

Use **Back**, **Forward**, or a concept label to move the history cursor. The current entry and its position are highlighted; long histories scroll horizontally within one fixed-height bar. Navigation selects an existing graph node and centers the camera at its current simulation position, preserving the current zoom. It never searches, resolves, expands, removes nodes, or resets physics. A different intentional visit after moving backward replaces the forward branch; selecting the current concept leaves that branch intact. Clicking the graph node itself still uses normal manual expansion and retry behavior.

`createExplorationHistory({ now? })` in `src/explorationHistory.ts` owns the session's visit sequence and cursor independently of React, graph storage, simulation, and providers. It exposes `visit`, `back`, `forward`, `goTo(index)`, defensive `getSnapshot()` copies, and `getPath()`. The current path includes entries through the cursor and excludes the forward branch, ready for future context-aware request composition. No history is sent to providers or the LLM. Timestamps do not change during navigation, and the injectable clock supports deterministic tests.

History is in memory for the mounted application session and is cleared on reload. It records visits, not snapshots of past graph layouts or camera zooms. Historical navigation also supersedes a pending requested-concept insertion so its response cannot replace the historical selection; an independent pending search may still finish normally.

## Knowledge providers

`KnowledgeNode`, `KnowledgeEdge`, and `KnowledgeFragment` in `src/knowledge.ts` represent semantic data without visual or physical properties. The asynchronous `KnowledgeProvider` interface exposes `search(query)` and `expand(nodeId)`, each returning a fragment, plus `resolve(query)`, returning one registered `KnowledgeNode`. An empty `description` explicitly means unavailable. Provider implementations own identity creation and registration; the UI never constructs IDs.

Exploration builds a detached one-hop graph context at expansion request time and supplies it as an optional second argument to `expand`. Incoming and outgoing edges retain their direction. Remote providers send it only when `VITE_CORTEXLIGHT_EXPANSION_MODE=context-aware`; the default remains the original GET request. The backend has its own matching mode setting. See [context-aware configuration](backend/README.md#context-aware-expansion-phase-82) for setup and registry limitations.

`StaticKnowledgeProvider` in `src/staticKnowledgeProvider.ts` uses the local sample dataset. Search matches case-insensitive substrings of concept labels after trimming whitespace and returns nodes without edges; an empty query returns an empty fragment. Expansion returns the requested node, all direct incoming and outgoing edges, and their endpoints. Unknown IDs return an empty fragment. Results are copies with stable IDs and can be modified by callers without changing later results.

`RemoteKnowledgeProvider` in `src/remoteKnowledgeProvider.ts` uses the same interface through the backend API. It validates responses and applies a 150-second timeout to each request, including the response body. The backend can optionally use a local Ollama model; its generated concepts and relationships are not externally verified. See [backend/README.md](backend/README.md) for configuration and limitations.

`createExploration` in `src/exploration.ts` coordinates the provider and runtime graph without React or Canvas. It converts semantic nodes to visual nodes, places newly discovered nodes deterministically around the expanded particle's current world position, and tracks unexplored, loading, expanded, and failed states. Concurrent searches and resolutions share requests by trimmed query; expansions share requests by node ID. Pending entries are released on success or failure, permitting retry. Failed expansions can be retried by clicking the node again. Existing visual properties and simulation state are preserved. Expansion is manual and does not persist between sessions.
