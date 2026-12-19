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
import { parseOperationInput } from './shared-operations.js'
import { prepareBackendStart, resolveBackendRoot, startBackend, stopBackend } from './backend.js'

function command(schema, outputFields, run, options = {}) {
  const inputSchema = z.toJSONSchema(schema, { io: 'input' })
  delete inputSchema.$schema
  inputSchema.required ??= []
  return { inputSchema, outputFields, outputFormats: ['json'], mutates: false, run, ...options,
    validate(input, flags) {
      if (options.destructive && !flags?.confirm && !flags?.dryRun) invalidArgument()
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
  ...batchCommands,
  ...animationCommands,
  ...treeCommands,
  ...buildingCommands,
  ...vfxCommands,
}

function invalidArgument() {
  throw new StudioError('INVALID_ARGUMENT', 'cli')
}

export function validateInput(command, value, flags = {}) {
  if (!Object.hasOwn(commands, command)) invalidArgument()
  return commands[command].validate(value, flags)
}

export function describe(command) {
  if (command === undefined) return { version: 1, commands: Object.keys(commands) }
  if (!Object.hasOwn(commands, command)) invalidArgument()
  const { inputSchema, outputFields, outputFormats, mutates, destructive, description, sideEffect, confirmation, offline } = commands[command]
  return { version: 1, command, inputSchema, outputFields, outputFormats, mutates, destructive, description, sideEffect, confirmation, offline }
}
