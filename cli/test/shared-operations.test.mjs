import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { createApiClient, defineOperation, mcpRegistrar } from '../../mcp/client.js'
import { registerProjectOperations } from '../../mcp/tools/projects.js'
import { collectOperations, createCliApi, operationSchema, parseOperationInput } from '../shared-operations.js'
import { fixture, json } from './fixture.mjs'
import { commands } from '../commands.js'
import { readdir } from 'node:fs/promises'

test('each MCP operation has exactly one CLI counterpart', async () => {
  const registered = []
  const server = { registerTool(name) { registered.push(name) } }
  const directory = new URL('../../mcp/tools/', import.meta.url)
  for (const file of await readdir(directory)) {
    if (!file.endsWith('.js')) continue
    const module = await import(new URL(file, directory))
    for (const [name, register] of Object.entries(module)) {
      if (/^register\w+Tools$/.test(name)) register(server, { notifyMutation() {} })
    }
  }
  const mapped = Object.values(commands).map(command => command.operationName).filter(Boolean)
  assert.deepEqual(mapped.sort(), registered.sort())
})

test('a local tool stream deadline covers the response body', async t => {
  const { origin } = await fixture(t, (req, res) => {
    assert.equal(req.headers.accept, 'text/event-stream')
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"type":"progress","frac":0.5}\n\n')
  })
  const api = createCliApi(origin, { writeTimeoutMs: 1000 })
  let progress = 0
  await assert.rejects(api.apiFormSse('/meshes/repair', new FormData(), () => { progress += 1 }), {
    code: 'TIMEOUT',
    operation: 'POST /api/meshes/repair',
  })
  assert.equal(progress, 1)
})

test('MCP registrar wraps the same explicit operation that the CLI executes', async () => {
  const raw = async (args, extra) => {
    if (args.fail) throw new Error('fixture failure')
    return { args, extra }
  }
  const definition = defineOperation(raw)
  let handler
  mcpRegistrar({ registerTool(_name, _metadata, fn) { handler = fn } })('fixture', {}, definition)
  assert.equal(definition.run, raw)
  assert.deepEqual(await handler(undefined, 'context'), {
    content: [{ type: 'text', text: JSON.stringify({ args: {}, extra: 'context' }, null, 2) }],
  })
  assert.deepEqual(await handler({ fail: true }), {
    isError: true, content: [{ type: 'text', text: 'fixture failure' }],
  })
  await assert.rejects(definition.run({ fail: true }), /fixture failure/)
})

test('collector uses registration metadata, raw operation and strict input schema', async () => {
  const raw = async args => args
  const metadata = {
    title: 'Fixture', annotations: { readOnlyHint: true },
    inputSchema: {
      nested: z.object({ flags: z.array(z.enum(['a', 'b'])).optional() }).optional(),
      active: z.boolean().default(true),
    },
  }
  const operations = collectOperations(register => {
    register('fixture', metadata, defineOperation(raw))
    register('empty', {}, defineOperation(raw))
  }, {})
  const op = operations.fixture
  assert.equal(op.title, metadata.title)
  assert.equal(op.inputSchema, metadata.inputSchema)
  assert.equal(op.annotations, metadata.annotations)
  assert.equal(op.operation, raw)
  assert.deepEqual(parseOperationInput(op, {}), { active: true })
  const args = { nested: { flags: ['a'] }, active: false }
  assert.deepEqual(await op.operation(parseOperationInput(op, args)), args)
  assert.throws(() => parseOperationInput(op, { extra: true }), { code: 'INVALID_ARGUMENT' })
  assert.throws(() => parseOperationInput(op, { nested: { flags: ['c'] } }), error => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.deepEqual(error.issues[0].path, ['nested', 'flags', 0])
    return true
  })
  assert.throws(() => parseOperationInput(op, null), { code: 'INVALID_ARGUMENT' })
  assert.deepEqual(parseOperationInput(operations.empty, {}), {})
  const schema = operationSchema(op)
  assert.equal(schema.additionalProperties, false)
  assert.equal(schema.properties.active.default, true)
  assert.deepEqual(schema.properties.nested.properties.flags.items.enum, ['a', 'b'])
  assert.ok(!schema.required?.includes('active'))
})

test('collector refuses duplicates and unsupported handlers', () => {
  const handler = defineOperation(async () => null)
  assert.throws(() => collectOperations(register => {
    register('same', {}, handler)
    register('same', {}, handler)
  }, {}))
  assert.throws(() => collectOperations(register => {
    register('custom', {}, async () => ({}))
  }, {}))
})

test('API client defaults to fetch and supports an injected fetch', async t => {
  const { origin, requests } = await fixture(t, (_, res) => json(res, { valid: true }))
  assert.deepEqual(await createApiClient(origin).apiJson('GET', '/projects'), { valid: true })
  assert.deepEqual(requests, ['GET /api/projects'])
  const calls = []
  const api = createApiClient(origin, { fetch: async (url, init) => {
    calls.push({ url: String(url), init })
    return Response.json({ injected: true })
  } })
  assert.deepEqual(await api.apiJson('POST', '/projects', { body: { name: 'fixture' } }), { injected: true })
  assert.equal(calls[0].url, origin + '/api/projects')
  assert.equal(calls[0].init.body, '{"name":"fixture"}')
})

test('shared project operations call the selected fixture and forward notification', async t => {
  const { origin, requests } = await fixture(t, (_, res) => json(res, { id: 12 }))
  const notifications = []
  const operations = collectOperations(registerProjectOperations, createCliApi(origin), {
    notifyMutation: id => notifications.push(id),
  })
  const operation = operations.create_project
  assert.deepEqual(await operation.operation(parseOperationInput(operation, { name: 'fixture' })), { id: 12 })
  assert.deepEqual(requests, ['POST /api/projects'])
  assert.deepEqual(notifications, [12])
})

test('guarded transport sanitizes HTTP failures and refuses redirects', async t => {
  const { origin: outside, requests: outsideRequests } = await fixture(t, (_, res) => json(res, {}))
  const { origin, requests } = await fixture(t, (req, res) => {
    const status = Number(req.url.split('?')[0].split('/').pop())
    if (status === 302) {
      res.writeHead(status, { Location: outside })
      res.end()
    } else {
      json(res, { error: 'sensitive body' }, status)
    }
  })
  const api = createCliApi(origin)
  for (const [status, code] of [[401, 'ACCESS_DENIED'], [403, 'ACCESS_DENIED'], [404, 'NOT_FOUND'], [500, 'HTTP_ERROR'], [302, 'HTTP_ERROR']]) {
    await assert.rejects(api.apiJson('GET', '/' + status, { query: { secret: 'secret-value' } }), error => {
      assert.equal(error.code, code)
      assert.equal(error.status, status)
      assert.equal(error.operation, 'GET /api/' + status)
      assert.ok(!error.message.includes('sensitive body'))
      return true
    })
  }
  assert.equal(requests.length, 5)
  assert.deepEqual(outsideRequests, [])
  // The asset helper accepts stored file paths, but query-like inputs must remain on the selected origin.
  await assert.rejects(api.fetchAssetBuffer('missing/404'), { code: 'NOT_FOUND' })
})

test('guarded transport reports malformed JSON and inaccessible endpoints safely', async t => {
  const { origin } = await fixture(t, (_, res) => res.end('bad response'))
  await assert.rejects(createCliApi(origin).apiJson('GET', '/projects'), { code: 'INVALID_RESPONSE' })
  await assert.rejects(createCliApi('http://127.0.0.1:1').apiJson('GET', '/projects'), { code: 'UNREACHABLE' })
})

test('guarded transport preserves request cancellation', async t => {
  const { origin, requests } = await fixture(t, () => {})
  const api = createCliApi(origin)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(api.apiJson('GET', '/projects', { signal: controller.signal }), { code: 'ABORTED' })
  assert.deepEqual(requests, [])
  const active = new AbortController()
  const request = api.apiJson('GET', '/projects', { signal: active.signal })
  setTimeout(() => active.abort(), 50)
  await assert.rejects(request, { code: 'ABORTED' })
  assert.deepEqual(requests, ['GET /api/projects'])
})

test('guarded transport stops waiting on a stalled JSON body', async t => {
  const { origin } = await fixture(t, (_, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.write('{')
  })
  await assert.rejects(createCliApi(origin).apiJson('GET', '/projects'), { code: 'TIMEOUT' })
})
