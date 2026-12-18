import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { soupGlb } from '../../animation/rigid.js'
import { fixture, json } from './fixture.mjs'

const exec = promisify(execFile)
const entry = fileURLToPath(new URL('../index.js', import.meta.url))
const glb = soupGlb({
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  indices: new Uint32Array([0, 1, 2]),
  vertexCount: 3,
})
const oak = { name: 'Oak', preset: 'oak', version: 3, seed: 1337, height: 12 }
const pine = { ...oak, name: 'Pine', preset: 'pine' }
const presets = [{ id: 'oak', label: 'Oak', spec: oak }, { id: 'pine', label: 'Pine', spec: pine }]
const polylines = [[[0, 0, 0], [0, 1, 0]]]
const leaf = Buffer.from('fixture alpha texture')
const fails = (status, code) => error => error.code === status && JSON.parse(error.stderr).code === code

async function studio(t) {
  const generates = []
  const previews = []
  const uploads = []
  const tags = []
  const { origin, requests } = await fixture(t, async (req, res) => {
    const route = req.url
    if (route === '/api/health') return json(res, { ok: true, mode: 'desktop', version: '4.3.0' })
    if (route === '/api/tree/presets') return json(res, { presets })
    if (route === '/api/assets/library') return json(res, {
      images: [{ id: 'library:15', assetId: 15, type: 'image', filename: 'images/leaf.png' }],
      meshes: [{ id: 'library:16', assetId: 16, type: 'mesh', filename: 'meshes/tree.glb' }],
    })
    if (route === '/assets/images/leaf.png') return res.end(leaf)
    if (route === '/assets/meshes/tree.glb') return res.end(glb)
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const bytes = Buffer.concat(chunks)
    if (route === '/api/assets/upload' || route === '/api/assets/library-upload') {
      const form = await new Response(bytes, { headers: req.headers }).formData()
      uploads.push({ route, metadata: JSON.parse(form.get('metadata')), projectId: form.get('projectId'),
        mesh: Buffer.from(await form.get('file').arrayBuffer()), type: form.get('type') })
      return json(res, { id: 66, name: form.get('name'), type: 'mesh', filename: 'meshes/tree.glb' }, 201)
    }
    const body = JSON.parse(bytes)
    if (route === '/api/assets/66/tags') {
      tags.push(body)
      return json(res, { tags: body.add })
    }
    const spec = { ...(body.spec || presets.find(entry => entry.id === body.preset)?.spec || oak),
      ...(body.overrides || {}), ...(body.seed !== undefined ? { seed: body.seed } : {}) }
    if (route === '/api/tree/preview') {
      previews.push(body)
      return json(res, { spec, polylines, radii: [[0.4, 0.2]], stats: { quality: body.quality },
        bounds: { min: [0, 0, 0], max: [0, 1, 0] } })
    }
    if (route === '/api/tree/generate') {
      assert.equal(req.headers.accept, 'text/event-stream')
      generates.push(body)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"type":"progress","frac":0.5}\n\n')
      return res.end('data: ' + JSON.stringify({
        type: 'done', spec, stats: { tool: { totals: { vertices: 3 } } },
        mesh_b64: spec.seed === 99 ? 'bm90IGEgZ2xi' : glb.toString('base64'),
      }) + '\n\n')
    }
    return json(res, {}, 404)
  })
  async function run(command, input = {}, ...flags) {
    const args = [entry, '--base-url', origin, 'tree', command, '--json', JSON.stringify(input), ...flags]
    return JSON.parse((await exec(process.execPath, args, { timeout: 15000 })).stdout)
  }
  return { run, requests, previews, generates, uploads, tags, origin }
}

test('preset lookup and skeleton preview use the service and preserve spec precedence', async t => {
  const { run, previews, requests } = await studio(t)
  assert.deepEqual((await run('list-presets')).presets, presets)
  assert.deepEqual((await run('list-presets', { preset: 'PINE' })).presets, [presets[1]])
  await assert.rejects(run('list-presets', { preset: 'unknown' }), fails(1, 'NOT_FOUND'))
  const input = { preset: 'pine', spec: oak, seed: 10, quality: 1 }
  const preview = await run('preview-skeleton', input)
  assert.deepEqual(preview.spec, { ...oak, seed: 10 })
  assert.deepEqual(preview.polylines, polylines)
  assert.equal(preview.stats.quality, 1)
  assert.deepEqual(await run('preview-skeleton', input, '--fields', 'bounds,stats'), {
    bounds: preview.bounds, stats: preview.stats,
  })
  assert.deepEqual(previews[0], { spec: oak, seed: 10, quality: 1 })
  requests.length = 0
  await assert.rejects(run('preview-skeleton', { overrides: { crown: { raduis_ratio: 0.3 } } }), fails(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run('generate', { projectId: 0 }, '--dry-run'), fails(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run('generate', { leafImageAssetIds: [-1] }, '--dry-run'), fails(1, 'INVALID_ARGUMENT'))
  assert.equal((await run('generate', { preset: 'oak', seed: 0 }, '--dry-run')).validated, true)
  assert.deepEqual(requests, [])
})

test('tree GLB uploads preserve the resolved spec, scope, textures and tags', async t => {
  const { run, generates, uploads, tags, requests, origin } = await studio(t)
  const input = { preset: 'pine', spec: oak, seed: 10, leafImageAssetIds: [15], leafAtlasAssetId: 910 }
  const result = await run('generate', { ...input, projectId: 12, tags: ['forest'] })
  assert.deepEqual(result.spec, { ...oak, seed: 10 })
  assert.equal(result.savedAsset.url, origin + '/assets/meshes/tree.glb')
  assert.deepEqual(Buffer.from(await (await fetch(result.savedAsset.url)).arrayBuffer()), glb)
  assert.equal(generates[0].preset, undefined)
  assert.deepEqual(generates[0].leaf_images_b64, [leaf.toString('base64')])
  assert.equal(generates[0].leaf_atlas_b64, null)
  assert.equal(uploads[0].route, '/api/assets/upload')
  assert.equal(uploads[0].type, 'mesh')
  assert.equal(uploads[0].projectId, '12')
  assert.deepEqual(uploads[0].metadata.treeSpec, result.spec)
  assert.deepEqual(uploads[0].mesh, glb)
  assert.deepEqual(tags, [{ add: ['forest'] }])
  await run('generate', { spec: result.spec })
  assert.equal(uploads[1].route, '/api/assets/library-upload')
  assert.equal(uploads[1].projectId, null)
  assert.deepEqual(uploads[1].mesh, uploads[0].mesh)
  assert.equal(requests.filter(route => route === 'GET /api/assets/library').length, 1)
})

test('stats-only generation skips upload and tagging, and malformed outputs are never saved', async t => {
  const { run, generates, uploads, tags } = await studio(t)
  const result = await run('generate', { preset: 'oak', seed: 10, save: false, tags: ['forest'] })
  assert.equal(result.savedAsset, null)
  assert.equal(result.stats.totals.vertices, 3)
  await assert.rejects(run('generate', { preset: 'oak', seed: 99 }), fails(2, 'INVALID_RESPONSE'))
  await assert.rejects(run('generate', { trunkTextureAssetId: 16 }), fails(1, 'INVALID_ARGUMENT'))
  assert.equal(generates.length, 2)
  assert.deepEqual(uploads, [])
  assert.deepEqual(tags, [])
})
