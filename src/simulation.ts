import type { Graph } from './graph'
import { createGraphStore } from './graphStore'
import type { GraphFragment } from './graphStore'

export type Particle = {
  nodeId: string
  x: number
  y: number
  vx: number
  vy: number
}

export type SimulationParameters = {
  timeStep: number
  repulsion: number
  springStrength: number
  springLength: number
  damping: number
  minDistance: number
}

export const defaultSimulationParameters: Readonly<SimulationParameters> = {
  timeStep: 1 / 60,
  repulsion: 10000,
  springStrength: 0.5,
  springLength: 160,
  damping: 0.9,
  minDistance: 1,
}

export type Simulation = {
  particles: Particle[]
  addGraph: (fragment: GraphFragment) => void
  step: () => void
  advance: (elapsedSeconds: number) => void
  pin: (nodeId: string, x: number, y: number) => void
  release: (nodeId: string) => void
  getParameters: () => SimulationParameters
  setParameters: (options: Partial<SimulationParameters>) => void
  resetLayout: () => void
  kineticEnergy: () => number
}

export function createSimulation(graph: Graph, options: Partial<SimulationParameters> = {}): Simulation {
  let parameters = { ...defaultSimulationParameters }

  function setParameters(options: Partial<SimulationParameters>) {
    const next = { ...parameters, ...options }
    const { timeStep, repulsion, springStrength, springLength, damping, minDistance } = next
    if (!Object.values(next).every(Number.isFinite) || timeStep <= 0 || repulsion < 0 ||
        springStrength < 0 || springLength < 0 || damping < 0 || damping > 1 || minDistance <= 0) {
      throw new RangeError('Invalid simulation parameters')
    }
    parameters = next
  }
  setParameters(options)

  const definitions = createGraphStore()
  const particles: Particle[] = []
  const byId = new Map<string, Particle>()
  const initialPositions: { x: number; y: number }[] = []
  const springs: (readonly [Particle, Particle])[] = []
  function addGraph(fragment: GraphFragment) {
    const added = definitions.merge(fragment)
    added.nodes.forEach(({ id, visual }) => {
      // Description-only changes update definitions without replacing particle state.
      if (byId.has(id)) return
      const particle = { nodeId: id, x: visual.x, y: visual.y, vx: 0, vy: 0 }
      particles.push(particle)
      byId.set(id, particle)
      initialPositions.push({ x: visual.x, y: visual.y })
    })
    added.edges.forEach(({ sourceId, targetId }) => springs.push([byId.get(sourceId)!, byId.get(targetId)!]))
  }
  addGraph(graph)
  let accumulator = 0
  const pinned = new Set<string>()

  function pin(nodeId: string, x: number, y: number) {
    const particle = byId.get(nodeId)
    if (!particle) return
    particle.x = x
    particle.y = y
    particle.vx = 0
    particle.vy = 0
    pinned.add(nodeId)
  }

  function release(nodeId: string) {
    if (!pinned.delete(nodeId)) return
    const particle = byId.get(nodeId)!
    particle.vx = 0
    particle.vy = 0
  }

  function step() {
    const { timeStep, repulsion, springStrength, springLength, damping, minDistance } = parameters
    const forces = new Map(particles.map((particle) => [particle, { x: 0, y: 0 }]))

    function applyForce(a: Particle, b: Particle, magnitude: number, dx: number, dy: number, distance: number) {
      const nx = distance === 0 ? 1 : dx / distance
      const ny = distance === 0 ? 0 : dy / distance
      const forceA = forces.get(a)!
      const forceB = forces.get(b)!
      forceA.x += nx * magnitude
      forceA.y += ny * magnitude
      forceB.x -= nx * magnitude
      forceB.y -= ny * magnitude
    }

    for (let i = 0; i < particles.length; i++) {
      for (let j = i + 1; j < particles.length; j++) {
        const a = particles[i]
        const b = particles[j]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const distance = Math.hypot(dx, dy)
        const softenedDistance = Math.max(distance, minDistance)
        applyForce(a, b, -repulsion / (softenedDistance * softenedDistance), dx, dy, distance)
      }
    }

    springs.forEach(([a, b]) => {
      const dx = b.x - a.x
      const dy = b.y - a.y
      const distance = Math.hypot(dx, dy)
      applyForce(a, b, springStrength * (distance - springLength), dx, dy, distance)
    })

    particles.forEach((particle) => {
      if (pinned.has(particle.nodeId)) return
      const force = forces.get(particle)!
      particle.vx = (particle.vx + force.x * timeStep) * damping
      particle.vy = (particle.vy + force.y * timeStep) * damping
      particle.x += particle.vx * timeStep
      particle.y += particle.vy * timeStep
    })
  }

  function advance(elapsedSeconds: number) {
    if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0) throw new RangeError('Invalid elapsed time')
    accumulator += elapsedSeconds
    const { timeStep } = parameters
    const steps = Math.floor((accumulator + timeStep * 1e-10) / timeStep)
    for (let i = 0; i < steps; i++) {
      step()
    }
    accumulator = Math.max(0, accumulator - steps * timeStep)
  }

  function resetLayout() {
    particles.forEach((particle, index) => {
      particle.x = initialPositions[index].x
      particle.y = initialPositions[index].y
      particle.vx = 0
      particle.vy = 0
    })
    pinned.clear()
    accumulator = 0
  }

  function kineticEnergy() {
    return particles.reduce((total, { vx, vy }) => total + (vx * vx + vy * vy) / 2, 0)
  }

  return { particles, addGraph, step, advance, pin, release, getParameters: () => ({ ...parameters }), setParameters, resetLayout, kineticEnergy }
}
