import { worldToScreen } from './camera'
import type { Camera } from './camera'
import type { Graph } from './graph'
import type { ScreenPositions, Viewport } from './interaction'
import type { Particle } from './simulation'
import type { ExpansionState } from './exploration'
import { arrowhead, connectedConceptIds, explorationAppearance, layoutGraphLabels, nodeScreenRadius } from './graphView'

export function getScreenPositions(particles: readonly Particle[], camera: Camera, viewport: Viewport): ScreenPositions {
  return new Map(particles.map(({ nodeId, x, y }) => [nodeId, worldToScreen(
    x, y,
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
  getExpansionState?: (nodeId: string) => ExpansionState
  time?: number
}

export function renderGraph({ context, graph, camera, viewport, positions, hovered, selectedId,
  getExpansionState = () => 'unexplored', time = 0 }: RenderOptions): void {
  context.clearRect(0, 0, viewport.width, viewport.height)
  const related = selectedId === null ? new Set<string>() : connectedConceptIds(graph.edges, selectedId)
  if (selectedId !== null) related.add(selectedId)
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const attached = (edge: Graph['edges'][number]) => edge.sourceId === selectedId || edge.targetId === selectedId

  // Draw selected relationships last so they remain legible over the background network.
  const edges = [...graph.edges].sort((a, b) => Number(attached(a)) - Number(attached(b)))
  edges.forEach((edge) => {
    const { sourceId, targetId } = edge
    const from = positions.get(sourceId)
    const to = positions.get(targetId)
    if (!from || !to) return
    const emphasized = attached(edge)
    context.lineWidth = emphasized ? 1.4 : 1
    context.strokeStyle = selectedId === null ? 'rgba(145, 192, 207, 0.23)' :
      emphasized ? 'rgba(158, 218, 223, 0.65)' : 'rgba(145, 192, 207, 0.08)'
    context.beginPath()
    context.moveTo(from.x, from.y)
    context.lineTo(to.x, to.y)
    context.stroke()
    const head = arrowhead(from, to, nodeScreenRadius(byId.get(targetId)?.visual.radius ?? 2.5, camera.zoom))
    if (head) {
      context.beginPath()
      context.moveTo(head[0].x, head[0].y)
      context.lineTo(head[1].x, head[1].y)
      context.lineTo(head[2].x, head[2].y)
      context.stroke()
    }
  })

  graph.nodes.forEach((node) => {
    const position = positions.get(node.id)
    if (!position) return
    const { x, y } = position
    const radius = nodeScreenRadius(node.visual.radius, camera.zoom)
    context.globalAlpha = selectedId !== null && !related.has(node.id) ? 0.45 : 1
    const glow = context.createRadialGradient(x, y, radius, x, y, radius * 4)
    glow.addColorStop(0, hovered === node.id ? 'rgba(174, 231, 235, 0.28)' : 'rgba(174, 231, 235, 0.14)')
    glow.addColorStop(1, 'rgba(130, 198, 211, 0)')
    context.fillStyle = glow
    context.beginPath()
    context.arc(x, y, radius * 4, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = 'rgba(201, 241, 241, 0.9)'
    context.beginPath()
    context.arc(x, y, radius, 0, Math.PI * 2)
    context.fill()

    const state = getExpansionState(node.id)
    const appearance = explorationAppearance[state]
    const start = state === 'loading' ? time / 700 : -Math.PI / 2
    context.strokeStyle = appearance.color
    context.lineWidth = 1
    context.setLineDash(appearance.dash)
    context.beginPath()
    context.arc(x, y, radius + 3, start, start + appearance.arc)
    context.stroke()
    context.setLineDash([])
    if (state === 'failed') {
      context.beginPath()
      context.moveTo(x + radius + 1, y - radius - 5)
      context.lineTo(x + radius + 5, y - radius - 1)
      context.moveTo(x + radius + 5, y - radius - 5)
      context.lineTo(x + radius + 1, y - radius - 1)
      context.stroke()
    }
    if (node.id === selectedId) {
      context.strokeStyle = 'rgba(174, 231, 235, 0.55)'
      context.lineWidth = 1
      context.beginPath()
      context.arc(x, y, radius + 6, 0, Math.PI * 2)
      context.stroke()
    }
  })
  context.globalAlpha = 1

  context.font = '12px system-ui, sans-serif'
  context.textAlign = 'left'
  context.textBaseline = 'middle'
  const labels = layoutGraphLabels({ graph, positions, viewport, zoom: camera.zoom, selectedId, hovered,
    measure: (text) => context.measureText(text).width })
  // Highest-priority labels were placed first and are painted last.
  for (const label of labels.reverse()) {
    context.fillStyle = 'rgba(8, 14, 20, 0.92)'
    context.fillRect(label.x, label.y, label.width, label.height)
    context.fillStyle = label.kind === 'edge' ? 'rgba(174, 220, 225, 0.95)' :
      label.emphasized ? '#d6f5f2' : 'rgba(183, 211, 216, 0.9)'
    context.fillText(label.text, label.x + 5, label.y + label.height / 2)
  }
}
