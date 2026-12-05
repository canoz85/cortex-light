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
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const loaded = new Module(filename, module)
  cache.set(name, loaded)
  loaded.require = (id) => id.startsWith('./') ? load(id.slice(2)) : require(id)
  loaded._compile(source, filename)
  return loaded.exports
}

function setup() {
  const graph = { nodes: [{ id: 'a', label: 'A', description: '', visual: { x: 0, y: 0, radius: 2, phase: 0, speed: 1 } }], edges: [] }
  const simulation = load('simulation').createSimulation(graph, { repulsion: 0, springStrength: 0 })
  const listeners = new Map()
  let captured = false
  const canvas = {
    style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 1000, width: 1000, height: 1000 }),
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name) => listeners.delete(name),
    setPointerCapture: () => { captured = true },
    hasPointerCapture: () => captured,
    releasePointerCapture: () => { captured = false },
  }
  const camera = { x: 0, y: 0, zoom: 2 }
  const viewport = { width: 1000, height: 1000 }
  let selected = 'previous'
  const interaction = load('interaction').createInteraction({
    canvas, graph, camera, viewport, simulation, onSelect: id => { selected = id },
  })
  interaction.updateFrame(new Map([['a', { x: 500, y: 500 }]]), camera.zoom)
  function send(type, x, y, buttons = 0) {
    listeners.get(type)({ type, pointerType: 'mouse', pointerId: 1, button: 0, buttons, clientX: x, clientY: y })
  }
  return { graph, simulation, camera, interaction, send, selected: () => selected,
    wheel: (deltaY) => listeners.get('wheel')({ clientX: 600, clientY: 400, deltaY, deltaMode: 0, preventDefault() {} }) }
}

test('node click stays a click through five pixels and empty-space drag pans', () => {
  const s = setup()
  s.send('pointerdown', 500, 500, 1)
  s.send('pointermove', 503, 504, 1)
  s.send('pointerup', 503, 504)
  assert.equal(s.selected(), 'a')
  assert.equal(s.simulation.particles[0].x, 0)
  s.send('pointerdown', 700, 700, 1)
  s.send('pointermove', 720, 710, 1)
  s.send('pointerup', 720, 710)
  assert.deepEqual(s.camera, { x: -10, y: -5, zoom: 2 })
  assert.equal(s.selected(), 'a')
  s.interaction.dispose()
})

test('node drag preserves pointer offset, pins and releases without changing selection or camera', () => {
  const s = setup()
  s.send('pointerdown', 504, 502, 1)
  s.send('pointermove', 524, 512, 1)
  assert.equal(s.simulation.particles[0].x, 10)
  assert.equal(s.simulation.particles[0].y, 5)
  s.simulation.step()
  assert.equal(s.simulation.particles[0].x, 10)
  s.send('pointerup', 524, 512)
  assert.equal(s.selected(), 'previous')
  assert.deepEqual(s.camera, { x: 0, y: 0, zoom: 2 })
  assert.equal(s.simulation.particles[0].vx, 0)
  s.simulation.particles[0].vx = 60
  s.simulation.step()
  assert.notEqual(s.simulation.particles[0].x, 10)
  s.interaction.dispose()
})

for (const type of ['pointercancel', 'lostpointercapture']) {
  test(`${type} releases a dragged node without selecting`, () => {
    const s = setup()
    s.send('pointerdown', 500, 500, 1)
    s.send('pointermove', 520, 500, 1)
    s.simulation.particles[0].vx = 30
    s.send(type, 520, 500)
    assert.equal(s.simulation.particles[0].vx, 0)
    assert.equal(s.selected(), 'previous')
    s.simulation.particles[0].vx = 60
    s.simulation.step()
    assert.notEqual(s.simulation.particles[0].x, 10)
    s.interaction.dispose()
  })
}

test('cleanup releases an active node drag', () => {
  const s = setup()
  s.send('pointerdown', 500, 500, 1)
  s.send('pointermove', 520, 500, 1)
  s.simulation.particles[0].vx = 30
  s.interaction.dispose()
  assert.equal(s.simulation.particles[0].vx, 0)
  s.simulation.particles[0].vx = 60
  s.simulation.step()
  assert.notEqual(s.simulation.particles[0].x, 10)
})

test('wheel zoom remains anchored at the cursor and can smoothly leave a very wide fitted view', () => {
  const s = setup()
  const { screenToWorld } = load('camera')
  const before = screenToWorld(600, 400, s.camera, 1000, 1000)
  s.wheel(-100)
  const after = screenToWorld(600, 400, s.camera, 1000, 1000)
  assert.ok(Math.abs(before.x - after.x) < 1e-9 && Math.abs(before.y - after.y) < 1e-9)
  assert.ok(s.camera.zoom > 2 && s.camera.zoom < 8)
  s.camera.zoom = 0.001
  s.wheel(-100)
  assert.ok(s.camera.zoom > 0.001 && s.camera.zoom < 0.01)
  s.wheel(100000)
  assert.ok(s.camera.zoom > 0)
  assert.equal(s.selected(), 'previous')
  s.interaction.dispose()
})
