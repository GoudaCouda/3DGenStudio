import { collectOperations, parseOperationInput, operationSchema, createCliApi } from './shared-operations.js'
import { StudioError } from './studio.js'

export function sharedCommands(register, idFields = []) {
  const definitions = collectOperations(register)
  return (name, options = {}) => {
    const definition = definitions[name]
    const mutates = options.mutates ?? (definition.annotations?.readOnlyHint !== true)
    const alwaysDestructive = definition.annotations?.destructiveHint === true
    const destructive = alwaysDestructive || Boolean(options.isDestructive)
    const isDestructive = options.isDestructive ?? (() => alwaysDestructive)
    let schema = definition.schema
    for (const key of idFields) {
      if (!schema.shape[key]) continue
      const original = schema.shape[key]
      const optional = original.isOptional()
      const positiveId = (optional ? original.unwrap() : original).min(1).max(Number.MAX_SAFE_INTEGER)
      schema = schema.extend({ [key]: optional ? positiveId.optional().describe(original.description) : positiveId })
    }
    const takesConfirmation = destructive && Object.hasOwn(schema.shape, 'confirm')
    if (takesConfirmation) schema = schema.omit({ confirm: true })
    if (options.schema) schema = options.schema(schema)
    const validate = (input, flags) => {
      try {
        const validated = parseOperationInput({ ...definition, schema }, input)
        if (isDestructive(validated) && !flags?.confirm && !flags?.dryRun) throw new StudioError('INVALID_ARGUMENT', 'cli')
        options.validate?.(validated, flags)
        return validated
      } catch {
        throw new StudioError('INVALID_ARGUMENT', 'cli')
      }
    }
    return {
      inputSchema: operationSchema({ ...definition, schema }),
      outputFields: options.outputFields ?? [],
      outputFormats: options.outputFormats ?? ['json'],
      mutates, destructive, isDestructive, offline: options.offline, offlineWhen: options.offlineWhen,
      confirmation: options.confirmation,
      description: options.description ?? definition.description,
      sideEffect: options.sideEffect,
      validate,
      async run(studio, input) {
        const execute = async (rawInput, context) => {
          const api = studio ? createCliApi(studio.origin, { writeTimeoutMs: options.writeTimeoutMs }) : undefined
          const operation = collectOperations(register, api)[name]
          return operation.operation(parseOperationInput(operation, takesConfirmation ? { ...rawInput, confirm: true } : rawInput), context)
        }
        return options.run ? options.run(studio, input, execute) : execute(input)
      },
    }
  }
}
