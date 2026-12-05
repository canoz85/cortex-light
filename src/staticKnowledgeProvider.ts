import { conceptKey } from './knowledge'
import type { KnowledgeFragment, KnowledgeNode, KnowledgeProvider } from './knowledge'
import { staticKnowledgeData } from './staticKnowledgeData'

export class StaticKnowledgeProvider implements KnowledgeProvider {
  private readonly data: KnowledgeFragment

  constructor() {
    this.data = {
      nodes: staticKnowledgeData.nodes.map((node) => ({ ...node })),
      edges: staticKnowledgeData.edges.map((edge) => ({ ...edge })),
    }
  }

  async search(query: string): Promise<KnowledgeFragment> {
    const term = query.trim().toLowerCase()
    return {
      nodes: term ? this.data.nodes.filter((node) => node.label.toLowerCase().includes(term)).map((node) => ({ ...node })) : [],
      edges: [],
    }
  }

  async expand(nodeId: string): Promise<KnowledgeFragment> {
    if (!this.data.nodes.some((node) => node.id === nodeId)) return { nodes: [], edges: [] }
    const edges = this.data.edges.filter((edge) => edge.sourceId === nodeId || edge.targetId === nodeId)
    const nodeIds = new Set([nodeId])
    edges.forEach((edge) => { nodeIds.add(edge.sourceId); nodeIds.add(edge.targetId) })
    return {
      nodes: this.data.nodes.filter((node) => nodeIds.has(node.id)).map((node) => ({ ...node })),
      edges: edges.map((edge) => ({ ...edge })),
    }
  }

  async resolve(query: string): Promise<KnowledgeNode> {
    const label = query.trim()
    const key = conceptKey(label)
    if (!key) throw new Error('Enter a concept to add')
    let node = this.data.nodes.find((item) => conceptKey(item.label) === key)
    if (!node) {
      node = { id: `requested-${encodeURIComponent(key)}`, label, description: '' }
      this.data.nodes.push(node)
    }
    return { ...node }
  }
}
