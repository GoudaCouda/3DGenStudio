const messages = {
  INTERNAL_ERROR: 'Studio CLI failed',
  ACCESS_DENIED: 'Studio denied the request',
  NOT_FOUND: 'The requested resource was not found',
  HTTP_ERROR: 'Studio returned an unsuccessful HTTP status',
  INVALID_ARGUMENT: 'An invalid argument was supplied',
  INVALID_RESPONSE: 'Studio returned an unexpected response',
  TIMEOUT: 'The Studio request timed out',
  UNREACHABLE: 'Could not reach Studio',
  ABORTED: 'The Studio request was cancelled',
  WORKFLOW_FAILED: 'Studio reported that the workflow failed',
  WORKFLOW_UNKNOWN: 'The workflow outcome is unknown. Check its prompt ID before retrying',
  PROVIDER_FAILED: 'The provider reported that the mesh job failed',
  PROVIDER_RESULT_UNKNOWN: 'Studio could not confirm the mesh result. Check project assets before polling again',
  LOCAL_TOOL_FAILED: 'Studio reported that the local tool failed',
  FILE_EXISTS: 'The output file already exists',
  FILE_WRITE_FAILED: 'The CLI could not write the output file',
  BATCH_BUSY: 'The batch has active work. Check its status before editing or running it',
  BACKEND_BUSY: 'A backend or startup attempt already owns the selected data directory',
  PORT_IN_USE: 'The requested backend port is already in use',
  BACKEND_START_FAILED: 'The headless Studio backend failed to start. Inspect its log',
  BACKEND_NOT_OWNED: 'The selected backend was not launched by this CLI',
}

export class StudioError extends Error {
  constructor(code, operation, status) {
    super(messages[code] ?? 'The Studio operation failed')
    this.name = 'StudioError'
    this.code = code
    this.operation = operation
    if (status !== undefined) this.status = status
  }
}

export function checkAborted(signal, operation) {
  if (signal?.aborted) throw new StudioError('ABORTED', operation)
}

export function validateOptions(options, operation) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new StudioError('INVALID_ARGUMENT', operation)
  }
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal)) {
    throw new StudioError('INVALID_ARGUMENT', operation)
  }
}

// Both discovery/inventory and shared operations use the same guarded transport.
// Buffer ordinary responses within their deadline; progress subscribers close streams.
export function createGuardedFetch(origin, { writeTimeoutMs = 60000 } = {}) {
  const selectedOrigin = new URL(origin).origin
  return async (input, init = {}) => {
    const binaryPrefix = ['/assets/', '/resources/animations/', '/resources/vfx/assets/'].find(prefix =>
      typeof input === 'string' && input.startsWith(selectedOrigin + prefix))
    const eventStream = new Headers(init.headers).get('accept') === 'text/event-stream'
    const url = new URL(input)
    const method = init.method ?? 'GET'
    if (url.origin !== selectedOrigin || url.username || url.password ||
        (binaryPrefix && !url.pathname.startsWith(binaryPrefix))) {
      throw new StudioError('INVALID_ARGUMENT', method)
    }
    const operation = method + ' ' + url.pathname
    const { signal } = init
    checkAborted(signal, operation)
    const controller = new AbortController()
    const cancel = () => controller.abort()
    signal?.addEventListener('abort', cancel, { once: true })
    let timedOut = false
    let streaming = false
    const expire = () => {
      timedOut = true
      controller.abort()
    }
    let timeout = setTimeout(expire, method === 'GET' || method === 'HEAD' ? 5000 : writeTimeoutMs)
    try {
      const response = await globalThis.fetch(url, { ...init, signal: controller.signal, redirect: 'manual' })
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        const { status } = response
        const code = status === 401 || status === 403 ? 'ACCESS_DENIED'
          : status === 404 ? 'NOT_FOUND' : 'HTTP_ERROR'
        throw new StudioError(code, operation, status)
      }
      if (eventStream) {
        if (!response.body || !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
          void response.body?.cancel().catch(() => {})
          throw new StudioError('INVALID_RESPONSE', operation)
        }
        streaming = true
        return response
      }
      if (binaryPrefix) {
        if (response.status === 204) throw new StudioError('INVALID_RESPONSE', operation)
        clearTimeout(timeout)
        timeout = setTimeout(expire, 60000)
        const bytes = await response.arrayBuffer()
        return { status: response.status, ok: true, arrayBuffer: async () => bytes }
      }
      if (response.status === 204) return response
      const data = await response.json()
      return { status: response.status, ok: true, json: async () => data }
    } catch (error) {
      if (error instanceof StudioError) throw error
      checkAborted(signal, operation)
      if (timedOut) throw new StudioError('TIMEOUT', operation)
      if (error instanceof SyntaxError) throw new StudioError('INVALID_RESPONSE', operation)
      throw new StudioError('UNREACHABLE', operation)
    } finally {
      clearTimeout(timeout)
      if (!streaming) signal?.removeEventListener('abort', cancel)
    }
  }
}

export function createReader(origin) {
  const fetch = createGuardedFetch(origin)
  return async function get(path, options = {}) {
    const operation = 'GET ' + path.split('?')[0]
    validateOptions(options, operation)
    const response = await fetch(new URL(path, origin), { signal: options.signal })
    if (response.status === 204) throw new StudioError('INVALID_RESPONSE', operation)
    return response.json()
  }
}
