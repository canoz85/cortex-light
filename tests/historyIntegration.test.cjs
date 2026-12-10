const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const ts = require('typescript')
const flush = () => new Promise(setImmediate)
const concept = (id) => ({ id, label: `Concept ${id}`, description: `Description ${id}` })
function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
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

function setup(t, provider) {
  const listeners = new Map(), refs = [], states = [], effects = [], cache = new Map()
  let refIndex = 0, stateIndex = 0, effectIndex = 0, frame, camera, simulation, store, history
  const pendingEffects = []
  let captured = false
  const context = { setTransform() {} }
  const canvas = {
    style: {}, getContext: () => context,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 1000, width: 1000, height: 1000 }),
    addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name),
    setPointerCapture: () => { captured = true }, hasPointerCapture: () => captured,
    releasePointerCapture: () => { captured = false },
  }
  const previousWindow = global.window
  global.window = { innerWidth: 1000, innerHeight: 1000, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {},
    requestAnimationFrame: (callback) => { frame = callback; return 1 }, cancelAnimationFrame() {} }
  t.after(() => { effects.forEach((effect) => effect?.cleanup?.()); global.window = previousWindow })
  const react = {
    useRef(initial) { const index = refIndex++; return refs[index] ??= { current: index === 0 ? canvas : initial } },
    useState(initial) {
      const index = stateIndex++
      if (!(index in states)) states[index] = initial
      return [states[index], (value) => { states[index] = typeof value === 'function' ? value(states[index]) : value }]
    },
    useEffect(callback, deps) {
      const index = effectIndex++, old = effects[index]
      if (!old || deps.some((value, i) => value !== old.deps[i])) pendingEffects.push(() => {
        old?.cleanup?.()
        effects[index] = { deps, cleanup: callback() }
      })
    },
  }
  function load(name) {
    if (cache.has(name)) return cache.get(name).exports
    const filename = path.resolve(__dirname, '..', 'src', name + (name === 'App' ? '.tsx' : '.ts'))
    const loaded = new Module(filename, module)
    cache.set(name, loaded)
    loaded.require = (id) => id === 'react' ? react : id === 'react/jsx-runtime' ?
      { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: Symbol('Fragment') } :
      id.startsWith('./') ? load(id.slice(2)) : require(id)
    loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText, filename)
    return loaded.exports
  }
  load('knowledgeProviderFactory').createKnowledgeProvider = () => provider
  const historyModule = load('explorationHistory'), createHistory = historyModule.createExplorationHistory
  let timestamp = 100
  historyModule.createExplorationHistory = () => history = createHistory({ now: () => timestamp++ })
  const simulationModule = load('simulation'), createSimulation = simulationModule.createSimulation
  simulationModule.createSimulation = (...args) => simulation = createSimulation(...args)
  const graphModule = load('graphStore'), createStore = graphModule.createGraphStore
  graphModule.createGraphStore = (...args) => {
    const created = createStore(...args)
    store ??= created
    return created
  }
  load('renderer').renderGraph = (options) => { camera = options.camera }
  const App = load('App').default
  function render() {
    refIndex = 0; stateIndex = 0; effectIndex = 0
    const tree = App()
    pendingEffects.splice(0).forEach((effect) => effect())
    return tree
  }
  const button = (label) => findAll(render(), 'button').find((item) => content(item) === label)
  const change = (value) => findAll(render(), 'input').find((item) => item.props.type === 'search')
    .props.onChange({ currentTarget: { value } })
  const submit = () => findAll(render(), 'form')[0].props.onSubmit({ preventDefault() {} })
  async function add(id) {
    change(id); submit(); await flush()
    button(`Add “${id}”`).props.onClick(); await flush()
  }
  const send = (type, x, y, buttons = 0) => listeners.get(type)({ type, pointerType: 'mouse', pointerId: 1, button: 0, buttons, clientX: x, clientY: y })
  function locate(id) {
    const particle = simulation.particles.find((item) => item.nodeId === id)
    camera.x = particle.x; camera.y = particle.y
    frame(0)
  }
  function click(id) {
    locate(id)
    send('pointerdown', 500, 500, 1); send('pointerup', 500, 500)
  }
  const historyButtons = () => findAll(findAll(render(), 'ol').find((item) => item.props['aria-label'] === 'Concept visits'), 'button')
  const selected = () => content(findAll(render(), 'aside')[0] && findAll(findAll(render(), 'aside')[0], 'h2')[0])
  render(); frame(0)
  return { render, button, add, change, submit, click, send, locate, historyButtons, selected,
    get history() { return history }, get camera() { return camera }, get simulation() { return simulation }, get store() { return store } }
}

test('App records only intentional visits; history navigation makes no provider requests and preserves graph, physics and zoom', async (t) => {
  const calls = []
  const provider = {
    search: async (...args) => { calls.push(['search', ...args]); return { nodes: [concept(args[0])], edges: [] } },
    resolve: async (...args) => { calls.push(['resolve', ...args]); return concept(args[0]) },
    expand: async (...args) => {
      calls.push(['expand', ...args])
      return { nodes: [concept(args[0]), concept(`${args[0]}-related`)], edges: [
        { id: `${args[0]}-edge`, sourceId: args[0], targetId: `${args[0]}-related`, label: 'uses' },
      ] }
    },
  }
  const app = setup(t, provider)
  assert.equal(findAll(app.render(), 'details')[0].props.open, undefined)
  assert.equal(app.button('Back').props.disabled, true)
  assert.equal(app.button('Forward').props.disabled, true)
  await app.add('a'); await app.add('b')
  assert.deepEqual(app.history.getPath().map((visit) => visit.nodeId), ['a', 'b'])
  app.locate('a')
  app.send('pointermove', 500, 500)
  app.send('pointerdown', 500, 500, 1)
  app.send('pointermove', 520, 510, 1)
  app.send('pointerup', 520, 510)
  assert.equal(app.history.getSnapshot().entries.length, 2)
  assert.equal(calls.filter(([operation]) => operation === 'expand').length, 0)
  app.click('b'); await flush()
  assert.equal(app.history.getSnapshot().entries.length, 2)
  assert.equal(app.store.getGraph().nodes.length, 3)
  app.click('a'); await flush()
  assert.deepEqual(app.history.getPath().map((visit) => visit.nodeId), ['a', 'b', 'a'])
  assert.equal(app.store.getGraph().nodes.length, 4)
  const beforeRequests = structuredClone(calls), beforeGraph = app.store.getGraph()
  const particles = app.simulation.particles, beforeParticles = structuredClone(particles)
  const parameters = app.simulation.getParameters()
  const entries = app.history.getSnapshot().entries
  app.camera.zoom = 2.3
  app.button('Back').props.onClick()
  assert.equal(app.selected(), 'Concept b')
  assert.equal(app.history.getSnapshot().cursor, 1)
  const target = particles.find((particle) => particle.nodeId === 'b')
  assert.deepEqual(app.camera, { x: target.x, y: target.y, zoom: 2.3 })
  assert.equal(app.historyButtons()[1].props['aria-current'], 'step')
  app.historyButtons()[0].props.onClick()
  assert.equal(app.history.getSnapshot().cursor, 0)
  assert.equal(app.selected(), 'Concept a')
  app.button('Forward').props.onClick()
  assert.equal(app.selected(), 'Concept b')
  app.historyButtons()[2].props.onClick()
  assert.equal(app.selected(), 'Concept a')
  assert.equal(app.history.getSnapshot().cursor, 2)
  await flush()
  assert.deepEqual(calls, beforeRequests)
  assert.deepEqual(app.store.getGraph(), beforeGraph)
  assert.equal(app.simulation.particles, particles)
  assert.deepEqual(particles, beforeParticles)
  assert.deepEqual(app.simulation.getParameters(), parameters)
  assert.deepEqual(app.history.getSnapshot().entries, entries)
  assert.equal(app.camera.zoom, 2.3)
  assert.ok(calls.every((call) => call.length === (call[0] === 'expand' ? 3 : 2)))
  app.button('Back').props.onClick()
  app.click('b-related'); await flush()
  assert.deepEqual(app.history.getPath().map((visit) => visit.nodeId), ['a', 'b', 'b-related'])
  assert.equal(app.button('Forward').props.disabled, true)
  // Truncating navigation never removes abandoned concepts from the graph.
  assert.ok(app.store.getGraph().nodes.some((node) => node.id === 'a'))
})

test('history navigation leaves in-flight searches usable and supersedes a pending requested-concept insertion', async (t) => {
  const search = deferred(), registration = deferred(), calls = []
  const app = setup(t, {
    search: async (id) => { calls.push(['search', id]); return id === 'c' ? search.promise : { nodes: [], edges: [] } },
    resolve: async (id) => { calls.push(['resolve', id]); return id === 'c' ? registration.promise : concept(id) },
    expand: async (id) => { calls.push(['expand', id]); throw new Error('History must not expand') },
  })
  await app.add('a'); await app.add('b')
  app.change('c'); app.submit(); await flush()
  const beforeNavigation = structuredClone(calls)
  app.button('Back').props.onClick()
  search.resolve({ nodes: [], edges: [] }); await flush()
  assert.deepEqual(calls, beforeNavigation)
  assert.ok(app.button('Add “c”'))
  app.button('Add “c”').props.onClick(); await flush()
  app.button('Forward').props.onClick()
  registration.resolve(concept('c')); await flush()
  assert.equal(app.selected(), 'Concept b')
  assert.deepEqual(app.history.getPath().map((visit) => visit.nodeId), ['a', 'b'])
  assert.equal(app.store.getGraph().nodes.some((node) => node.id === 'c'), false)
  assert.equal(app.button('Add “c”').props.disabled, false)
  assert.equal(calls.some(([operation]) => operation === 'expand'), false)
})

test('anchor enrichment updates selected details without changing history, relationships, or visual state', async (t) => {
  const pending = deferred()
  const anchor = { id: 'cat', label: 'Cat', description: '' }
  const app = setup(t, {
    search: async () => ({ nodes: [], edges: [] }), resolve: async () => anchor,
    expand: async () => pending.promise,
  })
  await app.add('cat')
  const original = app.store.getGraph().nodes[0]
  app.store.merge({ nodes: [{ id: 'animal', label: 'Animal', description: 'An existing concept.',
    visual: { ...original.visual, x: original.visual.x + 160 } }],
  edges: [{ id: 'ca', sourceId: 'cat', targetId: 'animal', label: 'is an' }] })
  app.simulation.pin('cat', 120, 200)
  app.simulation.particles[0].vx = 4
  app.click('cat'); await flush()
  const history = app.history.getSnapshot(), before = app.store.getGraph()
  const particles = [...app.simulation.particles], motion = structuredClone(particles)
  const camera = { ...app.camera }, parameters = app.simulation.getParameters()
  pending.resolve({ nodes: [{ ...anchor, description: 'An unverified generated definition of Cat.' }], edges: [] })
  await flush()
  assert.equal(app.selected(), 'Cat')
  assert.deepEqual(app.history.getSnapshot(), history)
  assert.deepEqual(app.camera, camera)
  assert.deepEqual(app.simulation.getParameters(), parameters)
  assert.deepEqual(app.simulation.particles, motion)
  particles.forEach((particle, index) => assert.equal(app.simulation.particles[index], particle))
  const after = app.store.getGraph()
  assert.deepEqual(after.edges, before.edges)
  assert.equal(after.nodes.length, before.nodes.length)
  after.nodes.forEach((node, index) => assert.deepEqual(node.visual, before.nodes[index].visual))
  const panel = findAll(app.render(), 'aside')[0]
  assert.match(content(panel), /An unverified generated definition of Cat/)
  assert.match(content(panel), /Expanded/)
  assert.match(content(panel), /LLM-generated concepts and relationships are unverified/)
  app.store.addNode({ ...original, description: after.nodes[0].description })
  assert.deepEqual(app.history.getSnapshot(), history)
  assert.equal(app.simulation.particles.length, 2)
})
