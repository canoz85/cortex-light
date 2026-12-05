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
  const loaded = new Module(filename, module)
  cache.set(name, loaded)
  loaded.require = (id) => id.startsWith('./') ? load(id.slice(2)) : require(id)
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename)
  return loaded.exports
}
const { fitCameraToPoints, worldToScreen, screenToWorld } = load('camera')
const { arrowhead, boxesOverlap, conciseLabel, connectedConceptIds, explorationAppearance, layoutGraphLabels, nodeScreenRadius } = load('graphView')
const viewport = { width: 1000, height: 700 }
const node = (id) => ({ id, label: `Concept ${id}`, description: `Long description ${id}`, visual: { x: 0, y: 0, radius: 2.5, phase: 0, speed: 1 } })
const edge = (id, sourceId, targetId) => ({ id, sourceId, targetId, label: 'relates to' })
const graph = { nodes: ['a', 'b', 'c', 'd'].map(node), edges: [edge('ab', 'a', 'b'), edge('ca', 'c', 'a'), edge('bd', 'b', 'd')] }
const positions = new Map([['a', { x: 150, y: 200 }], ['b', { x: 450, y: 300 }], ['c', { x: 150, y: 500 }], ['d', { x: 750, y: 100 }]])
const options = { graph, positions, viewport, zoom: 1, selectedId: null, hovered: null, measure: (text) => Array.from(text).length * 7 }

test('camera fitting is safe for empty, invalid, single-node and coincident graphs', () => {
  assert.equal(fitCameraToPoints([], viewport), null)
  assert.equal(fitCameraToPoints([{ x: NaN, y: 1 }], viewport), null)
  assert.equal(fitCameraToPoints([{ x: 1, y: 2 }], { width: 0, height: 100 }), null)
  assert.deepEqual(fitCameraToPoints([{ x: 300, y: -200 }], viewport), { x: 300, y: -200, zoom: 1 })
  assert.deepEqual(fitCameraToPoints([{ x: 3, y: 4 }, { x: 3, y: 4 }], viewport), { x: 3, y: 4, zoom: 1 })
  assert.throws(() => fitCameraToPoints([{ x: 1, y: 2 }], viewport, -1), /padding/)
  const tiny = fitCameraToPoints([{ x: 1, y: 2 }], { width: 20, height: 10 }, 100)
  assert.ok(tiny.zoom > 0 && Number.isFinite(tiny.x) && Number.isFinite(tiny.y))
})

test('camera fitting respects aspect ratio and asymmetric panel insets without mutating positions', () => {
  for (const points of [
    [{ x: -200, y: 400 }, { x: 300, y: -500 }],
    [{ x: -2000, y: 100 }, { x: 2000, y: 100 }],
    [{ x: 0, y: -1e8 }, { x: 0, y: 1e8 }],
  ]) {
    const original = structuredClone(points)
    const padding = { left: 300, right: 100, top: 80, bottom: 120 }
    const camera = fitCameraToPoints(points, viewport, padding)
    assert.ok(camera.zoom > 0 && camera.zoom <= 1)
    for (const p of points) {
      const screen = worldToScreen(p.x, p.y, camera, viewport.width, viewport.height)
      assert.ok(screen.x >= 300 - 1e-6 && screen.x <= 900 + 1e-6)
      assert.ok(screen.y >= 80 - 1e-6 && screen.y <= 580 + 1e-6)
      const world = screenToWorld(screen.x, screen.y, camera, viewport.width, viewport.height)
      assert.ok(Math.abs(world.x - p.x) < 1e-6 && Math.abs(world.y - p.y) < 1e-6)
    }
    assert.deepEqual(points, original)
  }
})

test('zoom hides optional node labels but always retains the selected node, incoming and outgoing neighbors', () => {
  assert.equal(layoutGraphLabels({ ...options, zoom: 0.1 }).length, 0)
  const labels = layoutGraphLabels({ ...options, zoom: 0.1, selectedId: 'a' })
  assert.deepEqual(labels.filter((label) => label.kind === 'node').map((label) => label.id), ['a', 'b', 'c'])
  assert.deepEqual(connectedConceptIds([...graph.edges, edge('again', 'b', 'a'), edge('self', 'a', 'a')], 'a'), new Set(['b', 'c']))
  assert.equal(layoutGraphLabels({ ...options, zoom: 0.1, hovered: 'd' })[0].id, 'd')
})

test('label placement is deterministic, avoids collisions in a sparse graph, and shows concise prioritized relationships', () => {
  const input = { ...options, selectedId: 'a' }
  const before = JSON.stringify(graph)
  const labels = layoutGraphLabels(input)
  assert.deepEqual(layoutGraphLabels(input), labels)
  const relationships = labels.filter((label) => label.kind === 'edge')
  assert.ok(relationships.length > 0)
  assert.ok(relationships.every((label) => ['ab', 'ca'].includes(label.id) && label.text === 'relates to'))
  for (let i = 0; i < labels.length; i++) {
    assert.ok(labels[i].x >= 0 && labels[i].y >= 0 && labels[i].x + labels[i].width <= viewport.width)
    for (let j = i + 1; j < labels.length; j++) assert.equal(boxesOverlap(labels[i], labels[j]), false)
  }
  assert.equal(JSON.stringify(graph), before)
})

test('crowded neighborhoods retain required labels, while optional labels yield their space', () => {
  const densePositions = new Map(graph.nodes.map((item) => [item.id, { x: 250, y: 250 }]))
  const labels = layoutGraphLabels({ ...options, positions: densePositions, zoom: 0.1, selectedId: 'a' })
  assert.deepEqual(labels.map((label) => label.id), ['a', 'b', 'c'])
  assert.equal(layoutGraphLabels({ ...options, positions: densePositions, viewport: { width: 0, height: 0 } }).length, 0)
  assert.equal(conciseLabel('Very long label '.repeat(100), 70, options.measure).length <= 10, true)
})

test('directional arrowheads stop before the target and safely skip overlapping endpoints', () => {
  const head = arrowhead({ x: 0, y: 0 }, { x: 100, y: 0 }, 5)
  assert.deepEqual(head[1], { x: 91, y: 0 })
  assert.ok(head[0].x < head[1].x && head[2].x < head[1].x)
  assert.equal(arrowhead({ x: 0, y: 0 }, { x: 0, y: 0 }, 5), null)
  const reversed = arrowhead({ x: 100, y: 0 }, { x: 0, y: 0 }, 5)
  assert.equal(reversed[1].x, 9)
  assert.ok(reversed[0].x > reversed[1].x)
  assert.ok(arrowhead({ x: 0, y: 0 }, { x: 0, y: 100 }, 5).flatMap(Object.values).every(Number.isFinite))
})

test('node prominence is bounded and each exploration state has a distinct subtle indicator', () => {
  assert.equal(nodeScreenRadius(2.5, 1), 5)
  assert.equal(nodeScreenRadius(2.5, 0.01), 4)
  assert.equal(nodeScreenRadius(2.5, 100), 9)
  assert.equal(new Set(Object.values(explorationAppearance).map(JSON.stringify)).size, 4)
  assert.ok(explorationAppearance.loading.arc < Math.PI * 2)
  assert.ok(explorationAppearance.unexplored.dash.length > 0)
})

test('renderer reads authoritative node states and never draws concept descriptions on the canvas', () => {
  const text = [], states = [], fonts = []
  const context = new Proxy({}, {
    get: (_, key) => key === 'measureText' ? (value) => ({ width: options.measure(value) }) :
      key === 'fillText' ? (value) => text.push(value) :
      key === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {},
    set: (_, key, value) => { if (key === 'font') fonts.push(value); return true },
  })
  load('renderer').renderGraph({ context, graph, camera: { x: 0, y: 0, zoom: 0.1 }, viewport, positions,
    selectedId: 'a', hovered: null, getExpansionState: (id) => {
      states.push(id)
      return ['unexplored', 'loading', 'expanded', 'failed'][states.length - 1]
    } })
  assert.deepEqual(states, ['a', 'b', 'c', 'd'])
  assert.ok(text.includes('Concept a') && text.includes('Concept b') && text.includes('Concept c'))
  assert.ok(text.every((value) => !value.includes('Long description')))
  assert.deepEqual(fonts, ['12px system-ui, sans-serif'])
})
