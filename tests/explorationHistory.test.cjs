const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const ts = require('typescript')
const filename = path.resolve(__dirname, '..', 'src', 'explorationHistory.ts')
const loaded = new Module(filename, module)
loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename)
const { createExplorationHistory } = loaded.exports

test('records stable IDs and timestamps in visit order with an injectable clock', () => {
  let time = 100
  const history = createExplorationHistory({ now: () => time++ })
  assert.deepEqual(history.getSnapshot(), { entries: [], cursor: -1 })
  history.visit('provider/a')
  history.visit('provider/b')
  assert.deepEqual(history.getSnapshot(), {
    entries: [{ nodeId: 'provider/a', visitedAt: 100 }, { nodeId: 'provider/b', visitedAt: 101 }], cursor: 1,
  })
  history.visit('provider/c', 900)
  assert.equal(history.getSnapshot().entries[2].visitedAt, 900)
})

test('consecutive selections preserve the original timestamp but non-consecutive revisits are recorded', () => {
  const history = createExplorationHistory({ now: () => { throw new Error('Unexpected clock access') } })
  history.visit('a', 1)
  assert.deepEqual(history.visit('a'), { nodeId: 'a', visitedAt: 1 })
  history.visit('b', 2)
  history.visit('a', 3)
  assert.deepEqual(history.getSnapshot().entries, [
    { nodeId: 'a', visitedAt: 1 }, { nodeId: 'b', visitedAt: 2 }, { nodeId: 'a', visitedAt: 3 },
  ])
})

test('back and forward move only the cursor, preserve timestamps, and safely stop at boundaries', () => {
  const history = createExplorationHistory()
  assert.equal(history.back(), null)
  assert.equal(history.forward(), null)
  history.visit('a', 1); history.visit('b', 2); history.visit('c', 3)
  const entries = history.getSnapshot().entries
  assert.equal(history.back().nodeId, 'b')
  assert.equal(history.back().nodeId, 'a')
  assert.equal(history.back(), null)
  assert.equal(history.forward().nodeId, 'b')
  assert.equal(history.forward().nodeId, 'c')
  assert.equal(history.forward(), null)
  assert.deepEqual(history.getSnapshot(), { entries, cursor: 2 })
})

test('a different concept after going backward truncates the forward branch; the current concept does not', () => {
  const history = createExplorationHistory()
  history.visit('a', 1); history.visit('b', 2); history.visit('c', 3)
  history.back()
  history.visit('b', 4)
  assert.equal(history.getSnapshot().entries.length, 3)
  history.visit('a', 5)
  assert.deepEqual(history.getSnapshot().entries, [
    { nodeId: 'a', visitedAt: 1 }, { nodeId: 'b', visitedAt: 2 }, { nodeId: 'a', visitedAt: 5 },
  ])
  assert.equal(history.forward(), null)
})

test('direct navigation addresses visit indexes, including repeated IDs, and exposes only the current path', () => {
  const history = createExplorationHistory()
  history.visit('a', 1); history.visit('b', 2); history.visit('a', 3)
  assert.deepEqual(history.goTo(0), { nodeId: 'a', visitedAt: 1 })
  assert.deepEqual(history.getPath(), [{ nodeId: 'a', visitedAt: 1 }])
  assert.deepEqual(history.goTo(2), { nodeId: 'a', visitedAt: 3 })
  assert.equal(history.getPath().length, 3)
  for (const index of [-1, 3, 0.5, NaN, Infinity]) assert.equal(history.goTo(index), null)
  assert.equal(history.getSnapshot().cursor, 2)
})

test('snapshots, paths and returned visits cannot mutate the history; failed visits are atomic', () => {
  const history = createExplorationHistory()
  history.visit('a', 1).nodeId = 'changed'
  history.visit('b', 2)
  history.back().nodeId = 'changed'
  history.getSnapshot().entries.splice(0)
  history.getPath()[0].visitedAt = 999
  const expected = history.getSnapshot()
  assert.throws(() => history.visit('  ', 3), /node ID/)
  assert.throws(() => history.visit('c', NaN), /timestamp/)
  assert.deepEqual(history.getSnapshot(), expected)
  assert.equal(history.forward().nodeId, 'b')
  assert.equal(history.goTo(0).nodeId, 'a')
  assert.equal(history.getPath()[0].visitedAt, 1)
})
