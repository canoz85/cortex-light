const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const ts = require('typescript')

const flush = () => new Promise(setImmediate)
const fragment = (nodes = []) => ({ nodes, edges: [] })
const concept = (id, label = id, description = '') => ({ id, label, description })
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function findAll(element, type) {
  if (Array.isArray(element)) return element.flatMap((child) => findAll(child, type))
  if (!element || typeof element !== 'object') return []
  return [...(element.type === type ? [element] : []), ...findAll(element.props?.children, type)]
}
function content(element) {
  if (Array.isArray(element)) return element.map(content).join('')
  return element && typeof element === 'object' ? content(element.props?.children) : String(element ?? '')
}

// Exercise the App's form handlers and rendered state using the repository's hook harness pattern.
function setup(makeProvider) {
  const refs = [], states = [], cache = new Map()
  let refIndex = 0, stateIndex = 0
  const react = {
    useRef(initial) { return refs[refIndex++] ??= { current: initial } },
    useState(initial) {
      const index = stateIndex++
      if (!(index in states)) states[index] = initial
      return [states[index], (value) => { states[index] = typeof value === 'function' ? value(states[index]) : value }]
    },
    useEffect() {},
  }
  function load(name) {
    if (cache.has(name)) return cache.get(name).exports
    const filename = path.resolve(__dirname, '..', 'src', name + (name === 'App' ? '.tsx' : '.ts'))
    const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    const loaded = new Module(filename, module)
    cache.set(name, loaded)
    loaded.require = (id) => id === 'react' ? react : id === 'react/jsx-runtime' ?
      { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: Symbol('Fragment') } :
      id.startsWith('./') ? load(id.slice(2)) : require(id)
    loaded._compile(compiled, filename)
    return loaded.exports
  }
  const provider = makeProvider(load)
  load('knowledgeProviderFactory').createKnowledgeProvider = () => provider
  let exploration, graphStore
  const explorationModule = load('exploration')
  const original = explorationModule.createExploration
  explorationModule.createExploration = (options) => {
    graphStore = options.graphStore
    return exploration = original(options)
  }
  const App = load('App').default
  const render = () => { refIndex = 0; stateIndex = 0; return App() }
  const change = (value) => findAll(render(), 'input').find((item) => item.props.type === 'search')
    .props.onChange({ currentTarget: { value } })
  const submit = () => findAll(render(), 'form')[0].props.onSubmit({ preventDefault() {} })
  const button = (label) => findAll(render(), 'button').find((item) => content(item) === label)
  render()
  return { render, change, submit, button, get exploration() { return exploration }, get graphStore() { return graphStore } }
}

test('typing never searches; the Search submit button and Enter form submission share a guarded request', async () => {
  const pending = deferred(), calls = []
  const app = setup(() => ({ search: (query) => { calls.push(query); return pending.promise } }))
  app.change('   ')
  assert.equal(app.button('Search').props.disabled, true)
  app.submit()
  await flush()
  assert.deepEqual(calls, [])
  app.change('  requested topic  ')
  await flush()
  assert.deepEqual(calls, [])
  assert.equal(app.button('Search').props.type, 'submit')
  app.submit()
  assert.equal(app.button('Search').props.disabled, true)
  assert.match(content(app.render()), /Searching for “requested topic”/)
  app.submit()
  await flush()
  assert.deepEqual(calls, ['requested topic'])
  pending.resolve(fragment([concept('candidate', 'Alternative topic')]))
  await flush()
  assert.match(content(app.render()), /Requested conceptAdd “requested topic”/)
  assert.match(content(app.render()), /Alternative concept candidatesAdd Alternative topic/)
  assert.equal(app.button('Search').props.disabled, false)
})

test('newer submitted results survive stale successes and stale errors', async (t) => {
  t.mock.method(console, 'error', () => {})
  for (const staleFailure of [false, true]) {
    const old = deferred(), latest = deferred()
    const app = setup(() => ({ search: (query) => query === 'old' ? old.promise : latest.promise }))
    app.change('old'); app.submit()
    await flush()
    app.change('new'); app.submit()
    await flush()
    latest.resolve(fragment([concept('new-candidate')]))
    await flush()
    if (staleFailure) old.reject(new Error('old failure'))
    else old.resolve(fragment([concept('old-candidate')]))
    await flush()
    const rendered = content(app.render())
    assert.match(rendered, /Add “new”/)
    assert.match(rendered, /Add new-candidate/)
    assert.doesNotMatch(rendered, /old-candidate|old failure|Search failed/)
  }
})

test('search failure exposes the reason and Retry resubmits the failed query', async (t) => {
  t.mock.method(console, 'error', () => {})
  const calls = []
  const app = setup(() => ({ search: async (query) => {
    calls.push(query)
    if (calls.length === 1) throw new Error('Ollama server is unavailable')
    return fragment()
  } }))
  app.change('topic'); app.submit()
  await flush()
  assert.match(content(app.render()), /Ollama server is unavailable.*retry/)
  app.change('unsubmitted edit')
  app.button('Retry search').props.onClick()
  await flush()
  assert.deepEqual(calls, ['topic', 'topic'])
  assert.ok(app.button('Add “topic”'))
})

test('requested concept is registered remotely, inserted once, then expanded separately with the returned identity', async () => {
  const requested = concept('backend-owned-id', 'Requested topic')
  const alternative = concept('alternative', 'Alternative topic', 'Provider description')
  const registration = deferred(), calls = []
  let registered = false
  const app = setup((load) => new (load('remoteKnowledgeProvider').RemoteKnowledgeProvider)({ fetchRequest: async (url, options) => {
    calls.push({ url, options })
    const response = (value) => ({ ok: true, json: async () => value })
    if (url.startsWith('/api/knowledge/search')) return response(fragment([alternative]))
    if (url === '/api/knowledge/resolve') {
      assert.equal(options.method, 'POST')
      assert.deepEqual(JSON.parse(options.body), { query: 'Requested topic' })
      await registration.promise
      registered = true
      return response(requested)
    }
    assert.equal(url, '/api/knowledge/expand/backend-owned-id')
    assert.equal(registered, true)
    return response({ nodes: [requested, alternative], edges: [
      { id: 'relationship', sourceId: requested.id, targetId: alternative.id, label: 'uses' },
    ] })
  } }))
  app.change('Requested topic'); app.submit()
  await flush()
  assert.match(content(app.render()), /No description available/)
  app.button('Add “Requested topic”').props.onClick()
  app.button('Add “Requested topic”').props.onClick()
  await flush()
  assert.equal(app.button('Add “Requested topic”').props.disabled, true)
  assert.match(content(app.render()), /Resolving and adding/)
  assert.equal(app.graphStore.getGraph().nodes.length, 0)
  registration.resolve()
  await flush()
  const graph = app.graphStore.getGraph()
  assert.equal(graph.nodes.length, 1)
  assert.equal(graph.nodes[0].id, requested.id)
  assert.equal(graph.nodes[0].description, '')
  assert.equal(graph.edges.length, 0)
  assert.equal(calls.length, 2)
  assert.equal(app.exploration.getExpansionState(requested.id), 'unexplored')
  await app.exploration.expand(requested.id)
  assert.equal(app.graphStore.getGraph().nodes.length, 2)
  assert.equal(app.graphStore.getGraph().edges.length, 1)
  app.exploration.addResult(requested)
  await app.exploration.expand(requested.id)
  assert.equal(calls.length, 3)
})

test('failed registration is retryable and a superseded registration cannot add a stale graph node', async () => {
  let calls = 0
  const late = deferred()
  const app = setup(() => ({
    search: async () => fragment(),
    resolve: async () => { if (++calls === 1) throw new Error('Registration unavailable'); return late.promise },
  }))
  app.change('first'); app.submit()
  await flush()
  app.button('Add “first”').props.onClick()
  await flush()
  assert.match(content(app.render()), /Registration unavailable.*Retry/)
  assert.equal(app.button('Add “first”').props.disabled, false)
  app.button('Add “first”').props.onClick()
  await flush()
  app.change('second'); app.submit()
  await flush()
  late.resolve(concept('registered-first', 'first'))
  await flush()
  assert.equal(app.graphStore.getGraph().nodes.length, 0)
  assert.ok(app.button('Add “second”'))
})

test('exact requested matches are separated from alternatives and static requested labels remain expandable', async () => {
  const app = setup((load) => new (load('staticKnowledgeProvider').StaticKnowledgeProvider)())
  app.change('  machine learning  '); app.submit()
  await flush()
  assert.ok(app.button('Add “machine learning”'))
  assert.equal(app.button('Add Machine Learning'), undefined)
  app.button('Add “machine learning”').props.onClick()
  await flush()
  assert.equal(app.graphStore.getGraph().nodes[0].id, 'machine-learning')
  await app.exploration.expand('machine-learning')
  assert.ok(app.graphStore.getGraph().edges.length > 0)
  app.change('Previously unknown topic'); app.submit()
  await flush()
  app.button('Add “Previously unknown topic”').props.onClick()
  await flush()
  const node = app.graphStore.getGraph().nodes.find((item) => item.label === 'Previously unknown topic')
  assert.equal(node.description, '')
  await app.exploration.expand(node.id)
  assert.equal(app.exploration.getExpansionState(node.id), 'expanded')
})
