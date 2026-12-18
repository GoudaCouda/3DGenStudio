import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { boardCommands } from '../board-operations.js'
import { fixture, json } from './fixture.mjs'

const exec = promisify(execFile)
const entry = fileURLToPath(new URL('../index.js', import.meta.url))

test('board commands preserve the graph and Kanban request contracts', async t => {
  const requests = []
  const { origin } = await fixture(t, async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined
    requests.push([req.method, req.url, body])
    json(res, [{ id: 12 }])
  })
  const run = async (name, input, flags = {}) => {
    const command = boardCommands[name]
    return command.run({ origin }, command.validate(input, flags))
  }
  assert.deepEqual(await run('graph.get', { projectId: 12 }), {
    nodes: [{ id: 12 }], connections: [{ id: 12 }],
  })
  await run('graph.create-node', { projectId: 12, kind: 'image' })
  await run('graph.update-node', { projectId: 12, nodeId: 2, assetId: null })
  await run('graph.move-node', { projectId: 12, nodeId: 2, x: 100, y: -50 })
  await run('graph.delete-node', { projectId: 12, nodeId: 2 }, { confirm: true })
  const edge = { projectId: 12, sourceNodeId: 2, targetNodeId: 3 }
  await run('graph.connect-nodes', edge)
  await run('graph.disconnect-nodes', edge)
  await run('cards.list', { projectId: 12 })
  await run('cards.create', { projectId: 12, cardId: 'my card' })
  await run('cards.move', { projectId: 12, cardId: 'my card', column: 'Mesh Gen', position: 0 })
  await run('cards.delete', { projectId: 12, cardId: 'my card' }, { confirm: true })
  await run('cards.list-attributes', { projectId: 12 })
  await run('cards.create-attribute', { projectId: 12, cardId: 4, attributeTypeId: 2, value: '15' })
  await run('cards.update-attribute', { projectId: 12, cardId: 4, position: 0, value: '16' })
  await run('cards.delete-attribute', { projectId: 12, cardId: 4, position: 0 }, { confirm: true })
  assert.deepEqual(requests.slice(0, 2).map(item => item[1]).sort(), ['/api/graph/connections?projectId=12', '/api/graph/nodes?projectId=12'])
  assert.deepEqual(requests.slice(12, 14).map(item => item[1]).sort(), ['/api/card-attributes/types', '/api/card-attributes?projectId=12'])
  requests.splice(12, 2)
  assert.deepEqual(requests.slice(2), [
    ['POST', '/api/graph/nodes', { projectId: 12, nodeTypeName: 'Image', name: 'Image', xPos: 0, yPos: 0 }],
    ['PUT', '/api/graph/nodes/2', { projectId: 12, assetId: null }],
    ['PUT', '/api/graph/nodes/2/position', { projectId: 12, xPos: 100, yPos: -50 }],
    ['DELETE', '/api/graph/nodes/2?projectId=12', undefined],
    ['POST', '/api/graph/connections', { ...edge, outputId: 'output-0', inputId: 'input-0' }],
    ['DELETE', '/api/graph/connections?projectId=12&sourceNodeId=2&targetNodeId=3&outputId=output-0&inputId=input-0', undefined],
    ['GET', '/api/cards?projectId=12', undefined],
    ['POST', '/api/cards', { projectId: 12, column: 'Images', cardId: 'my card' }],
    ['PUT', '/api/cards/move', { projectId: 12, cardId: 'my card', kanbanColumnId: 3, position: 0 }],
    ['DELETE', '/api/cards/my%20card?projectId=12', undefined],
    ['POST', '/api/card-attributes', { projectId: 12, cardId: 4, attributeTypeId: 2, attributeValue: '15' }],
    ['PUT', '/api/card-attributes/4/0', { projectId: 12, attributeValue: '16' }],
    ['DELETE', '/api/card-attributes/4/0?projectId=12', undefined],
  ])
})

test('board validation handles destructive flags, path keys, and semantic errors', () => {
  const rejects = (name, input, flags) =>
    assert.throws(() => boardCommands[name].validate(input, flags), { code: 'INVALID_ARGUMENT' })
  rejects('graph.get', { projectId: 0 })
  rejects('graph.update-node', { projectId: 12, nodeId: 2 }, { dryRun: true })
  rejects('graph.delete-node', { projectId: 12, nodeId: 2 })
  rejects('graph.delete-node', { projectId: 12, nodeId: 2, confirm: true }, { confirm: true })
  rejects('cards.move', { projectId: 12, cardId: 4, position: 0, column: 'unknown' }, { dryRun: true })
  for (const cardId of ['..', '%252e%252e', 'x/y', 'x?y', 'x#y', 'x\n', '']) {
    rejects('cards.delete', { projectId: 12, cardId }, { confirm: true })
  }
  assert.deepEqual(boardCommands['cards.delete'].validate({ projectId: 12, cardId: 'my card' }, { dryRun: true }),
    { projectId: 12, cardId: 'my card' })
})

test('graph deletion through the CLI skips discovery on dry run and requires confirmation', async t => {
  const { origin, requests } = await fixture(t, (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, mode: 'desktop', version: '4.3.0' })
    res.writeHead(204).end()
  })
  const run = (...flags) => exec(process.execPath, [entry, '--base-url', origin,
    'graph', 'delete-node', '--json', '{"projectId":12,"nodeId":2}', ...flags])
  await assert.rejects(run(), { code: 1 })
  assert.equal(JSON.parse((await run('--dry-run')).stdout).destructive, true)
  assert.deepEqual(requests, [])
  assert.deepEqual(JSON.parse((await run('--confirm')).stdout), { deleted: true, nodeId: 2 })
  assert.deepEqual(requests, ['GET /api/health', 'DELETE /api/graph/nodes/2?projectId=12'])
})
