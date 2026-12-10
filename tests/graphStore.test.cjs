const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const ts = require('typescript')

const cache = new Map()
function load(name) {
  if (cache.has(name)) return cache.get(name).exports
  const filename = path.resolve(__dirname, '..', 'src', `${name}.ts`)
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const loaded = new Module(filename, module)
  cache.set(name, loaded)
  loaded.require = (id) => id.startsWith('./') ? load(id.slice(2)) : require(id)
  loaded._compile(compiled, filename)
  return loaded.exports
}

const { createGraphStore } = load('graphStore')
const { createSimulation } = load('simulation')
const node = (id, x) => ({ id, label: id, description: '', visual: { x, y: 0, radius: 1, phase: 0, speed: 1 } })
const edge = (id, sourceId, targetId) => ({ id, sourceId, targetId, label: '' })

test('merges fragments atomically, deduplicates IDs, and protects its graph from mutation', () => {
  const sample = load('graph').graph
  const original = JSON.stringify(sample)
  const store = createGraphStore(sample)
  let notifications = 0
  const unsubscribe = store.subscribe(() => { notifications++ })
  const added = store.merge({ nodes: [node('new', 20), node('new', 20)], edges: [edge('new-edge', 'node-1', 'new')] })
  assert.equal(added.nodes.length, 1)
  assert.equal(added.edges.length, 1)
  assert.deepEqual(store.merge(added), { nodes: [], edges: [] })
  assert.equal(notifications, 1)
  assert.throws(() => store.merge({ nodes: [node('other', 1), node('new', 21)] }), /Conflicting node/)
  assert.throws(() => store.merge({ nodes: [node('other', 1)], edges: [edge('bad', 'other', 'missing')] }), /unknown node/)
  assert.throws(() => store.addEdge(edge('new-edge', 'node-2', 'new')), /Conflicting edge/)
  assert.throws(() => store.merge({ nodes: [node('duplicate', 0), node('duplicate', 1)] }), /Conflicting node/)
  assert.equal(store.getGraph().nodes.some(n => n.id === 'other' || n.id === 'duplicate'), false)
  added.nodes[0].visual.x = 900
  const snapshot = store.getGraph()
  snapshot.nodes[0].label = 'changed'
  assert.equal(store.getGraph().nodes.find(n => n.id === 'new').visual.x, 20)
  assert.equal(JSON.stringify(sample), original)
  unsubscribe()
  store.addNode(node('after', 3))
  assert.equal(notifications, 1)
})

test('simulation adds particles and springs while preserving motion, pins, parameters and accumulated time', () => {
  const simulation = createSimulation({ nodes: [node('a', 0)], edges: [] },
    { timeStep: 1, repulsion: 0, springStrength: 1, springLength: 0, damping: 1 })
  const first = simulation.particles[0]
  simulation.pin('a', 2, 0)
  first.vx = 3
  simulation.advance(0.75)
  const fragment = { nodes: [node('b', 12)], edges: [edge('ab', 'a', 'b')] }
  simulation.addGraph(fragment)
  simulation.addGraph(fragment)
  assert.equal(simulation.particles.length, 2)
  assert.equal(simulation.particles[0], first)
  assert.deepEqual(simulation.particles[1], { nodeId: 'b', x: 12, y: 0, vx: 0, vy: 0 })
  assert.equal(first.vx, 3)
  assert.equal(simulation.getParameters().springStrength, 1)
  simulation.advance(0.25)
  assert.equal(first.x, 2)
  assert.equal(simulation.particles[1].vx, -10)
  assert.throws(() => simulation.addGraph({ nodes: [node('c', 8)], edges: [edge('bad', 'c', 'missing')] }), /unknown node/)
  assert.equal(simulation.particles.length, 2)
  simulation.resetLayout()
  assert.deepEqual(simulation.particles.map(({ x, y, vx, vy }) => ({ x, y, vx, vy })), [
    { x: 0, y: 0, vx: 0, vy: 0 }, { x: 12, y: 0, vx: 0, vy: 0 },
  ])
  simulation.step()
  assert.notEqual(first.x, 0)
})

test('description enrichment keeps identities and visuals, is idempotent, and protects nonempty descriptions', () => {
  const original = node('cat', 20)
  const store = createGraphStore({ nodes: [original, node('animal', 30)], edges: [edge('ca', 'cat', 'animal')] })
  const notifications = []
  store.subscribe(change => notifications.push(change))
  const enriched = { ...original, description: 'An unverified generated definition.' }
  assert.deepEqual(store.merge({ nodes: [enriched, enriched] }), { nodes: [enriched], edges: [] })
  assert.equal(store.getGraph().nodes.length, 2)
  assert.deepEqual(store.getGraph().edges, [edge('ca', 'cat', 'animal')])
  assert.deepEqual(store.getGraph().nodes[0].visual, original.visual)
  assert.deepEqual(store.merge({ nodes: [enriched, original] }), { nodes: [], edges: [] })
  assert.equal(notifications.length, 1)
  for (const conflict of [
    { ...enriched, description: 'A conflicting definition.' },
    { ...enriched, label: 'CAT' },
    { ...enriched, visual: { ...enriched.visual, x: 999 } },
  ]) assert.throws(() => store.addNode(conflict), /Conflicting node/)
  assert.equal(store.getGraph().nodes[0].description, enriched.description)
  notifications[0].nodes[0].description = 'Listener mutation'
  notifications[0].nodes[0].visual.x = 999
  assert.deepEqual(store.getGraph().nodes[0], enriched)
  const singleMerge = createGraphStore()
  assert.deepEqual(singleMerge.merge({ nodes: [original, enriched] }), { nodes: [enriched], edges: [] })
})

test('description enrichment rolls back with conflicting duplicates, identities, or invalid relationships', () => {
  const original = node('cat', 20), enriched = { ...original, description: 'Generated definition.' }
  const store = createGraphStore({ nodes: [original, node('animal', 30)], edges: [edge('ca', 'cat', 'animal')] })
  const snapshot = store.getGraph()
  let notifications = 0
  store.subscribe(() => { notifications++ })
  for (const fragment of [
    { nodes: [enriched, { ...enriched, description: 'Conflicting duplicate.' }] },
    { nodes: [enriched, { ...node('animal', 30), label: 'Conflicting identity' }] },
    { nodes: [enriched, node('new', 40)], edges: [edge('bad', 'new', 'missing')] },
    { nodes: [enriched], edges: [edge('ca', 'animal', 'cat')] },
    { nodes: [{ ...original, description: ' \t ' }] },
  ]) {
    assert.throws(() => store.merge(fragment), /Conflicting|unknown node/)
    assert.deepEqual(store.getGraph(), snapshot)
  }
  assert.equal(notifications, 0)
})

test('simulation accepts description updates without replacing particles, springs, pins, or reset positions', () => {
  const initial = { nodes: [node('cat', 0), node('animal', 12)], edges: [edge('ca', 'cat', 'animal')] }
  const simulation = createSimulation(initial,
    { timeStep: 1, repulsion: 0, springStrength: 1, springLength: 0, damping: 1 })
  const [cat, animal] = simulation.particles
  simulation.pin('cat', 2, 0)
  cat.vx = 3
  simulation.advance(0.75)
  const parameters = simulation.getParameters()
  const update = { nodes: [{ ...initial.nodes[0], description: 'Generated definition.' }], edges: [] }
  simulation.addGraph(update)
  simulation.addGraph(update)
  assert.equal(simulation.particles.length, 2)
  assert.equal(simulation.particles[0], cat)
  assert.equal(simulation.particles[1], animal)
  assert.equal(cat.vx, 3)
  assert.deepEqual(simulation.getParameters(), parameters)
  simulation.advance(0.25)
  assert.equal(cat.x, 2)
  assert.equal(animal.vx, -10) // Exactly one spring and the original accumulated time.
  simulation.resetLayout()
  assert.deepEqual(simulation.particles.map(({ x, y }) => ({ x, y })), [{ x: 0, y: 0 }, { x: 12, y: 0 }])
})
