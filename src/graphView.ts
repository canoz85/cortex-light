import type { Point } from './camera'
import type { Graph, GraphEdge } from './graph'
import type { ExpansionState } from './exploration'

export function connectedConceptIds(edges: readonly GraphEdge[], nodeId: string): Set<string> {
  const neighbors = new Set<string>()
  for (const edge of edges) {
    if (edge.sourceId === nodeId && edge.targetId !== nodeId) neighbors.add(edge.targetId)
    if (edge.targetId === nodeId && edge.sourceId !== nodeId) neighbors.add(edge.sourceId)
  }
  return neighbors
}

export function nodeScreenRadius(radius: number, zoom: number): number {
  return Math.max(4, Math.min(9, radius * 2 * Math.sqrt(zoom)))
}

export const explorationAppearance: Record<ExpansionState, { color: string; dash: number[]; arc: number }> = {
  unexplored: { color: 'rgba(151, 194, 205, 0.5)', dash: [2, 3], arc: Math.PI * 2 },
  loading: { color: 'rgba(174, 231, 235, 0.85)', dash: [], arc: Math.PI * 1.4 },
  expanded: { color: 'rgba(139, 213, 189, 0.65)', dash: [], arc: Math.PI * 2 },
  failed: { color: 'rgba(235, 169, 147, 0.85)', dash: [1, 2], arc: Math.PI * 2 },
}

export function arrowhead(from: Point, to: Point, targetRadius: number): Point[] | null {
  const distance = Math.hypot(to.x - from.x, to.y - from.y)
  if (!Number.isFinite(distance) || distance <= targetRadius + 14) return null
  const ux = (to.x - from.x) / distance, uy = (to.y - from.y) / distance
  const tip = { x: to.x - ux * (targetRadius + 4), y: to.y - uy * (targetRadius + 4) }
  return [{ x: tip.x - ux * 6 - uy * 3, y: tip.y - uy * 6 + ux * 3 }, tip,
    { x: tip.x - ux * 6 + uy * 3, y: tip.y - uy * 6 - ux * 3 }]
}

export type LabelBox = { x: number; y: number; width: number; height: number }
export type GraphLabel = LabelBox & { id: string; text: string; kind: 'node' | 'edge'; emphasized: boolean }

export function boxesOverlap(a: LabelBox, b: LabelBox, gap = 3): boolean {
  return a.x < b.x + b.width + gap && a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap && a.y + a.height + gap > b.y
}

export function conciseLabel(text: string, maxWidth: number, measure: (text: string) => number): string {
  const clean = text.replace(/\s+/gu, ' ').trim()
  if (measure(clean) <= maxWidth) return clean
  const letters = Array.from(clean)
  let low = 0, high = letters.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (measure(letters.slice(0, middle).join('') + '…') <= maxWidth) low = middle
    else high = middle - 1
  }
  return letters.slice(0, low).join('') + '…'
}

// Screen-space placement keeps text stable at every zoom. Mandatory neighborhood
// labels survive crowded layouts; optional labels are omitted when all slots collide.
export function layoutGraphLabels(options: {
  graph: Graph; positions: ReadonlyMap<string, Point>; viewport: { width: number; height: number }
  zoom: number; selectedId: string | null; hovered: string | null; measure: (text: string) => number
}): GraphLabel[] {
  const { graph, positions, viewport, zoom, selectedId, hovered, measure } = options
  if (viewport.width <= 16 || viewport.height <= 24) return []
  const neighbors = selectedId === null ? new Set<string>() : connectedConceptIds(graph.edges, selectedId)
  const labels: GraphLabel[] = []
  const occupied: LabelBox[] = graph.nodes.flatMap((node) => {
    const p = positions.get(node.id)
    const radius = nodeScreenRadius(node.visual.radius, zoom) + 3
    return p ? [{ x: p.x - radius, y: p.y - radius, width: radius * 2, height: radius * 2 }] : []
  })
  function place(id: string, text: string, kind: GraphLabel['kind'], anchors: Point[], mandatory: boolean, emphasized: boolean) {
    const shortened = conciseLabel(text, Math.min(kind === 'node' ? 210 : 130, viewport.width - 24), measure)
    if (!shortened) return
    const width = measure(shortened) + 10, height = 20
    const candidates = anchors.map((p) => ({
      x: Math.max(4, Math.min(viewport.width - width - 4, p.x)),
      y: Math.max(4, Math.min(viewport.height - height - 4, p.y)), width, height,
    }))
    const ranked = candidates.map((box, index) => ({ box, index, overlaps: occupied.filter((other) => boxesOverlap(box, other)).length }))
      .sort((a, b) => a.overlaps - b.overlaps || a.index - b.index)
    const best = ranked[0]
    if (!best || (!mandatory && best.overlaps)) return
    labels.push({ ...best.box, id, text: shortened, kind, emphasized })
    occupied.push(best.box)
  }
  const priority = (id: string) => id === selectedId ? 0 : id === hovered ? 1 : neighbors.has(id) ? 2 : 3
  const nodes = [...graph.nodes].sort((a, b) => priority(a.id) - priority(b.id) || a.id.localeCompare(b.id))
  for (const node of nodes) {
    const p = positions.get(node.id)
    if (!p || p.x < 0 || p.y < 0 || p.x > viewport.width || p.y > viewport.height) continue
    const mandatory = priority(node.id) < 3
    if (!mandatory && (zoom < 0.8 || selectedId !== null)) continue
    const text = conciseLabel(node.label, Math.min(210, viewport.width - 24), measure)
    const width = measure(text) + 10, r = nodeScreenRadius(node.visual.radius, zoom) + 7
    place(node.id, text, 'node', [
      { x: p.x + r, y: p.y - 10 }, { x: p.x - width - r, y: p.y - 10 },
      { x: p.x - width / 2, y: p.y - r - 20 }, { x: p.x - width / 2, y: p.y + r },
      { x: p.x + r, y: p.y - 34 }, { x: p.x + r, y: p.y + 14 },
    ], mandatory, node.id === selectedId || neighbors.has(node.id))
  }
  const attached = (edge: GraphEdge) => edge.sourceId === selectedId || edge.targetId === selectedId
  const edges = [...graph.edges].sort((a, b) => Number(attached(b)) - Number(attached(a)) || a.id.localeCompare(b.id))
  for (const edge of edges) {
    if (selectedId !== null ? !attached(edge) : zoom < 1.15) continue
    const from = positions.get(edge.sourceId), to = positions.get(edge.targetId)
    if (!from || !to) continue
    const distance = Math.hypot(to.x - from.x, to.y - from.y)
    if (distance < 48) continue
    const text = conciseLabel(edge.label, Math.min(130, viewport.width - 24), measure)
    const width = measure(text) + 10
    const nx = -(to.y - from.y) / distance, ny = (to.x - from.x) / distance
    const anchors = [0.5, 0.35, 0.65].flatMap((t) => [12, -12, 30, -30].map((offset) => ({
      x: from.x + (to.x - from.x) * t + nx * offset - width / 2,
      y: from.y + (to.y - from.y) * t + ny * offset - 10,
    })))
    if (anchors.every((p) => p.x + width < 0 || p.x > viewport.width || p.y + 20 < 0 || p.y > viewport.height)) continue
    place(edge.id, text, 'edge', anchors, false, attached(edge))
  }
  return labels
}
