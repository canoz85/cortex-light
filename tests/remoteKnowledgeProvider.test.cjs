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

const { RemoteKnowledgeProvider } = load('remoteKnowledgeProvider')
const node = { id: 'a', label: 'A', description: 'A concept' }
const other = { id: 'b', label: 'B', description: 'Another concept' }
const edge = { id: 'ab', sourceId: 'a', targetId: 'b', label: 'relates to' }
const response = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data })

test('context-aware expansion sends directed graph context by POST; baseline remains GET', async () => {
  const calls = []
  const fetchRequest = async (url, options) => { calls.push({ url, options }); return response({ nodes: [node], edges: [] }) }
  const context = { anchor: node, relatedConcepts: [other], relationships: [{ ...edge, sourceId: 'b', targetId: 'a' }] }
  const aware = new RemoteKnowledgeProvider({ fetchRequest, expansionMode: 'context-aware' })
  await aware.expand('a', context)
  assert.equal(calls[0].url, '/api/knowledge/expand/a')
  assert.equal(calls[0].options.method, 'POST')
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[0].options.body), context)
  await assert.rejects(aware.expand('a'), /context is required/)
  const free = new RemoteKnowledgeProvider({ fetchRequest })
  await free.expand('a', context)
  assert.equal(calls[1].options.method, undefined)
  assert.equal(calls[1].options.body, undefined)
})

test('default fetch uses the global receiver for search and expansion', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async function (url) {
    assert.equal(this, globalThis)
    calls.push(url)
    return response({ nodes: [node, other], edges: [edge] })
  })
  const provider = new RemoteKnowledgeProvider()
  assert.deepEqual(await provider.search('a'), { nodes: [node, other], edges: [] })
  assert.deepEqual(await provider.expand('a'), { nodes: [node, other], edges: [edge] })
  assert.deepEqual(calls, ['/api/knowledge/search?q=a', '/api/knowledge/expand/a'])
})

test('search encodes the query and adapts the backend fragment to the existing nodes-only contract', async () => {
  const calls = []
  const provider = new RemoteKnowledgeProvider({ fetchRequest: async (url, options) => {
    calls.push({ url, options })
    return response({ nodes: [node], edges: [edge] })
  } })
  assert.deepEqual(await provider.search('A & ü/?#'), { nodes: [node], edges: [] })
  const url = new URL(calls[0].url, 'http://localhost')
  assert.equal(url.pathname, '/api/knowledge/search')
  assert.equal(url.searchParams.get('q'), 'A & ü/?#')
  assert.ok(calls[0].options.signal instanceof AbortSignal)
})

test('expansion encodes IDs and preserves directed edges and empty fragments', async () => {
  const calls = []
  const provider = new RemoteKnowledgeProvider({ fetchRequest: async (url) => {
    calls.push(url)
    return response(calls.length === 1 ? { nodes: [node, other], edges: [edge] } : { nodes: [], edges: [] })
  } })
  assert.deepEqual(await provider.expand('a/b ?#ü'), { nodes: [node, other], edges: [edge] })
  assert.equal(calls[0], '/api/knowledge/expand/a%2Fb%20%3F%23%C3%BC')
  assert.deepEqual(await provider.expand('unknown'), { nodes: [], edges: [] })
  await assert.rejects(provider.expand('..'), /Invalid node ID/)
})

test('HTTP, network, invalid JSON, and malformed structures reject without a fallback', async () => {
  const bad = [null, {}, { nodes: [], edges: null }, { nodes: [{ ...node, description: null }], edges: [] },
    { nodes: [node], edges: [{ ...edge, sourceId: 1 }] }]
  for (const value of bad) {
    const provider = new RemoteKnowledgeProvider({ fetchRequest: async () => response(value) })
    await assert.rejects(provider.search('a'), /Invalid knowledge response/)
  }
  const http = new RemoteKnowledgeProvider({ fetchRequest: async () => response({}, 503) })
  await assert.rejects(http.expand('a'), /HTTP 503/)
  const detail = new RemoteKnowledgeProvider({ fetchRequest: async () => response({ detail: 'Ollama model unavailable' }, 503) })
  await assert.rejects(detail.search('a'), /HTTP 503: Ollama model unavailable/)
  const network = new RemoteKnowledgeProvider({ fetchRequest: async () => { throw new Error('offline') } })
  await assert.rejects(network.search('a'), /offline/)
  const json = new RemoteKnowledgeProvider({ fetchRequest: async () => ({ ok: true, json: async () => { throw new Error('bad JSON') } }) })
  await assert.rejects(json.expand('a'), /Invalid knowledge response JSON/)
})

test('timeout aborts and rejects even when fetch or response body never settles', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let signal
  const provider = new RemoteKnowledgeProvider({ timeoutMs: 100, fetchRequest: (_url, options) => {
    signal = options.signal
    return new Promise(() => {})
  } })
  const pending = provider.search('a')
  const rejected = assert.rejects(pending, /timed out/)
  t.mock.timers.tick(100)
  await rejected
  assert.equal(signal.aborted, true)
  const body = new RemoteKnowledgeProvider({ timeoutMs: 100, fetchRequest: async () => ({ ok: true, json: () => new Promise(() => {}) }) })
  const pendingBody = body.expand('a')
  const bodyRejected = assert.rejects(pendingBody, /timed out/)
  await Promise.resolve()
  t.mock.timers.tick(100)
  await bodyRejected
})

test('provider selection defaults to static and rejects invalid configuration', () => {
  const { createKnowledgeProvider } = load('knowledgeProviderFactory')
  assert.ok(createKnowledgeProvider() instanceof load('staticKnowledgeProvider').StaticKnowledgeProvider)
  assert.ok(createKnowledgeProvider('static') instanceof load('staticKnowledgeProvider').StaticKnowledgeProvider)
  assert.ok(createKnowledgeProvider('remote') instanceof RemoteKnowledgeProvider)
  assert.throws(() => createKnowledgeProvider('remtoe'), /Invalid knowledge provider/)
})

test('remote failures reach exploration and expansion can be retried', async () => {
  let fail = true
  const provider = new RemoteKnowledgeProvider({ fetchRequest: async () => fail ? response({}, 503) : response({ nodes: [node, other], edges: [edge] }) })
  const graphStore = load('graphStore').createGraphStore()
  const exploration = load('exploration').createExploration({ provider, graphStore, getCenter: () => ({ x: 0, y: 0 }), getPosition: () => ({ x: 0, y: 0 }) })
  await assert.rejects(exploration.search('a'), /HTTP 503/)
  exploration.addResult(node)
  await assert.rejects(exploration.expand('a'), /HTTP 503/)
  assert.equal(exploration.getExpansionState('a'), 'failed')
  fail = false
  await exploration.expand('a')
  assert.equal(exploration.getExpansionState('a'), 'expanded')
  assert.equal(graphStore.getGraph().edges.length, 1)
})

test('resolution posts the requested label, preserves server identity, and skips empty queries', async () => {
  const calls = []
  const provider = new RemoteKnowledgeProvider({ fetchRequest: async (url, options) => {
    calls.push({ url, options })
    return response({ id: 'server-id', label: 'A & ü/?#', description: '' })
  } })
  assert.deepEqual(await provider.search(' \t '), { nodes: [], edges: [] })
  await assert.rejects(provider.resolve(' \t '), /Enter a concept/)
  assert.equal(calls.length, 0)
  assert.deepEqual(await provider.resolve(' A & ü/?# '), { id: 'server-id', label: 'A & ü/?#', description: '' })
  assert.equal(calls[0].url, '/api/knowledge/resolve')
  assert.equal(calls[0].options.method, 'POST')
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[0].options.body), { query: 'A & ü/?#' })
  assert.ok(calls[0].options.signal instanceof AbortSignal)
})

test('resolution rejects malformed nodes and server failures without inventing an identity', async () => {
  for (const invalid of [null, { nodes: [node], edges: [] }, { ...node, id: '' }, { ...node, label: ' ' }, { ...node, description: null }]) {
    const provider = new RemoteKnowledgeProvider({ fetchRequest: async () => response(invalid) })
    await assert.rejects(provider.resolve('requested'), /Invalid resolved concept/)
  }
  const provider = new RemoteKnowledgeProvider({ fetchRequest: async () => response({ detail: 'Cannot register concept' }, 503) })
  await assert.rejects(provider.resolve('requested'), /HTTP 503: Cannot register concept/)
})
