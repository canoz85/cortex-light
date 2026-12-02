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
  expand(nodeId: string): Promise<KnowledgeFragment>
}
