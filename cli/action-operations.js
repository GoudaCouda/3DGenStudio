import { z } from 'zod'
import { registerActionOperations } from '../mcp/tools/actions.js'
import { storageReference } from './asset-paths.js'
import { sharedCommands } from './shared-commands.js'
import { StudioError } from './studio.js'

const action = sharedCommands(registerActionOperations, ['projectId', 'nodeId', 'parentAssetId'])
const reservedOptions = ['projectId', 'selectedApi', 'name', 'prompt', 'imageSource', 'cardId', 'parentAssetId', 'nodeId', 'tags']
const resultFields = ['id', 'name', 'type', 'filename', 'filePath', 'assetId', 'savedEdits', 'assets',
  'status', 'provider', 'selectedApi', 'projectId', 'jobId', 'taskId', 'modelVersion', 'cardId', 'nodeId',
  'lastStatus', 'note', 'recovery', 'nodeAttachment', 'taggedAssets', 'tagWarnings', 'warnings']

function invalid() {
  throw new StudioError('INVALID_ARGUMENT', 'cli')
}

function id(value) {
  return Number.isSafeInteger(value) && value > 0
}

function opaqueId(value) {
  if (typeof value === 'number') {
    if (!id(value)) invalid()
  } else if (!value?.trim() || /[\\/%?#\x00-\x1f\x7f]/.test(value)) invalid()
}

function validateSource(value) {
  if (typeof value === 'string' && value.startsWith('edit:')) {
    storageReference(value.slice(5))
    return
  }
  const numeric = typeof value === 'string' ? value.replace(/^asset:/, '') : value
  if ((typeof numeric === 'string' && !/^\d+$/.test(numeric)) || !id(Number(numeric))) invalid()
}

function validateAction({ name, selectedApi, cardId, imageSource, meshSource }) {
  if (!name.trim()) invalid()
  if (selectedApi !== undefined) opaqueId(selectedApi)
  if (cardId !== undefined) opaqueId(cardId)
  if (imageSource !== undefined) validateSource(imageSource)
  if (meshSource !== undefined) validateSource(meshSource)
}

function validatePrompt(input) {
  if (!input.prompt.trim()) invalid()
}

function validatePromptOrImage({ prompt, imageSource }) {
  if (Boolean(prompt?.trim()) === (imageSource !== undefined)) invalid()
}

function validateLegacyMesh(input) {
  const { options, selectedApi, imageSource } = input
  if (reservedOptions.some(key => Object.hasOwn(options, key))) invalid()
  if (options.imageViews !== undefined) {
    const views = options.imageViews
    if (!views || typeof views !== 'object' || Array.isArray(views) ||
        !Object.hasOwn(views, 'front') || Object.keys(views).length < 2) invalid()
    for (const [view, value] of Object.entries(views)) {
      if (!['front', 'left', 'back', 'right'].includes(view) || typeof value !== 'string') invalid()
      validateSource(value)
    }
  }
  if (selectedApi.startsWith('custom_') && (!input.prompt?.trim() || imageSource === undefined)) invalid()
}

function externalMesh(input) {
  validatePrompt(input)
  if (!input.selectedApi.startsWith('custom_')) invalid()
}

function actionCommand(tool, { sideEffect, validate, schema, operation, description }) {
  return action(tool, {
    sideEffect, description, outputFields: resultFields, writeTimeoutMs: 300000,
    schema(base) {
      for (const key of ['imageSource', 'meshSource']) {
        if (!base.shape[key]) continue
        base = base.extend({ [key]: base.shape[key].describe('Project source as an asset ID, asset:<id>, or edit:<stored-file-path>.') })
      }
      return schema ? schema(base) : base
    },
    validate(input) {
      validateAction(input)
      validate?.(input)
    },
    async run(_studio, input, execute) {
      const { submitOnly, ...args } = input
      let recovery = tool === 'get_mesh_result' ? args : undefined
      let saved
      let failed
      try {
        const result = await execute(args, {
          meshSubmitOnly: submitOnly,
          onMeshSubmitted({ provider, body }, nodeId) {
            recovery = Object.fromEntries(Object.entries({ ...body, provider, nodeId, tags: args.tags })
              .filter(([, value]) => value !== undefined && value !== null))
          },
          onActionSaved(result) { saved = result },
          onProviderFailed() { failed = true },
        })
        if (result.status !== 'running' || !recovery) return result
        return {
          ...result,
          recovery,
          note: 'Use recovery as the JSON input to mesh result on the same Studio origin. Use one poller for this job and check the project before retrying an uncertain result.',
        }
      } catch (error) {
        if (saved) {
          return {
            ...saved,
            warnings: ['Studio saved the output. Graph placement or tagging could not be confirmed. Check the project before making further changes.'],
          }
        }
        if (!recovery) throw error
        if (failed) throw new StudioError('PROVIDER_FAILED', operation)
        const failure = error instanceof StudioError ? error : new StudioError('PROVIDER_RESULT_UNKNOWN', operation)
        failure.recovery = recovery
        throw failure
      }
    },
  })
}

const submitOnly = z.boolean().optional().describe('Return recovery input immediately after an async provider accepts the job. A synchronous custom API still returns its result.')

function meshGeneration(tool, command, validate, { typed = true } = {}) {
  return actionCommand(tool, {
    operation: command, validate,
    sideEffect: 'Submit a mesh job to a configured provider and save completed results. The provider may charge credits',
    description: typed
      ? 'Generate a mesh using a configured provider and the provider-specific options below. Use submitOnly for early recovery input. Use mesh.result to finish an async job.'
      : 'Generate a mesh using a provider ID from settings.get and legacy provider options. Use mesh.result to finish an async job.',
    schema(schema) {
      const extended = schema.extend({ submitOnly })
      return typed ? extended.extend({
        options: z.strictObject(schema.shape.options.unwrap().shape).default({}).describe(schema.shape.options.description),
      }) : extended
    },
  })
}

export const actionCommands = {
  'images.generate': actionCommand('generate_image', {
    operation: 'images.generate', validate: validatePrompt,
    sideEffect: 'Generate an image through a configured provider and save it to the project',
  }),
  'images.edit': actionCommand('edit_image', {
    operation: 'images.edit', validate: validatePrompt,
    sideEffect: 'Generate and save an edit of a project image through a configured provider',
    description: 'Edit a project image through a configured provider. Pass the source asset ID or an edit: storage reference, and a nodeId for graph placement. Tags apply to the saved edits.',
  }),
  'mesh.generate': meshGeneration('generate_mesh', 'mesh.generate', validateLegacyMesh, { typed: false }),
  'mesh.generate-tencent': meshGeneration('generate_mesh_tencent', 'mesh.generate-tencent', input => {
    validatePromptOrImage(input)
    const { modelVersion, faceCount = 500000 } = input.options
    if (modelVersion === 'hy-3d-3.1' && (faceCount < 3000 || faceCount > 1500000)) invalid()
  }),
  'mesh.generate-tripo': meshGeneration('generate_mesh_tripo', 'mesh.generate-tripo', input => {
    validatePromptOrImage(input)
    const { modelVersion, generateParts, texture = true, pbr = true, quad } = input.options
    if (!modelVersion?.startsWith('P') && generateParts && (texture || pbr || quad)) invalid()
  }),
  'mesh.generate-hitem': meshGeneration('generate_mesh_hitem', 'mesh.generate-hitem'),
  'mesh.result': actionCommand('get_mesh_result', {
    operation: 'mesh.result',
    sideEffect: 'Poll the provider and save, place and tag the completed mesh',
    description: 'Retrieve an async mesh generation by provider job ID. A completed poll saves results. Pass the recovery object from the same Studio origin.',
    validate({ provider, jobId, taskId }) {
      if (provider === 'tencent' ? !jobId : !taskId) invalid()
      if (jobId !== undefined) opaqueId(jobId)
      if (taskId !== undefined) opaqueId(taskId)
    },
  }),
  'mesh.edit': actionCommand('edit_mesh', {
    operation: 'mesh.edit', validate: externalMesh,
    sideEffect: 'Edit a mesh through a configured custom API and save the result',
  }),
  'mesh.texture': actionCommand('texture_mesh', {
    operation: 'mesh.texture', validate: externalMesh,
    sideEffect: 'Texture a mesh through a configured custom API and save the result',
  }),
  'mesh.rig-api': actionCommand('rig_mesh_api', {
    operation: 'mesh.rig-api', validate: externalMesh,
    sideEffect: 'Rig a mesh through a configured custom API and save the result',
  }),
}
