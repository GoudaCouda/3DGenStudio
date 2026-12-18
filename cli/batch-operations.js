import { z } from 'zod'
import { registerBatchTools, BatchInputError, BatchBusyError } from '../mcp/tools/batch.js'
import { sharedCommands } from './shared-commands.js'
import { StudioError } from './studio.js'

const batch = sharedCommands(registerBatchTools, ['projectId', 'position'])
const recipeFields = ['projectId', 'projectName', 'updated', 'executionOrder', 'plannedRuns',
  'variables', 'groups', 'stages', 'problems']
const groupFields = ['projectId', 'updated', 'plannedRuns', 'groups', 'problems']
const reference = z.union([z.string().trim().min(1), z.number().int().positive()])

function invalid() {
  throw new StudioError('INVALID_ARGUMENT', 'cli')
}

function validateReference(value) {
  if (typeof value === 'string') {
    if (!value.trim() || /[\x00-\x1f\x7f]/.test(value)) invalid()
  } else if (!Number.isSafeInteger(value) || value < 1) invalid()
}

function strictRows(schema, keys) {
  for (const key of keys) {
    const original = schema.shape[key]
    const array = original.isOptional() ? original.unwrap() : original
    let strict = z.array(z.strictObject(array.element.shape))
    if (original.isOptional()) strict = strict.optional()
    else strict = strict.min(1)
    schema = schema.extend({ [key]: strict.describe(original.description) })
  }
  return schema
}

function command(tool, options) {
  const { prepare, ...definition } = options
  return batch(tool, {
    ...definition,
    writeTimeoutMs: 600000,
    async run(_studio, input, execute) {
      try {
        return await execute(prepare ? prepare(input) : input, { strictBatchReads: true })
      } catch (error) {
        if (error instanceof BatchBusyError) {
          const busy = new StudioError('BATCH_BUSY', tool)
          busy.promptId = error.promptId
          throw busy
        }
        if (error instanceof BatchInputError) {
          const invalid = new StudioError('INVALID_ARGUMENT', tool)
          invalid.message = error.message
          throw invalid
        }
        if (error instanceof TypeError) throw new StudioError('INVALID_RESPONSE', tool)
        throw error
      }
    },
  })
}

export const batchCommands = {
  'batch.get': command('get_batch', {
    outputFields: [...recipeFields, 'progress', 'results'],
    description: 'Read a Batch recipe, its variables, groups and bound stages, validation problems, and saved grid results.',
  }),
  'batch.update': command('update_batch', {
    outputFields: recipeFields,
    sideEffect: 'Replace only the supplied recipe sections and link project assets used in group values',
    schema: schema => strictRows(schema, ['variables', 'groups', 'stages']),
    validate({ projectId, ...recipe }) {
      if (!Object.keys(recipe).length) invalid()
      for (const stage of recipe.stages ?? []) {
        if (stage.workflowId !== undefined && (!Number.isSafeInteger(stage.workflowId) || stage.workflowId < 1)) invalid()
      }
    },
  }),
  'batch.add-groups': command('add_batch_groups', {
    outputFields: [...groupFields, 'added'],
    sideEffect: 'Insert or append rows and link any supplied asset values',
    schema: schema => strictRows(schema, ['groups']),
  }),
  'batch.update-group': command('update_batch_group', {
    outputFields: [...groupFields, 'group'],
    sideEffect: 'Rename a row or merge provided values while preserving its result cells',
    validate({ group, name, values }) {
      validateReference(group)
      if (name === undefined && values === undefined) invalid()
    },
  }),
  'batch.remove-groups': command('remove_batch_groups', {
    outputFields: [...groupFields, 'removed'],
    sideEffect: 'Remove rows from the recipe while keeping their output assets in the project',
    validate: ({ groups }) => groups.forEach(validateReference),
  }),
  'batch.run': command('run_batch', {
    outputFields: ['projectId', 'projectName', 'runId', 'status', 'stopped', 'executionOrder',
      'generated', 'done', 'outstanding', 'cells', 'notes', 'taggedAssets', 'tagWarnings'],
    description: 'Run the Batch recipe. Continue reuses finished cells. Restart regenerates the selected rows and stages. Check a partial run’s promptId with workflows.status before resuming.',
    sideEffect: 'Run selected cells and save their outputs. An executionOrder override updates the recipe',
    isDestructive: ({ mode }) => mode === 'restart',
    confirmation: 'Pass --confirm with mode:restart.',
    schema: schema => schema.extend({
      groups: z.array(reference).min(1).optional().describe('Select groups by name or 1-based position. Omit to run all.'),
      stages: z.array(reference).min(1).optional().describe('Select stages by name or 1-based position. Omit to run all.'),
    }),
    validate({ groups, stages }) {
      groups?.forEach(validateReference)
      stages?.forEach(validateReference)
    },
    prepare: ({ groups, stages, ...input }) => ({
      ...input, ...(groups ? { groups: groups.map(String) } : {}), ...(stages ? { stages: stages.map(String) } : {}),
    }),
  }),
}
