import path from 'node:path'
import { z } from 'zod'
import { registerProjectTools, projectUpdates } from '../mcp/tools/projects.js'
import { registerSettingsTools, validateSettingsUpdate } from '../mcp/tools/settings.js'
import { collectOperations, parseOperationInput, operationSchema, createCliApi } from './shared-operations.js'
import { validateProject, validateProjects } from './inventory.js'
import { StudioError } from './studio.js'

function collect(api) {
  return { ...collectOperations(registerProjectTools, api),
    ...collectOperations(registerSettingsTools, api) }
}

const definitions = collect(undefined)
const detail = z.enum(['compact', 'full']).default('compact')
const compact = ({ id, name }) => ({ id, name })
const positiveId = schema => schema.min(1).max(Number.MAX_SAFE_INTEGER)

function invalid() {
  throw new StudioError('INVALID_ARGUMENT', 'cli')
}

function bundleFolder(folder) {
  // The folder is interpreted by the selected Studio host. Support absolute
  // Windows and POSIX paths without traversal.
  if (/[\x00-\x1f\x7f]/.test(folder) || folder !== folder.trim()) invalid()
  const networkRoot = /^[\\/]{2}/.test(folder)
  if (networkRoot && !/^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/.test(folder)) invalid()
  const style = networkRoot || /^[a-z]:[\\/]/i.test(folder) ? path.win32 : path.posix
  if (!style.isAbsolute(folder) || folder.split(/[\\/]/).some(part => part === '.' || part === '..')) invalid()
  if (style === path.win32 && (
    /[<>:"|?*]/.test(folder.slice(2)) ||
    folder.split(/[\\/]/).some(part => /[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))
  )) invalid()
}

function shared(name, options = {}) {
  const definition = definitions[name]
  const mutates = definition.annotations?.readOnlyHint !== true
  const destructive = definition.annotations?.destructiveHint === true
  let schema = definition.schema
  if (schema.shape.projectId) schema = schema.extend({ projectId: positiveId(schema.shape.projectId) })
  if (name === 'get_project') schema = schema.omit({ projectId: true }).extend({ id: positiveId(definition.schema.shape.projectId), detail })
  if (name === 'list_projects') schema = schema.extend({ detail })
  if (destructive) schema = schema.omit({ confirm: true })
  const validate = (input, flags) => {
    let validated
    try {
      validated = parseOperationInput({ ...definition, schema }, input)
      if (name === 'update_project') {
        const { projectId, ...updates } = validated
        projectUpdates(updates)
      }
      if (name === 'update_settings') validateSettingsUpdate(validated.settings)
      if (Object.hasOwn(validated, 'folder')) bundleFolder(validated.folder)
      if (destructive && !flags.confirm && !flags.dryRun) invalid()
    } catch {
      invalid()
    }
    return validated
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
      const operation = collect(createCliApi(studio.origin))[name]
      const { detail, ...rest } = input
      const rawInput = name === 'get_project' ? { projectId: rest.id }
        : destructive ? { ...rest, confirm: true } : rest
      const result = await operation.operation(parseOperationInput(operation, rawInput))
      if (name === 'get_project') {
        const project = validateProject(result, rest.id)
        return detail === 'full' ? project : compact(project)
      }
      if (name === 'list_projects') {
        const projects = validateProjects(result)
        return detail === 'full' ? projects : projects.map(compact)
      }
      return result
    },
  }
}

export const projectCommands = {
  'projects.list': shared('list_projects', { outputFields: ['id', 'name'], outputFormats: ['json', 'ndjson'] }),
  'projects.get': shared('get_project', { outputFields: ['id', 'name'] }),
  'projects.create': shared('create_project', { sideEffect: 'Create a project' }),
  'projects.update': shared('update_project', { sideEffect: 'Update the project' }),
  'projects.delete': shared('delete_project', {
    description: 'Permanently delete a project. Pass --confirm to execute. With deleteAssets=true, also delete its asset files.',
    sideEffect: 'Delete the project and optionally its asset files',
  }),
  'projects.export': shared('export_project', { sideEffect: 'Write a project bundle and asset files' }),
  'projects.import': shared('import_project', { sideEffect: 'Create a project from a bundle' }),
  'settings.get': shared('get_settings'),
  'settings.update': shared('update_settings', {
    description: 'Deep-merge a partial settings object and return the merged settings with secrets redacted. Credential fields are refused. Set credentials in the Studio Settings dialog.',
    sideEffect: 'Merge changes into Studio settings',
  }),
  'system.stats': shared('get_system_stats'),
}
