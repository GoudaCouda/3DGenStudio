import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { StudioError } from './client.js'
import { discover, runtimeDirectories } from './discovery.js'
import { localFolder } from './asset-paths.js'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const serverEntry = path.join(repoRoot, 'server.js')
const tokenPattern = /^[a-f0-9]{64}$/

export function resolveBackendRoot(dataRoot, env = process.env) {
  const directories = runtimeDirectories({ env, platform: process.platform, cwd: repoRoot, home: homedir() })
  const root = dataRoot ?? env.GENSTUDIO_DATA_ROOT ??
    directories.find(directory => existsSync(path.join(directory, 'data', 'app.db'))) ?? repoRoot
  localFolder(root)
  if (existsSync(root) && !statSync(root).isDirectory()) throw new StudioError('INVALID_ARGUMENT', 'cli')
  return existsSync(root) ? realpathSync(root) : path.resolve(root)
}

export function prepareBackendStart(input, env = process.env) {
  if (input.port === undefined && env.PORT !== undefined && !/^\d+$/.test(env.PORT)) {
    throw new StudioError('INVALID_ARGUMENT', 'cli')
  }
  const requestedPort = input.port ?? (env.PORT === undefined ? undefined : Number(env.PORT))
  if (requestedPort !== undefined && (!Number.isInteger(requestedPort) || requestedPort < 1 || requestedPort > 65535)) {
    throw new StudioError('INVALID_ARGUMENT', 'cli')
  }
  return { ...input, dataRoot: resolveBackendRoot(input.dataRoot, env), requestedPort }
}

function originFor(port) {
  return 'http://127.0.0.1:' + port
}

function runtimePath(root) {
  return path.join(root, 'data', 'runtime.json')
}

async function readRuntime(root) {
  try {
    const runtime = JSON.parse(await fs.readFile(runtimePath(root), 'utf8'))
    if (!Number.isSafeInteger(runtime?.pid) || runtime.pid < 1 ||
        !Number.isInteger(runtime.port) || runtime.port < 1 || runtime.port > 65535) {
      throw new StudioError('INVALID_RESPONSE', 'backend runtime')
    }
    return runtime
  } catch (error) {
    if (error.code === 'ENOENT') return null
    if (error instanceof SyntaxError) throw new StudioError('INVALID_RESPONSE', 'backend runtime')
    throw error
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error.code === 'ESRCH') return false
    if (error.code === 'EPERM') return true
    throw error
  }
}

async function existingBackend(root, requestedPort) {
  const runtime = await readRuntime(root)
  if (!runtime || !alive(runtime.pid)) return null
  if (requestedPort !== undefined && runtime.port !== requestedPort) throw new StudioError('BACKEND_BUSY', 'backend.start')
  let info
  try {
    info = await discover({ baseUrl: originFor(runtime.port) })
  } catch {
    throw new StudioError('BACKEND_BUSY', 'backend.start')
  }
  const managed = tokenPattern.test(runtime.headlessToken ?? '')
  return { ...info, pid: runtime.pid, dataRoot: root, started: false, managed,
    ...(managed ? { logPath: path.join(root, 'logs', 'headless-backend.log') } : {}) }
}

async function checkPort(port) {
  const probe = createServer()
  await new Promise((resolve, reject) => {
    probe.once('error', error => reject(new StudioError(error.code === 'EADDRINUSE' ? 'PORT_IN_USE' : 'BACKEND_START_FAILED', 'backend.start')))
    probe.listen({ host: '127.0.0.1', port, exclusive: true }, () => probe.close(error => error ? reject(error) : resolve()))
  })
}

async function waitForBackend(child, root, port, token, timeoutMs, launchError) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (launchError() || child.exitCode !== null || child.signalCode !== null) break
    // The existing runtime file is published only after the server is listening.
    const runtime = await readRuntime(root).catch(error => {
      if (error.code === 'INVALID_RESPONSE') return null
      throw error
    })
    if (runtime?.pid === child.pid && runtime.port === port && runtime.headlessToken === token) {
      try {
        return await discover({ baseUrl: originFor(port) })
      } catch (error) {
        if (error.code === 'ACCESS_DENIED') throw error
      }
    }
    await delay(200)
  }
  throw new StudioError('BACKEND_START_FAILED', 'backend.start')
}

export async function startBackend(input, { entry = serverEntry, env = process.env } = {}) {
  const { dataRoot, requestedPort, timeoutSeconds } = input
  const port = requestedPort ?? 3001
  // Checking before the lock also allows rediscovery after a launcher was interrupted.
  const existing = await existingBackend(dataRoot, requestedPort)
  if (existing) return existing
  await fs.mkdir(path.join(dataRoot, 'data'), { recursive: true })
  const root = await fs.realpath(dataRoot)
  const lockPath = path.join(root, 'data', 'headless-start.lock')
  let lock
  try {
    lock = await fs.open(lockPath, 'wx', 0o600)
  } catch (error) {
    if (error.code === 'EEXIST') throw new StudioError('BACKEND_BUSY', 'backend.start')
    throw error
  }

  let child
  let spawnError
  let clearLock = true
  const logDir = path.join(root, 'logs')
  const logPath = path.join(logDir, 'headless-backend.log')
  try {
    await lock.writeFile(String(process.pid))
    const running = await existingBackend(root, requestedPort)
    if (running) return running
    await checkPort(port)
    await fs.mkdir(logDir, { recursive: true })
    const log = await fs.open(logPath, 'a', 0o600)
    const token = randomBytes(32).toString('hex')
    const childEnv = { ...env, PORT: String(port), NODE_ENV: 'production',
      GENSTUDIO_MODE: 'local', GENSTUDIO_DATA_ROOT: root, GENSTUDIO_LOG_DIR: logDir,
      GENSTUDIO_HEADLESS_TOKEN: token }
    // Headless launches use the local workspace and have no Electron parent.
    delete childEnv.GENSTUDIO_PARENT_PID
    delete childEnv.GENSTUDIO_DATABASE
    delete childEnv.GENSTUDIO_DATABASE_URL
    try {
      child = spawn(process.execPath, [entry], {
        cwd: root, env: childEnv, detached: true, windowsHide: true,
        stdio: ['ignore', log.fd, log.fd],
      })
      child.once('error', error => { spawnError = error })
    } finally {
      await log.close()
    }
    const info = await waitForBackend(child, root, port, token, timeoutSeconds * 1000, () => spawnError)
    child.unref()
    return { ...info, pid: child.pid, dataRoot: root, started: true, managed: true, logPath }
  } catch (error) {
    if (child && child.exitCode === null && child.signalCode === null && !spawnError) {
      child.kill()
      const deadline = Date.now() + 5000
      while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) await delay(100)
      clearLock = child.exitCode !== null || child.signalCode !== null
      child.unref()
    }
    if (error instanceof StudioError && error.code !== 'BACKEND_START_FAILED') throw error
    const failure = new StudioError('BACKEND_START_FAILED', 'backend.start')
    failure.logPath = logPath
    throw failure
  } finally {
    await lock.close()
    if (clearLock) await fs.unlink(lockPath)
  }
}

export async function stopBackend({ dataRoot }) {
  const runtime = await readRuntime(dataRoot)
  if (!runtime || !alive(runtime.pid)) {
    if (existsSync(path.join(dataRoot, 'data', 'headless-start.lock'))) throw new StudioError('BACKEND_BUSY', 'backend.stop')
    return { dataRoot, stopped: false }
  }
  if (!tokenPattern.test(runtime.headlessToken ?? '')) throw new StudioError('BACKEND_NOT_OWNED', 'backend.stop')
  const origin = originFor(runtime.port)
  const response = await fetch(origin + '/api/headless/stop', {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5000),
    headers: { 'X-GenStudio-Headless-Token': runtime.headlessToken },
  }).catch(() => { throw new StudioError('UNREACHABLE', 'backend.stop') })
  if (response.status !== 202) {
    void response.body?.cancel().catch(() => {})
    throw new StudioError('BACKEND_NOT_OWNED', 'backend.stop')
  }
  await response.body?.cancel().catch(() => {})
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    if (!alive(runtime.pid)) return { origin, dataRoot, stopped: true }
    await delay(200)
  }
  throw new StudioError('TIMEOUT', 'backend.stop')
}
