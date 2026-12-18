import { z } from 'zod'
import { registerBuildingTools } from '../mcp/tools/building.js'
import { compileBuilding } from '../building/compile.js'
import { CATALOG } from '../building/catalog.js'
import { sharedCommands } from './shared-commands.js'
import { StudioError } from './studio.js'

const building = sharedCommands(registerBuildingTools, ['assetId'])
const graphFields = ['ok', 'graph', 'summary']
const local = { mutates: false, offline: true }

function invalid(message) {
  const error = new StudioError('INVALID_ARGUMENT', 'building')
  if (message) error.message = message
  return error
}

function graphInput({ graph }) {
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) throw invalid()
}

function validateStages({ stages, shape }) {
  for (const stage of stages) {
    const definition = Object.hasOwn(CATALOG, stage.type) && CATALOG[stage.type]
    if (!definition || ['footprint', 'output', 'merge'].includes(stage.type)) throw invalid()
    for (const [key, value] of Object.entries(stage.modes ?? {})) {
      if (!definition.modes?.[key]?.options?.some(option => option.value === value)) throw invalid()
    }
    for (const key of Object.keys(stage.props ?? {})) {
      if (!Object.hasOwn(definition.props ?? {}, key)) throw invalid()
    }
  }
  for (const ring of shape ? [shape.outer, ...(shape.holes ?? [])] : []) {
    if (ring.length < 3 || ring.some(point => point.length !== 2)) throw invalid()
  }
}

function strictStages(schema) {
  return schema.extend({
    stages: z.array(z.strictObject(schema.shape.stages.element.shape)).min(1).describe(schema.shape.stages.description),
    shape: z.strictObject(schema.shape.shape.unwrap().shape).optional().describe(schema.shape.shape.description),
  })
}

function command(tool, options) {
  return building(tool, {
    ...options,
    async run(studio, input, execute) {
      try {
        return options.run ? await options.run(studio, input, execute) : await execute(input)
      } catch (error) {
        if (error instanceof StudioError) throw error
        if (error instanceof SyntaxError) throw new StudioError('INVALID_RESPONSE', tool)
        throw invalid(error.message?.slice(0, 1000))
      }
    },
  })
}

export const buildingCommands = {
  'building.describe-catalog': command('describe_building_catalog', {
    ...local, outputFields: ['irFormat', 'pipelineOrder', 'paletteSlots', 'nodes'],
  }),
  'building.list': command('list_buildings', {
    mutates: false, outputFields: ['count', 'buildings'],
  }),
  'building.get': command('get_building', {
    mutates: false, outputFields: ['assetId', 'name', 'filePath', ...graphFields],
  }),
  'building.compile': command('compile_building', {
    ...local, outputFields: ['ok', 'summary', 'ir'], validate: graphInput,
  }),
  'building.create-graph': command('create_building_graph', {
    ...local, schema: strictStages, validate: validateStages, outputFields: graphFields,
  }),
  'building.add-wing': command('add_building_wing', {
    ...local, schema: strictStages,
    validate(input) { graphInput(input); validateStages(input) },
    outputFields: [...graphFields, 'wing'],
  }),
  'building.list-styles': command('list_building_styles', {
    ...local, outputFields: ['count', 'styles'],
  }),
  'building.apply-style': command('apply_building_style', {
    ...local, validate: graphInput, outputFields: graphFields,
  }),
  'building.set-reference': command('set_building_reference', {
    ...local, outputFields: [...graphFields, 'slot'],
    validate(input) {
      graphInput(input)
      if (!/^[\w.-]+$/.test(input.slot) || !input.slot.replace(/\.\d+$/, '')) throw invalid()
    },
  }),
  'building.save': command('save_building', {
    outputFields: ['assetId', 'name', 'filePath', 'created', 'ok', 'diagnostics'],
    sideEffect: 'Save a Building document to the global library or overwrite the existing Building with confirmation',
    isDestructive: ({ assetId }) => assetId !== undefined,
    confirmation: 'Pass --confirm to overwrite an existing building asset.',
    schema: schema => schema.extend({
      allowIncomplete: z.boolean().default(false).describe('Allow saving an unfinished graph that fails compilation.'),
    }),
    validate(input, flags) {
      graphInput(input)
      if (flags?.dryRun && !input.allowIncomplete && !compileBuilding(input.graph).ok) throw invalid()
    },
    async run(_studio, { allowIncomplete, ...input }, execute) {
      const compiled = compileBuilding(input.graph)
      if (!allowIncomplete && !compiled.ok) {
        throw invalid('The building graph has compilation errors. Run building compile to inspect the diagnostics.')
      }
      return execute(input)
    },
  }),
}
