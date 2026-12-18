import { StudioError } from './studio.js'
import { projectCommands } from './project-operations.js'

const idSchema = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }
const inputSchema = (properties = {}, required = []) => ({
  type: 'object', properties, required, additionalProperties: false,
})
const libraryCollections = ['images', 'meshes', 'brushes', 'trees', 'vfx', 'buildings']
const assetIdentity = ({ id, type }) => ({ id, type })

function libraryItem(item) {
  if (typeof item?.id !== 'string' || !Number.isSafeInteger(item.assetId) || item.assetId < 1) {
    throw new StudioError('INVALID_RESPONSE', 'GET /api/assets/library')
  }
  const { id, assetId, name } = item
  return typeof name === 'string' ? { id, assetId, name } : { id, assetId }
}

function command(inputSchema, outputFields, run, outputFormats = ['json']) {
  return { inputSchema, outputFields, outputFormats, mutates: false, run }
}

export const commands = {
  status: command(inputSchema(), ['origin', 'mode', 'version'], async ({ origin, mode, version }) => ({
    origin, mode, version,
  })),
  'projects.list': projectCommands['projects.list'],
  'projects.get': projectCommands['projects.get'],
  'projects.summary': command(inputSchema({ id: idSchema }, ['id']), ['id', 'name', 'assets'], async (studio, { id }) =>
    studio.projects.summary(id)),
  'assets.list': command(
    inputSchema({ projectId: idSchema, includeChildren: { type: 'boolean' } }, ['projectId']),
    ['id', 'type'],
    async (studio, input) => (await studio.assets.list(input)).map(assetIdentity),
    ['json', 'ndjson'],
  ),
  'assets.library': command(inputSchema(), libraryCollections, async studio => {
    const library = await studio.assets.listLibrary()
    return Object.fromEntries(libraryCollections.map(key => [key, library[key].map(libraryItem)]))
  }),
  'projects.create': projectCommands['projects.create'],
  'projects.update': projectCommands['projects.update'],
  'projects.delete': projectCommands['projects.delete'],
  'projects.export': projectCommands['projects.export'],
  'projects.import': projectCommands['projects.import'],
  'settings.get': projectCommands['settings.get'],
  'settings.update': projectCommands['settings.update'],
  'system.stats': projectCommands['system.stats'],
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
  const { inputSchema, outputFields, outputFormats, mutates, destructive, description, sideEffect } = commands[command]
  return { version: 1, command, inputSchema, outputFields, outputFormats, mutates, destructive, description, sideEffect }
}
