import type { Graph, GraphEdge, GraphNode } from './graph'

export type GraphFragment = { nodes?: GraphNode[]; edges?: GraphEdge[] }
export type GraphStore = {
  getGraph: () => Graph
  addNode: (node: GraphNode) => Graph
  addEdge: (edge: GraphEdge) => Graph
  merge: (fragment: GraphFragment) => Graph
  subscribe: (listener: (added: Graph) => void) => () => void
}

const copyNode = (node: GraphNode): GraphNode => ({ ...node, visual: { ...node.visual } })
const copyEdge = (edge: GraphEdge): GraphEdge => ({ ...edge })
const sameNode = (a: GraphNode, b: GraphNode) => a.id === b.id && a.label === b.label &&
  a.description === b.description && a.visual.x === b.visual.x && a.visual.y === b.visual.y &&
  a.visual.radius === b.visual.radius && a.visual.phase === b.visual.phase && a.visual.speed === b.visual.speed
const sameEdge = (a: GraphEdge, b: GraphEdge) => a.id === b.id && a.sourceId === b.sourceId &&
  a.targetId === b.targetId && a.label === b.label
const copyGraph = (graph: Graph): Graph => ({ nodes: graph.nodes.map(copyNode), edges: graph.edges.map(copyEdge) })

export function createGraphStore(initial: GraphFragment = {}): GraphStore {
  const nodes = new Map<string, GraphNode>()
  const edges = new Map<string, GraphEdge>()
  const listeners = new Set<(added: Graph) => void>()

  function merge(fragment: GraphFragment): Graph {
    const nextNodes = new Map(nodes)
    const nextEdges = new Map(edges)
    const added: Graph = { nodes: [], edges: [] }
    for (const node of fragment.nodes ?? []) {
      const existing = nextNodes.get(node.id)
      if (existing && !sameNode(existing, node)) throw new Error(`Conflicting node ID: ${node.id}`)
      if (!existing) {
        const copy = copyNode(node)
        nextNodes.set(copy.id, copy)
        added.nodes.push(copy)
      }
    }
    for (const edge of fragment.edges ?? []) {
      const existing = nextEdges.get(edge.id)
      if (existing && !sameEdge(existing, edge)) throw new Error(`Conflicting edge ID: ${edge.id}`)
      if (!nextNodes.has(edge.sourceId) || !nextNodes.has(edge.targetId)) {
        throw new Error(`Edge ${edge.id} references an unknown node`)
      }
      if (!existing) {
        const copy = copyEdge(edge)
        nextEdges.set(copy.id, copy)
        added.edges.push(copy)
      }
    }
    added.nodes.forEach((node) => nodes.set(node.id, node))
    added.edges.forEach((edge) => edges.set(edge.id, edge))
    if (added.nodes.length || added.edges.length) listeners.forEach((listener) => listener(copyGraph(added)))
    return copyGraph(added)
  }

  merge(initial)
  return {
    getGraph: () => copyGraph({ nodes: [...nodes.values()], edges: [...edges.values()] }),
    addNode: (node) => merge({ nodes: [node] }),
    addEdge: (edge) => merge({ edges: [edge] }),
    merge,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}
