import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { prepareBackendStart, startBackend, stopBackend } from '../backend.js'
import { fixture, json } from './fixture.mjs'

const exec = promisify(execFile)
const cli = fileURLToPath(new URL('../index.js', import.meta.url))
const fakeBackend = `
  import http from 'node:http'
  import fs from 'node:fs'
  import path from 'node:path'
  const port = Number(process.env.PORT)
  const token = process.env.GENSTUDIO_HEADLESS_TOKEN
  const runtime = path.join(process.cwd(), 'data', 'runtime.json')
  const server = http.createServer((req, res) => {
    if (req.url === '/api/health') {
      res.end(JSON.stringify({ ok: true, mode: 'local', version: 'fixture' }))
    } else if (req.url === '/api/headless/stop' && req.headers['x-genstudio-headless-token'] === token) {
      res.statusCode = 202
      res.end('{}', () => process.exit(0))
    } else {
      res.statusCode = 403
      res.end('{}')
    }
  })
  process.on('exit', () => fs.rmSync(runtime, { force: true }))
  server.listen(port, '127.0.0.1', () => {
    fs.writeFileSync(runtime, JSON.stringify({ port, pid: process.pid, headlessToken: token }))
  })
`

async function temporary(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'studio-headless-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return realpath(root)
}

async function freePort() {
  const server = createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return port
}

test('headless launch uses a persistent local backend, reuses its workspace and stops only its own process', async t => {
  const dataRoot = await temporary(t)
  const entry = path.join(dataRoot, 'fixture.mjs')
  await writeFile(entry, fakeBackend)
  const port = await freePort()
  const input = prepareBackendStart({ dataRoot, port, timeoutSeconds: 10 })
  const started = await startBackend(input, { entry })
  try {
    assert.equal(started.started, true)
    assert.equal(started.managed, true)
    assert.equal(started.origin, 'http://127.0.0.1:' + port)
    assert.equal(started.version, 'fixture')
    const runtime = JSON.parse(await readFile(path.join(dataRoot, 'data', 'runtime.json'), 'utf8'))
    assert.equal(started.pid, runtime.pid)
    assert(!JSON.stringify(started).includes(runtime.headlessToken))
    const again = await startBackend(input, { entry })
    assert.equal(again.pid, started.pid)
    assert.equal(again.started, false)
    await assert.rejects(startBackend({ ...input, requestedPort: await freePort() }, { entry }), { code: 'BACKEND_BUSY' })
    assert.deepEqual(await stopBackend({ dataRoot }), { origin: started.origin, dataRoot, stopped: true })
    assert.equal((await stopBackend({ dataRoot })).stopped, false)
  } finally {
    await stopBackend({ dataRoot }).catch(() => {})
  }
})

test('headless startup rejects occupied ports and leaves useful logs on a child startup failure', async t => {
  const dataRoot = await temporary(t)
  const entry = path.join(dataRoot, 'fail.mjs')
  await writeFile(entry, "console.error('fixture startup failed'); process.exit(1)")
  const { origin } = await fixture(t, (_req, res) => json(res, {}))
  const occupied = Number(new URL(origin).port)
  await assert.rejects(startBackend(prepareBackendStart({ dataRoot, port: occupied, timeoutSeconds: 5 }), { entry }), { code: 'PORT_IN_USE' })
  let logPath
  await assert.rejects(startBackend(prepareBackendStart({ dataRoot, port: await freePort(), timeoutSeconds: 5 }), { entry }), error => {
    assert.equal(error.code, 'BACKEND_START_FAILED')
    assert.equal(error.logPath, path.join(dataRoot, 'logs', 'headless-backend.log'))
    logPath = error.logPath
    return true
  })
  assert.match(await readFile(logPath, 'utf8'), /fixture startup failed/)
})

test('concurrent starts cannot launch two backends against one workspace', async t => {
  const dataRoot = await temporary(t)
  const entry = path.join(dataRoot, 'fixture.mjs')
  await writeFile(entry, fakeBackend)
  const input = prepareBackendStart({ dataRoot, port: await freePort(), timeoutSeconds: 10 })
  try {
    const results = await Promise.allSettled([startBackend(input, { entry }), startBackend(input, { entry })])
    const successful = results.filter(result => result.status === 'fulfilled').map(result => result.value)
    assert.equal(successful.filter(result => result.started).length, 1)
    assert.equal(new Set(successful.map(result => result.pid)).size, 1)
    for (const failed of results.filter(result => result.status === 'rejected')) {
      assert.equal(failed.reason.code, 'BACKEND_BUSY')
    }
  } finally {
    await stopBackend({ dataRoot })
  }
})

test('desktop or externally launched backends are reused and cannot be stopped by the CLI', async t => {
  const dataRoot = await temporary(t)
  const { origin } = await fixture(t, (_req, res) => json(res, { ok: true, mode: 'local', version: 'fixture' }))
  await mkdir(path.join(dataRoot, 'data'))
  await writeFile(path.join(dataRoot, 'data', 'runtime.json'), JSON.stringify({ port: Number(new URL(origin).port), pid: process.pid }))
  const result = await startBackend(prepareBackendStart({ dataRoot, timeoutSeconds: 5 }, {}))
  assert.equal(result.started, false)
  assert.equal(result.managed, false)
  await assert.rejects(stopBackend({ dataRoot }), { code: 'BACKEND_NOT_OWNED' })
})

test('backend lifecycle is discoverable and dry-run never creates a workspace', async t => {
  const root = await temporary(t)
  const dataRoot = path.join(root, 'uncreated')
  const { stdout } = await exec(process.execPath, [cli, 'backend', 'start', '--dry-run', '--json', JSON.stringify({ dataRoot })])
  assert.equal(JSON.parse(stdout).validated, true)
  await assert.rejects(readFile(path.join(dataRoot, 'data', 'runtime.json')), { code: 'ENOENT' })
  await assert.rejects(exec(process.execPath, [cli, 'backend', 'stop', '--json', JSON.stringify({ dataRoot })]), { code: 1 })
  await assert.rejects(exec(process.execPath, [cli, '--base-url', 'http://127.0.0.1:1', 'backend', 'start', '--dry-run']), { code: 1 })
})
