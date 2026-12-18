import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { absoluteFolder, localFileName, localSource, storageReference } from './asset-paths.js'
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
  const mutates = options.mutates ?? (definition.annotations?.readOnlyHint !== true)
  const destructive = definition.annotations?.destructiveHint === true
  let schema = definition.schema
  for (const key of ['projectId', 'assetId']) {
    if (!schema.shape[key]) continue
    const original = schema.shape[key]
    const optional = original.isOptional()
    const positiveId = (optional ? original.unwrap() : original).min(1).max(Number.MAX_SAFE_INTEGER)
    schema = schema.extend({ [key]: optional ? positiveId.optional().describe(original.description) : positiveId })
  }
  if (destructive) schema = schema.omit({ confirm: true })
  if (options.schema) schema = options.schema(schema)
  const validate = (input, flags) => {
    try {
      const validated = parseOperationInput({ ...definition, schema }, input)
      if (destructive && !flags?.confirm && !flags?.dryRun) throw new StudioError('INVALID_ARGUMENT', 'cli')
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
        return operation.operation(parseOperationInput(operation, destructive ? { ...rawInput, confirm: true } : rawInput))
      }
      return options.run ? options.run(studio, input, execute) : execute(input)
    },
  }
}

function validateLibraryReference({ kind, type, filename, filePath, name }) {
  if (kind === 'asset' ? !type || !filename : !filePath) {
    throw new StudioError('INVALID_ARGUMENT', 'cli')
  }
  if (filename !== undefined) storageReference(filename)
  if (filePath !== undefined) storageReference(filePath)
  if (name !== undefined && !name.trim()) throw new StudioError('INVALID_ARGUMENT', 'cli')
}

const previewExtensions = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif'],
])

async function writePreview({ image, text }) {
  const extension = previewExtensions.get(image.mimeType)
  if (!extension) throw new StudioError('INVALID_RESPONSE', 'assets.view')
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-preview-'))
  const file = path.join(folder, 'preview.' + extension)
  try {
    await fs.writeFile(file, Buffer.from(image.data, 'base64'), { flag: 'wx' })
  } catch (error) {
    await fs.rm(folder, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  return { path: file, mimeType: image.mimeType, description: text }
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
  'assets.upload': sharedAssetCommand('upload_asset', {
    validate: ({ filePath }) => localSource(filePath),
    outputFields: ['id', 'type', 'name', 'filename', 'url'], sideEffect: 'Upload a file into a project',
  }),
  'assets.link': sharedAssetCommand('link_asset', {
    validate({ assetId, filename }) {
      if (assetId === undefined && filename === undefined) throw new StudioError('INVALID_ARGUMENT', 'cli')
      if (filename !== undefined) storageReference(filename)
    },
    outputFields: ['id', 'type', 'name', 'filename', 'url'], sideEffect: 'Link an existing asset to a project',
  }),
  'assets.unlink': sharedAssetCommand('unlink_asset', {
    sideEffect: 'Remove the link between a project and an asset',
  }),
  'assets.download': sharedAssetCommand('download_asset', {
    mutates: true, sideEffect: 'Export the asset to a folder on the Studio host',
    validate({ folder, fileName }) {
      absoluteFolder(folder)
      if (fileName !== undefined) localFileName(fileName)
    },
    outputFields: ['folder', 'written', 'sizeBytes', 'asset'],
  }),
  'assets.delete': sharedAssetCommand('delete_asset', {
    description: 'Permanently delete an asset. Pass --confirm to execute.',
    sideEffect: 'Permanently delete the asset', outputFields: ['deleted', 'assetId'],
  }),
  'assets.import-library': sharedAssetCommand('import_library_assets', {
    validate: ({ filePaths }) => filePaths.forEach(localSource),
    sideEffect: 'Import local files into the global asset library',
  }),
  'assets.rename-library': sharedAssetCommand('rename_library_asset', {
    validate: validateLibraryReference, sideEffect: 'Rename the library asset',
  }),
  'assets.delete-library': sharedAssetCommand('delete_library_asset', {
    description: 'Permanently delete a library asset, edit or version. Pass --confirm to execute. With force=true, also unlink it from projects.',
    validate: validateLibraryReference,
    sideEffect: 'Permanently delete the library entry and optionally unlink it from projects',
    outputFields: ['deleted', 'kind', 'filename', 'filePath'],
  }),
  'assets.view': sharedAssetCommand('view_asset', {
    mutates: true, sideEffect: 'Write a preview image to a unique temporary file',
    description: 'Save an asset preview image locally and return its path, MIME type and description.',
    outputFields: ['path', 'mimeType', 'description'],
    async run(studio, input, execute) {
      return writePreview(await execute(input))
    },
  }),
}
