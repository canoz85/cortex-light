const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const ts = require('typescript')

const filename = path.resolve(__dirname, '../src/graphContext.ts')
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const loaded = new Module(filename, module)
loaded._compile(compiled, filename)
const { buildGraphContext } = loaded.exports

const node = (id) => ({ id, label: `Label ${id}`, description: `Description ${id}`,
  visual: { x: 1, y: 2, radius: 3, phase: 4, speed: 5 } })
const edge = (id, sourceId, targetId, label) => ({ id, sourceId, targetId, label })
const semantic = ({ id, label, description }) => ({ id, label, description })

test('returns outgoing, incoming and multiple directed relationships with shared neighbors', () => {
  const [anchor, b, c, far] = ['anchor', 'b', 'c', 'far'].map(node)
  const edges = [edge('z', 'anchor', 'b', 'uses'), edge('a', 'b', 'anchor', 'supports'),
    edge('m', 'anchor', 'b', 'contains'), edge('b', 'c', 'anchor', 'describes'),
    edge('other', 'b', 'far', 'unrelated')]
  assert.deepEqual(buildGraphContext({ nodes: [far, c, b, anchor], edges }, 'anchor'), {
    anchor: semantic(anchor), relatedConcepts: [semantic(b), semantic(c)],
    relationships: [edges[1], edges[3], edges[2], edges[0]],
  })
})

test('isolated anchor returns empty collections and unknown anchor throws', () => {
  const anchor = node('anchor')
  const graph = { nodes: [anchor], edges: [] }
  assert.deepEqual(buildGraphContext(graph, 'anchor'), { anchor: semantic(anchor), relatedConcepts: [], relationships: [] })
  assert.throws(() => buildGraphContext(graph, 'missing'), /Unknown anchor ID: missing/)
})

test('ordering is independent of input ordering and uses exact IDs', () => {
  const graph = { nodes: ['root', 'z', 'A', 'ä'].map(node), edges: [
    edge('z', 'root', 'z', 'one'), edge('A', 'ä', 'root', 'two'), edge('a', 'root', 'A', 'three'),
  ] }
  const first = buildGraphContext(graph, 'root')
  assert.deepEqual(first.relatedConcepts.map(n => n.id), ['A', 'z', 'ä'])
  assert.deepEqual(first.relationships.map(e => e.id), ['A', 'a', 'z'])
  assert.deepEqual(buildGraphContext({ nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse() }, 'root'), first)
})

test('does not mutate source and returned data does not alias source', () => {
  const graph = { nodes: [node('root'), node('neighbor')], edges: [edge('edge', 'root', 'neighbor', 'links')] }
  const before = structuredClone(graph)
  const result = buildGraphContext(graph, 'root')
  assert.deepEqual(graph, before)
  result.anchor.description = 'changed'
  result.relatedConcepts[0].label = 'changed'
  result.relationships[0].label = 'changed'
  assert.deepEqual(graph, before)
})

test('retains a self-loop without listing the anchor as its own neighbor', () => {
  const graph = { nodes: [node('root')], edges: [edge('self', 'root', 'root', 'is')] }
  const result = buildGraphContext(graph, 'root')
  assert.deepEqual(result.relatedConcepts, [])
  assert.deepEqual(result.relationships, graph.edges)
})

test('rejects incident edges with missing endpoints', () => {
  assert.throws(() => buildGraphContext({ nodes: [node('root')], edges: [edge('bad', 'root', 'missing', 'uses')] }, 'root'), /unknown node/)
})
