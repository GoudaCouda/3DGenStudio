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

// The initial CLI operation groups use only JSON requests and responses. Read the
// whole body within the deadline before giving it to the existing API client.
export function createCliApi(origin) {
  const selectedOrigin = new URL(origin).origin
  return createApiClient(selectedOrigin, {
    fetch: async (input, init = {}) => {
      const url = new URL(input)
      const method = init.method ?? 'GET'
      if (url.origin !== selectedOrigin || url.username || url.password) {
        throw new StudioError('INVALID_ARGUMENT', method)
      }
      const operation = method + ' ' + url.pathname
      const { signal } = init
      checkAborted(signal, operation)
      const controller = new AbortController()
      const cancel = () => controller.abort()
      signal?.addEventListener('abort', cancel, { once: true })
      let timedOut = false
      const timeout = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, method === 'GET' || method === 'HEAD' ? 5000 : 60000)
      try {
        const response = await globalThis.fetch(url, { ...init, signal: controller.signal, redirect: 'manual' })
        if (!response.ok) {
          void response.body?.cancel().catch(() => {})
          const { status } = response
          const code = status === 401 || status === 403 ? 'ACCESS_DENIED'
            : status === 404 ? 'NOT_FOUND' : 'HTTP_ERROR'
          throw new StudioError(code, operation, status)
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
        signal?.removeEventListener('abort', cancel)
      }
    },
  })
}
