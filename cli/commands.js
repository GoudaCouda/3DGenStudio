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

function command(schema, outputFields, run) {
  const inputSchema = z.toJSONSchema(schema, { io: 'input' })
  delete inputSchema.$schema
  inputSchema.required ??= []
  return { inputSchema, outputFields, outputFormats: ['json'], mutates: false, run,
    validate(input) {
      return parseOperationInput({ name: 'cli', schema }, input)
    },
  }
}

export const commands = {
  status: command(z.strictObject({}), ['origin', 'mode', 'version'], async ({ origin, mode, version }) => ({
    origin, mode, version,
  })),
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
