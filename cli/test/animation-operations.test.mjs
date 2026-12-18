import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { listClips, openRig } from '../../animation/index.js'
import { soupGlb } from '../../animation/rigid.js'
import { stripSkin } from '../../animation/shapeRig.js'
import { registerAnimationTools } from '../../mcp/tools/animation.js'
import { createApiClient } from '../../mcp/client.js'
import { fixture, json } from './fixture.mjs'

const exec = promisify(execFile)
const entry = fileURLToPath(new URL('../index.js', import.meta.url))
const rigFile = await readFile(new URL('../../resources/animations/bird-animations.glb', import.meta.url))
const spider = await readFile(new URL('../../resources/animations/spider-animations.glb', import.meta.url))
const shape = JSON.parse(await readFile(new URL('../../animation/testdata/spider.shape-skeleton.json', import.meta.url), 'utf8'))
const staticParts = soupGlb({
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1.2, 0, 0, 2.2, 0, 0, 1.2, 1, 0, 1.2, 0, 1]),
  indices: new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2, 4, 6, 5, 4, 5, 7, 5, 6, 7, 4, 7, 6]),
  vertexCount: 8,
})
const base = { projectId: 12, assetId: 7 }
const spec = { name: 'Wing Check', duration: 1, fps: 8, keys: [{ time: 0 }, { time: 1, pose: { wing_L: { up: 12 } } }] }

async function backend(t) {
  const records = new Map([[7, rigFile], [8, stripSkin(spider)], [9, staticParts]].map(([id, bytes]) =>
    [id, { id, type: 'mesh', name: 'Fixture ' + id, filename: 'meshes/' + id + '.glb', bytes, metadata: {} }]))
  let nextId = 20
  let failProfile = false
  const writes = []
  const { origin, requests } = await fixture(t, async (req, res) => {
    const url = new URL(req.url, 'http://fixture')
    if (url.pathname === '/api/health') return json(res, { ok: true, mode: 'local', version: '4.3.0' })
    if (url.pathname === '/api/assets') return json(res, [...records.values()].map(({ bytes, ...asset }) => asset))
    if (url.pathname === '/api/assets/record') return json(res, { metadata: records.get(+url.searchParams.get('assetId')).metadata })
    if (url.pathname === '/resources/animations/bird-animations.glb') return res.end(rigFile)
    if (url.pathname.startsWith('/assets/meshes/')) return res.end(records.get(+path.basename(url.pathname, '.glb')).bytes)
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    if (url.pathname.endsWith('/rig-profile')) {
      if (failProfile) return json(res, {}, 500)
      const record = records.get(+url.pathname.split('/')[3])
      record.metadata.rigProfile = JSON.parse(body).rigProfile
      return json(res, { assetId: record.id, rigProfile: record.metadata.rigProfile })
    }
    if (url.pathname === '/api/animations/library') {
      writes.push(JSON.parse(body))
      return json(res, { animation: { id: 77 } })
    }
    if (url.pathname === '/api/meshes/shape-skeleton') return json(res, shape)
    if (url.pathname === '/api/meshes/editor/save') {
      const form = await new Response(body, { headers: req.headers }).formData()
      const source = records.get(+form.get('assetId'))
      const id = form.get('saveMode') === 'replace' ? source.id : nextId++
      const asset = { ...source, id, filename: 'meshes/' + id + '.glb', name: form.get('name'),
        bytes: Buffer.from(await form.get('meshFile').arrayBuffer()), metadata: structuredClone(source.metadata) }
      if (form.has('boneMappings')) asset.metadata.boneMappings = JSON.parse(form.get('boneMappings'))
      records.set(id, asset)
      return json(res, { asset: { id } })
    }
    return json(res, {}, 404)
  })
  async function run(name, input = base, ...flags) {
    const words = name.includes(' ') ? name.split(' ') : ['animation', name]
    const args = [entry, '--base-url', origin, ...words, '--json', JSON.stringify(input), ...flags]
    return JSON.parse((await exec(process.execPath, args, { timeout: 40000 })).stdout)
  }
  return { run, records, origin, requests, writes, failProfile() { failProfile = true } }
}

const invalid = error => error.code === 1 && JSON.parse(error.stderr).code === 'INVALID_ARGUMENT'

async function checkPng(t, preview) {
  assert.equal(preview.mimeType, 'image/png')
  t.after(() => rm(path.dirname(preview.path), { recursive: true, force: true }))
  assert.equal((await readFile(preview.path)).readUInt32BE(0), 0x89504e47)
}

test('animation dry runs validate spec, asset IDs and destructive modes offline', async t => {
  const { run, requests } = await backend(t)
  await assert.rejects(run('preview', { ...base, spec, clip: 'Flap' }), invalid)
  await assert.rejects(run('save', { ...base, spec: { ...spec, duration: 0.5 } }, '--dry-run'), invalid)
  await assert.rejects(run('save', { ...base, spec: { name: 'Base', base: { assetId: -1, clip: 'Flap' } } }, '--dry-run'), invalid)
  await assert.rejects(run('save', { ...base, spec, saveMode: 'replace' }), invalid)
  await assert.rejects(run('annotate-rig', { ...base, replace: true }), invalid)
  await assert.rejects(run('delete', { ...base, name: 'Flap' }), invalid)
  assert.equal((await run('save', { ...base, spec }, '--dry-run')).destructive, false)
  assert.equal((await run('delete', { ...base, name: 'Flap' }, '--dry-run')).destructive, true)
  assert.deepEqual(requests, [])
})

test('clip previews, save, publication and export preserve real GLB contents', async t => {
  const { run, records, writes } = await backend(t)
  const sourceNames = listClips(rigFile).map(clip => clip.name)
  const library = await run('list-motion-library', { species: 'bird' })
  assert.equal(library.library[0].clips[0].name, 'Flap')
  const pose = await run('preview', { ...base, pose: { pose: { wing_L: { up: 10 } } }, size: 128, views: ['left'] })
  await checkPng(t, pose.preview)
  const filmstrip = await run('preview', { ...base, spec, size: 128, frames: 2 })
  await checkPng(t, filmstrip.preview)
  assert.ok(filmstrip.checks)
  const fromLibrary = await run('preview', { ...base, spec: { name: 'Retarget', fps: 8, base: { library: 'bird', clip: 'Flap' } }, frames: 2, size: 128 })
  await checkPng(t, fromLibrary.preview)
  assert.ok(fromLibrary.retarget)
  const saved = await run('save', { ...base, spec, name: 'Animated version' })
  const animationAsset = { ...base, assetId: saved.assetId }
  assert.deepEqual(saved.clips, [...sourceNames, spec.name])
  const stored = await run('list', { ...animationAsset, name: spec.name })
  assert.equal(stored.spec.name, spec.name)
  assert.equal(stored.duration, spec.duration)
  const preview = await run('preview', { ...animationAsset, clip: spec.name, frames: 2, size: 128 })
  await checkPng(t, preview.preview)
  assert.equal((await run('publish', { ...animationAsset, clip: spec.name })).libraryId, 77)
  assert.equal(writes[0].sourceClip, spec.name)
  assert.ok(writes[0].data.clip.tracks.length > 0)
  const folder = await mkdtemp(path.join(tmpdir(), 'studio-animation-test-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  await run('mesh export', { ...animationAsset, folder, fileName: 'animated.glb' })
  assert.deepEqual(await readFile(path.join(folder, 'animated.glb')), records.get(saved.assetId).bytes)
  const removed = await run('delete', { ...animationAsset, name: spec.name }, '--confirm')
  assert.deepEqual(listClips(records.get(removed.assetId).bytes).map(clip => clip.name), sourceNames)
  assert.deepEqual(listClips(records.get(saved.assetId).bytes).map(clip => clip.name), [...sourceNames, spec.name])
})

test('rig inspection and edits reuse Studio’s rig profiles and preserve source versions', async t => {
  const { run, records, origin, failProfile } = await backend(t)
  const desc = await run('describe-rig', { ...base, bones: true, views: ['left'] })
  await checkPng(t, desc.preview)
  assert.ok(desc.bones.some(bone => bone.name === 'hips'))
  const inspection = await run('inspect-rig', { ...base, deformation: false })
  assert.ok(inspection.issues.every(issue => !issue.fixTool || issue.fixCommand))
  assert.ok((await run('annotate-rig', { ...base, boneChains: { head: 'head' } })).rigProfile.boneChains.head)
  records.get(7).metadata.boneMappings = { fixture: { head: 'SourceHead' } }
  const renamed = await run('rename-bones', { ...base, scheme: 'map', map: { head: 'crown' } })
  assert.equal(records.get(renamed.assetId).metadata.rigProfile.boneChains.crown, 'head')
  assert.equal(records.get(renamed.assetId).metadata.boneMappings.fixture.crown, 'SourceHead')
  const added = await run('add-bone', { ...base, parent: 'head', name: 'crest', versionName: 'With crest',
    position: { up: 0.1 }, takeWeights: false })
  assert.equal(added.added, 'crest')
  assert.equal(records.get(added.assetId).name, 'With crest')
  const split = await run('split-bone', { ...base, bone: 'spine_0', child: 'spine_1', parts: 2 })
  assert.ok(openRig(records.get(split.assetId).bytes).rig.joints.length > desc.bones.length)
  const rebound = await run('rebind-weights', { ...base, mode: 'smooth', iterations: 1 })
  assert.equal(rebound.mode, 'smooth')
  assert.deepEqual(records.get(7).bytes, rigFile)
  failProfile()
  const partial = await run('rename-bones', { ...base, scheme: 'map', map: { head: 'crest' } })
  assert.ok(records.has(partial.assetId) && partial.warnings.length)

  const tools = new Map()
  registerAnimationTools({ registerTool(name, _meta, handler) { tools.set(name, handler) } },
    { api: createApiClient(origin), notifyMutation() {} })
  const mcp = await tools.get('describe_rig')({ ...base, views: ['left'] })
  assert.equal(mcp.content[0].mimeType, 'image/png')
  assert.equal(JSON.parse(mcp.content[1].text).assetId, 7)
})

test('shape and rigid-part commands use the existing worker and save playable rigs', async t => {
  const { run, records } = await backend(t)
  const shapeAsset = { ...base, assetId: 8 }
  const analysis = await run('analyze-shape', shapeAsset)
  await checkPng(t, analysis.preview)
  assert.ok(analysis.branches.tips.length)
  const built = await run('build-rig', shapeAsset)
  await checkPng(t, built.preview)
  assert.ok(openRig(records.get(built.assetId).bytes).rig.joints.length > 1)
  const rigid = await run('rig-rigid-parts', { ...base, assetId: 9, method: 'islands' })
  assert.equal(rigid.parts.length, 2)
  assert.ok(openRig(records.get(rigid.assetId).bytes).rig.joints.length > 1)
})
