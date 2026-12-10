export type KnowledgeNode = {
  id: string
  label: string
  description: string
}

export type KnowledgeEdge = {
  id: string
  sourceId: string
  targetId: string
  label: string
}

export type KnowledgeFragment = {
  nodes: KnowledgeNode[]
  edges: KnowledgeEdge[]
}

export interface KnowledgeProvider {
  search(query: string): Promise<KnowledgeFragment>
  // Resolve or register the exact requested label without expanding relationships.
  // An empty description means no description is available.
  resolve(query: string): Promise<KnowledgeNode>
  expand(nodeId: string, context?: GraphContext): Promise<KnowledgeFragment>
}

export function conceptKey(label: string): string {
  return label.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
}
import type { GraphContext } from './graphContext'
