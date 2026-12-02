import type { KnowledgeProvider } from './knowledge'
import { RemoteKnowledgeProvider } from './remoteKnowledgeProvider'
import { StaticKnowledgeProvider } from './staticKnowledgeProvider'

export function createKnowledgeProvider(mode?: string): KnowledgeProvider {
  if (mode === undefined || mode === '' || mode === 'static') return new StaticKnowledgeProvider()
  if (mode === 'remote') return new RemoteKnowledgeProvider()
  throw new Error(`Invalid knowledge provider: ${mode}`)
}
