import path from 'node:path'
import { registerWorkflowOperations, resolveWorkflowJson, WorkflowInputError } from '../mcp/tools/workflows.js'
import { sharedCommands } from './shared-commands.js'
import { localSource } from './asset-paths.js'
import { StudioError } from './studio.js'

const workflow = sharedCommands(registerWorkflowOperations, ['workflowId', 'projectId', 'nodeId', 'parentAssetId'])

function invalid() {
  throw new StudioError('INVALID_ARGUMENT', 'cli')
}

function validateSource({ filePath, workflowJson }) {
  if (workflowJson === null || (filePath === undefined) === (workflowJson === undefined)) invalid()
  if (filePath !== undefined) {
    localSource(filePath)
    if (!['.json', '.3dgw'].includes(path.extname(filePath).toLowerCase())) invalid()
  }
}

function validateGraph(workflowJson) {
  let graph
  try {
    graph = typeof workflowJson === 'string' ? JSON.parse(workflowJson) : workflowJson
  } catch (error) {
    if (error instanceof SyntaxError) invalid()
    throw error
  }
  if (!graph || typeof graph !== 'object' || Array.isArray(graph)) invalid()
}

async function prepareSource(input) {
  // Resolve using Studio's existing parser. Forward the parsed source so it
  // isn't read a second time and bundle configuration stays intact.
  let workflowJson
  try {
    workflowJson = await resolveWorkflowJson(input)
    validateGraph(workflowJson?.type === '3dgenstudio-workflow' ? workflowJson.workflowJson : workflowJson)
  } catch (error) {
    if (error instanceof SyntaxError || ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) invalid()
    if (['EACCES', 'EPERM'].includes(error.code)) throw new StudioError('ACCESS_DENIED', 'local source')
    throw error
  }
  const { filePath, ...rest } = input
  return { ...rest, workflowJson }
}

function validateRun(input) {
  if (!input.projectId && (input.persistGeneratedAssets !== false || input.persistProcessingCard !== false)) invalid()
  if (input.cardId !== undefined) {
    const { cardId } = input
    if (typeof cardId === 'string' ? !cardId.trim() || /[\\/%?#\x00-\x1f\x7f]/.test(cardId) : cardId < 1) invalid()
  }
  for (const file of Object.values(input.fileInputs ?? {})) localSource(file)
}

// A saved edit/version has its own id; the legacy assetId can refer to its
// parent. Leave the upstream fields intact and expose an unambiguous result ID.
function identifyResults(assets) {
  const identify = asset => asset?.temporary !== true && Number.isSafeInteger(asset?.id) && asset.id > 0
    ? { ...asset, resultAssetId: asset.id }
    : asset
  return Array.isArray(assets) ? assets.map(identify) : identify(assets)
}

async function runWorkflow(input, execute) {
  let promptId
  let completed
  try {
    const result = await execute(input, {
      onWorkflowSubmitting(id) { promptId = id },
      onWorkflowCompleted(outcome) { completed = outcome },
    })
    if (result.status !== 'running') {
      return Array.isArray(result.assets) ? { ...result, assets: identifyResults(result.assets) } : result
    }
    return {
      ...result,
      note: 'The run is still active. Use workflows status with this promptId and any requested tags. Check the project and graph for saved results before retrying.',
    }
  } catch (error) {
    if (error instanceof WorkflowInputError) invalid()
    if (completed) {
      return {
        status: 'completed', ...completed, assets: identifyResults(completed.assets), ...(input.tags?.length ? { tags: input.tags } : {}),
        warnings: ['Studio finished generation, but result placement or tagging could not be confirmed. Check the project and graph before making further changes.'],
      }
    }
    if (!promptId) {
      if (typeof error?.code === 'string' && /^E[A-Z]+$/.test(error.code)) invalid()
      throw error
    }
    const failure = error instanceof StudioError
      ? error
      : new StudioError(error?.cancelled ? 'ABORTED'
        : error?.workflowStatus === 'failed' ? 'WORKFLOW_FAILED' : 'WORKFLOW_UNKNOWN', 'workflows.run')
    failure.promptId = promptId
    throw failure
  }
}

export const workflowCommands = {
  'workflows.list': workflow('list_workflows', {
    description: 'List saved ComfyUI workflows. Filter by name or workflowId for callable parameters. Use detail:inputs to inspect all candidate inputs and outputs.',
    outputFields: ['count', 'totalInLibrary', 'detail', 'hint', 'workflows'],
  }),
  'workflows.inspect': workflow('inspect_workflow', {
    validate: validateSource,
    prepare: prepareSource,
  }),
  'workflows.import': workflow('import_workflow', {
    validate: validateSource, sideEffect: 'Save a workflow to the Studio library',
    prepare: prepareSource,
  }),
  'workflows.update': workflow('update_workflow', {
    validate({ workflowId, ...updates }) {
      if (!Object.keys(updates).length) invalid()
      if (updates.workflowJson !== undefined) validateGraph(updates.workflowJson)
    },
    sideEffect: 'Update a saved workflow',
  }),
  'workflows.run': workflow('run_workflow', {
    validate: validateRun, sideEffect: 'Queue a ComfyUI run and save outputs according to the request',
    description: 'Run a saved ComfyUI workflow. List it by ID first to discover parameter IDs. Pass project asset IDs or explicit local file inputs, and optional graph node or Kanban card targets. Use each saved output’s resultAssetId for subsequent operations; the legacy assetId can identify its parent. Use workflows.status to recover by promptId.',
    outputFields: ['status', 'promptId', 'assets', 'tags', 'warnings', 'note', 'nodeAttachment', 'taggedAssets', 'tagWarnings'],
    run: (_studio, input, execute) => runWorkflow(input, execute),
  }),
  'workflows.status': workflow('get_run_status', {
    validate({ promptId }) {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(promptId)) invalid()
    },
    sideEffect: 'Read the current progress snapshot and optionally apply tags to completed outputs',
    description: 'Check a ComfyUI run by promptId. Use each saved result’s resultAssetId for subsequent operations. Optional tags are applied only to saved results. A missing or expired snapshot returns unknown.',
    outputFields: ['promptId', 'timestamp', 'status', 'progressPercent', 'detail', 'currentNodeLabel', 'done', 'result', 'tags', 'taggedAssets', 'tagWarnings', 'note'],
    async run(_studio, input, execute) {
      const result = await execute(input, { reportWorkflowStatusError: error =>
        error instanceof StudioError && error.code !== 'NOT_FOUND' })
      if (result.status !== 'unknown') {
        return result.result ? { ...result, result: identifyResults(result.result) } : result
      }
      return { ...result, note: 'Studio has no current progress snapshot. Check the project assets and graph before considering a new run.' }
    },
  }),
}
