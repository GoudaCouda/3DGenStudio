import { z } from 'zod'
import { createApiClient, getToolOperation } from '../mcp/client.js'
import { StudioError, checkAborted } from './client.js'

export function collectOperations(register, api, { notifyMutation = () => {} } = {}) {
  const operations = Object.create(null)
  register({
    registerTool(name, metadata, handler) {
      const operation = getToolOperation(handler)
      if (Object.hasOwn(operations, name) || !operation) {
        throw new StudioError('INVALID_ARGUMENT', 'register tool')
      }
      operations[name] = {
        ...metadata,
        name,
        operation,
        schema: z.strictObject(metadata.inputSchema ?? {}),
      }
    },
  }, { api, notifyMutation })
  return operations
}

export function parseOperationInput(operation, input) {
  const result = operation.schema.safeParse(input)
  if (!result.success) throw new StudioError('INVALID_ARGUMENT', operation.name)
  return result.data
}

export function operationSchema(operation) {
  return z.toJSONSchema(operation.schema, { io: 'input' })
}

// Validate the storage identifier before a URL can normalize its segments.
function validateAssetPath(filePath) {
  const invalid = () => new StudioError('INVALID_ARGUMENT', 'GET /assets')
  if (typeof filePath !== 'string' || !filePath || filePath.startsWith('//') ||
      /^[\s/]*[a-z][a-z0-9+.-]*:/i.test(filePath)) {
    throw invalid()
  }
  for (const segment of filePath.replace(/^\//, '').split('/')) {
    let decoded = segment
    for (;;) {
      if (!decoded || decoded === '.' || decoded === '..' ||
          /[\\/?:#\x00-\x1f\x7f]/.test(decoded)) throw invalid()
      if (!/%[0-9a-f]{2}/i.test(decoded)) break
      try {
        decoded = decodeURIComponent(decoded)
      } catch {
        throw invalid()
      }
    }
  }
}

// Buffer ordinary bodies within their deadline. Progress streams are consumed
// by the existing subscriber, which closes them when the operation finishes.
export function createCliApi(origin, { writeTimeoutMs = 60000 } = {}) {
  const selectedOrigin = new URL(origin).origin
  return createApiClient(selectedOrigin, {
    validateAssetPath,
    sseTimeoutMs: writeTimeoutMs,
    sseError: (code, apiPath) => new StudioError(code, 'POST /api' + apiPath),
    fetch: async (input, init = {}) => {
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
    },
  })
}
