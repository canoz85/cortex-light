import type { KnowledgeProvider } from './knowledge'
import { RemoteKnowledgeProvider } from './remoteKnowledgeProvider'
import { StaticKnowledgeProvider } from './staticKnowledgeProvider'

export function createKnowledgeProvider(mode?: string, expansionMode?: string): KnowledgeProvider {
  if (expansionMode !== undefined && expansionMode !== '' && expansionMode !== 'context-free' && expansionMode !== 'context-aware') {
    throw new Error(`Invalid expansion mode: ${expansionMode}`)
  }
  if (mode === undefined || mode === '' || mode === 'static') return new StaticKnowledgeProvider()
  if (mode === 'remote') return new RemoteKnowledgeProvider({ expansionMode: expansionMode || 'context-free' })
  throw new Error(`Invalid knowledge provider: ${mode}`)
}
