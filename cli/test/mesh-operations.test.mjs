import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { soupGlb } from '../../animation/rigid.js'
import { fixture, json } from './fixture.mjs'

const exec = promisify(execFile)
const entry = fileURLToPath(new URL('../index.js', import.meta.url))
const input = { projectId: 12, assetId: 7 }
const mesh = { id: 7, type: 'mesh', name: 'Sample', filename: 'meshes/sample.glb' }
const original = soupGlb({
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
  indices: new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]),
  vertexCount: 4,
})
const encoded = original.toString('base64')

async function run(origin, command, values = input, ...flags) {
  const args = [entry, '--base-url', origin, 'mesh', command, '--json', JSON.stringify(values), ...flags]
  return JSON.parse((await exec(process.execPath, args, { timeout: 15000 })).stdout)
}

const fails = (status, code) => error => error.code === status && JSON.parse(error.stderr).code === code

async function studio(t, reply) {
  return fixture(t, async (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, mode: 'local', version: '4.3.0' })
    if (req.url === '/api/assets?projectId=12') {
      return json(res, [mesh, { ...mesh, id: 9, name: 'Source' }])
    }
    if (req.url.startsWith('/api/assets/record?')) return json(res, {})
    if (req.url === '/assets/meshes/sample.glb') return res.end(original)
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const form = await new Response(Buffer.concat(chunks), { headers: req.headers }).formData()
    return reply(req, res, form)
  })
}

function stream(res, terminal) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  res.write('data: {"type":"progress","frac":0.5}\r\n\r\n')
  const frame = 'data: ' + JSON.stringify(terminal) + '\r\n\r\n'
  res.write(frame.slice(0, 20))
  res.write(frame.slice(20)) // Leave the connection open to check that terminal events end the read.
}

async function tempFolder(t) {
  const folder = await mkdtemp(path.join(tmpdir(), 'studio-mesh-test-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  return folder
}

test('CLI dry runs reject unsafe arguments and require confirmation only for replacement', async t => {
  const { origin, requests } = await studio(t, (_req, res) => json(res, {}))
  assert.equal((await run(origin, 'repair', input, '--dry-run')).destructive, false)
  assert.equal((await run(origin, 'repair', { ...input, saveMode: 'replace' }, '--dry-run')).destructive, true)
  await assert.rejects(run(origin, 'repair', { ...input, saveMode: 'replace' }), fails(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run(origin, 'repair', input, '--confirm'), fails(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run(origin, 'repair', { ...input, options: { typo: true } }, '--dry-run'), fails(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run(origin, 'convert-fbx', { ...input, targetFolder: '../out' }, '--dry-run'), fails(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run(origin, 'edit-parts', input, '--dry-run'), fails(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run(origin, 'edit-parts', { ...input, delete: [-1] }, '--dry-run'), fails(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run(origin, 'edit-parts', { ...input, transform: [{ parts: [0], move: [1, 0, 0] }] }, '--dry-run'),
    fails(1, 'INVALID_ARGUMENT'))
  assert.deepEqual(requests, [])
})

test('mesh compare forwards two exact project assets and returns a read-only report', async t => {
  const report = {
    source: { faces: 4 }, target: { faces: 4 },
    alignment: { mode: 'center', targetTranslation: [0, 0, 0] },
    surface: { samplesPerDirection: 256, sourceToTarget: { distance: { p95: 0 } } },
    silhouette: { resolution: 64, views: { xy: { iou: 1 } } },
    limitations: ['Sampled measurements'],
  }
  const { origin, requests } = await studio(t, async (req, res, form) => {
    assert.equal(req.url, '/api/meshes/compare')
    assert.deepEqual(Buffer.from(await form.get('meshFile').arrayBuffer()), original)
    assert.deepEqual(Buffer.from(await form.get('sourceFile').arrayBuffer()), original)
    assert.deepEqual(JSON.parse(form.get('options')), { samples: 256, alignment: 'center', silhouette_resolution: 64 })
    return json(res, report)
  })
  const compareInput = { ...input, sourceAssetId: 9, options: { samples: 256, alignment: 'center', silhouette_resolution: 64 } }
  assert.deepEqual(await run(origin, 'compare', compareInput), {
    ...report, projectId: 12, assetId: 7, assetName: 'Sample', sourceAssetId: 9, sourceAssetName: 'Source',
  })
  await assert.rejects(run(origin, 'compare', { ...compareInput, options: { samples: 8193 } }), fails(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run(origin, 'compare', { ...compareInput, sourceAssetId: 0 }), fails(1, 'INVALID_ARGUMENT'))
  assert.deepEqual(requests.filter(request => request.startsWith('POST ')), ['POST /api/meshes/compare'])
})

test('typed and generic operations share multipart requests, SSE and version saves', async t => {
  const writes = []
  const { origin } = await studio(t, async (req, res, form) => {
    writes.push([req.url, form])
    if (req.url.endsWith('/editor/save')) return json(res, { asset: { ...mesh, id: 71 } })
    assert.deepEqual(Buffer.from(await form.get('meshFile').arrayBuffer()), original)
    if (req.url.endsWith('/repair') || req.url.endsWith('/auto-uv') || req.url.endsWith('/auto-retopo') || req.url.endsWith('/rig')) {
      assert.equal(req.headers.accept, 'text/event-stream')
      return stream(res, { type: 'done', mesh_b64: encoded, stats: { repaired: 2 } })
    }
    if (req.url.endsWith('/pivot')) return json(res, { mesh_b64: encoded, stats: { moved: false } })
    if (req.url.endsWith('/transfer-rig')) {
      assert.deepEqual(Buffer.from(await form.get('sourceFile').arrayBuffer()), original)
      return json(res, { mesh_b64: encoded, stats: { bones: 2 } })
    }
    return json(res, { mesh_b64: encoded, stats: { achieved_ratio: 0.6 } })
  })
  for (const [command, route] of [['repair', 'repair'], ['auto-uv', 'auto-uv'], ['auto-retopo', 'auto-retopo'], ['auto-rig', 'rig']]) {
    const result = await run(origin, command)
    assert.deepEqual(result.version, { assetId: 71, sourceAssetId: 7 })
    assert.equal(writes.at(-2)[0], '/api/meshes/' + route)
    assert.equal(writes.at(-1)[1].get('saveMode'), 'version')
  }
  const fallback = await run(origin, 'run-tool', { ...input, operation: 'optimize', saveMode: 'replace' }, '--confirm')
  assert.equal(fallback.stats.achieved_ratio, 0.6)
  assert.equal(writes.at(-1)[1].get('saveMode'), 'replace')
  assert.equal((await run(origin, 'optimize')).stats.achieved_ratio, 0.6)
  assert.equal((await run(origin, 'move-pivot')).savedAsset, null)
  assert.equal(writes.at(-1)[0], '/api/meshes/pivot')
  assert.equal((await run(origin, 'transfer-rig', { ...input, sourceAssetId: 9 })).bones, 2)
})

test('LOD, FBX, collision and bake preserve bytes and the correct output asset kinds', async t => {
  const targetFolder = await tempFolder(t)
  const uploads = []
  const { origin } = await studio(t, (req, res, form) => {
    if (req.url.endsWith('/upload')) {
      uploads.push(form.get('type'))
      return json(res, { ...mesh, id: 81, type: form.get('type') })
    }
    if (req.url.endsWith('/editor/save')) {
      uploads.push(form.get('name'))
      return json(res, { asset: { ...mesh, id: 71 } })
    }
    if (req.url.endsWith('/bake')) return stream(res, { type: 'done', maps: { normal: 'cG5n' }, stats: { coverage: 1 } })
    if (req.url.endsWith('/convert')) return stream(res, { type: 'done', mesh_b64: 'ZmJ4' })
    if (req.url.endsWith('/collision')) return stream(res, { type: 'done', mesh_b64: encoded })
    return json(res, { lods: [
      { level: 0, ratio: 1, passthrough: true }, { level: 1, ratio: 0.5, mesh_b64: encoded, triangles: 2 },
    ] })
  })
  const lod = await run(origin, 'generate-lods', { ...input, ratios: [1, 0.5], targetFolder })
  assert.equal(lod.savedAssets.length, 1)
  assert.equal(lod.levels[0].passthrough, true)
  assert.deepEqual(await readFile(path.join(targetFolder, 'Sample_LOD0.glb')), original)
  assert.deepEqual(await readFile(path.join(targetFolder, 'Sample_LOD1.glb')), original)
  assert.equal((await run(origin, 'generate-collision')).savedAsset.type, 'mesh')
  assert.equal((await run(origin, 'bake-maps', { ...input, sourceAssetId: 9, targetFolder })).savedAssets[0].type, 'image')
  assert.equal(await readFile(path.join(targetFolder, 'Sample_normal.png'), 'utf8'), 'png')
  assert.deepEqual(uploads, ['Sample LOD1', 'mesh', 'image'])
  const repeated = await run(origin, 'bake-maps', { ...input, sourceAssetId: 9, targetFolder })
  assert.equal(repeated.savedAssets[0].id, 81)
  assert.equal(repeated.written, null)
  assert.match(repeated.warnings[0], /already exists/)
  assert.deepEqual((await run(origin, 'convert-fbx', { ...input, targetFolder })).written, ['Sample.fbx'])
  assert.equal(await readFile(path.join(targetFolder, 'Sample.fbx'), 'utf8'), 'fbx')
  const output = { ...input, folder: targetFolder, fileName: 'export.glb' }
  await run(origin, 'export', output)
  await assert.rejects(run(origin, 'export', output), fails(1, 'FILE_EXISTS'))
  assert.deepEqual(await readFile(path.join(targetFolder, 'export.glb')), original)
})

test('inspection reports CLI fixes, parts use the real worker, and stream errors prevent saves', async t => {
  const saves = []
  const { origin } = await studio(t, (req, res, form) => {
    if (req.url.endsWith('/inspect')) return json(res, { checks: [{ fix: 'ground_pivot' }, { fix: 'optimize', id: 'tri_count' }] })
    if (req.url.endsWith('/editor/save')) {
      saves.push(form.get('saveMode'))
      return json(res, { asset: { ...mesh, id: 71 } })
    }
    return stream(res, { type: 'error', detail: 'Private service detail' })
  })
  const report = await run(origin, 'inspect', { ...input, options: { tri_budget: 40000 } })
  assert.equal(report.checks[0].fixCommand, 'mesh.move-pivot')
  assert.deepEqual(report.checks[0].fixArgs, { mode: 'ground_pivot' })
  assert.equal(report.checks[1].fixCommand, 'mesh.optimize')
  assert.deepEqual(report.checks[1].fixArgs, { options: { target_faces: 40000 } })
  const parts = await run(origin, 'describe')
  assert.equal(parts.parts[0].id, 0)
  const edit = await run(origin, 'edit-parts', { ...input, by: parts.by, transform: [{ parts: [0], translate: [1, 0, 0] }] })
  assert.equal(edit.assetId, 71)
  assert.equal(edit.after.triangles, parts.triangles)
  for (const preview of [parts.preview, edit.preview]) {
    t.after(() => rm(path.dirname(preview.path), { recursive: true, force: true }))
    assert.equal((await readFile(preview.path)).readUInt32BE(0), 0x89504e47)
  }
  await assert.rejects(run(origin, 'repair'), error => {
    assert(fails(1, 'LOCAL_TOOL_FAILED')(error))
    assert(!error.stderr.includes('Private service detail'))
    return true
  })
  assert.deepEqual(saves, ['version'])
})
