import { StudioError } from './studio.js'
import { z } from 'zod'
import { projectCommands } from './project-operations.js'
import { assetCommands } from './asset-operations.js'
import { boardCommands } from './board-operations.js'
import { workflowCommands } from './workflow-operations.js'
import { actionCommands } from './action-operations.js'
import { meshCommands } from './mesh-operations.js'
import { batchCommands } from './batch-operations.js'
import { animationCommands } from './animation-operations.js'
import { treeCommands } from './tree-operations.js'
import { buildingCommands } from './building-operations.js'
import { vfxCommands } from './vfx-operations.js'
import { parseOperationInput, createCliApi, operationFailure } from './shared-operations.js'
import { compareMeshAssets } from '../mcp/tools/meshTools.js'
import { prepareBackendStart, resolveBackendRoot, startBackend, stopBackend } from './backend.js'

function command(schema, outputFields, run, options = {}) {
  const inputSchema = z.toJSONSchema(schema, { io: 'input' })
  delete inputSchema.$schema
  inputSchema.required ??= []
  return { inputSchema, outputFields, outputFormats: ['json'], mutates: false, run, ...options,
    validate(input, flags) {
      if (options.destructive && !flags?.confirm && !flags?.dryRun) {
        invalidArgument(options.confirmation ?? 'Pass --confirm to execute this destructive operation.')
      }
      return parseOperationInput({ name: 'cli', schema }, input)
    },
  }
}

export const commands = {
  status: command(z.strictObject({}), ['origin', 'mode', 'version'], async ({ origin, mode, version }) => ({
    origin, mode, version,
  })),
  'backend.start': command(z.strictObject({
    dataRoot: z.string().optional().describe('Absolute workspace root containing data/. Defaults to an existing local Studio workspace.'),
    port: z.number().int().min(1).max(65535).optional().describe('Loopback port. Defaults to PORT or 3001.'),
    timeoutSeconds: z.number().int().min(5).max(120).default(60),
  }), ['origin', 'mode', 'version', 'pid', 'dataRoot', 'started', 'managed', 'logPath'],
  (_studio, input) => startBackend(input), {
    mutates: true, destructive: false, offline: true, localOnly: true, prepare: prepareBackendStart,
    description: 'Start the existing Studio backend in the background, bound to loopback. Reuse an active backend for this workspace.',
    sideEffect: 'Start a local Studio backend and initialize its workspace if necessary',
  }),
  'backend.stop': command(z.strictObject({
    dataRoot: z.string().optional().describe('Absolute workspace root used when starting the backend.'),
  }), ['origin', 'dataRoot', 'stopped'], (_studio, input) => stopBackend(input), {
    mutates: true, destructive: true, offline: true, localOnly: true,
    prepare: ({ dataRoot }) => ({ dataRoot: resolveBackendRoot(dataRoot) }),
    description: 'Stop a CLI-launched backend for this workspace. Wait for active work before stopping.',
    sideEffect: 'Stop the selected headless Studio backend', confirmation: 'Pass --confirm to stop it.',
  }),
  ...projectCommands,
  'projects.summary': command(z.strictObject({ id: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }), ['id', 'name', 'assets'], async (studio, { id }) =>
    studio.projects.summary(id)),
  ...assetCommands,
  ...boardCommands,
  ...workflowCommands,
  ...actionCommands,
  ...meshCommands,
  'mesh.compare': command(z.strictObject({
    projectId: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    assetId: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).describe('Edited mesh or candidate version to measure.'),
    sourceAssetId: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).describe('Original or reference mesh in the same project.'),
    options: z.strictObject({
      samples: z.number().int().min(128).max(8192).default(2048).describe('Deterministic area-weighted surface samples per direction.'),
      alignment: z.enum(['world', 'center']).default('world').describe('World-space comparison or translation-only matching of bounding-box centers. No rotation or rescaling.'),
      silhouette_resolution: z.number().int().min(32).max(256).default(128).describe('Resolution of each orthographic silhouette comparison.'),
    }).default({ samples: 2048, alignment: 'world', silhouette_resolution: 128 }),
  }), ['projectId', 'assetId', 'assetName', 'sourceAssetId', 'sourceAssetName', 'source', 'target', 'alignment', 'surface', 'silhouette', 'materials', 'limitations', 'warnings'],
  async (studio, input) => {
    try {
      return await compareMeshAssets(createCliApi(studio.origin, { writeTimeoutMs: 120000 }), input)
    } catch (error) {
      throw operationFailure(error, 'mesh.compare')
    }
  }, { description: 'Compare two project meshes using sampled surface distances, geometric normal deviations, UV and material information, and orthographic silhouette overlap. Read-only; requires the Python mesh-tools service. Results are geometry measurements, not rendered appearance judgments.' }),
  ...batchCommands,
  ...animationCommands,
  ...treeCommands,
  ...buildingCommands,
  ...vfxCommands,
}

function invalidArgument(message) {
  const error = new StudioError('INVALID_ARGUMENT', 'cli')
  if (message) error.message = message
  throw error
}

export function validateInput(command, value, flags = {}) {
  if (!Object.hasOwn(commands, command)) invalidArgument()
  return commands[command].validate(value, flags)
}

export function describe(command) {
  if (command === undefined) return { version: 1, commands: Object.keys(commands) }
  if (!Object.hasOwn(commands, command)) {
    if (command === 'assets.import') {
      invalidArgument('Use schema assets.upload for project uploads or schema assets.import-library for imports into the global library.')
    }
    const groupCommands = Object.keys(commands).filter(name => name.startsWith(command + '.'))
    if (groupCommands.length) {
      invalidArgument(`Schema requires a dotted command name. Try schema with one of: ${groupCommands.join(', ')}.`)
    }
    invalidArgument('Unknown schema command. Run schema to list available dotted command names.')
  }
  const { inputSchema, outputFields, outputFormats, mutates, destructive, description, sideEffect, confirmation, offline } = commands[command]
  return { version: 1, command, inputSchema, outputFields, outputFormats, mutates, destructive, description, sideEffect, confirmation, offline }
}
