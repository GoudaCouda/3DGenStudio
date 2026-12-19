import { absoluteFolder } from './asset-paths.js'
import { z } from 'zod'
import { registerProjectOperations, projectUpdates } from '../mcp/tools/projects.js'
import { registerSettingsOperations, validateSettingsUpdate } from '../mcp/tools/settings.js'
import { sharedCommands } from './shared-commands.js'
import { validateProject, validateProjects } from './inventory.js'
import { StudioError } from './studio.js'

const project = sharedCommands(registerProjectOperations, ['projectId'])
const settings = sharedCommands(registerSettingsOperations)
const detail = z.enum(['compact', 'full']).default('compact')
const compact = ({ id, name }) => ({ id, name })

export const projectCommands = {
  'projects.list': project('list_projects', {
    schema: schema => schema.extend({ detail }),
    outputFields: ['id', 'name'], outputFormats: ['json', 'ndjson'],
    async run(_studio, { detail }, execute) {
      const projects = validateProjects(await execute({}))
      return detail === 'full' ? projects : projects.map(compact)
    },
  }),
  'projects.get': project('get_project', {
    schema: schema => schema.omit({ projectId: true }).extend({ id: schema.shape.projectId, detail }),
    outputFields: ['id', 'name'],
    async run(_studio, { id, detail }, execute) {
      const record = validateProject(await execute({ projectId: id }), id)
      return detail === 'full' ? record : compact(record)
    },
  }),
  'projects.create': project('create_project', { sideEffect: 'Create a project' }),
  'projects.update': project('update_project', {
    validate: ({ projectId, ...updates }) => projectUpdates(updates),
    sideEffect: 'Update the project',
  }),
  'projects.delete': project('delete_project', {
    description: 'Permanently delete a project. Pass --confirm to execute. With deleteAssets=true, also delete its asset files.',
    sideEffect: 'Delete the project and optionally its asset files',
  }),
  'projects.export': project('export_project', { validate: ({ folder }) => absoluteFolder(folder), sideEffect: 'Write a project bundle and asset files' }),
  'projects.import': project('import_project', { validate: ({ folder }) => absoluteFolder(folder), sideEffect: 'Create a project from a bundle' }),
  'settings.get': settings('get_settings'),
  'settings.update': settings('update_settings', {
    description: 'Deep-merge a partial settings object and return the merged settings with secrets redacted. Configure ComfyUI under settings.apis.comfyui with separate url and port values. Credential fields are refused. Set credentials in the Studio Settings dialog.',
    validate: ({ settings }) => {
      if (Object.hasOwn(settings, 'comfyui')) {
        const error = new StudioError('INVALID_ARGUMENT', 'cli')
        error.message = 'Configure ComfyUI under settings.apis.comfyui, with separate url and port values.'
        throw error
      }
      validateSettingsUpdate(settings)
    },
    sideEffect: 'Merge changes into Studio settings',
  }),
  'system.stats': settings('get_system_stats'),
}
