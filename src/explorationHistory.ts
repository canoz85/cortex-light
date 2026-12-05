export type ConceptVisit = { nodeId: string; visitedAt: number }
export type HistorySnapshot = { entries: ConceptVisit[]; cursor: number }

export type ExplorationHistory = {
  visit: (nodeId: string, visitedAt?: number) => ConceptVisit
  back: () => ConceptVisit | null
  forward: () => ConceptVisit | null
  goTo: (index: number) => ConceptVisit | null
  getSnapshot: () => HistorySnapshot
  getPath: () => ConceptVisit[]
}

// The clock is injectable so visits are deterministic in tests. Navigation never
// creates visits or rewrites their timestamps. IDs are opaque provider identities.
export function createExplorationHistory(options: { now?: () => number } = {}): ExplorationHistory {
  const now = options.now ?? Date.now
  let entries: ConceptVisit[] = []
  let cursor = -1
  const copy = (entry: ConceptVisit): ConceptVisit => ({ ...entry })

  function goTo(index: number): ConceptVisit | null {
    if (!Number.isInteger(index) || index < 0 || index >= entries.length) return null
    cursor = index
    return copy(entries[cursor])
  }

  return {
    visit(nodeId, visitedAt) {
      if (!nodeId.trim()) throw new Error('A visit requires a node ID')
      const current = entries[cursor]
      // Re-selecting the current visit preserves its timestamp and forward branch.
      if (current?.nodeId === nodeId) return copy(current)
      const timestamp = visitedAt ?? now()
      if (!Number.isFinite(timestamp)) throw new RangeError('Invalid visit timestamp')
      const entry = { nodeId, visitedAt: timestamp }
      entries = [...entries.slice(0, cursor + 1), entry]
      cursor = entries.length - 1
      return copy(entry)
    },
    back: () => goTo(cursor - 1),
    forward: () => goTo(cursor + 1),
    goTo,
    getSnapshot: () => ({ entries: entries.map(copy), cursor }),
    // The active navigation path excludes the forward branch and is never sent
    // to a provider. Return copies for future context-aware request composition.
    getPath: () => entries.slice(0, cursor + 1).map(copy),
  }
}
