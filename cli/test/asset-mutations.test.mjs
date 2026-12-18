import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { commands, validateInput } from '../commands.js'
import { fixture, json } from './fixture.mjs'
import { encodePng, decodePng } from '../../vfx/png.js'

test('asset mutations reuse multipart and JSON endpoints', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-test-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'test.png')
  const bytes = Buffer.from([0, 255, 8, 5, 0])
  await fs.writeFile(file, bytes)
  const bodies = []
  const { origin, requests } = await fixture(t, async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    if (chunks.length) {
      const body = Buffer.concat(chunks)
      if (req.headers['content-type'].startsWith('multipart/')) {
        const form = await new Response(body, { headers: { 'Content-Type': req.headers['content-type'] } }).formData()
        bodies.push(Object.fromEntries(await Promise.all([...form].map(async ([key, value]) =>
          [key, typeof value === 'string' ? value : [value.name, Buffer.from(await value.arrayBuffer())]]))))
      } else bodies.push(JSON.parse(body))
    }
    if (req.url.startsWith('/api/assets?')) return json(res, [{ id: 2, type: 'image', filename: 'test.png' }])
    if (req.url === '/assets/test.png') return res.end(bytes)
    if (req.url === '/api/export/mesh') return json(res, { folder: dir, written: ['out.png'] }, 201)
    json(res, { id: 2, filename: 'test.png' })
  })
  const run = (name, input, flags) => commands[name].run({ origin }, validateInput(name, input, flags))
  const bad = { code: 'INVALID_ARGUMENT' }
  for (const input of [{ projectId: 1, filePath: 'test.png' }, { projectId: 1, filePath: dir }]) {
    assert.throws(() => validateInput('assets.upload', input, { dryRun: true }), bad)
  }
  for (const filename of ['../bad', 'C:/bad', '/bad', 'data/%2e%2e/bad', 'data\\..\\bad', 'bad\nname']) {
    assert.throws(() => validateInput('assets.link', { projectId: 1, filename }), bad)
  }
  assert.throws(() => validateInput('assets.delete', { assetId: 2 }), bad)
  assert.throws(() => validateInput('assets.delete-library', { kind: 'asset', type: 'image', filename: 'test.png', force: true }), bad)
  assert.throws(() => validateInput('assets.download', { projectId: 1, assetId: 2, folder: dir, fileName: '../x' }), bad)
  validateInput('assets.upload', { projectId: 1, filePath: file }, { dryRun: true })
  validateInput('assets.delete', { assetId: 2 }, { dryRun: true })
  assert.deepEqual(requests, [])
  await run('assets.upload', { projectId: 1, filePath: file, type: 'image', metadata: { test: true } })
  await run('assets.import-library', { filePaths: [file], assetType: 'brush' })
  await run('assets.link', { projectId: 1, assetId: 2, cascadeChildren: true })
  await run('assets.link', { projectId: 1, filename: './data\\assets\\images\\test.png' })
  await run('assets.unlink', { projectId: 1, assetId: 2, cascadeChildren: false })
  const exported = await run('assets.download', { projectId: 1, assetId: 2, folder: dir, fileName: 'out.png' })
  assert.equal(exported.sizeBytes, bytes.length)
  assert.equal(exported.folder, dir)
  assert.deepEqual(exported.written, ['out.png'])
  await run('assets.rename-library', { type: 'image', filename: 'data/assets/images/test.png', name: 'new' })
  await run('assets.rename-library', { kind: 'edit', filePath: 'edits/test.png', name: 'new' })
  for (const kind of ['asset', 'edit', 'version']) {
    await run('assets.delete-library', kind === 'asset'
      ? { kind, type: 'image', filename: 'test.png', force: true }
      : { kind, filePath: 'test.png' }, { confirm: true })
  }
  await run('assets.delete', { assetId: 2 }, { confirm: true })
  assert.deepEqual(bodies, [
    { file: ['test.png', bytes], projectId: '1', type: 'image', metadata: '{"test":true}' },
    { files: ['test.png', bytes], assetType: 'brush' },
    { assetId: 2, cascadeChildren: true },
    { projectId: 1, filename: './data\\assets\\images\\test.png', type: 'image' },
    { folder: dir, files: ['out.png', bytes] },
    { type: 'image', filename: 'data/assets/images/test.png', name: 'new' },
    { filePath: 'edits/test.png', name: 'new' },
  ])
  assert.deepEqual(requests, [
    'POST /api/assets/upload', 'POST /api/assets/library/import', 'POST /api/projects/1/assets',
    'POST /api/assets/link', 'DELETE /api/projects/1/assets/2?cascadeChildren=false',
    'GET /api/assets?projectId=1', 'GET /assets/test.png', 'POST /api/export/mesh',
    'PUT /api/assets/library', 'PUT /api/assets/library/edits',
    'DELETE /api/assets/library?type=image&filename=test.png&force=true',
    'DELETE /api/assets/library/edits?filePath=test.png&force=false',
    'DELETE /api/assets/library/versions?filePath=test.png&force=false', 'DELETE /api/assets/2',
  ])
})

test('asset view writes unique local preview files with MIME, alpha and text metadata', async t => {
  const png = encodePng(64, Buffer.alloc(64 * 64 * 4), 64)
  const { origin } = await fixture(t, (req, res) => {
    if (req.url.startsWith('/api/assets?')) return json(res, [
      { id: 1, name: 'sprite', type: 'image', filename: 'sprite.png' },
      { id: 2, name: 'no preview', type: 'mesh', filename: 'model.glb' },
      { id: 3, name: 'unsupported', type: 'mesh', filename: 'model.glb', thumbnail: 'preview.glb' },
    ])
    res.end(png)
  })
  const run = (assetId, extra) => commands['assets.view'].run({ origin }, validateInput('assets.view', { projectId: 1, assetId, ...extra }))
  const raw = await run(1)
  const scaled = await run(1, { maxWidth: 32, alpha: 'off' })
  for (const result of [raw, scaled]) t.after(() => fs.rm(path.dirname(result.path), { recursive: true, force: true }))
  assert.equal(raw.mimeType, 'image/png')
  assert.notEqual(raw.path, scaled.path)
  assert.deepEqual(await fs.readFile(raw.path), png)
  assert.equal(decodePng(await fs.readFile(scaled.path)).rgba[3], 0)
  assert.match(scaled.description, /Shown at 32x32/)
  assert.match(scaled.description, /"clear":100/)
  await assert.rejects(run(2), /no viewable image/)
  await assert.rejects(run(3), { code: 'INVALID_RESPONSE' })
})
