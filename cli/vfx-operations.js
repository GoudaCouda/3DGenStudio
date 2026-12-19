import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { registerVfxOperations } from '../mcp/tools/vfx.js'
import { compileVfxGraph } from '../vfx/compile.js'
import { PRESET_ASSET_FILE_PATTERN } from '../vfx/preset.js'
import { parseBundleManifest } from '../vfx/bundle.js'
import { localFolder, localFileName, storageReference } from './asset-paths.js'
import { createCliApi } from './shared-operations.js'
import { sharedCommands } from './shared-commands.js'
import { writePreviewFile } from './preview-file.js'
import { StudioError } from './studio.js'

const vfx = sharedCommands(registerVfxOperations, ['assetId'])
const read = { mutates: false }
const bundleFields = ['assetId', 'bundleFormat', 'irFormat', 'effect', 'files', 'references',
  'warnings', 'engineTarget', 'engineGaps', 'stats', 'manifest', 'folder', 'written']

function invalid(message) {
  const error = new StudioError('INVALID_ARGUMENT', 'vfx')
  if (message) error.message = message
  return error
}

function validateCurve(value) {
  if (value?.mode !== 'curve' || value.curve == null || Array.isArray(value.curve.keys)) return
  const error = new StudioError('INVALID_ARGUMENT', 'cli')
  error.message = 'A VFX curve must use curve: { keys: [...] }; a bare curve key array would be replaced with a constant.'
  throw error
}

function graphInput({ graph }) {
  if (!Array.isArray(graph.systems)) throw invalid()
  for (const system of graph.systems) {
    if (!Array.isArray(system?.contexts)) continue
    for (const context of system.contexts) {
      if (!Array.isArray(context?.blocks)) continue
      for (const block of context.blocks) {
        for (const value of Object.values(block?.props ?? {})) validateCurve(value)
      }
    }
  }
  if (Array.isArray(graph.operators)) {
    for (const operator of graph.operators) {
      for (const value of Object.values(operator?.props ?? {})) validateCurve(value)
    }
  }
  if (Array.isArray(graph.events)) {
    for (const event of graph.events) validateCurve(event?.rate)
  }
}

function sourceInput({ graph, assetId }) {
  if ((graph === undefined) === (assetId === undefined)) throw invalid()
  if (graph !== undefined) graphInput({ graph })
}

function readResult(result, tool) {
  if (typeof result?.error === 'string') {
    if (tool === 'render_vfx_preview') throw new StudioError('LOCAL_TOOL_FAILED', tool)
    if (tool === 'set_vfx_texture') throw invalid(result.error)
    throw new StudioError('INVALID_RESPONSE', tool)
  }
  return result
}

function savedAsset(result, operation) {
  if (!Number.isSafeInteger(result?.assetId) || result.assetId < 1) {
    throw new StudioError('INVALID_RESPONSE', operation)
  }
  return result
}

function command(tool, options) {
  return vfx(tool, {
    ...options,
    async run(studio, input, execute) {
      const invoke = args => execute(args, { strictVfxReads: true }).then(result => readResult(result, tool))
      try {
        return options.run ? await options.run(studio, input, invoke) : await invoke(input)
      } catch (error) {
        if (error instanceof SyntaxError) throw new StudioError('INVALID_RESPONSE', tool)
        throw error
      }
    },
  })
}

async function savePreviews({ summary, images }) {
  if (!summary || !Array.isArray(images) || images.length !== (summary.filmstrip ? 1 : summary.frames?.length)) {
    throw new StudioError('INVALID_RESPONSE', 'vfx.render-preview')
  }
  const previews = []
  for (const [index, data] of images.entries()) {
    const bytes = Buffer.from(data, 'base64')
    if (bytes.length < 8 || bytes.readUInt32BE(0) !== 0x89504e47) {
      throw new StudioError('INVALID_RESPONSE', 'vfx.render-preview')
    }
    previews.push({
      ...await writePreviewFile(bytes, 'image/png', 'vfx.render-preview', summary.filmstrip ? 'filmstrip' : 'frame'),
      ...(summary.filmstrip ? {} : { time: summary.frames[index].time }),
    })
  }
  return { ...summary, previews }
}

async function writeBundle(origin, folder, bundle) {
  // Validate the entire plan before creating a new output directory.
  try {
    parseBundleManifest(bundle.manifest)
    const seen = new Set(['manifest.json'])
    for (const file of bundle.files) {
      if (typeof file.dest !== 'string' || file.dest.includes('\\') || !/^(vfx|assets)\//.test(file.dest)) throw invalid()
      for (const part of file.dest.split('/')) localFileName(part)
      storageReference(file.storagePath)
      const key = file.dest.toLowerCase()
      if (seen.has(key)) throw invalid()
      seen.add(key)
    }
    if (!seen.has(bundle.manifest.asset?.file?.toLowerCase())) throw invalid()
  } catch {
    throw new StudioError('INVALID_RESPONSE', 'vfx.export-bundle')
  }

  const api = createCliApi(origin)
  try {
    await fs.mkdir(path.dirname(folder), { recursive: true })
    await fs.mkdir(folder)
    const resolved = await fs.realpath(folder)
    for (const file of bundle.files) {
      const target = path.join(resolved, ...file.dest.split('/'))
      const bytes = await api.fetchAssetBuffer(file.storagePath)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, bytes, { flag: 'wx' })
    }
    await fs.writeFile(path.join(resolved, 'manifest.json'), JSON.stringify(bundle.manifest, null, 2), { flag: 'wx' })
    return { folder: resolved, written: ['manifest.json', ...bundle.files.map(file => file.dest)] }
  } catch (error) {
    if (error instanceof StudioError) throw error
    throw new StudioError(error.code === 'EEXIST' ? 'FILE_EXISTS' : 'FILE_WRITE_FAILED', 'vfx.export-bundle')
  }
}

export const vfxCommands = {
  'vfx.describe-catalog': command('describe_vfx_catalog', {
    ...read, offline: true, outputFields: ['irFormat', 'blocks', 'operators', 'contexts', 'counts'],
  }),
  'vfx.list-assets': command('list_vfx_assets', {
    ...read, outputFields: ['count', 'effects'],
  }),
  'vfx.get-graph': command('get_vfx_graph', {
    ...read, outputFields: ['assetId', 'name', 'filePath', 'summary', 'graph'],
  }),
  'vfx.compile': command('compile_vfx_graph', {
    ...read, offlineWhen: ({ graph }) => graph !== undefined, validate: sourceInput, outputFields: ['ok', 'summary', 'ir'],
    description: 'Compile an inline graph offline or load and compile a saved effect by assetId. Report diagnostics and engine compatibility.',
  }),
  'vfx.list-sprites': command('list_vfx_sprites', { ...read, outputFields: ['assets', 'howTo'] }),
  'vfx.install-sprite': command('install_vfx_sprite', {
    sideEffect: 'Install a bundled VFX image or mesh in the library if it is not already present',
    outputFields: ['assetId', 'ref', 'name', 'kind', 'installed'],
    validate: ({ file }) => { if (!PRESET_ASSET_FILE_PATTERN.test(file)) throw invalid() },
    async run(_studio, input, execute) { return savedAsset(await execute(input), 'vfx.install-sprite') },
  }),
  'vfx.set-texture': command('set_vfx_texture', {
    ...read, outputFields: ['graph', 'slot', 'ref', 'pointedAt', 'diagnostics', 'next'],
    validate(input) {
      graphInput(input)
      if (!/^[\w.-]+$/.test(input.slot) || ['__proto__', 'constructor', 'prototype'].includes(input.slot)) throw invalid()
    },
  }),
  'vfx.render-preview': command('render_vfx_preview', {
    ...read, writeTimeoutMs: 120000, validate: sourceInput,
    outputFields: ['stats', 'frames', 'diagnostics', 'nothingDrawn', 'filmstrip', 'previews'],
    async run(_studio, input, execute) { return savePreviews(await execute(input)) },
  }),
  'vfx.save-graph': command('save_vfx_graph', {
    sideEffect: 'Save a VFX document to the global library or overwrite the existing effect with confirmation',
    isDestructive: ({ assetId }) => assetId !== undefined,
    confirmation: 'Pass --confirm to overwrite an existing VFX asset.',
    schema: schema => schema.extend({
      allowIncomplete: z.boolean().default(false).describe('Allow saving a graph with compiler errors.'),
    }),
    validate: graphInput,
    prepare(input) {
      if (!input.allowIncomplete && compileVfxGraph(input.graph).diagnostics.some(d => d.severity === 'error')) {
        throw invalid('The effect has compilation errors. Run vfx compile to inspect the diagnostics.')
      }
      return input
    },
    outputFields: ['assetId', 'name', 'filePath', 'created', 'diagnostics'],
    async run(_studio, { allowIncomplete, ...input }, execute) {
      return savedAsset(await execute(input), 'vfx.save-graph')
    },
  }),
  'vfx.export-bundle': command('export_vfx_bundle', {
    schema: schema => schema.extend({
      folder: z.string().optional().describe('Write the complete bundle to a new absolute folder on the CLI machine. Omit for the export plan alone.'),
    }),
    sideEffect: 'Read an export plan or write its manifest and files to a new local folder',
    outputFields: bundleFields,
    validate({ folder }) { if (folder !== undefined) localFolder(folder) },
    async run(studio, { folder, includeManifest, ...input }, execute) {
      const bundle = await execute({ ...input, includeManifest: Boolean(folder || includeManifest) })
      if (!folder) return bundle
      const written = await writeBundle(studio.origin, folder, bundle)
      return { ...bundle, manifest: includeManifest ? bundle.manifest : undefined, ...written }
    },
  }),
}
