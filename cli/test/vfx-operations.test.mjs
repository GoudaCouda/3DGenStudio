import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { renderVfxFrames, previewResponseBody } from '../../vfxPreview.js'
import { compileVfxGraph } from '../../vfx/compile.js'
import { buildEngineMapping } from '../../vfx/engineMapping.js'
import { fixture, json } from './fixture.mjs'

const exec = promisify(execFile)
const entry = fileURLToPath(new URL('../index.js', import.meta.url))
const preset = JSON.parse(await readFile(new URL('../../resources/vfx/presets/campfire.json', import.meta.url)))
const graph = preset.doc
const sprite = await readFile(new URL('../../resources/vfx/assets/ring.png', import.meta.url))
const blockId = graph.systems.flatMap(system => system.contexts).flatMap(context => context.blocks)
  .find(block => block.type === 'output.setMainTexture').id
const fails = (status, code) => error => error.code === status && JSON.parse(error.stderr).code === code

async function run(command, input = {}, origin = 'http://127.0.0.1:1', ...flags) {
  const args = [entry, '--base-url', origin, 'vfx', command, '--json', JSON.stringify(input), ...flags]
  return JSON.parse((await exec(process.execPath, args, { timeout: 25000 })).stdout)
}

async function backend(t) {
  const writes = []
  let installed = false
  let savedGraph = graph
  let badPlan = false
  const { origin, requests } = await fixture(t, async (req, res) => {
    const url = req.url
    if (url === '/api/health') return json(res, { ok: true, mode: 'local', version: '4.3.0' })
    if (url === '/api/vfx/preset-assets') return json(res, { assets: [{ file: 'ring.png', kind: 'image', bytes: sprite.length }] })
    if (url === '/api/assets/library') return json(res, {
      vfx: [{ assetId: 42, id: 'library:42', name: 'Campfire', filePath: 'data/assets/vfx/fire.vfx.json' }],
      images: installed ? [{ id: 'library:15', assetId: 15, name: 'VFX Ring' }] : [], meshes: [],
    })
    if (url === '/api/assets/record?assetId=42') return json(res, { id: 42, name: 'Campfire', assetTypeName: 'Vfx', filePath: 'data/assets/vfx/fire.vfx.json' })
    if (url === '/api/assets/record?assetId=15') return json(res, { id: 15, name: 'VFX Ring', assetTypeName: 'Image', filePath: 'data/assets/images/ring.png' })
    if (url === '/api/assets/record?assetId=16') return json(res, { id: 16, name: 'Mesh', assetTypeName: 'Mesh' })
    if (url === '/api/assets/record?assetId=99') return json(res, {}, 503)
    if (url === '/resources/vfx/assets/ring.png' || url === '/assets/images/ring.png') return res.end(sprite)
    if (url === '/assets/vfx/fire.vfx.json') return json(res, savedGraph)
    if (url.startsWith('/api/assets/42/vfx-export-plan')) {
      const compiled = compileVfxGraph(savedGraph)
      return json(res, {
        manifest: { bundleFormat: 1, asset: { id: 42, name: 'Campfire', file: 'vfx/fire.vfx.json' }, graph: savedGraph,
          ir: compiled.ir, stats: compiled.stats, engineMapping: buildEngineMapping(), engineTarget: 'unity', references: [
            { slot: 'tex_ring', ref: 'asset:15', file: 'assets/images/ring.png' },
          ], warnings: [] },
        files: [{ dest: 'vfx/fire.vfx.json', storagePath: 'data/assets/vfx/fire.vfx.json' },
          { dest: badPlan ? 'assets/../escaped.png' : 'assets/images/ring.png', storagePath: 'data/assets/images/ring.png' }],
      })
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const bytes = Buffer.concat(chunks)
    if (url === '/api/vfx/preview') {
      const { graph, ...options } = JSON.parse(bytes)
      return json(res, previewResponseBody(await renderVfxFrames(graph, options)))
    }
    const form = await new Response(bytes, { headers: req.headers }).formData()
    if (form.get('type') === 'image') {
      assert.deepEqual(Buffer.from(await form.get('file').arrayBuffer()), sprite)
      installed = true
      writes.push('sprite')
      return json(res, { id: 15 }, 201)
    }
    const metadata = form.has('payload') ? JSON.parse(form.get('payload')).metadata : JSON.parse(form.get('metadata'))
    savedGraph = JSON.parse(await form.get('file').text())
    writes.push({ url, metadata, graph: savedGraph })
    return json(res, { id: 42, filePath: 'data/assets/vfx/fire.vfx.json' }, 201)
  })
  return { origin, requests, writes, badPlan() { badPlan = true } }
}

test('catalog and inline compiler run offline and saved effects compile through shared transport', async t => {
  const { origin } = await backend(t)
  const catalog = await run('describe-catalog', { context: 'output', search: 'texture', include: 'blocks' })
  assert.ok(catalog.blocks.some(block => block.id === 'output.setMainTexture'))
  assert.equal((await run('compile', { graph, includeIr: true })).ok, true)
  assert.equal((await run('list-assets', {}, origin)).count, 1)
  assert.deepEqual((await run('get-graph', { assetId: 42 }, origin)).graph.systems.map(s => s.id), graph.systems.map(s => s.id))
  assert.equal((await run('compile', { assetId: 42 }, origin)).ok, true)
  await assert.rejects(run('compile', { graph, assetId: 42 }, origin), fails(1, 'INVALID_ARGUMENT'))
})

test('inline curve authoring rejects a bare key array instead of silently normalizing it to a constant', async t => {
  const invalidGraph = structuredClone(graph)
  const curve = invalidGraph.systems.flatMap(system => system.contexts).flatMap(context => context.blocks)
    .find(block => block.type === 'update.sizeOverLife').props.scale
  curve.curve = curve.curve.keys
  const { origin, requests } = await backend(t)
  await assert.rejects(run('compile', { graph: invalidGraph }, origin), error => {
    assert.equal(error.code, 1)
    assert.match(JSON.parse(error.stderr).message, /curve.*keys/)
    return true
  })
  await assert.rejects(run('save-graph', { graph: invalidGraph }, origin, '--dry-run'), fails(1, 'INVALID_ARGUMENT'))
  assert.deepEqual(requests, [])
  assert.equal((await run('compile', { graph }, origin)).ok, true)
})

test('sprite installation is idempotent and texture references update both slot and block', async t => {
  const { origin, writes, requests } = await backend(t)
  assert.equal((await run('list-sprites', {}, origin)).assets[0].installed, false)
  const sprite = await run('install-sprite', { file: 'ring.png' }, origin)
  assert.equal(sprite.assetId, 15)
  assert.equal((await run('install-sprite', { file: 'ring.png' }, origin)).installed, false)
  assert.equal((await run('list-sprites', {}, origin)).assets[0].assetId, 15)
  assert.deepEqual(writes, ['sprite'])
  const input = { graph, assetId: 15, slot: 'tex_ring', blockId }
  const patched = await run('set-texture', input, origin)
  assert.equal(patched.graph.references.tex_ring.ref, 'asset:15')
  assert.deepEqual(patched.pointedAt, { blockId, prop: 'texture' })
  await assert.rejects(run('set-texture', { ...input, prop: 'blackPoint' }, origin), fails(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run('set-texture', { ...input, assetId: 16 }, origin), fails(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run('set-texture', { ...input, assetId: 99 }, origin), fails(2, 'HTTP_ERROR'))
  assert.equal(requests.filter(request => request === 'GET /resources/vfx/assets/ring.png').length, 1)
})

test('preview produces real PNG files and bundle export writes the manifest and assets', async t => {
  const { origin, writes, badPlan } = await backend(t)
  const preview = await run('render-preview', { graph, times: [0.5, 1], width: 128, height: 128, filmstrip: true }, origin)
  assert.equal(preview.previews.length, 1)
  assert.deepEqual(preview.filmstrip.times, [0.5, 1])
  t.after(() => rm(path.dirname(preview.previews[0].path), { recursive: true, force: true }))
  assert.equal((await readFile(preview.previews[0].path)).readUInt32BE(0), 0x89504e47)
  assert.ok(preview.frames.some(frame => frame.drawn > 0))
  const stills = await run('render-preview', { assetId: 42, times: [0.5], width: 128, height: 128 }, origin)
  t.after(() => rm(path.dirname(stills.previews[0].path), { recursive: true, force: true }))
  assert.equal(stills.previews[0].time, 0.5)
  assert.equal((await readFile(stills.previews[0].path)).readUInt32BE(0), 0x89504e47)
  const { graph: patched } = await run('set-texture', { graph, assetId: 15, slot: 'tex_ring', blockId }, origin)
  await assert.rejects(run('save-graph', { graph: patched, assetId: 42 }, origin), fails(1, 'INVALID_ARGUMENT'))
  const saved = await run('save-graph', { graph: patched }, origin)
  assert.equal(saved.assetId, 42)
  assert.equal(writes[0].url, '/api/assets/library-upload')
  assert.match(JSON.stringify(writes[0].metadata), /asset:15/)
  await run('save-graph', { graph: patched, assetId: 42 }, origin, '--confirm')
  assert.equal(writes[1].url, '/api/assets/42/replace')
  await assert.rejects(run('save-graph', { graph: patched, assetId: 16 }, origin, '--confirm'), fails(1, 'INVALID_ARGUMENT'))
  const root = await mkdtemp(path.join(os.tmpdir(), 'studio-vfx-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const folder = path.join(root, 'bundle')
  const plan = await run('export-bundle', { assetId: 42, engineTarget: 'unity' }, origin)
  assert.equal(plan.files.length, 2)
  assert.equal(plan.manifest, undefined)
  const exported = await run('export-bundle', { assetId: 42, engineTarget: 'unity', folder }, origin)
  assert.ok(exported.written.includes('manifest.json'))
  assert.equal(JSON.parse(await readFile(path.join(folder, 'manifest.json'))).graph.references.tex_ring.ref, 'asset:15')
  assert.deepEqual(await readFile(path.join(folder, 'assets', 'images', 'ring.png')), sprite)
  await assert.rejects(run('export-bundle', { assetId: 42, folder }, origin), fails(1, 'FILE_EXISTS'))
  badPlan()
  await assert.rejects(run('export-bundle', { assetId: 42, folder: path.join(root, 'unsafe') }, origin), fails(2, 'INVALID_RESPONSE'))
})
