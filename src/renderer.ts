import { worldToScreen } from './camera'
import type { Camera } from './camera'
import type { Graph } from './graph'
import type { ScreenPositions, Viewport } from './interaction'

export function getScreenPositions(graph: Graph, camera: Camera, viewport: Viewport, time: number): ScreenPositions {
  const seconds = time * 0.001
  const drift = 15
  return new Map(graph.nodes.map(({ id, visual }) => [id, worldToScreen(
    visual.x + Math.sin(seconds * visual.speed + visual.phase) * drift,
    visual.y + Math.cos(seconds * visual.speed * 0.8 + visual.phase) * drift,
    camera, viewport.width, viewport.height,
  )]))
}

export type RenderOptions = {
  context: CanvasRenderingContext2D
  graph: Graph
  camera: Camera
  viewport: Viewport
  positions: ScreenPositions
  hovered: string | null
  selectedId: string | null
}

export function renderGraph({ context, graph, camera, viewport, positions, hovered, selectedId }: RenderOptions): void {
  context.clearRect(0, 0, viewport.width, viewport.height)
  const related = new Set<string>()
  if (selectedId !== null) {
    related.add(selectedId)
    graph.edges.forEach(({ sourceId, targetId }) => {
      if (sourceId === selectedId) related.add(targetId)
      if (targetId === selectedId) related.add(sourceId)
    })
  }

  context.lineWidth = 1
  graph.edges.forEach(({ sourceId, targetId }) => {
    const from = positions.get(sourceId)
    const to = positions.get(targetId)
    if (!from || !to) return
    const attached = sourceId === selectedId || targetId === selectedId
    context.strokeStyle = selectedId === null ? 'rgba(145, 192, 207, 0.13)' :
      attached ? 'rgba(145, 192, 207, 0.4)' : 'rgba(145, 192, 207, 0.04)'
    context.beginPath()
    context.moveTo(from.x, from.y)
    context.lineTo(to.x, to.y)
    context.stroke()
  })

  graph.nodes.forEach((node) => {
    const position = positions.get(node.id)
    if (!position) return
    const { x, y } = position
    const radius = node.visual.radius * camera.zoom
    context.globalAlpha = selectedId !== null && !related.has(node.id) ? 0.3 : 1
    const glow = context.createRadialGradient(x, y, 0, x, y, radius * 9)
    glow.addColorStop(0, hovered === node.id ? 'rgba(174, 231, 235, 0.5)' :
      related.has(node.id) ? 'rgba(174, 231, 235, 0.32)' : 'rgba(174, 231, 235, 0.22)')
    glow.addColorStop(1, 'rgba(130, 198, 211, 0)')
    context.fillStyle = glow
    context.beginPath()
    context.arc(x, y, radius * 9, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = 'rgba(201, 241, 241, 0.9)'
    context.beginPath()
    context.arc(x, y, radius, 0, Math.PI * 2)
    context.fill()
    if (node.id === selectedId) {
      context.strokeStyle = 'rgba(174, 231, 235, 0.55)'
      context.lineWidth = 1
      context.beginPath()
      context.arc(x, y, Math.max(7, radius + 4), 0, Math.PI * 2)
      context.stroke()
    }
  })
  context.globalAlpha = 1

  context.font = '13px system-ui, sans-serif'
  context.textAlign = 'left'
  context.textBaseline = 'middle'
  if (selectedId !== null) {
    graph.edges.forEach((edge) => {
      if (edge.sourceId !== selectedId && edge.targetId !== selectedId) return
      const from = positions.get(edge.sourceId)
      const to = positions.get(edge.targetId)
      const source = graph.nodes.find((node) => node.id === edge.sourceId)
      const target = graph.nodes.find((node) => node.id === edge.targetId)
      if (!from || !to || !source || !target) return
      const text = `${source.label} ${edge.label} ${target.label}`
      const textWidth = context.measureText(text).width
      const x = (from.x + to.x - textWidth) / 2
      const y = (from.y + to.y) / 2
      context.fillStyle = 'rgba(8, 11, 16, 0.85)'
      context.fillRect(x - 4, y - 9, textWidth + 8, 18)
      context.fillStyle = 'rgba(174, 220, 225, 0.9)'
      context.fillText(text, x, y)
    })
  }

  graph.nodes.forEach((node) => {
    if (node.id !== hovered && !related.has(node.id)) return
    const position = positions.get(node.id)
    if (!position) return
    const x = position.x + Math.max(12, node.visual.radius * camera.zoom + 8)
    const y = position.y
    const selected = node.id === selectedId
    const textWidth = Math.max(context.measureText(node.label).width,
      selected ? context.measureText(node.description).width : 0)
    context.fillStyle = 'rgba(8, 11, 16, 0.85)'
    context.fillRect(x - 4, y - 9, textWidth + 8, selected ? 35 : 18)
    context.fillStyle = 'rgba(201, 241, 241, 0.9)'
    context.fillText(node.label, x, y)
    if (selected) {
      context.fillStyle = 'rgba(174, 220, 225, 0.8)'
      context.fillText(node.description, x, y + 17)
    }
  })
}
