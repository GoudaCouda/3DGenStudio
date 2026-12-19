import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { fixture, json } from './fixture.mjs'

const exec = promisify(execFile)
const entry = fileURLToPath(new URL('../index.js', import.meta.url))
const graph = { 6: { class_type: 'LoadImage', inputs: { image: 'sample.png' } } }
const workflow = {
  id: 9, name: 'Background removal', workflowJson: graph,
  parameters: [{ id: '6.image', valueType: 'image' }], outputs: [{ nodeId: '7' }],
  availableInputs: [{ id: '6.image' }],
}
const output = { id: 77, assetId: 8, type: 'image', name: 'Cutout', parentId: 8 }
const expectedOutput = { ...output, resultAssetId: 77 }
const queuePath = '/api/comfyui/workflows/run'
const progressPath = '/api/comfyui/workflows/progress/'

function runner(origin) {
  return async (command, input, ...flags) => {
    const args = [entry, '--base-url', origin, 'workflows', command, ...flags]
    if (input !== undefined) args.push('--json', JSON.stringify(input))
    return JSON.parse((await exec(process.execPath, args, { timeout: 15000 })).stdout)
  }
}

const code = (status, errorCode) => error =>
  error.code === status && JSON.parse(error.stderr).code === errorCode

test('list tiers, inspect, import bundle and update use the original routes', async t => {
  const writes = []
  const { origin, requests } = await fixture(t, async (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, mode: 'desktop', version: '4.3.0' })
    if (req.method === 'GET') return json(res, [workflow])
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    writes.push(JSON.parse(Buffer.concat(chunks)))
    return json(res, req.url.endsWith('/inspect') ? { availableInputs: workflow.availableInputs } : workflow)
  })
  const run = runner(origin)
  assert.deepEqual((await run('list')).workflows, [{ id: 9, name: workflow.name, parameterCount: 1, outputCount: 1 }])
  assert.equal((await run('list', { workflowId: 9 })).workflows[0].parameters[0].id, '6.image')
  assert.deepEqual((await run('list', { workflowId: 9, detail: 'inputs' })).workflows[0].availableInputs, workflow.availableInputs)
  assert.deepEqual(await run('inspect', { workflowJson: JSON.stringify(graph) }), { availableInputs: workflow.availableInputs })
  const folder = await mkdtemp(path.join(tmpdir(), 'studio-workflow-test-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const filePath = path.join(folder, 'cutout.3dgw')
  await writeFile(filePath, JSON.stringify({ type: '3dgenstudio-workflow', workflowJson: graph,
    parameters: workflow.parameters, outputs: workflow.outputs }))
  assert.equal((await run('import', { filePath, name: 'Cutout' })).id, 9)
  assert.equal((await run('update', { workflowId: 9, name: 'Cutout 2' })).id, 9)
  assert.deepEqual(writes, [{ workflowJson: graph },
    { name: 'Cutout', workflowJson: graph, parameters: workflow.parameters, outputs: workflow.outputs },
    { name: 'Cutout 2' }])
  assert(requests.includes('PUT /api/library/comfy-workflows/9'))
  requests.length = 0
  await assert.rejects(run('inspect', { workflowJson: graph, filePath }), code(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run('import', { name: 'bad', workflowJson: '[' }, '--dry-run'), code(1, 'INVALID_ARGUMENT'))
  const malformed = path.join(folder, 'malformed.json')
  await writeFile(malformed, '{invalid')
  await assert.rejects(run('import', { name: 'bad', filePath: malformed }, '--dry-run'), code(1, 'INVALID_ARGUMENT'))
  await assert.rejects(run('import', { name: 'bad', filePath: malformed }), code(1, 'INVALID_ARGUMENT'))
  assert.equal((await run('import', { name: 'valid', filePath }, '--dry-run')).validated, true)
  await assert.rejects(run('update', { workflowId: 9 }, '--dry-run'), code(1, 'INVALID_ARGUMENT'))
  assert.equal((await run('run', { workflowId: 9, projectId: 12 }, '--dry-run')).validated, true)
  await assert.rejects(run('status', { promptId: '%252f' }), code(1, 'INVALID_ARGUMENT'))
  assert.deepEqual(requests, [])
})

async function jobFixture(t, mode) {
  const prompts = new Map()
  const streams = new Map()
  const tags = []
  const posts = []
  let attachment
  const progress = (res, payload) => {
    const frame = 'data: ' + JSON.stringify(payload) + '\n\n'
    res.write(frame.slice(0, 9))
    res.write(frame.slice(9))
  }
  const { origin } = await fixture(t, async (req, res) => {
    const route = req.url
    if (route === '/api/health') return json(res, { ok: true, mode: 'desktop', version: '4.3.0' })
    if (route === '/api/library/comfy-workflows') return json(res, [workflow])
    if (route === '/api/graph/nodes?projectId=12') {
      return json(res, [{ id: 2, assetId: 7, asset: { type: 'image' } }, { id: 3, name: 'Target' }])
    }
    if (route === '/api/graph/connections?projectId=12') {
      return json(res, [{ sourceNodeId: 2, targetNodeId: 3, inputId: 'input-0' }])
    }
    if (route.startsWith(progressPath)) {
      const id = route.slice(progressPath.length)
      if (id === 'denied') return json(res, { secret: 'hidden' }, 403)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(': heartbeat\n\n')
      streams.set(id, res)
      res.on('close', () => { if (streams.get(id) === res) streams.delete(id) })
      if (prompts.has(id)) progress(res, prompts.get(id))
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString()
    if (route === queuePath) {
      const id = /name="promptId"\r\n\r\n([^\r]+)/.exec(body)?.[1]
      posts.push({ id, body })
      if (mode === 'lost') {
        streams.get(id)?.destroy()
        req.socket.destroy()
        return
      }
      const result = mode === 'running' ? { status: 'processing', promptId: id }
        : mode === 'cancelled' ? { status: 'cancelled', done: true, promptId: id }
          : { status: 'completed', done: true, promptId: id, result: [output] }
      prompts.set(id, result)
      if (mode === 'stream-lost') {
        streams.get(id)?.end()
      } else if (streams.has(id)) {
        progress(streams.get(id), result)
      }
      return json(res, { promptId: id })
    }
    if (route === '/api/graph/nodes/3') {
      attachment = JSON.parse(body)
      return mode === 'attachment-error' ? json(res, {}, 500) : json(res, { id: 3 })
    }
    if (route === '/api/assets/77/tags') {
      tags.push(JSON.parse(body))
      return json(res, { tags: ['cutout'] })
    }
    return json(res, {}, 404)
  })
  return { run: runner(origin), posts, prompts, tags, attachment: () => attachment }
}

test('workflow result preserves explicit derivative input, parent inference, graph placement and tags', async t => {
  const { run, posts, attachment, tags } = await jobFixture(t)
  await assert.rejects(run('run', { workflowId: 9, projectId: 12, inputs: { missing: 1 } }), code(1, 'INVALID_ARGUMENT'))
  assert.equal(posts.length, 0)
  const result = await run('run', { workflowId: 9, projectId: 12, nodeId: 3, inputs: { '6.image': 8 }, tags: ['cutout'] })
  assert.equal(result.status, 'completed')
  assert.deepEqual(result.assets, [expectedOutput])
  assert.equal(result.promptId, posts[0].id)
  assert.match(posts[0].body, /"6\.image":8/)
  assert.match(posts[0].body, /name="autoParentFromInputs"\r\n\r\ntrue/)
  assert.equal(attachment().assetId, 77)
  assert.deepEqual(tags, [{ add: ['cutout'] }])
})

test('wait timeout returns prompt ID and status recovers results without queueing again', async t => {
  const { run, posts, prompts, tags } = await jobFixture(t, 'running')
  const result = await run('run', { workflowId: 9, projectId: 12, timeoutSeconds: 5, tags: ['cutout'] })
  assert.equal(result.status, 'running')
  assert.equal(result.promptId, posts[0].id)
  prompts.set(result.promptId, { done: true, status: 'completed', promptId: result.promptId, result: [output] })
  const recovered = await run('status', { promptId: result.promptId, tags: ['cutout'] })
  assert.deepEqual(recovered.result, [expectedOutput])
  assert.deepEqual(tags, [{ add: ['cutout'] }])
  assert.equal(posts.length, 1)
  assert.equal((await run('status', { promptId: 'expired' })).status, 'unknown')
  await assert.rejects(run('status', { promptId: 'denied' }), code(1, 'ACCESS_DENIED'))
  const temporary = { type: 'image', name: 'Unsaved', temporary: true }
  prompts.set('temporary', { done: true, status: 'completed', promptId: 'temporary', result: [temporary] })
  assert.deepEqual((await run('status', { promptId: 'temporary' })).result, [temporary])
  prompts.set('single', { done: true, status: 'completed', promptId: 'single', result: output })
  assert.deepEqual((await run('status', { promptId: 'single' })).result, expectedOutput)
})

test('lost queue response keeps the prompt ID and cancellation reports a safe error', async t => {
  const lost = await jobFixture(t, 'lost')
  await assert.rejects(lost.run('run', { workflowId: 9, projectId: 12 }), error => {
    const details = JSON.parse(error.stderr)
    return error.code === 2 && details.code === 'UNREACHABLE' && details.promptId === lost.posts[0].id
  })
  assert.equal(lost.posts.length, 1)
  const streamLost = await jobFixture(t, 'stream-lost')
  await assert.rejects(streamLost.run('run', { workflowId: 9, projectId: 12 }), error => {
    const details = JSON.parse(error.stderr)
    return error.code === 2 && details.code === 'WORKFLOW_UNKNOWN' && details.promptId === streamLost.posts[0].id
  })
  assert.equal(streamLost.posts.length, 1)
  const cancelled = await jobFixture(t, 'cancelled')
  await assert.rejects(cancelled.run('run', { workflowId: 9, projectId: 12 }), code(1, 'ABORTED'))
})

test('attachment failure preserves the generation result', async t => {
  const { run, posts } = await jobFixture(t, 'attachment-error')
  const result = await run('run', { workflowId: 9, projectId: 12, nodeId: 3 })
  assert.equal(result.status, 'completed')
  assert.equal(result.promptId, posts[0].id)
  assert.deepEqual(result.assets, [expectedOutput])
  assert.match(result.warnings[0], /placement/)
  assert.match(posts[0].body, /"6\.image":"asset:7"/)
})
