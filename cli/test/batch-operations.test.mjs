import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { fixture, json } from './fixture.mjs'

const exec = promisify(execFile)
const entry = fileURLToPath(new URL('../index.js', import.meta.url))
const base = { projectId: 12 }
const queue = '/api/comfyui/workflows/run'
const progressPath = '/api/comfyui/workflows/progress/'
const workflows = [
  { id: 1, name: 'Make image', parameters: [{ id: '1.prompt', valueType: 'string', defaultValue: 'Prop' }],
    outputs: [{ nodeId: '2', valueType: 'image' }] },
  { id: 2, name: 'Make mesh', parameters: [{ id: '2.image', valueType: 'image' }],
    outputs: [{ nodeId: '3', valueType: 'mesh' }] },
]
const recipe = {
  ...base,
  variables: [{ name: 'Prompt' }],
  groups: [{ name: 'Well', values: { Prompt: 'Stone well' } }, { name: 'Tower', values: { Prompt: 'Brick tower' } }],
  stages: [
    { name: 'Image', workflowId: 1, bindings: { '1.prompt': 'variable:Prompt' } },
    { name: 'Mesh', workflowId: 2, bindings: { '2.image': 'stage:1' } },
  ],
}
const fails = (status, code) => error => error.code === status && JSON.parse(error.stderr).code === code

async function backend(t) {
  const state = { assets: [], cards: [], runs: [], streams: new Map(), snapshots: new Map(), nextId: 100 }
  const send = (res, payload) => res.write('data: ' + JSON.stringify(payload) + '\n\n')
  const { origin, requests } = await fixture(t, async (req, res) => {
    const url = req.url
    if (url === '/api/health') return json(res, { ok: true, mode: 'local', version: '4.3.0' })
    if (url === '/api/comfyui/batch-runs/12') return json(res, { run: state.active ?? null })
    if (url === '/api/cards?projectId=12') return json(res, state.cards)
    if (url === '/api/projects/12') return json(res, { id: 12, preset: 'Batch', name: 'Example' })
    if (url === '/api/projects/12/batch-config' && req.method === 'GET') return json(res, { state: state.recipe ?? null })
    if (url === '/api/library/comfy-workflows') return json(res, workflows)
    if (url === '/api/assets?projectId=12&includeChildren=true') {
      return state.failReads ? json(res, { error: 'offline' }, 503) : json(res, state.assets)
    }
    if (url.startsWith(progressPath)) {
      const id = url.slice(progressPath.length)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(': subscribed\n\n')
      state.streams.set(id, res)
      res.on('close', () => state.streams.delete(id))
      if (state.snapshots.has(id)) send(res, state.snapshots.get(id))
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const bytes = Buffer.concat(chunks)
    if (url === '/api/projects/12/batch-config') {
      state.recipe = JSON.parse(bytes).state
      return json(res, { state: state.recipe })
    }
    if (url.includes('/batch-cards/')) {
      const { assetId } = JSON.parse(bytes)
      const asset = state.assets.find(item => item.id === assetId)
      if (asset) asset.cardKey = decodeURIComponent(url.split('/').at(-2))
      return json(res, { ok: true })
    }
    if (url !== queue) return json(res, {}, 404)
    const form = await new Response(bytes, { headers: req.headers }).formData()
    const promptId = form.get('promptId')
    const run = { promptId, cardKey: form.get('cardId'), workflowId: +form.get('workflowId'),
      inputs: JSON.parse(form.get('inputValues')) }
    state.runs.push(run)
    if (state.dropQueue) return req.socket.destroy()
    if (state.hang) {
      state.cards.push({ id: run.cardKey, processing: { status: 'processing', promptId } })
      return json(res, { status: 'queued', promptId })
    }
    const id = state.nextId++
    const asset = { id, cardKey: run.cardKey, type: run.workflowId === 1 ? 'image' : 'mesh', createdAt: id }
    state.assets = state.assets.filter(item => item.cardKey !== asset.cardKey).concat(asset)
    const snapshot = { promptId, done: true, status: 'completed', result: [asset] }
    state.snapshots.set(promptId, snapshot)
    const stream = state.streams.get(promptId)
    if (stream) send(stream, snapshot)
    return json(res, { status: 'queued', promptId })
  })
  async function run(command, input = base, ...flags) {
    return JSON.parse((await exec(process.execPath, [entry, '--base-url', origin, 'batch', command,
      '--json', JSON.stringify(input), ...flags], { timeout: 20000 })).stdout)
  }
  return { run, state, requests }
}

test('batch recipe and row edits preserve identity and validate before writing', async t => {
  const { run, state, requests } = await backend(t)
  assert.equal((await run('get', { ...base, includeResults: false })).projectName, 'Example')
  assert.equal((await run('update', recipe)).plannedRuns, 4)
  const original = structuredClone(state.recipe)
  assert.equal((await run('add-groups', { ...base, groups: [{ name: 'Arch' }], position: 1 })).added[0].name, 'Arch')
  const edited = await run('update-group', { ...base, group: 'Well', name: 'Pool', values: { Prompt: null } })
  assert.deepEqual(edited.group, { position: 2, name: 'Pool', values: {} })
  await run('remove-groups', { ...base, groups: [1] })
  assert.deepEqual(state.recipe.groups.map(group => group.id), original.groups.map(group => group.id))
  assert.deepEqual(state.recipe.stages, original.stages)
  const before = requests.filter(request => request.startsWith('PUT')).length
  await assert.rejects(run('update', { ...base, stages: [{ workflowId: 1, bindings: { '1.prompt': 'stage:1' } }] }),
    error => fails(1, 'INVALID_ARGUMENT')(error) && /EARLIER/.test(error.stderr))
  assert.equal(requests.filter(request => request.startsWith('PUT')).length, before)
})

test('continue reuses completed rows and filtered restart reruns only confirmed cells', async t => {
  const { run, state, requests } = await backend(t)
  assert.equal((await run('run', { ...base, mode: 'restart' }, '--dry-run')).destructive, true)
  await assert.rejects(run('run', { ...base, mode: 'restart' }), fails(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run('run', { ...base, mode: 'restart', groups: [] }, '--confirm'), fails(1, 'INVALID_ARGUMENT'))
  assert.deepEqual(requests, [])
  await run('update', recipe)
  const selected = await run('run', { ...base, groups: [1], stages: [1] })
  assert.equal(selected.generated, 1)
  const resumed = await run('run', { ...base, executionOrder: 'stage' })
  assert.equal(resumed.runId, selected.runId)
  assert.equal(resumed.generated, 3)
  assert.equal(state.runs[2].inputs['2.image'], 'asset:100')
  const restarted = await run('run', { ...base, mode: 'restart', groups: ['Well'], stages: [2] }, '--confirm')
  assert.equal(restarted.generated, 1)
  assert.equal(restarted.runId, selected.runId)
  assert.equal(state.runs.at(-1).cardKey, state.runs[2].cardKey)
  assert.equal((await run('get')).results.length, 4)
  state.failReads = true
  await assert.rejects(run('run'), fails(2, 'HTTP_ERROR'))
  assert.equal(state.runs.length, 5)
})

test('a lost queue response stops the walk and a processing card blocks replay', async t => {
  const { run, state } = await backend(t)
  await run('update', recipe)
  state.dropQueue = true
  const unknown = await run('run')
  assert.equal(unknown.status, 'partial')
  assert.equal(unknown.stopped, 'uncertain')
  assert.equal(unknown.cells[0].promptId, state.runs[0].promptId)
  assert.equal(state.runs.length, 1)
  const { cardKey, promptId } = state.runs[0]
  state.cards.push({ id: cardKey, processing: { status: 'processing', promptId } })
  await assert.rejects(run('run'), error => fails(1, 'BATCH_BUSY')(error) && JSON.parse(error.stderr).promptId === promptId)
  state.cards = []
  state.active = { status: 'running' }
  await assert.rejects(run('update', { ...base, executionOrder: 'stage' }), fails(1, 'BATCH_BUSY'))
  assert.equal(state.runs.length, 1)
  state.active = null
  state.dropQueue = false
  // The server completed the original job after Studio stopped waiting.
  state.assets.push({ id: 99, type: 'image', createdAt: 99, metadata: { source: 'COMFYUI', cardId: cardKey, promptId } })
  assert.equal((await run('get')).results[0].linkPending, true)
  const resumed = await run('run', { ...base, groups: [1] })
  assert.equal(resumed.cells[0].status, 'kept')
  assert.equal(resumed.cells[0].assetId, 99)
  assert.equal(state.runs.length, 2)
  assert.equal(state.runs[1].inputs['2.image'], 'asset:99')
  assert.equal(state.assets[0].cardKey, cardKey)
})
