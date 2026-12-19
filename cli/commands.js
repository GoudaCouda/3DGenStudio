import { StudioError } from './studio.js'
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

const idSchema = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }
const inputSchema = (properties = {}, required = []) => ({
  type: 'object', properties, required, additionalProperties: false,
})
function command(inputSchema, outputFields, run, outputFormats = ['json']) {
  return { inputSchema, outputFields, outputFormats, mutates: false, run }
}

export const commands = {
  status: command(inputSchema(), ['origin', 'mode', 'version'], async ({ origin, mode, version }) => ({
    origin, mode, version,
  })),
  ...projectCommands,
  'projects.summary': command(inputSchema({ id: idSchema }, ['id']), ['id', 'name', 'assets'], async (studio, { id }) =>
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
  if (commands[command].validate) return commands[command].validate(value, flags)
  const { properties, required } = commands[command].inputSchema
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidArgument()
  for (const key of required) {
    if (!Object.hasOwn(value, key)) invalidArgument()
  }
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(properties, key)) invalidArgument()
    const schema = properties[key]
    const field = value[key]
    if (schema.type === 'integer' &&
        (!Number.isSafeInteger(field) || field < schema.minimum || field > schema.maximum)) {
      invalidArgument()
    }
    if (schema.type === 'boolean' && typeof field !== 'boolean') invalidArgument()
  }
  return value
}

export function describe(command) {
  if (command === undefined) return { version: 1, commands: Object.keys(commands) }
  if (!Object.hasOwn(commands, command)) invalidArgument()
  const { inputSchema, outputFields, outputFormats, mutates, destructive, description, sideEffect, confirmation, offline } = commands[command]
  return { version: 1, command, inputSchema, outputFields, outputFormats, mutates, destructive, description, sideEffect, confirmation, offline }
}
