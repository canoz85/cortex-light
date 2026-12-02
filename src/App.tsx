import { useEffect, useRef, useState } from 'react'
import type { Camera } from './camera'
import { createExploration } from './exploration'
import type { ExpansionState } from './exploration'
import { createGraphStore } from './graphStore'
import { createInteraction } from './interaction'
import type { Viewport } from './interaction'
import { getScreenPositions, renderGraph } from './renderer'
import { createSimulation, defaultSimulationParameters } from './simulation'
import type { Simulation, SimulationParameters } from './simulation'
import { createKnowledgeProvider } from './knowledgeProviderFactory'
import type { KnowledgeNode } from './knowledge'

const controls: { key: 'repulsion' | 'springStrength' | 'springLength' | 'damping'; label: string; min: number; max: number; step: number }[] = [
  { key: 'repulsion', label: 'Repulsion', min: 0, max: 50000, step: 500 },
  { key: 'springStrength', label: 'Spring strength', min: 0, max: 3, step: 0.05 },
  { key: 'springLength', label: 'Spring length', min: 0, max: 500, step: 5 },
  { key: 'damping', label: 'Damping', min: 0, max: 1, step: 0.01 },
]

export default function App({ providerMode }: { providerMode?: string } = {}) {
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
  const explorationRef = useRef<ReturnType<typeof createExploration> | null>(null)
  if (!explorationRef.current) {
    const provider = createKnowledgeProvider(providerMode)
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
  const [results, setResults] = useState<KnowledgeNode[]>([])
  const [searchStatus, setSearchStatus] = useState<'idle' | 'loading' | 'done' | 'failed'>('idle')
  const [expansionStatus, setExpansionStatus] = useState<{ id: string; state: ExpansionState } | null>(null)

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
    const unsubscribeExploration = exploration.subscribe((id, state) => {
      if (selectedRef.current === id) setExpansionStatus({ id, state })
    })
    const interaction = createInteraction({
      canvas, graph: graphStore.getGraph, camera, viewport, simulation,
      onSelect: (id) => {
        selectedRef.current = id
        setExpansionStatus(id ? { id, state: exploration.getExpansionState(id) } : null)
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
      renderGraph({ context, graph: graphStore.getGraph(), camera, viewport, positions, hovered, selectedId: selectedRef.current })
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
  }, [graphStore, exploration])

  async function search(value: string) {
    setQuery(value)
    const version = ++searchVersion.current
    if (!value.trim()) {
      setResults([])
      setSearchStatus('idle')
      return
    }
    setSearchStatus('loading')
    try {
      const result = await exploration.search(value)
      if (version !== searchVersion.current) return
      setResults(result.nodes)
      setSearchStatus('done')
    } catch (error) {
      console.error('Knowledge search failed:', error)
      if (version !== searchVersion.current) return
      setResults([])
      setSearchStatus('failed')
    }
  }

  function selectResult(node: KnowledgeNode) {
    try {
      exploration.addResult(node)
      selectedRef.current = node.id
      setExpansionStatus({ id: node.id, state: exploration.getExpansionState(node.id) })
      setQuery('')
      setResults([])
      setSearchStatus('idle')
      searchVersion.current++
    } catch (error) {
      console.error('Adding knowledge concept failed:', error)
      setSearchStatus('failed')
    }
  }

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

  return (
    <>
      <canvas ref={canvasRef} aria-label="An animated constellation of connected nodes" />
      <section className="search-panel" aria-label="Explore knowledge">
        <label htmlFor="concept-search">Explore concepts</label>
        <input id="concept-search" type="search" value={query} placeholder="Search concepts"
          onChange={(event) => { void search(event.currentTarget.value) }} />
        <div aria-live="polite">
          {searchStatus === 'loading' && <p>Searching…</p>}
          {searchStatus === 'failed' && <p>Unable to search or add this concept. Try again.</p>}
          {searchStatus === 'done' && results.length === 0 && <p>No concepts found.</p>}
          {searchStatus === 'done' && results.length > 0 && <ul>
            {results.map((node) => <li key={node.id}><button type="button" onClick={() => selectResult(node)}>{node.label}</button></li>)}
          </ul>}
          {expansionStatus?.state === 'loading' && <p>Loading connections…</p>}
          {expansionStatus?.state === 'failed' && <p>Could not load connections. Click the node to retry.</p>}
        </div>
      </section>
      <details className="physics-panel" open>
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
