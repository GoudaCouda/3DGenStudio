import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { fixture, json } from './fixture.mjs'

const exec = promisify(execFile)
const entry = fileURLToPath(new URL('../index.js', import.meta.url))
const fails = (status, code) => error => error.code === status && JSON.parse(error.stderr).code === code

async function run(command, input = {}, origin = 'http://127.0.0.1:1', ...flags) {
  const args = [entry, '--base-url', origin, 'building', command, '--json', JSON.stringify(input), ...flags]
  return JSON.parse((await exec(process.execPath, args, { timeout: 20000 })).stdout)
}

const stages = [{ type: 'mass', props: { levelCount: 2 } }, { type: 'roof', modes: { kind: 'hip' } }]

test('catalog, graph construction, wing, style and reference edits work offline through the compiler', async () => {
  const catalog = await run('describe-catalog', { type: 'mass' })
  assert.equal(catalog.nodes[0].props.find(prop => prop.name === 'levelCount').default, 3)
  const created = await run('create-graph', { name: 'Hall', seed: 0, stages })
  assert.equal(created.ok, true)
  assert.equal(created.summary.seed, 0)
  assert.equal(created.summary.roofs.length, 1)
  const wing = await run('add-wing', { graph: created.graph, stages })
  assert.equal(wing.ok, true)
  assert.equal(wing.summary.roofs.length, 2)
  const first = await run('set-reference', { graph: wing.graph, slot: 'tex_wall', assetId: 17, kind: 'image', tileMetres: 2, tileMetresY: 0.4 })
  const second = await run('set-reference', { graph: first.graph, slot: 'tex_wall', assetId: 18, kind: 'image' })
  assert.equal(second.graph.references['tex_wall.0'].ref, 'asset:17')
  assert.equal(second.graph.references['tex_wall.1'].ref, 'asset:18')
  const replaced = await run('set-reference', { graph: second.graph, slot: 'tex_wall', assetId: 19, kind: 'image', replace: true })
  assert.equal(replaced.graph.references['tex_wall.0'].ref, 'asset:19')
  assert.equal(replaced.graph.references['tex_wall.1'], undefined)
  const styles = await run('list-styles')
  assert.ok(styles.styles.some(style => style.id === 'roman-villa'))
  const styled = await run('apply-style', { graph: created.graph, styleId: 'roman-villa' })
  assert.equal(styled.ok, true)
  assert.equal(styled.graph.building.stylePackId, 'roman-villa')
  assert.deepEqual(styled.graph.nodes[0].props.shape, created.graph.nodes[0].props.shape)
  const compiled = await run('compile', { graph: styled.graph, includeIr: true })
  assert.equal(compiled.ok, true)
  assert.ok(compiled.ir.stats.levelCount > 0)
  await assert.rejects(run('create-graph', { stages: [{ type: 'mass', props: { levelsCount: 2 } }] }), fails(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run('create-graph', { stages: [{ type: 'merge' }] }), fails(1, 'INVALID_ARGUMENT'))
})

test('save uses the document file and dependency digest, while overwrite checks the target type', async t => {
  const initial = await run('create-graph', { name: 'Hall', stages })
  const { graph } = await run('set-reference', { graph: initial.graph, slot: 'tex_wall', assetId: 17, kind: 'image' })
  const writes = []
  const { origin, requests } = await fixture(t, async (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, mode: 'local', version: '4.3.0' })
    if (req.url === '/api/assets/library') {
      return json(res, { buildings: [{ assetId: 42, name: 'Hall', filePath: 'data/assets/buildings/hall.building.json' }] })
    }
    if (req.url === '/api/assets/record?assetId=42') {
      return json(res, { id: 42, name: 'Hall', assetTypeName: 'Building', filePath: 'data/assets/buildings/hall.building.json' })
    }
    if (req.url === '/api/assets/record?assetId=43') return json(res, { id: 43, assetTypeName: 'Mesh', filePath: 'data/assets/meshes/model.glb' })
    if (req.url === '/assets/buildings/hall.building.json') return json(res, writes.at(-1)?.doc ?? graph)
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const form = await new Response(Buffer.concat(chunks), { headers: req.headers }).formData()
    const meta = form.has('payload') ? JSON.parse(form.get('payload')) : {
      name: form.get('name'), type: form.get('type'), metadata: JSON.parse(form.get('metadata')),
    }
    writes.push({ route: req.url, meta, doc: JSON.parse(await form.get('file').text()) })
    if (meta.name === 'Missing result ID') return json(res, {}, 201)
    return json(res, { id: 42, filePath: 'data/assets/buildings/hall.building.json' }, 201)
  })
  assert.equal((await run('list', {}, origin)).buildings[0].assetId, 42)
  assert.equal((await run('get', { assetId: 42, includeGraph: false }, origin)).graph, undefined)
  assert.equal((await run('get', { assetId: 42 }, origin)).graph.references['tex_wall.0'].ref, 'asset:17')
  requests.length = 0
  await assert.rejects(run('save', { graph, assetId: 42 }, origin), fails(1, 'INVALID_ARGUMENT'))
  assert.deepEqual(requests, [])
  const saved = await run('save', { graph }, origin)
  assert.equal(saved.assetId, 42)
  assert.equal(writes[0].route, '/api/assets/library-upload')
  assert.equal(writes[0].meta.type, 'building')
  assert.equal(writes[0].doc.references['tex_wall.0'].ref, 'asset:17')
  assert.match(JSON.stringify(writes[0].meta.metadata), /asset:17/)
  const changed = await run('save', { graph, assetId: 42, name: 'Renamed' }, origin, '--confirm')
  assert.equal(changed.created, false)
  assert.equal(writes[1].route, '/api/assets/42/replace')
  assert.equal(writes[1].doc.name, 'Renamed')
  await assert.rejects(run('save', { graph, assetId: 43 }, origin, '--confirm'), fails(1, 'INVALID_ARGUMENT'))
  const invalidGraph = { ...graph, edges: [] }
  assert.equal((await run('compile', { graph: invalidGraph })).ok, false)
  await assert.rejects(run('save', { graph: invalidGraph }, origin), fails(1, 'INVALID_ARGUMENT'))
  assert.equal(writes.length, 2)
  await assert.rejects(run('save', { graph, name: 'Missing result ID' }, origin), error => {
    assert(fails(2, 'INVALID_RESPONSE')(error))
    assert.equal(JSON.parse(error.stderr).retrySafe, false)
    return true
  })
})
