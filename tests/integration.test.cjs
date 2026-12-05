const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const ts = require('typescript')

test('animation uses bounded simulation positions for drawing and interaction', () => {
  const listeners = new Map()
  const arcs = []
  const text = []
  const lines = []
  const context = new Proxy({}, {
    get(target, key) {
      if (key === 'arc') return (x, y, radius) => arcs.push({ x, y, radius })
      if (key === 'fillText') return (value, x, y) => text.push({ value, x, y })
      if (key === 'moveTo' || key === 'lineTo') return (x, y) => lines.push({ key, x, y })
      if (key === 'measureText') return (value) => ({ width: value.length * 7 })
      if (key === 'createRadialGradient') return () => ({ addColorStop() {} })
      return target[key] || (() => {})
    },
    set(target, key, value) { target[key] = value; return true },
  })
  let captured = false
  const canvas = {
    style: {}, getContext: () => context,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 1000, width: 1000, height: 1000 }),
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name) => listeners.delete(name),
    setPointerCapture: () => { captured = true },
    hasPointerCapture: () => captured,
    releasePointerCapture: () => { captured = false },
  }
  let nextFrame
  let cleanup
  const previousWindow = global.window
  global.window = {
    innerWidth: 1000, innerHeight: 1000, devicePixelRatio: 2,
    addEventListener() {}, removeEventListener() {},
    requestAnimationFrame: (fn) => { nextFrame = fn; return 1 },
    cancelAnimationFrame() {},
  }
  let refCount = 0
  const react = {
    useRef: (initial) => ({ current: refCount++ === 0 ? canvas : initial }),
    useEffect: (effect) => { const dispose = effect(); if (dispose) cleanup = dispose },
    useState: (initial) => [initial, () => {}],
  }
  const cache = new Map()
  function load(name) {
    if (cache.has(name)) return cache.get(name).exports
    const filename = path.resolve(__dirname, '..', 'src', name + (name === 'App' ? '.tsx' : '.ts'))
    const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    const loaded = new Module(filename, module)
    cache.set(name, loaded)
    loaded.require = (id) => {
      if (id === 'react') return react
      if (id === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: Symbol('Fragment') }
      if (id.startsWith('./')) return load(id.slice(2))
      return require(id)
    }
    loaded._compile(compiled, filename)
    return loaded.exports
  }
  try {
    const { graph } = load('graph')
    const original = JSON.stringify(graph)
    const simulationModule = load('simulation')
    const reference = simulationModule.createSimulation(graph)
    const createSimulation = simulationModule.createSimulation
    let appSimulation
    simulationModule.createSimulation = (...args) => { appSimulation = createSimulation(...args); return appSimulation }
    const storeModule = load('graphStore')
    const createGraphStore = storeModule.createGraphStore
    let appStore
    storeModule.createGraphStore = (...args) => {
      const store = createGraphStore(...(!appStore ? [graph] : args))
      if (!appStore) appStore = store
      return store
    }
    const { worldToScreen } = load('camera')
    const tree = load('App').default()
    nextFrame(1000)
    const initial = worldToScreen(reference.particles[0].x, reference.particles[0].y,
      { x: 505, y: 490, zoom: 1 }, 1000, 1000)
    assert.deepEqual({ x: arcs[0].x, y: arcs[0].y }, initial)
    arcs.length = 0
    reference.advance(0.1)
    nextFrame(11000)
    const moved = worldToScreen(reference.particles[0].x, reference.particles[0].y,
      { x: 505, y: 490, zoom: 1 }, 1000, 1000)
    assert.notDeepEqual(moved, initial)
    assert.deepEqual({ x: arcs[0].x, y: arcs[0].y }, moved)
    const event = (type, buttons = 0) => ({ type, pointerType: 'mouse', pointerId: 1,
      button: 0, buttons, clientX: moved.x, clientY: moved.y })
    listeners.get('pointermove')(event('pointermove'))
    nextFrame(11000)
    assert.equal(canvas.style.cursor, 'pointer')
    listeners.get('pointerdown')(event('pointerdown', 1))
    listeners.get('pointerup')(event('pointerup'))
    text.length = 0
    lines.length = 0
    nextFrame(11000)
    const target = worldToScreen(reference.particles[1].x, reference.particles[1].y,
      { x: 505, y: 490, zoom: 1 }, 1000, 1000)
    assert.ok(lines.some((line, index) => line.key === 'moveTo' && line.x === moved.x && line.y === moved.y &&
      lines[index + 1]?.key === 'lineTo' && lines[index + 1].x === target.x && lines[index + 1].y === target.y))
    assert.ok(text.some((entry) => entry.value === graph.nodes[0].label))
    assert.ok(!text.some((entry) => entry.value === graph.nodes[0].description))
    assert.ok(text.some((entry) => entry.value === graph.edges[0].label))
    const existingParticle = appSimulation.particles[0]
    appStore.merge({
      nodes: [{ id: 'dynamic', label: 'Dynamic', description: 'Added later', visual: { x: 1000, y: 900, radius: 2, phase: 0, speed: 1 } }],
      edges: [{ id: 'dynamic-edge', sourceId: graph.nodes[0].id, targetId: 'dynamic', label: 'connects' }],
    })
    assert.equal(appSimulation.particles[0], existingParticle)
    const dynamic = worldToScreen(1000, 900, { x: 505, y: 490, zoom: 1 }, 1000, 1000)
    listeners.get('pointermove')({ ...event('pointermove'), clientX: dynamic.x, clientY: dynamic.y })
    text.length = 0
    nextFrame(11000)
    assert.equal(canvas.style.cursor, 'pointer')
    assert.ok(text.some((entry) => entry.value === 'Dynamic'))
    assert.ok(text.some((entry) => entry.value === 'connects'))
    listeners.get('pointerdown')({ ...event('pointerdown', 1), clientX: dynamic.x, clientY: dynamic.y })
    listeners.get('pointerup')({ ...event('pointerup'), clientX: dynamic.x, clientY: dynamic.y })
    text.length = 0
    nextFrame(11000)
    assert.ok(text.some((entry) => entry.value === 'Dynamic'))
    assert.ok(!text.some((entry) => entry.value === 'Added later'))
    assert.equal(JSON.stringify(graph), original)
    assert.equal(canvas.width, 2000)
    function findAll(element, type) {
      if (Array.isArray(element)) return element.flatMap((child) => findAll(child, type))
      if (!element || typeof element !== 'object') return []
      const children = element.props?.children
      return [...(element.type === type ? [element] : []),
        ...(Array.isArray(children) ? children : [children]).flatMap((child) => findAll(child, type))]
    }
    const sliders = findAll(tree, 'input').filter((input) => input.props.type === 'range')
    const buttons = findAll(findAll(tree, 'details')[0], 'button')
    assert.equal(sliders.length, 4)
    sliders[0].props.onChange({ currentTarget: { value: '20000' } })
    assert.equal(appSimulation.getParameters().repulsion, 20000)
    const pausedPosition = { x: appSimulation.particles[0].x, y: appSimulation.particles[0].y }
    buttons[0].props.onClick()
    nextFrame(12000)
    nextFrame(13000)
    assert.deepEqual({ x: appSimulation.particles[0].x, y: appSimulation.particles[0].y }, pausedPosition)
    buttons[0].props.onClick()
    nextFrame(14000)
    assert.deepEqual({ x: appSimulation.particles[0].x, y: appSimulation.particles[0].y }, pausedPosition)
    nextFrame(14050)
    assert.notDeepEqual({ x: appSimulation.particles[0].x, y: appSimulation.particles[0].y }, pausedPosition)
    buttons[2].props.onClick()
    assert.equal(appSimulation.getParameters().repulsion, 10000)
    buttons[1].props.onClick()
    assert.equal(appSimulation.particles[0].x, graph.nodes[0].visual.x)
    assert.equal(appSimulation.kineticEnergy(), 0)
  } finally {
    cleanup?.()
    global.window = previousWindow
  }
  assert.equal(listeners.size, 0)
})

test('empty app searches, inserts a result, and expands on click but not drag', async () => {
  const listeners = new Map()
  let captured = false
  const context = new Proxy({}, { get: (_, key) => key === 'createRadialGradient' ? () => ({ addColorStop() {} }) :
    key === 'measureText' ? () => ({ width: 10 }) : () => {}, set: () => true })
  const canvas = {
    style: {}, getContext: () => context,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 1000, width: 1000, height: 1000 }),
    addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name),
    setPointerCapture: () => { captured = true }, hasPointerCapture: () => captured,
    releasePointerCapture: () => { captured = false },
  }
  const previousWindow = global.window
  let frame
  let cleanup
  global.window = { innerWidth: 1000, innerHeight: 1000, devicePixelRatio: 1,
    addEventListener() {}, removeEventListener() {}, requestAnimationFrame: (fn) => { frame = fn; return 1 }, cancelAnimationFrame() {} }
  const refs = []
  const states = []
  let refIndex = 0
  let stateIndex = 0
  let mounted = false
  const react = {
    useRef(initial) { const index = refIndex++; return refs[index] ??= { current: index === 0 ? canvas : initial } },
    useState(initial) { const index = stateIndex++; if (!(index in states)) states[index] = initial; return [states[index], (value) => { states[index] = value }] },
    useEffect(effect) { if (!mounted) { mounted = true; cleanup = effect() } },
  }
  const cache = new Map()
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
  function findAll(element, type) {
    if (Array.isArray(element)) return element.flatMap((child) => findAll(child, type))
    if (!element || typeof element !== 'object') return []
    return [...(element.type === type ? [element] : []), ...findAll(element.props?.children, type)]
  }
  function content(element) {
    if (Array.isArray(element)) return element.map(content).join('')
    return element && typeof element === 'object' ? content(element.props?.children) : String(element ?? '')
  }
  try {
    let appSimulation
    let appCamera
    const rendererModule = load('renderer')
    const renderGraph = rendererModule.renderGraph
    rendererModule.renderGraph = (options) => { appCamera = options.camera; return renderGraph(options) }
    const simulationModule = load('simulation')
    const createSimulation = simulationModule.createSimulation
    simulationModule.createSimulation = (...args) => { appSimulation = createSimulation(...args); return appSimulation }
    const provider = load('staticKnowledgeProvider').StaticKnowledgeProvider.prototype
    const expand = provider.expand
    let expansionCalls = 0
    let finishExpansion
    provider.expand = function (id) { expansionCalls++; return new Promise((resolve) => { finishExpansion = async () => resolve(await expand.call(this, id)) }) }
    const App = load('App').default
    function render() { refIndex = 0; stateIndex = 0; return App() }
    let tree = render()
    frame(1000)
    assert.equal(appSimulation.particles.length, 0)
    const fitButton = () => findAll(render(), 'button').find((button) => button.props.children === 'Fit to View')
    assert.equal(fitButton().props.disabled, true)
    const emptyCamera = { ...appCamera }
    fitButton().props.onClick()
    assert.deepEqual(appCamera, emptyCamera)
    let search = findAll(tree, 'input').find((input) => input.props.type === 'search')
    search.props.onChange({ currentTarget: { value: 'reinforcement learning' } })
    tree = render()
    findAll(tree, 'form')[0].props.onSubmit({ preventDefault() {} })
    await new Promise(setImmediate)
    tree = render()
    findAll(tree, 'button').find((button) => String(button.props.children).includes('reinforcement learning')).props.onClick()
    await new Promise(setImmediate)
    assert.equal(appSimulation.particles.length, 1)
    let details = findAll(render(), 'aside')[0]
    assert.match(content(details), /Reinforcement Learning/)
    assert.match(content(details), /Learning behavior from rewards/)
    assert.match(content(details), /ExplorationUnexplored/)
    assert.match(content(details), /Connected concepts0/)
    assert.match(content(details), /LLM-generated.*unverified/)
    assert.deepEqual({ x: appSimulation.particles[0].x, y: appSimulation.particles[0].y }, { x: 505, y: 490 })
    frame(1000)
    const send = (type, x, y, buttons = 0) => listeners.get(type)({ type, pointerType: 'mouse', pointerId: 1, button: 0, buttons, clientX: x, clientY: y })
    send('pointerdown', 500, 500, 1)
    send('pointermove', 520, 500, 1)
    send('pointerup', 520, 500)
    await Promise.resolve()
    assert.equal(expansionCalls, 0)
    frame(1000)
    send('pointerdown', 520, 500, 1)
    send('pointerup', 520, 500)
    await Promise.resolve()
    assert.equal(expansionCalls, 1)
    const beforeExpansionCamera = { ...appCamera }
    tree = render()
    assert.ok(findAll(tree, 'p').some((item) => item.props.children === 'Loading connections…'))
    await finishExpansion()
    await Promise.resolve()
    await Promise.resolve()
    assert.ok(appSimulation.particles.length > 1)
    details = findAll(render(), 'aside')[0]
    assert.match(content(details), /ExplorationExpanded/)
    assert.match(content(details), /Connected concepts[1-9]/)
    assert.deepEqual(appCamera, beforeExpansionCamera)
    appSimulation.particles[0].x = 10000
    appSimulation.particles[0].y = -10000
    const beforeFit = JSON.stringify(appSimulation.particles)
    fitButton().props.onClick()
    assert.notDeepEqual(appCamera, beforeExpansionCamera)
    assert.equal(JSON.stringify(appSimulation.particles), beforeFit)
    for (const particle of appSimulation.particles) {
      const screen = load('camera').worldToScreen(particle.x, particle.y, appCamera, 1000, 1000)
      assert.ok(screen.x >= 63 && screen.x <= 937 && screen.y >= 47 && screen.y <= 953)
    }
    frame(1000)
    send('pointerdown', 5, 5, 1)
    send('pointerup', 5, 5)
    assert.equal(findAll(render(), 'aside').length, 0)
    search = findAll(render(), 'input').find((input) => input.props.type === 'search')
    search.props.onChange({ currentTarget: { value: 'no-such-concept' } })
    findAll(render(), 'form')[0].props.onSubmit({ preventDefault() {} })
    await new Promise(setImmediate)
    assert.ok(findAll(render(), 'p').some((item) => item.props.children === 'No alternative concepts found.'))
  } finally {
    cleanup?.()
    global.window = previousWindow
  }
})
