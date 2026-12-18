import { z } from 'zod'
import { registerAssetTools, validateTagMode } from '../mcp/tools/assets.js'
import { collectOperations, parseOperationInput, operationSchema, createCliApi } from './shared-operations.js'
import { StudioError } from './studio.js'

const definitions = collectOperations(registerAssetTools)
const detail = z.enum(['compact', 'full']).default('compact')
const libraryCollections = ['images', 'meshes', 'brushes', 'trees', 'vfx', 'buildings']

function libraryItem(item) {
  if (typeof item?.id !== 'string' || !Number.isSafeInteger(item.assetId) || item.assetId < 1) {
    throw new StudioError('INVALID_RESPONSE', 'GET /api/assets/library')
  }
  const { id, assetId, name } = item
  return typeof name === 'string' ? { id, assetId, name } : { id, assetId }
}

export function sharedAssetCommand(name, options = {}) {
  const definition = definitions[name]
  const mutates = definition.annotations?.readOnlyHint !== true
  const destructive = definition.annotations?.destructiveHint === true
  let schema = definition.schema
  for (const key of ['projectId', 'assetId']) {
    if (!schema.shape[key]) continue
    const original = schema.shape[key]
    const optional = original.isOptional()
    const positiveId = (optional ? original.unwrap() : original).min(1).max(Number.MAX_SAFE_INTEGER)
    schema = schema.extend({ [key]: optional ? positiveId.optional().describe(original.description) : positiveId })
  }
  if (options.schema) schema = options.schema(schema)
  const validate = (input, flags) => {
    try {
      const validated = parseOperationInput({ ...definition, schema }, input)
      options.validate?.(validated, flags)
      return validated
    } catch {
      throw new StudioError('INVALID_ARGUMENT', 'cli')
    }
  }
  return {
    inputSchema: operationSchema({ ...definition, schema }),
    outputFields: options.outputFields ?? [],
    outputFormats: options.outputFormats ?? ['json'],
    mutates, destructive,
    description: options.description ?? definition.description,
    sideEffect: options.sideEffect,
    validate,
    async run(studio, input) {
      const execute = async (rawInput) => {
        const operation = collectOperations(registerAssetTools, createCliApi(studio.origin))[name]
        return operation.operation(parseOperationInput(operation, rawInput))
      }
      return options.run ? options.run(studio, input, execute) : execute(input)
    },
  }
}

export const assetCommands = {
  'assets.list': sharedAssetCommand('list_assets', {
    schema: schema => schema.extend({ detail }),
    description: 'List project assets. Default compact rows contain id and type. Full detail includes nested edits/versions and download URLs.',
    outputFields: ['id', 'type'], outputFormats: ['json', 'ndjson'],
    async run(studio, { detail, ...input }, execute) {
      if (detail === 'full') return execute(input)
      return (await studio.assets.list(input)).map(({ id, type }) => ({ id, type }))
    },
  }),
  'assets.library': sharedAssetCommand('list_library_assets', {
    schema: schema => schema.extend({ detail }),
    outputFields: libraryCollections,
    description: 'List the global asset library. Default compact output contains all six array collections. Full detail or any filter returns a page per selected bucket with download URLs, matching total, offset and returned count. Pagination and filtering are applied to the fetched library in the client.',
    async run(studio, { detail, ...input }, execute) {
      if (detail === 'full' || Object.keys(input).length) return execute(input)
      const library = await studio.assets.listLibrary()
      return Object.fromEntries(libraryCollections.map(key => [key, library[key].map(libraryItem)]))
    },
  }),
  'assets.tags': sharedAssetCommand('list_asset_tags', { outputFields: ['assetId', 'tags'] }),
  'assets.tag': sharedAssetCommand('tag_asset', {
    validate: validateTagMode, outputFields: ['assetId', 'tags'], sideEffect: 'Update asset tags',
  }),
  'assets.find-by-tags': sharedAssetCommand('find_assets_by_tags', { outputFields: ['count', 'assets'] }),
}
