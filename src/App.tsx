import { useEffect, useRef, useState } from 'react'
import type { Camera } from './camera'
import { fitCameraToPoints } from './camera'
import { connectedConceptIds } from './graphView'
import { createExploration, partitionSearchResults } from './exploration'
import type { ExpansionState } from './exploration'
import { createGraphStore } from './graphStore'
import { createInteraction } from './interaction'
import type { Viewport } from './interaction'
import { getScreenPositions, renderGraph } from './renderer'
import { createSimulation, defaultSimulationParameters } from './simulation'
import type { Simulation, SimulationParameters } from './simulation'
import { createKnowledgeProvider } from './knowledgeProviderFactory'
import type { KnowledgeNode } from './knowledge'
import { createExplorationHistory } from './explorationHistory'
import type { HistorySnapshot } from './explorationHistory'

const controls: { key: 'repulsion' | 'springStrength' | 'springLength' | 'damping'; label: string; min: number; max: number; step: number }[] = [
  { key: 'repulsion', label: 'Repulsion', min: 0, max: 50000, step: 500 },
  { key: 'springStrength', label: 'Spring strength', min: 0, max: 3, step: 0.05 },
  { key: 'springLength', label: 'Spring length', min: 0, max: 500, step: 5 },
  { key: 'damping', label: 'Damping', min: 0, max: 1, step: 0.01 },
]

const explorationLabels: Record<ExpansionState, string> = {
  unexplored: 'Unexplored', loading: 'Loading connections', expanded: 'Expanded', failed: 'Failed — click the node to retry',
}

export default function App({ providerMode, expansionMode }: { providerMode?: string; expansionMode?: string } = {}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const cameraRef = useRef<Camera>({ x: 505, y: 490, zoom: 1 })
  const selectedRef = useRef<string | null>(null)
  const simulationRef = useRef<Simulation | null>(null)
  const energyRef = useRef<HTMLOutputElement>(null)
  const pausedRef = useRef(false)
  const resetClockRef = useRef(false)
  const graphStoreRef = useRef<ReturnType<typeof createGraphStore> | null>(null)
  if (!graphStoreRef.current) graphStoreRef.current = createGraphStore()
  const graphStore = graphStoreRef.current
  const historyRef = useRef<ReturnType<typeof createExplorationHistory> | null>(null)
  if (!historyRef.current) historyRef.current = createExplorationHistory()
  const history = historyRef.current
  const [historySnapshot, setHistorySnapshot] = useState<HistorySnapshot>({ entries: [], cursor: -1 })
  const selectionVersion = useRef(0)
  const explorationRef = useRef<ReturnType<typeof createExploration> | null>(null)
  if (!explorationRef.current) {
    const provider = createKnowledgeProvider(providerMode, expansionMode)
    explorationRef.current = createExploration({
      provider, graphStore,
      getCenter: () => ({ x: cameraRef.current.x, y: cameraRef.current.y }),
      getPosition: (id) => simulationRef.current?.particles.find((particle) => particle.nodeId === id),
    })
  }
  const exploration = explorationRef.current
  const searchVersion = useRef(0)
  const [counts, setCounts] = useState({ nodes: 0, edges: 0 })
  const [paused, setPaused] = useState(false)
  const [parameters, setParameters] = useState<SimulationParameters>({ ...defaultSimulationParameters })
  const [query, setQuery] = useState('')
  const [submittedQuery, setSubmittedQuery] = useState('')
  const [results, setResults] = useState<KnowledgeNode[]>([])
  const [searchStatus, setSearchStatus] = useState<'idle' | 'loading' | 'done' | 'failed'>('idle')
  const [searchError, setSearchError] = useState('')
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [, refreshDetails] = useState(0)
  const leftPanelsRef = useRef<HTMLDivElement>(null)
  const searchPanelRef = useRef<HTMLElement>(null)
  const detailsPanelRef = useRef<HTMLElement>(null)
  const physicsPanelRef = useRef<HTMLDetailsElement>(null)
  const historyPanelRef = useRef<HTMLElement>(null)
  const historyEntriesRef = useRef<HTMLOListElement>(null)
  const currentGraph = graphStore.getGraph()
  const nodeLabels = new Map(currentGraph.nodes.map((node) => [node.id, node.label]))
  const selectedNode = currentGraph.nodes.find((node) => node.id === selectedId)
  const selectedState = selectedId ? exploration.getExpansionState(selectedId) : null
  const connectedCount = selectedId ? connectedConceptIds(currentGraph.edges, selectedId).size : 0

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return

    const viewport: Viewport = { width: 0, height: 0 }
    const camera = cameraRef.current
    const simulation = createSimulation(graphStore.getGraph())
    simulationRef.current = simulation
    const unsubscribe = graphStore.subscribe((added) => {
      simulation.addGraph(added)
      const current = graphStore.getGraph()
      setCounts({ nodes: current.nodes.length, edges: current.edges.length })
    })
    const unsubscribeExploration = exploration.subscribe((id) => {
      // React only needs a render notification; exploration remains the state owner.
      if (selectedRef.current === id) refreshDetails((version) => version + 1)
    })
    const interaction = createInteraction({
      canvas, graph: graphStore.getGraph, camera, viewport, simulation,
      onSelect: (id) => {
        visitConcept(id)
        if (id) void exploration.expand(id).catch((error) => { console.error('Knowledge expansion failed:', error) })
      },
    })
    let frame = 0
    let previousTime: number | null = null
    let lastEnergyTime = -Infinity

    function resize() {
      if (!canvas || !context) return
      viewport.width = window.innerWidth
      viewport.height = window.innerHeight
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.round(viewport.width * ratio)
      canvas.height = Math.round(viewport.height * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
    }

    function draw(time: number) {
      if (!context) return
      if (resetClockRef.current) {
        previousTime = null
        resetClockRef.current = false
      }
      const elapsed = previousTime === null ? 0 : Math.min(0.1, Math.max(0, (time - previousTime) / 1000))
      previousTime = time
      if (!pausedRef.current) simulation.advance(elapsed)
      const positions = getScreenPositions(simulation.particles, camera, viewport)
      const hovered = interaction.updateFrame(positions, camera.zoom)
      renderGraph({ context, graph: graphStore.getGraph(), camera, viewport, positions, hovered,
        selectedId: selectedRef.current, getExpansionState: exploration.getExpansionState, time })
      if (energyRef.current && time - lastEnergyTime >= 250) {
        energyRef.current.textContent = simulation.kineticEnergy().toFixed(2)
        lastEnergyTime = time
      }
      frame = window.requestAnimationFrame(draw)
    }

    resize()
    window.addEventListener('resize', resize)
    frame = window.requestAnimationFrame(draw)
    return () => {
      interaction.dispose()
      unsubscribe()
      unsubscribeExploration()
      searchVersion.current++
      simulationRef.current = null
      window.removeEventListener('resize', resize)
      window.cancelAnimationFrame(frame)
    }
  }, [graphStore, exploration, history])

  useEffect(() => {
    historyEntriesRef.current?.querySelector('[aria-current="step"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [historySnapshot.cursor, historySnapshot.entries.length])

  function selectConcept(id: string | null) {
    selectedRef.current = id
    setSelectedId(id)
    selectionVersion.current++
    setAdding(false)
  }

  function visitConcept(id: string | null) {
    selectConcept(id)
    if (id !== null) {
      history.visit(id)
      setHistorySnapshot(history.getSnapshot())
    }
  }

  function navigateHistory(index: number) {
    const entry = history.getSnapshot().entries[index]
    if (!entry) return
    const node = graphStore.getGraph().nodes.find((item) => item.id === entry.nodeId)
    if (!node) return
    const position = simulationRef.current?.particles.find((particle) => particle.nodeId === node.id) ?? node.visual
    if (!history.goTo(index)) return
    // History navigation only changes selection and camera position; it bypasses expansion.
    selectConcept(node.id)
    cameraRef.current.x = position.x
    cameraRef.current.y = position.y
    setHistorySnapshot(history.getSnapshot())
  }

  async function search(value: string) {
    const term = value.trim()
    if (!term) return
    setQuery(term)
    setSubmittedQuery(term)
    const version = ++searchVersion.current
    setResults([])
    setSearchError('')
    setAddError('')
    setAdding(false)
    setSearchStatus('loading')
    try {
      const result = await exploration.search(term)
      if (version !== searchVersion.current) return
      setResults(result.nodes)
      setSearchStatus('done')
    } catch (error) {
      console.error('Knowledge search failed:', error)
      if (version !== searchVersion.current) return
      setResults([])
      setSearchError(error instanceof Error ? error.message : 'Search request failed')
      setSearchStatus('failed')
    }
  }

  function selectResult(node: KnowledgeNode) {
    try {
      exploration.addResult(node)
      visitConcept(node.id)
      setQuery('')
      setResults([])
      setSearchStatus('idle')
      setAdding(false)
      setAddError('')
      searchVersion.current++
    } catch (error) {
      console.error('Adding knowledge concept failed:', error)
      setAdding(false)
      setAddError(error instanceof Error ? error.message : 'Could not add this concept')
    }
  }

  async function addRequestedConcept() {
    const version = ++searchVersion.current
    const selection = selectionVersion.current
    setAdding(true)
    setAddError('')
    try {
      const node = await exploration.resolveRequested(submittedQuery)
      // A newer search or selection supersedes this addition before graph mutation.
      if (version !== searchVersion.current || selection !== selectionVersion.current) return
      selectResult(node)
    } catch (error) {
      if (version !== searchVersion.current || selection !== selectionVersion.current) return
      setAdding(false)
      setAddError(error instanceof Error ? error.message : 'Could not resolve this concept')
    }
  }

  const { requested, alternatives } = partitionSearchResults(submittedQuery, results)
  const sameQueryPending = (searchStatus === 'loading' || adding) && query.trim() === submittedQuery

  function updateParameter(key: keyof SimulationParameters, value: number) {
    simulationRef.current?.setParameters({ [key]: value })
    setParameters((current) => ({ ...current, [key]: value }))
  }

  function togglePause() {
    pausedRef.current = !pausedRef.current
    resetClockRef.current = true
    setPaused(pausedRef.current)
  }

  function resetLayout() {
    simulationRef.current?.resetLayout()
    resetClockRef.current = true
    if (energyRef.current) energyRef.current.textContent = '0.00'
  }

  function resetParameters() {
    simulationRef.current?.setParameters(defaultSimulationParameters)
    setParameters({ ...defaultSimulationParameters })
  }

  function fitView() {
    const particles = simulationRef.current?.particles ?? []
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const left = leftPanelsRef.current?.getBoundingClientRect()
    const physics = physicsPanelRef.current?.getBoundingClientRect()
    const searchPanel = searchPanelRef.current?.getBoundingClientRect()
    const details = detailsPanelRef.current?.getBoundingClientRect()
    const historyPanel = historyPanelRef.current?.getBoundingClientRect()
    const padding = viewport.width >= 960 ? {
      left: left ? left.right + 32 : 64, right: physics ? viewport.width - physics.left + 32 : 64,
      top: historyPanel ? historyPanel.bottom + 32 : 96, bottom: 48,
    } : {
      left: 32, right: 32, top: Math.max(searchPanel?.bottom ?? 24, physics?.bottom ?? 24, historyPanel?.bottom ?? 72) + 24,
      bottom: details ? viewport.height - details.top + 24 : 64,
    }
    const fitted = fitCameraToPoints(particles, viewport, padding)
    if (fitted) Object.assign(cameraRef.current, fitted)
  }

  return (
    <>
      <canvas ref={canvasRef} aria-label="An animated constellation of connected nodes" />
      <nav ref={historyPanelRef} className="history-bar" aria-label="Exploration history">
        <div className="history-controls">
          <button type="button" disabled={historySnapshot.cursor <= 0}
            onClick={() => navigateHistory(history.getSnapshot().cursor - 1)}>Back</button>
          <button type="button" disabled={historySnapshot.cursor >= historySnapshot.entries.length - 1}
            onClick={() => navigateHistory(history.getSnapshot().cursor + 1)}>Forward</button>
        </div>
        <ol ref={historyEntriesRef} className="history-entries" aria-label="Concept visits">
          {historySnapshot.entries.map((entry, index) => {
            const label = nodeLabels.get(entry.nodeId) ?? entry.nodeId
            return <li key={index}><button type="button" aria-current={index === historySnapshot.cursor ? 'step' : undefined}
              title={`${label} · ${new Date(entry.visitedAt).toLocaleString()}`}
              onClick={() => navigateHistory(index)}>{label}</button></li>
          })}
        </ol>
        {historySnapshot.entries.length === 0 && <span className="history-empty">Add or select a concept to begin</span>}
        <output className="history-position" aria-label="History position" aria-live="polite">
          {historySnapshot.cursor + 1} / {historySnapshot.entries.length}
        </output>
      </nav>
      <div className="left-panels" ref={leftPanelsRef}>
      <section ref={searchPanelRef} className="search-panel" aria-label="Explore knowledge">
        <form onSubmit={(event) => { event.preventDefault(); void search(query) }}>
          <label htmlFor="concept-search">Explore concepts</label>
          <input id="concept-search" type="search" value={query} placeholder="Search concepts"
            onChange={(event) => setQuery(event.currentTarget.value)} />
          <button type="submit" disabled={!query.trim() || sameQueryPending}>Search</button>
        </form>
        <div aria-live="polite" aria-busy={searchStatus === 'loading' || adding}>
          {searchStatus === 'loading' && <p role="status">Searching for “{submittedQuery}”… This may take a moment.</p>}
          {searchStatus === 'failed' && <>
            <p role="alert">Search failed: {searchError}. Check the knowledge service connection and retry.</p>
            <button type="button" onClick={() => { void search(submittedQuery) }}>Retry search</button>
          </>}
          {searchStatus === 'done' && <>
            <p><strong>Requested concept</strong></p>
            <button type="button" disabled={adding} onClick={() => { void addRequestedConcept() }}>Add “{submittedQuery}”</button>
            <p>{requested?.description || 'No description available for this concept.'}</p>
            <p>Adding a concept does not load connections. Click the graph node to expand it.</p>
            {adding && <p role="status">Resolving and adding “{submittedQuery}”…</p>}
            {addError && <p role="alert">Could not add concept: {addError}. Retry using an Add button.</p>}
            <p><strong>Alternative concept candidates</strong></p>
            {alternatives.length === 0 ? <p>No alternative concepts found.</p> : <ul>
              {alternatives.map((node) => <li key={node.id}><button type="button" disabled={adding}
                onClick={() => selectResult(node)}>Add {node.label}</button></li>)}
            </ul>}
          </>}
        </div>
      </section>
      {selectedNode && selectedState && <aside ref={detailsPanelRef} className="concept-panel" aria-label="Selected concept">
        <h2>{selectedNode.label}</h2>
        <p className="concept-description">{selectedNode.description || 'No description available for this concept.'}</p>
        <dl>
          <div><dt>Exploration</dt><dd className={`exploration-state state-${selectedState}`}>{explorationLabels[selectedState]}</dd></div>
          <div><dt>Connected concepts</dt><dd>{connectedCount}</dd></div>
        </dl>
        {selectedState === 'unexplored' && <p>Click the graph node to load its connections.</p>}
        {selectedState === 'loading' && <p role="status">Loading connections…</p>}
        {selectedState === 'failed' && <p role="alert">Could not load connections. Click the node to retry.</p>}
        <p className="knowledge-notice">LLM-generated concepts and relationships are unverified. Check claims against reliable sources.</p>
      </aside>}
      </div>
      <nav className="graph-navigation" aria-label="Graph navigation">
        <button type="button" onClick={fitView} disabled={counts.nodes === 0}>Fit to View</button>
        <div className="state-legend" aria-label="Node exploration states">
          <span className="state-unexplored">Unexplored</span><span className="state-loading">Loading</span>
          <span className="state-expanded">Expanded</span><span className="state-failed">Failed</span>
        </div>
      </nav>
      <details ref={physicsPanelRef} className="physics-panel">
        <summary>Physics playground</summary>
        <div className="physics-content">
          <div className="physics-stats">
            <span>Nodes <strong>{counts.nodes}</strong></span>
            <span>Edges <strong>{counts.edges}</strong></span>
            <span>Energy <output ref={energyRef}>0.00</output></span>
          </div>
          {controls.map(({ key, label, min, max, step }) => (
            <label className="physics-control" key={key}>
              <span>{label}<output>{parameters[key]}</output></span>
              <input type="range" min={min} max={max} step={step} value={parameters[key]}
                onChange={(event) => updateParameter(key, Number(event.currentTarget.value))} />
            </label>
          ))}
          <div className="physics-actions">
            <button type="button" onClick={togglePause}>{paused ? 'Resume' : 'Pause'}</button>
            <button type="button" onClick={resetLayout}>Reset layout</button>
            <button type="button" onClick={resetParameters}>Reset parameters</button>
          </div>
        </div>
      </details>
    </>
  )
}
