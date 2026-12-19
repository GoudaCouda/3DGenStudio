import process from 'node:process'
import { parseArgs } from 'node:util'
import { commands, describe, validateInput } from './commands.js'
import { Studio, StudioError } from './studio.js'

const maxInputBytes = 1024 * 1024
let mutationStarted = false
const usage = [
  'Usage: node cli/index.js [--base-url <origin>] <command> [--json <object|->]',
  '       [--fields <comma-separated-fields>] [--output json|ndjson]',
  '       [--dry-run] (mutations) [--confirm] (destructive operations)',
  '       node cli/index.js schema [dotted-command-name]',
  '       node cli/index.js [<command>] --help',
  '',
  'Commands:',
  ...Object.keys(commands).map(name => '  ' + name.replace('.', ' ')),
  '',
].join('\n')

function invalidArgument(message) {
  const error = new StudioError('INVALID_ARGUMENT', 'cli')
  if (message) error.message = message
  throw error
}

function parseCommandLine() {
  let parsed
  try {
    parsed = parseArgs({
      options: {
        'base-url': { type: 'string' },
        json: { type: 'string' },
        fields: { type: 'string' },
        output: { type: 'string' },
        help: { type: 'boolean' },
        'dry-run': { type: 'boolean' },
        confirm: { type: 'boolean' },
      },
      strict: true,
      allowPositionals: true,
      tokens: true,
    })
  } catch {
    invalidArgument()
  }
  const seen = new Set()
  for (const token of parsed.tokens) {
    if (token.kind !== 'option') continue
    if (seen.has(token.name)) invalidArgument()
    seen.add(token.name)
  }
  return parsed
}

async function inputFrom(argument) {
  if (argument === undefined) return {}
  let text = argument
  if (argument === '-') {
    const chunks = []
    let size = 0
    try {
      for await (const chunk of process.stdin) {
        size += chunk.length
        if (size > maxInputBytes) invalidArgument()
        chunks.push(chunk)
      }
      text = Buffer.concat(chunks).toString('utf8')
    } catch {
      invalidArgument()
    }
  }
  if (Buffer.byteLength(text) > maxInputBytes) invalidArgument()
  try {
    return JSON.parse(text)
  } catch {
    invalidArgument()
  }
}

function writeText(stream, text) {
  return new Promise((resolve, reject) => {
    stream.write(text, error => error ? reject(error) : resolve())
  })
}

function writeJson(stream, value) {
  return writeText(stream, JSON.stringify(value) + '\n')
}

function outputOptions(command, values) {
  const { outputFields, outputFormats } = commands[command]
  const output = values.output ?? 'json'
  if (!outputFormats.includes(output)) invalidArgument()
  const fields = values.fields?.split(',')
  if (fields && (new Set(fields).size !== fields.length ||
      fields.some(field => !outputFields.includes(field)))) invalidArgument()
  return { output, fields }
}

function projectFields(result, fields, mutates) {
  if (!fields) return result
  const select = row => {
    // A field mask must not hide recovery instructions or partial-success warnings.
    const essential = mutates ? ['status', 'promptId', 'recovery', 'warnings', 'tagWarnings', 'note', 'notes', 'stopped'] : []
    if (mutates && (row.status === 'partial' || row.outstanding > 0)) essential.push('cells')
    const selected = new Set([...fields, ...essential.filter(key => Object.hasOwn(row, key))])
    return Object.fromEntries([...selected].map(field => [field, row[field]]))
  }
  return Array.isArray(result) ? result.map(select) : select(result)
}

async function main() {
  const { positionals, values } = parseCommandLine()
  const command = positionals.join('.')
  const hasOutputControls = values.fields !== undefined || values.output !== undefined
  const hasMutationControls = values['dry-run'] !== undefined || values.confirm !== undefined
  if (positionals[0] === 'schema') {
    if (positionals.length > 2) invalidArgument('Use schema with a single dotted command name, for example schema vfx.compile.')
    if (values['base-url'] !== undefined ||
        values.json !== undefined || hasOutputControls || hasMutationControls) invalidArgument()
    if (values.help) {
      if (positionals.length === 2) describe(positionals[1])
      await writeText(process.stdout, usage)
      return
    }
    await writeJson(process.stdout, describe(positionals[1]))
    return
  }
  // Operations use separate words, while schema inspection uses dotted names.
  if (positionals.length && (!Object.hasOwn(commands, command) || positionals.join(' ') !== command.replace('.', ' '))) {
    if (command === 'assets.import') {
      invalidArgument('Use assets upload for a local file in a project or assets import-library for imports into the global library.')
    }
    invalidArgument('Unknown command. Run --help to list commands as separate words or schema for dotted command names.')
  }
  if (values.help || positionals.length === 0) {
    if (values.json !== undefined || hasOutputControls || hasMutationControls) invalidArgument()
    await writeText(process.stdout, usage)
    return
  }
  const definition = commands[command]
  if (definition.localOnly && values['base-url'] !== undefined) {
    invalidArgument(`${command} uses dataRoot in --json to select the local workspace. Remove --base-url.`)
  }
  const dryRun = values['dry-run'] === true
  const confirm = values.confirm === true
  if (dryRun && !definition.mutates) {
    invalidArgument(`--dry-run applies to mutations. ${command} is read-only. Remove --dry-run.`)
  }
  if (confirm && !definition.destructive) {
    invalidArgument(`--confirm applies to destructive operations. Remove --confirm from ${command}.`)
  }
  let input = validateInput(command, await inputFrom(values.json), { dryRun, confirm })
  const destructive = definition.isDestructive?.(input) ?? definition.destructive
  if (confirm && !destructive) {
    invalidArgument(`The selected ${command} operation is non-destructive. Remove --confirm. ${definition.confirmation ?? ''}`.trim())
  }
  const { output, fields } = outputOptions(command, values)
  if (dryRun && (fields || output !== 'json')) invalidArgument()
  if (definition.prepare) input = await definition.prepare(input)
  if (dryRun) {
    await writeJson(process.stdout, {
      operation: command, validated: true, mutates: definition.mutates,
      destructive, sideEffect: definition.sideEffect,
      backendChecks: 'unverified',
    })
    return
  }
  const studio = definition.offline || definition.offlineWhen?.(input) ? undefined : await Studio.connect({ baseUrl: values['base-url'] }).catch(error => {
    if (values['base-url'] !== undefined && error instanceof StudioError && error.code === 'INVALID_ARGUMENT') {
      invalidArgument()
    }
    throw error
  })
  mutationStarted = definition.mutates
  const result = projectFields(await definition.run(studio, input), fields, definition.mutates)
  if (output === 'ndjson') {
    for (const row of result) await writeJson(process.stdout, row)
  } else {
    await writeJson(process.stdout, result)
  }
}

function errorExitCode(error) {
  if (['INVALID_ARGUMENT', 'ACCESS_DENIED', 'NOT_FOUND', 'ABORTED', 'WORKFLOW_FAILED', 'PROVIDER_FAILED',
    'LOCAL_TOOL_FAILED', 'FILE_EXISTS', 'BATCH_BUSY', 'BACKEND_BUSY', 'PORT_IN_USE', 'BACKEND_NOT_OWNED'].includes(error.code)) return 1
  if (error.code === 'HTTP_ERROR' && error.status !== 408 && error.status !== 429 && error.status < 500) return 1
  return 2
}

// Write callbacks handle failures; retain listeners for the subsequent error events.
process.stdout.on('error', () => {})
process.stderr.on('error', () => {})

try {
  await main()
} catch (error) {
  const details = error instanceof StudioError
    ? { code: error.code, operation: error.operation, message: error.message, status: error.status,
      promptId: error.promptId, recovery: error.recovery, issues: error.issues, logPath: error.logPath }
    : { code: 'INTERNAL_ERROR', operation: 'cli', message: 'Studio CLI failed' }
  process.exitCode = errorExitCode(details)
  if (mutationStarted && process.exitCode === 2) details.retrySafe = false
  try {
    await writeJson(process.stderr, details)
  } catch {
    process.exitCode = 2
  }
}
