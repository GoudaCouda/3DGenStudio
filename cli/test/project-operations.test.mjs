import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { fixture, json } from './fixture.mjs'

const entry = fileURLToPath(new URL('../index.js', import.meta.url))
const project = { id: 12, name: 'Props', preset: 'Graph', status: 'active' }
const settings = { apis: { comfyui: { url: 'http://localhost', port: '8188' } }, apiKey: 'private' }

async function studio(t) {
  const bodies = []
  const { origin, requests } = await fixture(t, async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    if (chunks.length) bodies.push(JSON.parse(Buffer.concat(chunks)))
    if (req.url === '/api/health') return json(res, { ok: true, mode: 'desktop', version: '4.3.0' })
    if (req.url === '/api/projects' && req.method === 'GET') return json(res, [project])
    if (req.url === '/api/projects/12/export') return json(res, { folder: 'bundle.3dgp', name: 'Props', assetCount: 2, fileCount: 2 })
    if (req.url === '/api/settings') return json(res, settings)
    if (req.url === '/api/system/stats') return json(res, { cpu: 10, ram: 20, gpu: 30 })
    if (req.url === '/api/projects/99') return json(res, { secret: 'private' }, 404)
    return json(res, project)
  })
  return { requests, bodies, async run(command, input, ...flags) {
    const args = [entry, '--base-url', origin, ...command.split('.'), ...flags]
    if (input !== undefined) args.push('--json', JSON.stringify(input))
    const child = spawn(process.execPath, args)
    let stdout = '', stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const [code] = await once(child, 'close')
    return { code, stdout, stderr }
  } }
}
function ok(result, expected) {
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), expected)
}
function invalid(result) {
  assert.equal(result.code, 1, result.stderr)
  assert.equal(JSON.parse(result.stderr).code, 'INVALID_ARGUMENT')
}

test('project detail, mutation mapping and local bundles', async t => {
  const { run, requests, bodies } = await studio(t)
  const folder = await mkdtemp(path.join(tmpdir(), 'studio-cli-'))
  t.after(() => rm(folder, { recursive: true }))
  ok(await run('projects.list', { detail: 'full' }), [project])
  ok(await run('projects.get', { id: 12, detail: 'full' }), project)
  ok(await run('projects.create', { name: 'Props' }), project)
  ok(await run('projects.create', { name: 'Props', preset: 'batch' }), project)
  ok(await run('projects.update', { projectId: 12, status: 'active' }), project)
  ok(await run('projects.export', { projectId: 12, folder }), { folder: 'bundle.3dgp', name: 'Props', assetCount: 2, fileCount: 2 })
  ok(await run('projects.import', { folder, name: 'Imported' }), project)
  ok(await run('projects.delete', { projectId: 12, deleteAssets: true }, '--confirm'), { deleted: true, projectId: 12 })
  ok(await run('projects.delete', { projectId: 12 }, '--confirm'), { deleted: true, projectId: 12 })
  assert.deepEqual(bodies, [
    { name: 'Props', description: '', preset: 'Graph' },
    { name: 'Props', description: '', preset: 'Batch' },
    { status: 'active' }, { folder, name: '' }, { folder, name: 'Imported' },
  ])
  assert.deepEqual(requests.filter(request => !request.endsWith('/health')), [
    'GET /api/projects', 'GET /api/projects/12', 'POST /api/projects', 'POST /api/projects',
    'PUT /api/projects/12', 'POST /api/projects/12/export', 'POST /api/projects/import',
    'DELETE /api/projects/12?deleteAssets=true', 'DELETE /api/projects/12',
  ])
})

test('settings redaction and partial update, stats and HTTP errors', async t => {
  const { run, bodies, requests } = await studio(t)
  const redacted = { ...settings, apiKey: '***redacted***' }
  ok(await run('settings.get'), redacted)
  ok(await run('settings.update', { settings: { apis: { comfyui: { url: 'new' } } } }), redacted)
  ok(await run('system.stats'), { cpu: 10, ram: 20, gpu: 30 })
  assert.deepEqual(bodies, [{ apis: { comfyui: { url: 'new' } } }])
  const failed = await run('projects.update', { projectId: 99, name: 'Gone' })
  assert.equal(failed.code, 1)
  assert.equal(JSON.parse(failed.stderr).status, 404)
  assert.equal(requests.filter(request => request === 'PUT /api/projects/99').length, 1)
  assert.ok(!failed.stderr.includes('private'))
})

test('dry runs and invalid mutations never connect', async t => {
  const { run, requests } = await studio(t)
  const result = await run('projects.delete', { projectId: 12 }, '--dry-run')
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    operation: 'projects.delete', validated: true, mutates: true, destructive: true,
    sideEffect: 'Delete the project and optionally its asset files', backendChecks: 'unverified',
  })
  for (const [command, input] of [
    ['projects.create', { name: 'Preview' }],
    ['projects.update', { projectId: 12, name: 'Preview' }],
    ['projects.export', { projectId: 12, folder: path.resolve('preview') }],
    ['projects.import', { folder: path.resolve('preview') }],
    ['settings.update', { settings: { apis: { comfyui: { url: 'new' } } } }],
  ]) {
    const result = await run(command, input, '--dry-run')
    assert.equal(result.code, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).validated, true)
  }
  for (const [command, input, ...flags] of [
    ['projects.delete', { projectId: 12 }],
    ['projects.delete', { projectId: 12, confirm: true }],
    ['projects.create', { name: '', preset: 'graph' }],
    ['projects.update', { projectId: 12 }, '--dry-run'],
    ['projects.delete', { projectId: -1 }, '--confirm'],
    ['projects.import', { folder: 'relative' }, '--dry-run'],
    ['projects.export', { projectId: 12, folder: path.resolve('bad\npath') }, '--dry-run'],
    ['settings.update', { settings: { nested: { password: 'secret' } } }, '--dry-run'],
    ['settings.update', { settings: {} }],
    ['projects.list', { detail: 'unknown' }],
    ['projects.create', { name: 'Props', unknown: true }],
    ['system.stats', {}, '--dry-run'],
  ]) invalid(await run(command, input, ...flags))
  const misplaced = await run('settings.update', { settings: { comfyui: { url: 'http://127.0.0.1' } } }, '--dry-run')
  invalid(misplaced)
  assert.match(JSON.parse(misplaced.stderr).message, /settings\.apis\.comfyui/)
  assert.deepEqual(requests, [])
})
test('bundle paths reject device namespaces and incomplete or ambiguous UNC roots before requests', async t => {
  const { run, requests } = await studio(t)
  for (const folder of [
    '//', '//server', '//server/', '///server/share',
    '//?/C:/bad', '//./C:/bad', String.raw`\\?\C:\bad`, String.raw`\\.\C:\bad`,
    String.raw`\\server`, String.raw`/\server/share`, String.raw`\/server/share`,
    '//server/NUL', '//server/sh?re',
  ]) {
    invalid(await run('projects.import', { folder }, '--dry-run'))
    invalid(await run('projects.export', { projectId: 12, folder }))
  }
  for (const folder of ['/tmp/studio', 'C:/studio', String.raw`C:\Studio\Bundle`,
    '//server/share/bundle', String.raw`\\server\share\bundle`]) {
    const result = await run('projects.import', { folder }, '--dry-run')
    assert.equal(result.code, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).validated, true)
  }
  assert.deepEqual(requests, [])
})
