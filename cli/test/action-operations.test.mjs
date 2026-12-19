import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { fixture, json } from './fixture.mjs'

const exec = promisify(execFile)
const entry = fileURLToPath(new URL('../index.js', import.meta.url))
const base = { projectId: 12, name: 'Sample' }
const mesh = { id: 71, type: 'mesh', name: 'Sample', filename: 'meshes/sample.glb' }
const jobPath = '/api/meshes/generate'
const code = (status, errorCode) => error =>
  error.code === status && JSON.parse(error.stderr).code === errorCode

async function run(command, input, origin, ...flags) {
  const args = [entry, ...(origin ? ['--base-url', origin] : []), ...command.split(' '), ...flags]
  if (input) args.push('--json', JSON.stringify(input))
  return JSON.parse((await exec(process.execPath, args, { timeout: 15000 })).stdout)
}

async function studio(t, reply) {
  return fixture(t, async (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, mode: 'desktop', version: '4.3.0' })
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined
    return reply(req, res, body)
  })
}

test('AI action schemas and dry runs reject invalid inputs before connecting to Studio', async t => {
  const { origin, requests } = await studio(t, (_req, res) => json(res, {}))
  const schema = await run('schema mesh.generate-tripo')
  assert.equal(schema.inputSchema.properties.options.properties.texture.default, true)
  assert.equal(schema.inputSchema.properties.options.additionalProperties, false)
  assert.equal((await run('mesh result', { ...base, provider: 'tripo', taskId: 't-1' }, origin, '--dry-run')).mutates, true)
  for (const [command, input] of [
    ['mesh result', { ...base, provider: 'tencent' }],
    ['mesh result', { ...base, provider: 'tripo', taskId: '%252f' }],
    ['mesh generate-tencent', { ...base, prompt: 'shape', imageSource: 3 }],
    ['mesh generate-tencent', { ...base, prompt: 'shape', options: { modelVersion: 'hy-3d-3.1', faceCount: 1000 } }],
    ['mesh generate-tripo', { ...base, prompt: 'shape', options: { typo: true } }],
    ['mesh generate-tripo', { ...base, prompt: 'shape', options: { generateParts: true } }],
    ['mesh generate-hitem', { ...base, imageSource: 'edit:meshes/%252e%252e/image.png' }],
    ['mesh generate', { ...base, selectedApi: 'custom_mesh', options: { projectId: 7 } }],
    ['mesh texture', { ...base, selectedApi: 'tripo_meshgeneration', meshSource: 7, prompt: 'Paint' }],
  ]) await assert.rejects(run(command, input, origin, '--dry-run'), code(1, 'INVALID_ARGUMENT'))
  assert.deepEqual(requests, [])
})

test('typed provider recovery carries request metadata and finishes through the provider result route', async t => {
  const writes = []
  const { origin } = await studio(t, (req, res, body) => {
    if (req.url === '/api/graph/nodes?projectId=12') return json(res, [{ id: 5, name: 'Target' }])
    if (req.url === '/api/graph/connections?projectId=12') return json(res, [])
    writes.push([req.method, req.url, body])
    if (req.url === jobPath) return json(res, {
      status: 'queued', provider: 'Tencent Cloud', jobId: 'job-16', modelVersion: 'hy-3d-3.1',
    }, 202)
    if (req.url === jobPath + '/tencent/result') return json(res, { status: 'completed', assets: [mesh] })
    if (req.url === '/api/graph/nodes/5') return json(res, { id: 5, assetId: 71 })
    if (req.url === '/api/assets/71/tags') return json(res, { tags: ['sample'] })
    return json(res, {}, 404)
  })
  const job = await run('mesh generate-tencent', {
    ...base, cardId: 5, prompt: 'A stone well', parentAssetId: 9, tags: ['sample'], submitOnly: true,
    options: { modelVersion: 'hy-3d-3.1' },
  }, origin)
  assert.equal(job.status, 'running')
  assert.deepEqual(job.recovery, {
    ...base, provider: 'tencent', jobId: 'job-16', modelVersion: 'hy-3d-3.1',
    selectedApi: 'tencent_meshgeneration', prompt: 'A stone well', nodeId: 5, parentAssetId: 9, tags: ['sample'],
  })
  assert.equal(writes.length, 1)
  assert.equal(writes[0][2].cardId, undefined)
  assert.equal(writes[0][2].faceCount, 500000)
  assert.equal(writes[0][2].submitOnly, undefined)
  const result = await run('mesh result', job.recovery, origin)
  assert.equal(result.status, 'completed')
  assert.deepEqual(result.assets, [mesh])
  assert.deepEqual(result.taggedAssets, [{ assetId: 71, tags: ['sample'] }])
  assert.equal(writes[1][2].parentAssetId, 9)
  assert.equal(writes[1][2].prompt, 'A stone well')
  assert.equal(writes[2][2].assetId, 71)
  assert.equal(writes.filter(([, url]) => url === jobPath).length, 1)
})

test('pending and interrupted result polls preserve recovery data and terminal errors redact provider text', async t => {
  const poll = { ...base, provider: 'hitem', taskId: 'task-1', jobId: 'job-1', cardId: 'card-3',
    timeoutSeconds: 5, pollIntervalSeconds: 120 }
  const { origin, requests } = await studio(t, (req, res, body) => {
    assert.equal(req.url, jobPath + '/hitem/result')
    assert.equal(body.jobId, 'job-1')
    assert.equal(body.cardId, 'card-3')
    if (body.taskId === 'missing-key') return json(res, { error: 'Secret credential' }, 401)
    if (body.taskId === 'provider-failed') return json(res, { status: 'error', error: 'Secret credential' })
    if (body.taskId === 'lost-result') return req.socket.destroy()
    return json(res, { status: 'processing', progressPercent: 38 })
  })
  const waiting = await run('mesh result', poll, origin)
  assert.equal(waiting.status, 'running')
  assert.deepEqual(waiting.recovery, poll)
  const lost = { ...poll, taskId: 'lost-result' }
  await assert.rejects(run('mesh result', lost, origin), error => {
    assert(code(2, 'UNREACHABLE')(error))
    assert.equal(JSON.parse(error.stderr).retrySafe, false)
    assert.deepEqual(JSON.parse(error.stderr).recovery, lost)
    return true
  })
  for (const [taskId, errorCode] of [['provider-failed', 'PROVIDER_FAILED'], ['missing-key', 'ACCESS_DENIED']]) {
    await assert.rejects(run('mesh result', { ...poll, taskId }, origin), error => {
      assert(code(1, errorCode)(error))
      assert(!error.stderr.includes('Secret credential'))
      return true
    })
  }
  assert(!requests.includes('POST ' + jobPath))
})

test('legacy custom generation stays synchronous and a lost first provider poll retains the submitted job', async t => {
  const writes = []
  const { origin } = await studio(t, (req, res, body) => {
    writes.push([req.url, body])
    if (req.url === jobPath + '/tripo/result') return req.socket.destroy()
    if (body.selectedApi === 'custom_test') return json(res, mesh, 201)
    if (body.selectedApi === 'hitem_meshgeneration') {
      return json(res, { provider: 'Hitem3D', taskId: 'hitem-4', jobId: 'job-5', status: 'queued' }, 202)
    }
    return json(res, { provider: 'Tripo AI', taskId: 'tripo-3', cardId: 'new-card', status: 'queued' }, 202)
  })
  const custom = { ...base, selectedApi: 'custom_test', imageSource: 7, prompt: 'Well', submitOnly: true }
  assert.deepEqual(await run('mesh generate', custom, origin), mesh)
  const { submitOnly, ...body } = custom
  assert.deepEqual(writes, [[jobPath, body]])
  await assert.rejects(run('mesh generate-tripo', {
    ...base, prompt: 'Well', pollIntervalSeconds: 3, tags: ['stone'],
  }, origin), error => {
    assert(code(2, 'UNREACHABLE')(error))
    assert.deepEqual(JSON.parse(error.stderr).recovery, {
      ...base, provider: 'tripo', taskId: 'tripo-3', selectedApi: 'tripo_meshgeneration',
      prompt: 'Well', cardId: 'new-card', tags: ['stone'],
    })
    return true
  })
  assert.equal(writes[1][1].texture, true)
  assert.equal(writes[2][1].taskId, 'tripo-3')
  assert.equal(writes.length, 3)
  const hitem = await run('mesh generate-hitem', { ...base, imageSource: 7, submitOnly: true }, origin, '--fields', 'status')
  assert.equal(writes[3][1].hitemModel, 'hitem3dv2.1')
  assert.equal(hitem.recovery.taskId, 'hitem-4')
  assert.equal(hitem.recovery.jobId, 'job-5')
  assert.equal(writes.length, 4)
})

test('image edits tag the edit, preserve saved outputs on graph errors and share the existing API routes', async t => {
  const writes = []
  const { origin } = await studio(t, (req, res, body) => {
    if (req.url === '/api/graph/nodes?projectId=12' || req.url === '/api/graph/connections?projectId=12') {
      return json(res, [])
    }
    writes.push([req.url, body])
    if (req.url === '/api/images/generate') return json(res, { id: 7, type: 'image' })
    if (req.url === '/api/image-edits/api') return json(res, { assetId: 7, savedEdits: [{ id: 8 }] })
    if (req.url === '/api/assets/8/tags') return json(res, { tags: ['cutout'] })
    return json(res, mesh)
  })
  const image = { ...base, selectedApi: 'google_gemini', prompt: 'Remove the background' }
  assert.equal((await run('images generate', image, origin)).id, 7)
  const edit = await run('images edit', { ...image, imageSource: 'edit:data/assets/images/sample.png', tags: ['cutout'] }, origin)
  assert.equal(edit.taggedAssets[0].assetId, 8)
  const partial = await run('images edit', { ...image, imageSource: 7, nodeId: 99 }, origin)
  assert.equal(partial.savedEdits[0].id, 8)
  assert.equal(partial.warnings.length, 1)
  assert(!writes.some(([url]) => url === '/api/assets/7/tags'))
  for (const [command, route] of [['edit', 'edit'], ['texture', 'texture'], ['rig-api', 'rigging']]) {
    const input = { ...base, selectedApi: 'custom_test', meshSource: 71, prompt: 'Update' }
    assert.equal((await run('mesh ' + command, input, origin)).id, 71)
    assert.deepEqual(writes.at(-1), ['/api/meshes/' + route, input])
  }
})
