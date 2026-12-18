import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { registerMeshToolTools } from '../mcp/tools/meshTools.js'
import { absoluteFolder, localFileName } from './asset-paths.js'
import { sharedCommands } from './shared-commands.js'
import { StudioError } from './studio.js'

const mesh = sharedCommands(registerMeshToolTools, ['projectId', 'assetId', 'sourceAssetId'])
const fixCommands = {
  optimize_mesh: 'mesh.optimize', repair_mesh: 'mesh.repair', auto_retopo_mesh: 'mesh.auto-retopo',
  auto_uv_mesh: 'mesh.auto-uv', move_mesh_pivot: 'mesh.move-pivot',
}
const versionFields = ['operation', 'stats', 'savedAsset', 'version', 'note']
const exportFields = ['folder', 'written']

function invalid() {
  throw new StudioError('INVALID_ARGUMENT', 'cli')
}

function localFolder(folder) {
  absoluteFolder(folder)
  if (!path.isAbsolute(folder) || (process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(folder))) invalid()
}

async function writeMeshFiles(folder, files) {
  for (const file of files) localFileName(file.name)
  try {
    await fs.mkdir(folder, { recursive: true })
    const resolved = await fs.realpath(folder)
    for (const { name, buffer } of files) {
      await fs.writeFile(path.join(resolved, name), buffer, { flag: 'wx' })
    }
    return { folder: resolved, written: files.map(({ name }) => name) }
  } catch (error) {
    throw new StudioError(error.code === 'EEXIST' ? 'FILE_EXISTS' : 'FILE_WRITE_FAILED', 'write mesh output')
  }
}

async function writePreview(png) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-mesh-preview-'))
  const file = path.join(folder, 'parts.png')
  try {
    await fs.writeFile(file, png, { flag: 'wx' })
  } catch (error) {
    await fs.rm(folder, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  return { path: file, mimeType: 'image/png' }
}

function validateParts(input) {
  const ids = [...(input.highlight ?? []), ...(input.delete ?? []), ...(input.keep ?? []),
    ...(input.transform ?? []).flatMap(move => move.parts),
    ...(input.separate ?? []).flatMap(group => group.parts)]
  if (ids.some(id => id < 0) || Object.keys(input.rename ?? {}).some(key => !/^\d+$/.test(key))) invalid()
}

function meshCommand(tool, sideEffect, options = {}) {
  const { outputFields = versionFields, transform, validate, canReplace, preview, description } = options
  return mesh(tool, {
    sideEffect, outputFields, description, writeTimeoutMs: 600000,
    ...(canReplace ? {
      isDestructive: ({ saveMode, operation }) => saveMode === 'replace' && operation !== 'convert_fbx',
      confirmation: 'Pass --confirm with saveMode:replace.',
    } : {}),
    schema(schema) {
      const { shape } = schema
      if (shape.targetFolder) schema = schema.extend({
        targetFolder: shape.targetFolder.describe('Absolute output folder on the CLI machine. Existing files are protected.'),
      })
      if (tool !== 'run_mesh_tool' && shape.options) schema = schema.extend({
        options: z.strictObject(shape.options.unwrap().shape).default({}).describe(shape.options.description),
      })
      for (const key of ['transform', 'separate']) {
        if (!shape[key]) continue
        const item = shape[key].unwrap().element
        schema = schema.extend({
          [key]: z.array(z.strictObject(item.shape)).optional().describe(shape[key].description),
        })
      }
      return schema
    },
    validate(input) {
      if (input.folder !== undefined) localFolder(input.folder)
      if (input.targetFolder !== undefined) localFolder(input.targetFolder)
      if (input.fileName !== undefined) localFileName(input.fileName)
      validate?.(input)
    },
    async run(_studio, input, execute) {
      let outcome
      let exportError
      try {
        outcome = await execute(input, {
          async writeMeshFiles(folder, files) {
            try {
              return await writeMeshFiles(folder, files)
            } catch (error) {
              if (input.save !== true) throw error
              exportError = error
              return null
            }
          },
        })
      } catch (error) {
        if (error instanceof StudioError) throw error
        throw new StudioError('LOCAL_TOOL_FAILED', 'mesh.' + tool)
      }
      if (exportError) {
        if (!outcome.savedAsset && !outcome.savedAssets?.length) throw exportError
        return { ...outcome, warnings: [exportError.message + '. Project outputs were saved.'] }
      }
      if (!preview) return transform ? transform(outcome) : outcome
      const { png, result } = outcome
      if (!png) return result
      try {
        return { ...result, preview: await writePreview(png) }
      } catch {
        return { ...result, warnings: ['The parts preview could not be written to a temporary file.'] }
      }
    },
  })
}

function validateFbx({ name, targetFolder, operation }) {
  if (operation !== undefined && operation !== 'convert_fbx') return
  if (!targetFolder) invalid()
  if (name !== undefined) localFileName(name)
}

const saveVersion = 'Save a new mesh version by default, or replace the selected file with confirmation'
const versionOptions = { canReplace: true }
const multiOutput = ['stats', 'savedAssets', 'written', 'warnings']

export const meshCommands = {
  'mesh.run-tool': meshCommand('run_mesh_tool', 'Run a local mesh operation and save or export its result', {
    canReplace: true, validate: validateFbx, outputFields: [...versionFields, ...exportFields],
    description: 'Run a local mesh operation with a legacy option object. Prefer the corresponding typed mesh command for its full options.',
  }),
  'mesh.auto-uv': meshCommand('auto_uv_mesh', saveVersion, versionOptions),
  'mesh.auto-retopo': meshCommand('auto_retopo_mesh', saveVersion, versionOptions),
  'mesh.repair': meshCommand('repair_mesh', saveVersion, versionOptions),
  'mesh.auto-rig': meshCommand('auto_rig_mesh', saveVersion, versionOptions),
  'mesh.optimize': meshCommand('optimize_mesh', saveVersion, versionOptions),
  'mesh.move-pivot': meshCommand('move_mesh_pivot', saveVersion, versionOptions),
  'mesh.transfer-rig': meshCommand('transfer_rig', saveVersion, {
    canReplace: true,
    validate({ assetId, sourceAssetId }) { if (assetId === sourceAssetId) invalid() },
    outputFields: ['assetId', 'assetName', 'sourceAssetId', 'sourceAssetName', 'version', 'bones', 'bone_names',
      'vertices_weighted', 'vertices_missed', 'primitives', 'far_sample_fraction', 'far_sample',
      'recentred_by', 'rescaled_by', 'skipped_source_parts', 'warning', 'saveMode'],
  }),
  'mesh.inspect': meshCommand('inspect_mesh', undefined, {
    outputFields: ['assetId', 'assetName', 'checks', 'stats', 'summary', 'status'],
    transform(report) {
      return { ...report, checks: report.checks.map(check => {
        const fixCommand = fixCommands[check.fixTool]
        return fixCommand ? { ...check, fixCommand } : check
      }) }
    },
  }),
  'mesh.convert-fbx': meshCommand('convert_mesh_fbx', 'Write the converted FBX to a folder on the CLI machine', {
    validate: validateFbx, outputFields: ['operation', 'stats', ...exportFields],
    description: 'Convert a mesh to FBX using Blender in Studio’s mesh service. Preserves the skeleton and animation takes. Writes a file on the CLI machine.',
  }),
  'mesh.bake-maps': meshCommand('bake_mesh_maps', 'Save baked maps as separate project images, write PNG files, or return bake stats', {
    outputFields: ['bakedMaps', ...multiOutput],
  }),
  'mesh.generate-lods': meshCommand('generate_lods', 'Save reduced levels as versions, write GLB files, or return level stats', {
    outputFields: ['levels', ...multiOutput],
  }),
  'mesh.generate-collision': meshCommand('generate_collision', 'Save a separate collider asset, write a GLB file, or return hull stats', {
    outputFields: ['stats', 'savedAsset', 'written', 'warnings'],
  }),
  'mesh.export': meshCommand('export_mesh', 'Copy the mesh file to a folder on the CLI machine', {
    outputFields: exportFields,
    description: 'Copy the mesh file to a new file on the CLI machine. Use mesh.convert-fbx for conversion.',
  }),
  'mesh.describe': meshCommand('describe_mesh', undefined, {
    preview: true, validate: validateParts,
    outputFields: ['assetId', 'assetName', 'by', 'triangles', 'size', 'parts', 'specks', 'hints', 'next', 'preview', 'warnings'],
  }),
  'mesh.edit-parts': meshCommand('edit_mesh_parts', saveVersion, {
    preview: true, canReplace: true,
    validate(input) {
      validateParts(input)
      if (!['delete', 'keep', 'deleteSpecks', 'transform', 'separate', 'rename'].some(key => input[key] !== undefined)) invalid()
    },
    outputFields: ['assetId', 'sourceAssetId', 'version', 'done', 'after', 'hints', 'next', 'preview', 'warnings'],
  }),
}
