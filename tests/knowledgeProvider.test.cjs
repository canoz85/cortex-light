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

const { StaticKnowledgeProvider } = load('staticKnowledgeProvider')
const { staticKnowledgeData } = load('staticKnowledgeData')

test('search finds case-insensitive label substrings and ignores surrounding whitespace', async () => {
  const provider = new StaticKnowledgeProvider()
  const lower = await provider.search('learning')
  assert.deepEqual(await provider.search('  LeArNiNg  '), lower)
  assert.ok(lower.nodes.some((node) => node.id === 'reinforcement-learning'))
  assert.ok(lower.nodes.some((node) => node.id === 'machine-learning'))
  assert.deepEqual(lower.edges, [])
  assert.deepEqual(await provider.search('unknown concept'), { nodes: [], edges: [] })
  assert.deepEqual(await provider.search('  '), { nodes: [], edges: [] })
})

test('expansion includes incoming and outgoing direct relationships with their endpoints', async () => {
  const provider = new StaticKnowledgeProvider()
  const result = await provider.expand('reinforcement-learning')
  assert.ok(result.edges.some((edge) => edge.sourceId === 'machine-learning' && edge.targetId === 'reinforcement-learning'))
  assert.ok(result.edges.some((edge) => edge.sourceId === 'reinforcement-learning' && edge.targetId === 'agent'))
  assert.ok(result.edges.every((edge) => edge.sourceId === 'reinforcement-learning' || edge.targetId === 'reinforcement-learning'))
  const ids = new Set(result.nodes.map((node) => node.id))
  assert.ok(ids.has('reinforcement-learning'))
  assert.ok(result.edges.every((edge) => ids.has(edge.sourceId) && ids.has(edge.targetId)))
  assert.ok(!ids.has('action'))
  assert.deepEqual(await provider.expand('unknown'), { nodes: [], edges: [] })
})

test('sample identities and references are unique, stable, and protected from caller mutation', async () => {
  const provider = new StaticKnowledgeProvider()
  const other = new StaticKnowledgeProvider()
  const { nodes, edges } = staticKnowledgeData
  assert.equal(nodes.length, 40)
  assert.equal(new Set(nodes.map((node) => node.id)).size, nodes.length)
  assert.equal(new Set(edges.map((edge) => edge.id)).size, edges.length)
  const nodeIds = new Set(nodes.map((node) => node.id))
  assert.ok(edges.every((edge) => nodeIds.has(edge.sourceId) && nodeIds.has(edge.targetId)))
  for (const node of nodes) {
    const first = await provider.expand(node.id)
    assert.deepEqual(await provider.expand(node.id), first)
    assert.deepEqual(await other.expand(node.id), first)
    assert.deepEqual(first.edges, edges.filter((edge) => edge.sourceId === node.id || edge.targetId === node.id))
    const returnedIds = new Set(first.nodes.map((item) => item.id))
    assert.ok(first.edges.every((edge) => returnedIds.has(edge.sourceId) && returnedIds.has(edge.targetId)))
    assert.ok((await provider.search(node.label)).nodes.some((item) => item.id === node.id))
  }
  const first = await provider.expand('agent')
  const expected = structuredClone(first)
  first.nodes[0].label = 'changed'
  first.edges[0].id = 'changed'
  assert.deepEqual(await provider.expand('agent'), expected)
  const search = await provider.search('agent')
  search.nodes[0].label = 'changed'
  assert.equal((await provider.search('agent')).nodes[0].label, 'Agent')
})

test('static resolution reuses known nodes and registers requested labels for later expansion', async () => {
  const provider = new StaticKnowledgeProvider()
  assert.equal((await provider.resolve(' MACHINE   LEARNING ')).id, 'machine-learning')
  const node = await provider.resolve(' New requested concept / ü ')
  assert.equal(node.label, 'New requested concept / ü')
  assert.equal(node.description, '')
  assert.deepEqual(await provider.resolve('NEW REQUESTED CONCEPT / ü'), node)
  assert.deepEqual(await provider.expand(node.id), { nodes: [node], edges: [] })
  assert.deepEqual((await provider.search('New requested concept')).nodes, [node])
  node.label = 'Caller mutation'
  assert.equal((await provider.resolve('new requested concept / ü')).label, 'New requested concept / ü')
  await assert.rejects(provider.resolve('  '), /Enter a concept/)
})
