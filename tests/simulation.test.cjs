const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const ts = require('typescript')

function loadTypeScript(name) {
  const filename = path.resolve(__dirname, '..', 'src', `${name}.ts`)
  const source = fs.readFileSync(filename, 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = new Module(filename, moduleParent)
  module.filename = filename
  module.paths = Module._nodeModulePaths(path.dirname(filename))
  module.require = (id) => id.startsWith('./') ? loadTypeScript(id.slice(2)) : require(id)
  module._compile(compiled, filename)
  return module.exports
}

const moduleParent = module
const { createSimulation } = loadTypeScript('simulation')
const { graph } = loadTypeScript('graph')

function makeGraph(x1, x2, connected = false) {
  return {
    nodes: [x1, x2].map((x, index) => ({
      id: String(index), label: '', description: '', visual: { x, y: 0, radius: 1, phase: 0, speed: 1 },
    })),
    edges: connected ? [{ id: 'edge', sourceId: '0', targetId: '1', label: '' }] : [],
  }
}

test('repulsion moves unconnected particles apart with equal and opposite velocity', () => {
  const simulation = createSimulation(makeGraph(0, 10), {
    timeStep: 1, repulsion: 100, springStrength: 0, damping: 1,
  })
  simulation.step()
  assert.equal(simulation.particles[0].vx, -1)
  assert.equal(simulation.particles[1].vx, 1)
  assert.equal(simulation.particles[0].x, -1)
  assert.equal(simulation.particles[1].x, 11)
})

test('springs pull stretched particles together and push compressed particles apart', () => {
  const options = { timeStep: 1, repulsion: 0, springStrength: 1, springLength: 10, damping: 1 }
  const stretched = createSimulation(makeGraph(0, 12, true), options)
  const compressed = createSimulation(makeGraph(0, 8, true), options)
  stretched.step()
  compressed.step()
  assert.equal(stretched.particles[0].vx, 2)
  assert.equal(stretched.particles[1].vx, -2)
  assert.equal(compressed.particles[0].vx, -2)
  assert.equal(compressed.particles[1].vx, 2)
})

test('damping reduces velocity on each fixed step', () => {
  const simulation = createSimulation(makeGraph(0, 10), {
    timeStep: 0.5, repulsion: 0, springStrength: 0, damping: 0.5,
  })
  simulation.particles[0].vx = 8
  simulation.step()
  assert.equal(simulation.particles[0].vx, 4)
  assert.equal(simulation.particles[0].x, 2)
})

test('overlapping particles separate deterministically and remain finite', () => {
  const input = makeGraph(0, 0, true)
  const first = createSimulation(input)
  const second = createSimulation(input)
  for (let i = 0; i < 5000; i++) {
    first.step()
    second.step()
  }
  assert.deepEqual(first.particles, second.particles)
  assert.ok(first.particles[0].x !== first.particles[1].x)
  for (const particle of first.particles) {
    assert.ok([particle.x, particle.y, particle.vx, particle.vy].every(Number.isFinite))
  }
})

test('fixed steps are consistent across frame partitions and leave the graph untouched', () => {
  const original = JSON.stringify(graph)
  const oneFrame = createSimulation(graph)
  const manyFrames = createSimulation(graph)
  oneFrame.advance(1)
  for (let i = 0; i < 120; i++) manyFrames.advance(1 / 120)
  assert.deepEqual(oneFrame.particles, manyFrames.particles)
  assert.equal(JSON.stringify(graph), original)
})

test('the sample graph remains finite over many default steps', () => {
  const simulation = createSimulation(graph)
  for (let i = 0; i < 5000; i++) simulation.step()
  for (const particle of simulation.particles) {
    assert.ok([particle.x, particle.y, particle.vx, particle.vy].every(Number.isFinite))
  }
})

test('pinned particles stay fixed, exert forces, and resume from zero velocity', () => {
  const input = makeGraph(0, 20, true)
  const original = JSON.stringify(input)
  const simulation = createSimulation(input, {
    timeStep: 1, repulsion: 100, springStrength: 1, springLength: 10, damping: 1,
  })
  simulation.pin('0', 2, 0)
  simulation.particles[0].vx = 7
  simulation.step()
  assert.equal(simulation.particles[0].x, 2)
  assert.equal(simulation.particles[0].vx, 7)
  assert.ok(simulation.particles[1].vx < 0)
  simulation.release('0')
  assert.equal(simulation.particles[0].vx, 0)
  assert.equal(simulation.particles[0].vy, 0)
  simulation.step()
  assert.notEqual(simulation.particles[0].x, 2)
  assert.equal(JSON.stringify(input), original)
})

test('a pinned particle repels an unconnected particle', () => {
  const simulation = createSimulation(makeGraph(0, 10), {
    timeStep: 1, repulsion: 100, springStrength: 0, damping: 1,
  })
  simulation.pin('0', 0, 0)
  simulation.step()
  assert.equal(simulation.particles[0].x, 0)
  assert.equal(simulation.particles[1].vx, 1)
})

test('runtime parameter changes apply without resetting particles and reject invalid updates', () => {
  const simulation = createSimulation(makeGraph(0, 10), {
    timeStep: 1, repulsion: 0, springStrength: 0, damping: 1,
  })
  const particle = simulation.particles[0]
  particle.vx = 2
  simulation.setParameters({ repulsion: 100 })
  assert.equal(simulation.particles[0], particle)
  assert.equal(particle.x, 0)
  assert.equal(particle.vx, 2)
  simulation.step()
  assert.equal(particle.vx, 1)
  assert.throws(() => simulation.setParameters({ damping: 2, repulsion: 0 }), RangeError)
  assert.equal(simulation.getParameters().repulsion, 100)
  const copy = simulation.getParameters()
  copy.repulsion = 0
  assert.equal(simulation.getParameters().repulsion, 100)
})

test('layout reset restores initial coordinates, clears velocity, pinning, and accumulated time', () => {
  const input = makeGraph(0, 10, true)
  const original = JSON.stringify(input)
  const simulation = createSimulation(input, { timeStep: 1, repulsion: 0, springStrength: 0, damping: 1 })
  simulation.pin('0', 50, 40)
  simulation.particles[1].vx = 5
  simulation.advance(0.75)
  simulation.resetLayout()
  assert.deepEqual(simulation.particles.map(({ x, y, vx, vy }) => ({ x, y, vx, vy })), [
    { x: 0, y: 0, vx: 0, vy: 0 }, { x: 10, y: 0, vx: 0, vy: 0 },
  ])
  assert.equal(simulation.kineticEnergy(), 0)
  simulation.particles[0].vx = 2
  assert.equal(simulation.kineticEnergy(), 2)
  simulation.advance(0.5)
  assert.equal(simulation.particles[0].x, 0)
  simulation.advance(0.5)
  assert.equal(simulation.particles[0].x, 2)
  assert.equal(JSON.stringify(input), original)
})
