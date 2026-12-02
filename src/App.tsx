import { useEffect, useRef, useState } from 'react'
import type { Camera } from './camera'
import { graph } from './graph'
import { createInteraction } from './interaction'
import type { Viewport } from './interaction'
import { getScreenPositions, renderGraph } from './renderer'
import { createSimulation, defaultSimulationParameters } from './simulation'
import type { Simulation, SimulationParameters } from './simulation'

const controls: { key: 'repulsion' | 'springStrength' | 'springLength' | 'damping'; label: string; min: number; max: number; step: number }[] = [
  { key: 'repulsion', label: 'Repulsion', min: 0, max: 50000, step: 500 },
  { key: 'springStrength', label: 'Spring strength', min: 0, max: 3, step: 0.05 },
  { key: 'springLength', label: 'Spring length', min: 0, max: 500, step: 5 },
  { key: 'damping', label: 'Damping', min: 0, max: 1, step: 0.01 },
]

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const cameraRef = useRef<Camera>({ x: 505, y: 490, zoom: 1 })
  const selectedRef = useRef<string | null>(null)
  const simulationRef = useRef<Simulation | null>(null)
  const energyRef = useRef<HTMLOutputElement>(null)
  const pausedRef = useRef(false)
  const resetClockRef = useRef(false)
  const [paused, setPaused] = useState(false)
  const [parameters, setParameters] = useState<SimulationParameters>({ ...defaultSimulationParameters })

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return

    const viewport: Viewport = { width: 0, height: 0 }
    const camera = cameraRef.current
    const simulation = createSimulation(graph)
    simulationRef.current = simulation
    const interaction = createInteraction({
      canvas, graph, camera, viewport, simulation,
      onSelect: (id) => { selectedRef.current = id },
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
      renderGraph({ context, graph, camera, viewport, positions, hovered, selectedId: selectedRef.current })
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
      simulationRef.current = null
      window.removeEventListener('resize', resize)
      window.cancelAnimationFrame(frame)
    }
  }, [])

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
      <details className="physics-panel" open>
        <summary>Physics playground</summary>
        <div className="physics-content">
          <div className="physics-stats">
            <span>Nodes <strong>{graph.nodes.length}</strong></span>
            <span>Edges <strong>{graph.edges.length}</strong></span>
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
