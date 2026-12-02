import type { KnowledgeEdge, KnowledgeFragment, KnowledgeNode, KnowledgeProvider } from './knowledge'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNode(value: unknown): value is KnowledgeNode {
  return isRecord(value) && typeof value.id === 'string' && typeof value.label === 'string' &&
    typeof value.description === 'string'
}

function isEdge(value: unknown): value is KnowledgeEdge {
  return isRecord(value) && typeof value.id === 'string' && typeof value.sourceId === 'string' &&
    typeof value.targetId === 'string' && typeof value.label === 'string'
}

function parseFragment(value: unknown): KnowledgeFragment {
  if (!isRecord(value) || !Array.isArray(value.nodes) || !value.nodes.every(isNode) ||
      !Array.isArray(value.edges) || !value.edges.every(isEdge)) {
    throw new Error('Invalid knowledge response')
  }
  return { nodes: value.nodes.map(({ id, label, description }) => ({ id, label, description })),
    edges: value.edges.map(({ id, sourceId, targetId, label }) => ({ id, sourceId, targetId, label })) }
}

export class RemoteKnowledgeProvider implements KnowledgeProvider {
  private readonly timeoutMs: number
  private readonly fetchRequest: typeof fetch

  constructor(options: { timeoutMs?: number; fetchRequest?: typeof fetch } = {}) {
    this.timeoutMs = options.timeoutMs ?? 150000
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) throw new RangeError('Invalid request timeout')
    this.fetchRequest = options.fetchRequest ?? ((...args) => globalThis.fetch(...args))
  }

  private async request(url: string): Promise<KnowledgeFragment> {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('Knowledge request timed out'))
        controller.abort()
      }, this.timeoutMs)
    })
    try {
      return await Promise.race([timeout, (async () => {
        const response = await this.fetchRequest(url, { signal: controller.signal })
        if (!response.ok) {
          let detail = ''
          try {
            const body: unknown = await response.json()
            if (isRecord(body) && typeof body.detail === 'string') detail = `: ${body.detail}`
          } catch (error) {
            console.error('Parsing knowledge error response failed:', error)
          }
          throw new Error(`Knowledge request failed with HTTP ${response.status}${detail}`)
        }
        let value: unknown
        try {
          value = await response.json()
        } catch (error) {
          console.error('Parsing knowledge response failed:', error)
          throw new Error('Invalid knowledge response JSON')
        }
        return parseFragment(value)
      })()])
    } finally {
      clearTimeout(timer)
    }
  }

  async search(query: string): Promise<KnowledgeFragment> {
    const params = new URLSearchParams({ q: query })
    const result = await this.request(`/api/knowledge/search?${params}`)
    return { nodes: result.nodes, edges: [] }
  }

  expand(nodeId: string): Promise<KnowledgeFragment> {
    if (nodeId === '.' || nodeId === '..') return Promise.reject(new Error('Invalid node ID'))
    return this.request(`/api/knowledge/expand/${encodeURIComponent(nodeId)}`)
  }
}
