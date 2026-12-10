import type { Graph } from './graph'
import type { KnowledgeEdge, KnowledgeNode } from './knowledge'

export type GraphContext = {
  anchor: KnowledgeNode
  relatedConcepts: KnowledgeNode[]
  relationships: KnowledgeEdge[]
}

const compareIds = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0
const concept = ({ id, label, description }: KnowledgeNode): KnowledgeNode => ({ id, label, description })

// GraphStore guarantees unique IDs and valid edge endpoints.
export function buildGraphContext(graph: Graph, anchorId: string): GraphContext {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]))
  const anchor = nodes.get(anchorId)
  if (!anchor) throw new Error(`Unknown anchor ID: ${anchorId}`)

  const neighborIds = new Set<string>()
  const relationships: KnowledgeEdge[] = []
  for (const edge of graph.edges) {
    if (edge.sourceId !== anchorId && edge.targetId !== anchorId) continue
    const neighborId = edge.sourceId === anchorId ? edge.targetId : edge.sourceId
    if (!nodes.has(neighborId)) throw new Error(`Edge ${edge.id} references an unknown node`)
    if (neighborId !== anchorId) neighborIds.add(neighborId)
    const { id, sourceId, targetId, label } = edge
    relationships.push({ id, sourceId, targetId, label })
  }
  const relatedConcepts = [...neighborIds].map((id) => concept(nodes.get(id)!)).sort(compareIds)
  relationships.sort(compareIds)
  return { anchor: concept(anchor), relatedConcepts, relationships }
}
