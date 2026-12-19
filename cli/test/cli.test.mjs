import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { fixture, json } from './fixture.mjs'

const entry = fileURLToPath(new URL('../index.js', import.meta.url))
const id = 1797546717000
const projects = [{ id, name: 'Props', description: 'First' }, { id: id + 1, name: 'Props' }]
const project = { ...projects[0], name: 'Space Props' }
const assets = [
  { id: 7, type: 'mesh', children: [{ id: 10, type: 'mesh' }] },
  { id: 8, type: 'mesh', parentId: 7 },
  { id: 8, type: 'image', parentId: 7 },
  { id: 9, type: 'image', parentId: 99 },
]
const library = {
  images: [{ id: 'library:9', assetId: 9, name: 'A picture', filename: 'image.png' }],
  meshes: [{ id: 'library:7', assetId: 7, filename: 'mesh.glb' }],
  brushes: [], trees: [], vfx: [], buildings: [],
}
const health = { ok: true, mode: 'desktop', version: '4.3.0' }

async function cli(args, origin, input, { envOrigin, closeStdout = false, closeStderr = false } = {}) {
  const env = { ...process.env }
  delete env.GENSTUDIO_URL
  delete env.PORT
  if (envOrigin) env.GENSTUDIO_URL = envOrigin
  const child = spawn(process.execPath, [entry, ...(origin ? ['--base-url', origin] : []), ...args], { env })
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  if (closeStdout) child.stdout.destroy()
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  if (closeStderr) child.stderr.destroy()
  child.stdin.on('error', error => {
    if (error.code !== 'EPIPE' && error.code !== 'EOF') throw error
  })
  child.stdin.end(input)
  const [code] = await once(child, 'close')
  return { code, stdout, stderr }
}

async function studio(t, routes = {}, healthBody = health, healthStatus = 200) {
  const { origin, requests } = await fixture(t, (req, res) => {
    if (req.url === '/api/health') return json(res, healthBody, healthStatus)
    if (Object.hasOwn(routes, req.url)) return json(res, routes[req.url])
    json(res, { secret: 'private body' }, 404)
  })
  return { origin, requests, run: (args, input) => cli(args, origin, input) }
}

function success(result, expected) {
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stderr, '')
  assert.deepEqual(JSON.parse(result.stdout), expected)
  assert.ok(result.stdout.endsWith('\n'))
}

function failure(result, code, errorCode, status) {
  assert.equal(result.code, code, result.stderr)
  assert.equal(result.stdout, '')
  const error = JSON.parse(result.stderr)
  assert.equal(error.code, errorCode)
  assert.equal(error.status, status)
  assert.equal(typeof error.operation, 'string')
  assert.equal(typeof error.message, 'string')
  assert.ok(!result.stderr.includes('private body'))
  if (errorCode === 'INVALID_ARGUMENT') {
    assert.equal(error.operation, 'cli')
  }
  return error
}

test('help and schema are offline', async t => {
  const { origin, requests, run } = await studio(t)
  for (const args of [['--help'], ['projects', 'list', '--help'], []]) {
    const result = await run(args)
    assert.equal(result.code, 0, result.stderr)
    assert.equal(result.stderr, '')
    assert.match(result.stdout, /usage/i)
  }
  success(await cli(['schema'], undefined, undefined, { envOrigin: origin }), {
    version: 1,
    commands: ['status', 'backend.start', 'backend.stop', 'projects.list', 'projects.get', 'projects.create', 'projects.update',
      'projects.delete', 'projects.export', 'projects.import', 'settings.get', 'settings.update',
      'system.stats', 'projects.summary', 'assets.list', 'assets.library',
      'assets.tags', 'assets.tag', 'assets.find-by-tags', 'assets.upload', 'assets.link',
      'assets.unlink', 'assets.download', 'assets.delete', 'assets.import-library',
      'assets.rename-library', 'assets.delete-library', 'assets.view',
      'graph.get', 'graph.create-node', 'graph.update-node', 'graph.move-node', 'graph.delete-node',
      'graph.connect-nodes', 'graph.disconnect-nodes', 'cards.list', 'cards.create', 'cards.move',
      'cards.delete', 'cards.list-attributes', 'cards.create-attribute', 'cards.update-attribute',
      'cards.delete-attribute', 'workflows.list', 'workflows.inspect', 'workflows.import',
      'workflows.update', 'workflows.run', 'workflows.status', 'images.generate', 'images.edit',
      'mesh.generate', 'mesh.generate-tencent', 'mesh.generate-tripo', 'mesh.generate-hitem',
      'mesh.result', 'mesh.edit', 'mesh.texture', 'mesh.rig-api',
      'mesh.run-tool', 'mesh.auto-uv', 'mesh.auto-retopo', 'mesh.repair', 'mesh.auto-rig',
      'mesh.optimize', 'mesh.move-pivot', 'mesh.transfer-rig', 'mesh.inspect', 'mesh.convert-fbx',
      'mesh.bake-maps', 'mesh.generate-lods', 'mesh.generate-collision', 'mesh.export', 'mesh.describe', 'mesh.edit-parts', 'mesh.compare',
      'batch.get', 'batch.update', 'batch.add-groups', 'batch.update-group', 'batch.remove-groups', 'batch.run',
      'animation.describe-rig', 'animation.inspect-rig', 'animation.annotate-rig', 'animation.rig-rigid-parts',
      'animation.analyze-shape', 'animation.build-rig', 'animation.rename-bones', 'animation.add-bone',
      'animation.split-bone', 'animation.rebind-weights', 'animation.preview', 'animation.save',
      'animation.list', 'animation.list-motion-library', 'animation.publish', 'animation.delete',
      'tree.list-presets', 'tree.preview-skeleton', 'tree.generate',
      'building.describe-catalog', 'building.list', 'building.get', 'building.compile', 'building.create-graph',
      'building.add-wing', 'building.list-styles', 'building.apply-style', 'building.set-reference', 'building.save',
      'vfx.describe-catalog', 'vfx.list-assets', 'vfx.get-graph', 'vfx.compile', 'vfx.list-sprites',
      'vfx.install-sprite', 'vfx.set-texture', 'vfx.render-preview', 'vfx.save-graph', 'vfx.export-bundle'],
  })
  success(await cli(['schema', 'projects.summary'], undefined, undefined, { envOrigin: origin }), {
    version: 1, command: 'projects.summary',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } },
      required: ['id'], additionalProperties: false,
    },
    outputFields: ['id', 'name', 'assets'], outputFormats: ['json'], mutates: false,
  })
  failure(await cli(['schema', 'projects.unknown']), 1, 'INVALID_ARGUMENT')
  failure(await run(['schema']), 1, 'INVALID_ARGUMENT')
  failure(await cli(['schema', '--json', '{}']), 1, 'INVALID_ARGUMENT')
  failure(await cli(['schema', 'toString']), 1, 'INVALID_ARGUMENT')
  assert.deepEqual(requests, [])
})

test('closed stdout is a structured CLI failure', async t => {
  const { origin } = await studio(t, { '/api/projects': projects })
  for (const args of [['--help'], ['schema'], ['projects', 'list', '--output', 'ndjson']]) {
    const result = await cli(args, undefined, undefined, { envOrigin: origin, closeStdout: true })
    failure(result, 2, 'INTERNAL_ERROR')
    assert.deepEqual(JSON.parse(result.stderr), {
      code: 'INTERNAL_ERROR', operation: 'cli', message: 'Studio CLI failed',
    })
  }
})

test('closed stderr exits safely when reporting a failure', async () => {
  const result = await cli(['unknown'], undefined, undefined, { closeStderr: true })
  assert.equal(result.code, 2)
  assert.equal(result.stdout, '')
})

test('malformed explicit origin is an invalid CLI argument', async t => {
  const { origin, requests } = await studio(t)
  for (const invalid of ['not-an-origin', 'https://user:secret@example.com', origin + '/api']) {
    failure(await cli(['status'], invalid, undefined, { envOrigin: origin }), 1, 'INVALID_ARGUMENT')
  }
  assert.deepEqual(requests, [])
})

test('status, project list and project identity', async t => {
  const { origin, requests, run } = await studio(t, {
    '/api/projects': projects, ['/api/projects/' + id]: project,
  })
  success(await run(['status']), { origin, mode: health.mode, version: health.version })
  success(await run(['projects', 'list']), projects.map(({ id, name }) => ({ id, name })))
  success(await run(['projects', 'get', '--json', JSON.stringify({ id })]), { id, name: project.name })
  assert.deepEqual(requests, ['GET /api/health', 'GET /api/health', 'GET /api/projects',
    'GET /api/health', 'GET /api/projects/' + id])
})

test('empty project list', async t => {
  const { requests, run } = await studio(t, { '/api/projects': [] })
  success(await run(['projects', 'list']), [])
  assert.deepEqual(requests, ['GET /api/health', 'GET /api/projects'])
})

test('summary uses scoped assets, preserving identity and deduplicating linked IDs; stdin matches inline JSON', async t => {
  const path = '/api/assets?projectId=' + id + '&includeChildren=true'
  const { requests, run } = await studio(t, { ['/api/projects/' + id]: project, [path]: assets })
  const data = JSON.stringify({ id })
  const expected = { id, name: project.name, assets: [{ id: 7, type: 'mesh' }, { id: 8, type: 'mesh' }, { id: 9, type: 'image' }] }
  const args = ['projects', 'summary', '--json']
  success(await run([...args, data]), expected)
  success(await run([...args, '-'], data), expected)
  const sequence = ['GET /api/health', 'GET /api/projects/' + id, 'GET ' + path]
  assert.deepEqual(requests, [...sequence, ...sequence])
})

test('asset lists preserve row order and scope', async t => {
  const path = '/api/assets?projectId=' + id
  const { requests, run } = await studio(t, { [path]: assets, [path + '&includeChildren=true']: assets })
  const args = ['assets', 'list', '--json']
  const expected = assets.map(({ id, type }) => ({ id, type }))
  success(await run([...args, JSON.stringify({ projectId: id })]), expected)
  success(await run([...args, JSON.stringify({ projectId: id, includeChildren: true })]), expected)
  assert.deepEqual(requests, ['GET /api/health', 'GET ' + path, 'GET /api/health', 'GET ' + path + '&includeChildren=true'])
})

test('library projects display and numeric IDs in six collections', async t => {
  const { requests, run } = await studio(t, { '/api/assets/library': library })
  success(await run(['assets', 'library']), {
    images: [{ id: 'library:9', assetId: 9, name: 'A picture' }],
    meshes: [{ id: 'library:7', assetId: 7 }],
    brushes: [], trees: [], vfx: [], buildings: [],
  })
  assert.deepEqual(requests, ['GET /api/health', 'GET /api/assets/library'])
})

test('malformed library items fail', async t => {
  for (const image of [{ id: 'library:9' }, { id: 'library:9', assetId: 0 }, { id: 9, assetId: 9 }]) {
    const { requests, run } = await studio(t, { '/api/assets/library': { ...library, images: [image] } })
    failure(await run(['assets', 'library']), 2, 'INVALID_RESPONSE')
    assert.deepEqual(requests, ['GET /api/health', 'GET /api/assets/library'])
  }
})

test('invalid commands and payloads fail before any request', async t => {
  const { origin, requests, run } = await studio(t)
  const cases = [
    ['unknown'], ['toString'], ['projects.list'], ['status', '--bogus'], ['status', 'extra'], ['status', '--json', '{}', '--json', '{}'],
    ['status', '--base-url', origin], ['projects', 'get'], ['projects', 'get', '--json', '{}'],
    ['status', '--json', '{"other":1}'], ['status', '--json', '{"constructor":1}'],
    ['status', '--json', '{"__proto__":1}'], ['status', '--json', '{'], ['status', '--json', '[]'],
    ['status', '--json', '1'], ['status', '--json', 'null'],
    ['assets', 'list', '--json', '{"projectId":7,"includeChildren":"true"}'],
  ]
  for (const invalid of [0, -1, 1.5, 9007199254740992, '7', '7?x=1', '7#x', '%2537', null]) {
    cases.push(['projects', 'get', '--json', JSON.stringify({ id: invalid })])
    cases.push(['assets', 'list', '--json', JSON.stringify({ projectId: invalid })])
  }
  for (const args of cases) failure(await run(args), 1, 'INVALID_ARGUMENT')
  failure(await run(['status', '--json', '-'], ' '.repeat(1024 * 1024) + '{}'), 1, 'INVALID_ARGUMENT')
  assert.deepEqual(requests, [])
})

test('invalid flags and unknown commands report actionable diagnostics before any request', async t => {
  const { run, requests } = await studio(t)
  const graph = { systems: [] }
  const cases = [
    [['backend', 'start', '--dry-run'], /backend\.start.*dataRoot.*--base-url/],
    [['backend', 'stop', '--dry-run'], /backend\.stop.*dataRoot.*--base-url/],
    [['animation', 'preview', '--dry-run', '--json', '{"assetId":7,"clip":"Flap"}'], /--dry-run.*animation\.preview.*read-only/],
    [['projects', 'create', '--confirm'], /--confirm.*destructive.*projects\.create/],
    [['vfx', 'save-graph', '--confirm', '--json', JSON.stringify({ graph })], /non-destructive.*Remove --confirm.*overwrite/],
    [['vfx', 'save-graph', '--json', JSON.stringify({ graph, assetId: 7 })], /--confirm.*overwrite/],
    [['assets', 'delete', '--json', '{"assetId":7}'], /--confirm.*destructive/],
    [['assets', 'import'], /assets upload.*assets import-library/],
    [['unknown'], /--help.*schema/],
  ]
  for (const [args, message] of cases) {
    assert.match(failure(await run(args), 1, 'INVALID_ARGUMENT').message, message)
  }
  assert.match(failure(await cli(['backend', 'stop']), 1, 'INVALID_ARGUMENT').message, /--confirm.*stop/)
  assert.match(failure(await cli(['schema', 'vfx']), 1, 'INVALID_ARGUMENT').message, /dotted command name.*vfx\.compile/)
  assert.match(failure(await cli(['schema', 'assets.import']), 1, 'INVALID_ARGUMENT').message, /schema assets\.upload.*schema assets\.import-library/)
  assert.deepEqual(requests, [])
})

test('unknown input keys are named at their object paths without exposing values', async t => {
  const { run, requests } = await studio(t)
  for (const [args, path, keys] of [
    [['cards', 'list-attributes', '--json', '{"projectId":7,"cardId":"private value"}'], [], ['cardId']],
    [['tree', 'preview-skeleton', '--json', '{"overrides":{"crown":{"raduis_ratio":"private value"}}}'],
      ['overrides', 'crown'], ['raduis_ratio']],
  ]) {
    const result = await run(args)
    assert.deepEqual(failure(result, 1, 'INVALID_ARGUMENT').issues, [{ path, code: 'unrecognized_keys', keys }])
    assert.ok(!result.stderr.includes('private value'))
  }
  assert.deepEqual(requests, [])
})

test('explicit HTTP and malformed response failures are structured', async t => {
  for (const [status, code, errorCode] of [
    [403, 1, 'ACCESS_DENIED'], [400, 1, 'HTTP_ERROR'], [404, 1, 'NOT_FOUND'],
    [408, 2, 'HTTP_ERROR'], [429, 2, 'HTTP_ERROR'], [503, 2, 'HTTP_ERROR'],
  ]) {
    const { requests, run } = await studio(t, {}, { secret: 'private body' }, status)
    failure(await run(['status']), code, errorCode, status)
    assert.deepEqual(requests, ['GET /api/health'])
  }
  const { requests, run } = await studio(t, {}, { ok: true })
  failure(await run(['status']), 2, 'INVALID_RESPONSE')
  assert.deepEqual(requests, ['GET /api/health'])
})

test('stopped loopback endpoint fails safely', async () => {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  failure(await cli(['status'], 'http://127.0.0.1:' + port), 2, 'UNREACHABLE')
})

function ndjsonSuccess(result, expected) {
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stderr, '')
  assert.equal(result.stdout, expected.map(row => JSON.stringify(row) + '\n').join(''))
}

test('field selection projects top-level fields without changing server requests', async t => {
  const path = '/api/assets?projectId=' + id + '&includeChildren=true'
  const { requests, run } = await studio(t, {
    '/api/projects': projects, ['/api/projects/' + id]: project, [path]: assets, '/api/assets/library': library,
  })
  success(await run(['projects', 'list', '--fields', 'id']), [{ id }, { id: id + 1 }])
  success(await run(['projects', 'summary', '--json', JSON.stringify({ id }), '--fields', 'id,assets']), {
    id, assets: [{ id: 7, type: 'mesh' }, { id: 8, type: 'mesh' }, { id: 9, type: 'image' }],
  })
  success(await run(['assets', 'library', '--fields', 'meshes']), { meshes: [{ id: 'library:7', assetId: 7 }] })
  assert.deepEqual(requests, ['GET /api/health', 'GET /api/projects', 'GET /api/health',
    'GET /api/projects/' + id, 'GET ' + path, 'GET /api/health', 'GET /api/assets/library'])
})

test('NDJSON emits one compact JSON line per list row', async t => {
  const path = '/api/assets?projectId=' + id
  const { requests, run } = await studio(t, { '/api/projects': projects, [path]: assets })
  ndjsonSuccess(await run(['projects', 'list', '--output', 'ndjson', '--fields', 'id']), [{ id }, { id: id + 1 }])
  ndjsonSuccess(await run(['assets', 'list', '--json', JSON.stringify({ projectId: id }), '--output', 'ndjson']),
    assets.map(({ id, type }) => ({ id, type })))
  success(await run(['projects', 'list', '--output', 'json']), projects.map(({ id, name }) => ({ id, name })))
  assert.deepEqual(requests, ['GET /api/health', 'GET /api/projects', 'GET /api/health', 'GET ' + path,
    'GET /api/health', 'GET /api/projects'])

  const empty = await studio(t, { '/api/projects': [] })
  ndjsonSuccess(await empty.run(['projects', 'list', '--output', 'ndjson']), [])
  assert.deepEqual(empty.requests, ['GET /api/health', 'GET /api/projects'])
})

test('invalid output controls fail before discovery', async t => {
  const { requests, run } = await studio(t)
  for (const fields of ['unknown', 'id,id', '', ',id', 'id,', 'id,,name', 'id, name']) {
    failure(await run(['projects', 'list', '--fields', fields]), 1, 'INVALID_ARGUMENT')
  }
  for (const args of [
    ['projects', 'list', '--fields', 'id', '--fields', 'name'],
    ['projects', 'list', '--output', 'json', '--output', 'ndjson'],
    ['projects', 'list', '--output', 'xml'],
    ['projects', 'summary', '--json', JSON.stringify({ id }), '--output', 'ndjson'],
    ['assets', 'library', '--output', 'ndjson'],
    ['--help', '--fields', 'id'],
    ['projects', 'list', '--help', '--output', 'json'],
  ]) failure(await run(args), 1, 'INVALID_ARGUMENT')
  for (const args of [['--fields', 'id'], ['--output', 'json']]) {
    failure(await cli(['schema', 'projects.list', ...args]), 1, 'INVALID_ARGUMENT')
    failure(await cli(['schema', '--help', ...args]), 1, 'INVALID_ARGUMENT')
  }
  assert.deepEqual(requests, [])
})

test('schema advertises output formats by command', async t => {
  const { origin, requests } = await studio(t)
  for (const command of ['status', 'projects.list', 'projects.get', 'projects.summary', 'assets.list', 'assets.library']) {
    const result = await cli(['schema', command], undefined, undefined, { envOrigin: origin })
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout).outputFormats,
      ['projects.list', 'assets.list'].includes(command) ? ['json', 'ndjson'] : ['json'])
  }
  assert.deepEqual(requests, [])
})


test('project operation schemas expose shared inputs and mutation safety offline', async t => {
  const { origin, requests } = await studio(t)
  const schemas = {}
  for (const command of ['projects.get', 'projects.create', 'projects.update',
    'projects.delete', 'projects.export', 'projects.import', 'settings.get',
    'settings.update', 'system.stats']) {
    const result = await cli(['schema', command], undefined, undefined, { envOrigin: origin })
    assert.equal(result.code, 0, result.stderr)
    const schema = schemas[command] = JSON.parse(result.stdout)
    assert.equal(schema.inputSchema.additionalProperties, false)
    assert.equal(schema.mutates, !['projects.get', 'settings.get', 'system.stats'].includes(command))
    assert.equal(schema.destructive, command === 'projects.delete')
  }
  assert.deepEqual(schemas['projects.get'].inputSchema.properties.detail.enum, ['compact', 'full'])
  assert.equal(schemas['projects.create'].inputSchema.properties.preset.default, 'graph')
  assert.equal(schemas['projects.delete'].inputSchema.properties.deleteAssets.default, false)
  assert.ok(!Object.hasOwn(schemas['projects.delete'].inputSchema.properties, 'confirm'))
  assert.match(schemas['projects.delete'].description, /--confirm/)
  assert.deepEqual(requests, [])
})

test('asset tag mutation validates dry runs before discovery and shared schemas expose modes', async t => {
  const { run, requests } = await studio(t)
  const described = await cli(['schema', 'assets.tag'])
  assert.equal(described.code, 0, described.stderr)
  const schema = JSON.parse(described.stdout)
  assert.equal(schema.mutates, true)
  assert.equal(schema.destructive, false)
  assert.deepEqual(schema.inputSchema.required, ['assetId'])
  assert.equal(schema.inputSchema.additionalProperties, false)
  assert.deepEqual(Object.keys(schema.inputSchema.properties), ['assetId', 'add', 'remove', 'tags'])
  success(await run(['assets', 'tag', '--dry-run', '--json', '{"assetId":7,"tags":[]}']), {
    operation: 'assets.tag', validated: true, mutates: true, destructive: false,
    sideEffect: 'Update asset tags', backendChecks: 'unverified',
  })
  for (const [command, input] of [
    ['tag', { assetId: 7, tags: [], add: [] }],
    ['tag', { assetId: 7 }],
    ['list', { projectId: 7, detail: 'anything' }],
    ['library', { limit: 201 }],
    ['library', { offset: -1 }],
    ['find-by-tags', { tags: [], projectId: 7 }],
    ['tags', { assetId: 0 }],
  ]) {
    const flags = command === 'tag' ? ['--dry-run'] : []
    failure(await run(['assets', command, '--json', JSON.stringify(input), ...flags]), 1, 'INVALID_ARGUMENT')
  }
  assert.deepEqual(requests, [])
})
test('asset mutation dry runs and confirmations are offline', async t => {
  const { origin, requests, run } = await studio(t)
  const args = [
    ['assets', 'download', { projectId: 1, assetId: 2, folder: 'C:/exports' }],
    ['assets', 'view', { projectId: 1, assetId: 2 }],
    ['assets', 'unlink', { projectId: 1, assetId: 2 }],
    ['assets', 'delete', { assetId: 2 }],
    ['assets', 'delete-library', { kind: 'version', filePath: 'data/assets/meshes/v1.glb', force: true }],
  ]
  for (const [group, command, input] of args) {
    const dry = await run([group, command, '--json', JSON.stringify(input), '--dry-run'])
    assert.equal(dry.code, 0, dry.stderr)
    assert.equal(JSON.parse(dry.stdout).validated, true)
    if (command.startsWith('delete')) {
      failure(await run([group, command, '--json', JSON.stringify(input)]), 1, 'INVALID_ARGUMENT')
      failure(await run([group, command, '--json', JSON.stringify({ ...input, confirm: true })]), 1, 'INVALID_ARGUMENT')
    }
  }
  assert.deepEqual(requests, [])
})
