import { z } from 'zod'
import { createApiClient, OperationError } from '../mcp/client.js'
import { StudioError, createGuardedFetch } from './client.js'

export function collectOperations(register, api, { notifyMutation = () => {} } = {}) {
  const operations = Object.create(null)
  register((name, metadata, definition) => {
    if (Object.hasOwn(operations, name) || typeof definition?.run !== 'function') {
      throw new StudioError('INVALID_ARGUMENT', 'register operation')
    }
    operations[name] = {
      ...metadata,
      name,
      operation: definition.run,
      schema: z.strictObject(metadata.inputSchema ?? {}),
    }
  }, { api, notifyMutation })
  return operations
}

export function parseOperationInput(operation, input) {
  const result = operation.schema.safeParse(input)
  if (!result.success) {
    const error = new StudioError('INVALID_ARGUMENT', operation.name)
    error.issues = result.error.issues.slice(0, 20).map(({ path, code, keys }) => ({
      path, code,
      ...(code === 'unrecognized_keys' ? {
        keys: keys.slice(0, 20).map(key => key.length > 200 ? key.slice(0, 200) + '…' : key),
      } : {}),
    }))
    throw error
  }
  return result.data
}

export function operationFailure(error, name) {
  if (!(error instanceof OperationError)) return error
  const failure = new StudioError(error.code, name)
  failure.message = error.message.slice(0, 1000)
  return failure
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

export function createCliApi(origin, { writeTimeoutMs = 60000 } = {}) {
  const selectedOrigin = new URL(origin).origin
  return createApiClient(selectedOrigin, {
    validateAssetPath,
    sseTimeoutMs: writeTimeoutMs,
    sseError: (code, apiPath) => new StudioError(code, 'POST /api' + apiPath),
    fetch: createGuardedFetch(selectedOrigin, { writeTimeoutMs }),
  })
}
