import { z } from 'zod'
import { registerTreeOperations, TreeInputError, TreeOutputError } from '../mcp/tools/tree.js'
import { sharedCommands } from './shared-commands.js'
import { StudioError } from './studio.js'

const tree = sharedCommands(registerTreeOperations, [
  'projectId', 'trunkTextureAssetId', 'branchTextureAssetId', 'leafAtlasAssetId',
])
const presetId = z.string().trim().min(1).regex(/^[a-z0-9_-]+$/i)

function validateSource({ preset, spec }) {
  if ((preset !== undefined && !presetId.safeParse(preset).success) || (spec && !Object.keys(spec).length)) {
    throw new StudioError('INVALID_ARGUMENT', 'cli')
  }
}

function strictOverrides(schema) {
  const overrides = schema.shape.overrides.unwrap()
  const shape = { ...overrides.shape }
  for (const [key, field] of Object.entries(shape)) {
    const inner = field instanceof z.ZodOptional ? field.unwrap() : field
    if (inner instanceof z.ZodObject) shape[key] = z.strictObject(inner.shape).optional()
  }
  return schema.extend({
    overrides: z.strictObject(shape).optional().describe(schema.shape.overrides.description),
  })
}

export const treeCommands = {
  'tree.list-presets': tree('list_tree_presets', {
    schema: schema => schema.extend({ preset: presetId.optional().describe('Return only this preset, including its full spec.') }),
    outputFields: ['presets'],
    async run(_studio, { preset }, execute) {
      const result = await execute({})
      if (!Array.isArray(result?.presets)) throw new StudioError('INVALID_RESPONSE', 'tree.list-presets')
      if (preset === undefined) return result
      const presets = result.presets.filter(entry => entry.id === preset.toLowerCase())
      if (!presets.length) throw new StudioError('NOT_FOUND', 'tree.list-presets')
      return { ...result, presets }
    },
  }),
  'tree.preview-skeleton': tree('preview_tree_skeleton', {
    schema: strictOverrides,
    validate: validateSource,
    outputFields: ['spec', 'stats', 'bounds', 'polylines', 'radii'],
  }),
  'tree.generate': tree('generate_tree', {
    writeTimeoutMs: 600000,
    schema: schema => strictOverrides(schema).extend({
      leafImageAssetIds: z.array(z.number().int().positive()).max(64).optional()
        .describe(schema.shape.leafImageAssetIds.description),
    }),
    sideEffect: 'Generate a procedural GLB and save it to the selected project or the global library unless save is false',
    outputFields: ['spec', 'stats', 'savedAsset', 'taggedAssets', 'tagWarnings', 'note'],
    validate(input) {
      validateSource(input)
      if (input.name !== undefined && (!input.name.trim() || /[\x00-\x1f\x7f]/.test(input.name))) {
        throw new StudioError('INVALID_ARGUMENT', 'cli')
      }
    },
    async run(_studio, input, execute) {
      try {
        return await execute(input)
      } catch (error) {
        if (error instanceof TreeInputError) {
          const failure = new StudioError('INVALID_ARGUMENT', 'tree.generate')
          failure.message = error.message
          throw failure
        }
        if (error instanceof TreeOutputError) {
          const failure = new StudioError('INVALID_RESPONSE', 'tree.generate')
          failure.message = error.message
          throw failure
        }
        throw error
      }
    },
  }),
}
