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

const { createExploration } = load('exploration')
const { createGraphStore } = load('graphStore')
const { createSimulation } = load('simulation')
const { StaticKnowledgeProvider } = load('staticKnowledgeProvider')

test('expansion receives a detached snapshot of the current one-hop graph', async () => {
  let received
  const provider = { expand: async (id, context) => { received = context; return { nodes: [], edges: [] } } }
  const { exploration, graphStore } = setup(provider)
  exploration.addResult({ id: 'a', label: 'A', description: 'Anchor' })
  exploration.addResult({ id: 'b', label: 'B', description: 'Neighbor' })
  graphStore.addEdge({ id: 'ba', sourceId: 'b', targetId: 'a', label: 'supports' })
  const request = exploration.expand('a')
  graphStore.addNode({ id: 'c', label: 'C', description: '', visual: { x: 0, y: 0, radius: 1, phase: 0, speed: 1 } })
  await request
  assert.deepEqual(received, { anchor: { id: 'a', label: 'A', description: 'Anchor' },
    relatedConcepts: [{ id: 'b', label: 'B', description: 'Neighbor' }],
    relationships: [{ id: 'ba', sourceId: 'b', targetId: 'a', label: 'supports' }] })
  received.anchor.label = 'Changed'
  assert.equal(graphStore.getGraph().nodes[0].label, 'A')
})

function setup(provider = new StaticKnowledgeProvider()) {
  const graphStore = createGraphStore()
  const simulation = createSimulation(graphStore.getGraph(), { timeStep: 1, repulsion: 0, springStrength: 0, damping: 1 })
  graphStore.subscribe((added) => simulation.addGraph(added))
  const camera = { x: 25, y: 50, zoom: 2 }
  const exploration = createExploration({ provider, graphStore, getCenter: () => camera,
    getPosition: (id) => simulation.particles.find((particle) => particle.nodeId === id) })
  return { graphStore, simulation, camera, exploration }
}

test('search insertion and recursive manual expansion preserve graph and runtime state', async () => {
  const { graphStore, simulation, camera, exploration } = setup()
  assert.deepEqual(graphStore.getGraph(), { nodes: [], edges: [] })
  const root = (await exploration.search('reinforcement learning')).nodes[0]
  exploration.addResult(root)
  const first = simulation.particles[0]
  assert.deepEqual({ x: first.x, y: first.y, vx: first.vx, vy: first.vy }, { x: 25, y: 50, vx: 0, vy: 0 })
  simulation.pin(root.id, 120, 200)
  first.vx = 4
  simulation.advance(0.75)
  const originalVisual = graphStore.getGraph().nodes[0].visual
  await exploration.expand(root.id)
  assert.equal(exploration.getExpansionState(root.id), 'expanded')
  assert.equal(simulation.particles[0], first)
  assert.equal(first.vx, 4)
  assert.deepEqual(camera, { x: 25, y: 50, zoom: 2 })
  assert.deepEqual(simulation.getParameters(), { timeStep: 1, repulsion: 0, springStrength: 0, springLength: 160, damping: 1, minDistance: 1 })
  const graph = graphStore.getGraph()
  assert.deepEqual(graph.nodes[0].visual, originalVisual)
  for (const node of graph.nodes.slice(1)) assert.ok(Math.abs(Math.hypot(node.visual.x - 120, node.visual.y - 200) - 160) < 1e-9)
  const particleCount = simulation.particles.length
  exploration.addResult(root)
  await exploration.expand(root.id)
  assert.equal(simulation.particles.length, particleCount)
  assert.deepEqual(graphStore.getGraph(), graph)
  await exploration.expand('agent')
  const recursive = graphStore.getGraph()
  assert.ok(recursive.nodes.some((node) => node.id === 'action'))
  assert.equal(new Set(recursive.nodes.map((node) => node.id)).size, recursive.nodes.length)
  assert.equal(new Set(recursive.edges.map((edge) => edge.id)).size, recursive.edges.length)
  assert.deepEqual(recursive.nodes.find((node) => node.id === root.id).visual, originalVisual)
  const action = simulation.particles.find((particle) => particle.nodeId === 'action')
  const actionStart = action.x
  action.vx = 3
  simulation.advance(0.25)
  assert.equal(first.x, 120)
  assert.equal(first.vx, 4)
  assert.equal(action.x, actionStart + 3)
  simulation.release(root.id)
  simulation.advance(0.25)
  assert.equal(action.x, actionStart + 3)
})

test('placement is deterministic and uses the anchor position when the request resolves', async () => {
  let finish
  const base = new StaticKnowledgeProvider()
  const a = setup({ search: (query) => base.search(query), expand: (id) => new Promise((resolve) => { finish = async () => resolve(await base.expand(id)) }) })
  const b = setup(base)
  for (const s of [a, b]) {
    const node = (await s.exploration.search('agent')).nodes[0]
    s.exploration.addResult(node)
    const request = s.exploration.expand(node.id)
    await Promise.resolve()
    s.simulation.particles[0].x = 300
    s.simulation.particles[0].y = -40
    if (s === a) await finish()
    await request
  }
  assert.deepEqual(a.graphStore.getGraph(), b.graphStore.getGraph())
})

test('deduplicates concurrent requests and retries failed expansions', async () => {
  let calls = 0
  let resolve
  const provider = {
    search: async () => ({ nodes: [{ id: 'a', label: 'A', description: '' }], edges: [] }),
    expand: () => { calls++; return new Promise((done) => { resolve = done }) },
  }
  const { exploration, graphStore } = setup(provider)
  exploration.addResult((await exploration.search('a')).nodes[0])
  const states = []
  exploration.subscribe((id, state) => states.push([id, state]))
  const one = exploration.expand('a')
  const two = exploration.expand('a')
  assert.equal(one, two)
  assert.equal(exploration.getExpansionState('a'), 'loading')
  await Promise.resolve()
  assert.equal(calls, 1)
  resolve({ nodes: [{ id: 'b', label: 'B', description: '' }], edges: [{ id: 'ab', sourceId: 'a', targetId: 'missing', label: '' }] })
  await assert.rejects(one, /unknown node/)
  assert.equal(exploration.getExpansionState('a'), 'failed')
  assert.equal(graphStore.getGraph().nodes.length, 1)
  const retry = exploration.expand('a')
  await Promise.resolve()
  resolve({ nodes: [{ id: 'b', label: 'B', description: '' }], edges: [{ id: 'ab', sourceId: 'a', targetId: 'b', label: '' }] })
  await retry
  assert.equal(calls, 2)
  assert.equal(exploration.getExpansionState('a'), 'expanded')
  assert.deepEqual(states.map(([, state]) => state), ['loading', 'failed', 'loading', 'expanded'])
  await exploration.expand('a')
  assert.equal(calls, 2)
})

test('search shares concurrent trimmed queries, skips blanks, and releases failed requests for retry', async () => {
  let calls = 0, reject
  const { exploration } = setup({ search: () => {
    calls++
    return calls === 1 ? new Promise((_, fail) => { reject = fail }) : Promise.resolve({ nodes: [], edges: [] })
  } })
  assert.deepEqual(await exploration.search('  '), { nodes: [], edges: [] })
  const first = exploration.search(' topic ')
  assert.equal(first, exploration.search('topic'))
  await Promise.resolve()
  assert.equal(calls, 1)
  const failure = assert.rejects(first, /unavailable/)
  reject(new Error('unavailable'))
  await failure
  await exploration.search('topic')
  assert.equal(calls, 2)
})

test('Cat regression enriches an existing anchor and discovers four concepts while preserving visual state', async () => {
  const fixture = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../backend/tests/fixtures/gpt_oss_cat_expansion.json'), 'utf8'))
  const fragment = {
    nodes: fixture.concepts.map(({ label, description }) => ({ id: label.toLowerCase(), label, description })),
    edges: fixture.relationships.map(({ source, target, label }, index) => ({
      id: `cat-${index}`, sourceId: source.toLowerCase(), targetId: target.toLowerCase(), label,
    })),
  }
  let calls = 0
  const { exploration, graphStore, simulation, camera } = setup({ expand: async () => { calls++; return fragment } })
  const anchor = { id: 'cat', label: 'Cat', description: '' }
  exploration.addResult(anchor)
  const particle = simulation.particles[0], visual = graphStore.getGraph().nodes[0].visual
  simulation.pin('cat', 120, 200)
  particle.vx = 4
  simulation.advance(0.75)
  await exploration.expand('cat')
  assert.equal(exploration.getExpansionState('cat'), 'expanded')
  assert.deepEqual(graphStore.getGraph().nodes.map(n => n.label), ['Cat', 'Animal', 'Pet', 'Feline', 'Whiskers'])
  assert.equal(graphStore.getGraph().nodes[0].description, fixture.concepts[0].description)
  assert.deepEqual(graphStore.getGraph().nodes[0].visual, visual)
  assert.equal(graphStore.getGraph().edges.length, 4)
  assert.equal(simulation.particles.length, 5)
  assert.equal(simulation.particles[0], particle)
  assert.equal(particle.x, 120)
  assert.equal(particle.y, 200)
  assert.equal(particle.vx, 4)
  assert.deepEqual(camera, { x: 25, y: 50, zoom: 2 })
  exploration.addResult(anchor) // Stale empty candidates must not erase enrichment.
  exploration.addResult(fragment.nodes[0])
  await exploration.expand('cat')
  assert.equal(calls, 1)
  assert.equal(simulation.particles.length, 5)
})

test('failed enrichment preserves graph and particles, and a valid retry enriches atomically', async () => {
  let response
  const { exploration, graphStore, simulation } = setup({ expand: async () => response })
  const anchor = { id: 'cat', label: 'Cat', description: '' }
  exploration.addResult(anchor)
  const before = graphStore.getGraph(), particle = simulation.particles[0]
  const enriched = { ...anchor, description: 'Generated definition.' }
  response = { nodes: [enriched, { id: 'new', label: 'New', description: 'New definition.' }],
    edges: [{ id: 'bad', sourceId: 'cat', targetId: 'missing', label: 'uses' }] }
  await assert.rejects(exploration.expand('cat'), /unknown node/)
  assert.equal(exploration.getExpansionState('cat'), 'failed')
  assert.deepEqual(graphStore.getGraph(), before)
  assert.equal(simulation.particles.length, 1)
  assert.equal(simulation.particles[0], particle)
  response = { nodes: [enriched], edges: [] }
  await exploration.expand('cat')
  assert.equal(exploration.getExpansionState('cat'), 'expanded')
  assert.equal(graphStore.getGraph().nodes[0].description, enriched.description)
  assert.equal(simulation.particles[0], particle)
})
