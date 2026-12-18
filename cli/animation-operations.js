import { normalizeSpec, MOTION_LIBRARY } from '../animation/index.js'
import { registerAnimationTools } from '../mcp/tools/animation.js'
import { writePreviewFile } from './preview-file.js'
import { sharedCommands } from './shared-commands.js'
import { StudioError } from './studio.js'

const animation = sharedCommands(registerAnimationTools, ['projectId', 'assetId'])
const fixes = new Map([
  ['annotate_rig', 'animation.annotate-rig'], ['rebind_weights', 'animation.rebind-weights'],
  ['move_mesh_pivot', 'mesh.move-pivot'], ['auto_rig_mesh', 'mesh.auto-rig'],
])
const rigFields = ['assetId', 'assetName', 'bodyPlan', 'frame', 'size', 'chains', 'notes', 'bones',
  'positionAxes', 'clips', 'rigProfile', 'mesh', 'legend', 'preview', 'warnings']
const editFields = ['assetId', 'sourceAssetId', 'warnings']
const saveVersion = 'Save a new mesh version by default, or replace the selected file with confirmation'
const versionOptions = { sideEffect: saveVersion, replaceFile: true }

function invalid() {
  throw new StudioError('INVALID_ARGUMENT', 'cli')
}

function validateSpec(spec) {
  if (!spec.name.trim()) invalid()
  const { base } = spec
  if (base) {
    if (Boolean(base.library) === (base.assetId !== undefined) || !base.clip.trim()) invalid()
    if (base.assetId !== undefined && (!Number.isSafeInteger(base.assetId) || base.assetId < 1)) invalid()
    if (base.library && !Object.hasOwn(MOTION_LIBRARY, base.library)) invalid()
    if (spec.duration === undefined) return // Resolved from the selected source clip.
  }
  if (normalizeSpec(spec).errors.length) invalid()
}

function validatePartMap(parts) {
  if (Object.keys(parts ?? {}).some(key => !/^\d+$/.test(key) || !Number.isSafeInteger(Number(key)))) invalid()
}

function command(tool, { replaceFile, replaceProfile, transform, ...options }) {
  return animation(tool, {
    ...options,
    writeTimeoutMs: 600000,
    ...(replaceFile ? {
      isDestructive: ({ saveMode }) => saveMode === 'replace',
      confirmation: 'Pass --confirm with saveMode:replace.',
    } : {}),
    ...(replaceProfile ? {
      isDestructive: ({ replace }) => replace === true,
      confirmation: 'Pass --confirm to replace or clear the rig profile.',
    } : {}),
    async run(_studio, input, execute) {
      let saved
      let outcome
      try {
        outcome = await execute(input, { onAnimationSaved(result) { saved = result } })
      } catch (error) {
        if (saved) {
          return { ...saved, warnings: ['Studio saved the mesh. The rig profile update could not be confirmed.'] }
        }
        if (error instanceof StudioError) throw error
        const failure = new StudioError('LOCAL_TOOL_FAILED', tool)
        if (error instanceof Error) failure.message = error.message.slice(0, 1000)
        throw failure
      }
      const { result, png } = outcome
      if (!png) return transform ? transform(result) : result
      try {
        return { ...result, preview: await writePreviewFile(png, 'image/png', tool) }
      } catch {
        return { ...result, warnings: [...(result.warnings ?? []), 'The preview PNG could not be written.'] }
      }
    },
  })
}

export const animationCommands = {
  'animation.describe-rig': command('describe_rig', { outputFields: rigFields }),
  'animation.inspect-rig': command('inspect_rig', {
    outputFields: ['assetId', 'assetName', 'bodyPlan', 'verdict', 'issues', 'stats'],
    transform(result) {
      return { ...result, issues: result.issues.map(issue => {
        const fixCommand = fixes.get(issue.fixTool)
        return fixCommand ? { ...issue, fixCommand } : issue
      }) }
    },
  }),
  'animation.annotate-rig': command('annotate_rig', {
    replaceProfile: true,
    sideEffect: 'Merge corrections into the selected asset’s rig profile, or replace the profile with confirmation',
    outputFields: ['assetId', 'rigProfile', 'bodyPlan', 'frame', 'chains'],
  }),
  'animation.rig-rigid-parts': command('rig_rigid_parts', {
    ...versionOptions, outputFields: [...editFields, 'method', 'segmentation', 'parts', 'joints', 'next'],
    validate({ join, reparent, names }) {
      validatePartMap(reparent)
      validatePartMap(names)
      if (join?.flat().some(id => id < 0)) invalid()
    },
  }),
  'animation.analyze-shape': command('analyze_shape', {
    outputFields: ['assetId', 'alreadyRigged', 'note', 'bodyPlan', 'facing', 'template', 'body',
      'size', 'branches', 'skeleton', 'next', 'preview', 'warnings'],
  }),
  'animation.build-rig': command('build_rig', {
    ...versionOptions,
    outputFields: [...editFields, 'replaced', 'bodyPlan', 'facing', 'template', 'naming', 'body',
      'bones', 'chains', 'legend', 'branches', 'verdict', 'issues', 'jointsBendTested', 'weights', 'partsBound', 'notes', 'next', 'preview'],
    validate: ({ parts }) => validatePartMap(parts),
  }),
  'animation.rename-bones': command('rename_bones', {
    ...versionOptions, outputFields: [...editFields, 'renamed', 'sample', 'note'],
    validate({ scheme, map }) {
      if (scheme === 'map' && !Object.keys(map ?? {}).length) invalid()
    },
  }),
  'animation.add-bone': command('add_bone', {
    ...versionOptions, outputFields: [...editFields, 'added', 'verticesTakenFromParent', 'note'],
    validate({ parent, position, extend }) {
      if (!parent.trim() || (position && extend !== undefined)) invalid()
    },
  }),
  'animation.split-bone': command('split_bone', {
    ...versionOptions, outputFields: [...editFields, 'added', 'child', 'verticesReweighted'],
    validate: ({ bone }) => { if (!bone.trim()) invalid() },
  }),
  'animation.rebind-weights': command('rebind_weights', {
    ...versionOptions, outputFields: [...editFields, 'mode', 'deformationBefore', 'deformationAfter',
      'weightIssuesAfter', 'bound', 'note', 'untouchedPrimitives'],
    validate({ mode, parts }) {
      if (mode === 'parts' && !Object.keys(parts ?? {}).length) invalid()
      validatePartMap(parts)
    },
  }),
  'animation.preview': command('preview_animation', {
    outputFields: ['assetId', 'clip', 'duration', 'framesShownAt', 'retarget', 'checks', 'warnings', 'ik', 'preview'],
    validate({ spec, pose, clip }) {
      if ([spec, pose, clip].filter(value => value !== undefined).length !== 1 || (clip !== undefined && !clip.trim())) invalid()
      if (spec) validateSpec(spec)
    },
  }),
  'animation.save': command('save_animation', {
    ...versionOptions, outputFields: [...editFields, 'saveMode', 'clip', 'duration', 'clips', 'retarget', 'checks'],
    validate: ({ spec }) => validateSpec(spec),
  }),
  'animation.list': command('list_animations', { outputFields: ['assetId', 'clips', 'name', 'duration', 'spec', 'note'] }),
  'animation.list-motion-library': command('list_motion_library', { outputFields: ['library'] }),
  'animation.publish': command('publish_animation', {
    sideEffect: 'Publish one clip to Studio’s custom animation library',
    outputFields: ['libraryId', 'name', 'rigKey', 'bones', 'frames'],
    validate: ({ clip }) => { if (!clip.trim()) invalid() },
  }),
  'animation.delete': command('delete_animation', {
    sideEffect: 'Remove one clip while preserving the mesh’s other clips',
    outputFields: [...editFields, 'removed', 'clips'],
    validate: ({ name }) => { if (!name.trim()) invalid() },
  }),
}
