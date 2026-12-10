import type { Point } from './camera'
import type { GraphNode } from './graph'
import type { GraphStore } from './graphStore'
import { buildGraphContext } from './graphContext'
import { conceptKey } from './knowledge'
import type { KnowledgeFragment, KnowledgeNode, KnowledgeProvider } from './knowledge'

export type ExpansionState = 'unexplored' | 'loading' | 'expanded' | 'failed'

export type Exploration = {
  search: KnowledgeProvider['search']
  resolveRequested: KnowledgeProvider['resolve']
  addResult: (node: KnowledgeNode) => void
  expand: (nodeId: string) => Promise<void>
  getExpansionState: (nodeId: string) => ExpansionState
  subscribe: (listener: (nodeId: string, state: ExpansionState) => void) => () => void
}

export function createExploration(options: {
  provider: KnowledgeProvider
  graphStore: GraphStore
  getCenter: () => Point
  getPosition: (nodeId: string) => Point | undefined
}): Exploration {
  const { provider, graphStore, getCenter, getPosition } = options
  const states = new Map<string, ExpansionState>()
  const pending = new Map<string, Promise<void>>()
  const searches = new Map<string, Promise<KnowledgeFragment>>()
  const resolutions = new Map<string, Promise<KnowledgeNode>>()
  const listeners = new Set<(nodeId: string, state: ExpansionState) => void>()

  function setState(id: string, state: ExpansionState) {
    states.set(id, state)
    listeners.forEach((listener) => listener(id, state))
  }

  function visualNode(node: KnowledgeNode, position: Point): GraphNode {
    return { ...node, visual: { ...position, radius: 2.5, phase: 0, speed: 0.7 } }
  }

  function offset(id: string): Point {
    let hash = 2166136261
    for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619)
    const angle = ((hash >>> 0) / 0x100000000) * Math.PI * 2
    return { x: Math.cos(angle) * 160, y: Math.sin(angle) * 160 }
  }

  function addResult(node: KnowledgeNode) {
    const current = graphStore.getGraph()
    const existing = current.nodes.find((item) => item.id === node.id)
    const center = getCenter()
    const delta = current.nodes.length ? offset(node.id) : { x: 0, y: 0 }
    graphStore.addNode(existing ? { ...node, visual: existing.visual } :
      visualNode(node, { x: center.x + delta.x, y: center.y + delta.y }))
  }

  function expand(nodeId: string): Promise<void> {
    const running = pending.get(nodeId)
    if (running) return running
    if (states.get(nodeId) === 'expanded') return Promise.resolve()
    const snapshot = graphStore.getGraph()
    const request = Promise.resolve().then(async () => {
      try {
        const fragment = await provider.expand(nodeId, buildGraphContext(snapshot, nodeId))
        const current = graphStore.getGraph()
        const existing = new Map(current.nodes.map((node) => [node.id, node]))
        const existingEdges = new Map(current.edges.map((edge) => [edge.id, edge]))
        const anchor = getPosition(nodeId) ?? existing.get(nodeId)?.visual
        if (!anchor || !existing.has(nodeId)) throw new Error('Cannot expand an unknown graph node')
        const nodes: GraphNode[] = []
        fragment.nodes.forEach((node) => {
          const previous = existing.get(node.id)
          if (previous) {
            // The store validates description enrichment atomically with the whole fragment.
            nodes.push({ ...node, visual: previous.visual })
            return
          }
          const delta = offset(node.id)
          nodes.push(visualNode(node, { x: anchor.x + delta.x, y: anchor.y + delta.y }))
        })
        const edges = fragment.edges.filter((edge) => {
          const previous = existingEdges.get(edge.id)
          if (!previous) return true
          if (edge.sourceId !== previous.sourceId || edge.targetId !== previous.targetId || edge.label !== previous.label) {
            throw new Error(`Conflicting edge ID: ${edge.id}`)
          }
          return false
        })
        graphStore.merge({ nodes, edges })
        setState(nodeId, 'expanded')
      } catch (error) {
        setState(nodeId, 'failed')
        throw error
      } finally {
        pending.delete(nodeId)
      }
    })
    pending.set(nodeId, request)
    setState(nodeId, 'loading')
    return request
  }

  return {
    search: (query) => {
      const term = query.trim()
      if (!term) return Promise.resolve({ nodes: [], edges: [] })
      const running = searches.get(term)
      if (running) return running
      const request = Promise.resolve().then(() => provider.search(term)).finally(() => searches.delete(term))
      searches.set(term, request)
      return request
    },
    resolveRequested: (query) => {
      const term = query.trim()
      if (!term) return Promise.reject(new Error('Enter a concept to add'))
      const running = resolutions.get(term)
      if (running) return running
      const request = Promise.resolve().then(() => provider.resolve(term)).finally(() => resolutions.delete(term))
      resolutions.set(term, request)
      return request
    },
    addResult,
    expand,
    getExpansionState: (id) => states.get(id) ?? 'unexplored',
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}

export function partitionSearchResults(query: string, nodes: KnowledgeNode[]) {
  const key = conceptKey(query)
  return {
    requested: nodes.find((node) => conceptKey(node.label) === key),
    alternatives: nodes.filter((node) => conceptKey(node.label) !== key),
  }
}
