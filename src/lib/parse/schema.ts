import type { ProbeResult, SchemaResult } from '../../types'
import type { ParsedDiscoverConfig, ProbeConfig } from '../config'

import { z } from 'zod'

import { buildAST } from '../generate/ast/builder'

interface InferOptions {
  discriminators?: string[] | boolean
}

const nullSchema = z.null()
const stringSchema = z.string()
const numberSchema = z.number()
const booleanSchema = z.boolean()

/**
 * Checks if a Zod schema is an optional schema (ZodOptional)
 *
 * @param schema The Zod schema to check
 *
 * @returns True if the schema is a ZodOptional, false otherwise
 */
function isOptionalSchema(schema: z.ZodTypeAny): schema is z.ZodOptional<any> {
  return schema instanceof z.ZodOptional
}

/**
 * Unwraps nested ZodOptional schemas to get the underlying schema
 *
 * @param schema The Zod schema to unwrap
 *
 * @returns The unwrapped Zod schema
 */
function unwrapOptionalSchema(schema: z.ZodTypeAny): z.ZodTypeAny {
  let current = schema

  while (isOptionalSchema(current)) {
    current = current._zod.def.innerType as z.ZodTypeAny
  }

  return current
}

/**
 * Flattens nested ZodUnion schemas into a single array of member schemas
 *
 * @param schema The Zod schema to flatten
 *
 * @returns An array of Zod schemas representing the flattened union members
 */
function flattenUnionMembers(schema: z.ZodTypeAny): z.ZodTypeAny[] {
  if (schema instanceof z.ZodUnion && !(schema instanceof z.ZodDiscriminatedUnion)) {
    return schema._zod.def.options.flatMap(option => flattenUnionMembers(option as z.ZodTypeAny))
  }

  return [schema]
}

/**
 * Deduplicates an array of Zod schemas by their structural content
 *
 * @param schemas Array of Zod schemas to deduplicate
 *
 * @returns Array of unique Zod schemas
 */
function dedupeSchemas(schemas: z.ZodTypeAny[]): z.ZodTypeAny[] {
  const seen = new Map<string, z.ZodTypeAny>()

  for (const schema of schemas) {
    const key = JSON.stringify(buildAST(schema))
    if (!seen.has(key)) {
      seen.set(key, schema)
    }
  }

  return Array.from(seen.values())
}

/**
 * Merges multiple Zod schemas into one
 *
 * @param schemas Array of Zod schemas to merge
 *
 * @returns Merged Zod schema
 *
 * @example
 * ```typescript
 * const schema1 = z.object({ a: z.string(), b: z.object({ foo: z.string() }), c: z.number() });
 * const schema2 = z.object({ a: z.string(), b: z.object({ foo: z.string(), bar: z.string() }) });
 *
 * const mergedSchema = mergeSchemas([schema1, schema2]);
 *
 * // Resulting schema will be:
 * // z.object({
 * //   a: z.string(),
 * //   b: z.object({ foo: z.string(), bar: z.string().optional() }),
 * //   c: z.number().optional()
 * // });
 * ```
 */
function merge(schemas: z.ZodType[]): z.ZodType {
  let members = dedupeSchemas(schemas.flatMap(flattenUnionMembers))

  const informative = members.filter(schema => !(schema instanceof z.ZodAny))

  if (informative.length > 0) {
    members = informative
  }

  if (members.length <= 1) {
    return members[0] || z.unknown()
  }

  const objectSchemas = members.filter(schema => schema instanceof z.ZodObject) as z.ZodObject<any>[]
  const arraySchemas = members.filter(schema => schema instanceof z.ZodArray) as z.ZodArray<any>[]

  const merged: z.ZodType[] = []

  for (const member of members) {
    if (member === objectSchemas[0]) {
      merged.push(mergeObjects(objectSchemas))
    }
    else if (member === arraySchemas[0]) {
      merged.push(z.array(merge(arraySchemas.map(schema => schema.element))))
    }
    else if (!(member instanceof z.ZodObject) && !(member instanceof z.ZodArray)) {
      merged.push(member)
    }
  }

  if (merged.length === 1) {
    return merged[0]!
  }

  return z.union(merged as [z.ZodType, z.ZodType, ...z.ZodType[]])
}

/**
 * Merges multiple Zod object schemas into one, marking properties missing from some objects as optional
 *
 * @param objectSchemas Array of Zod object schemas to merge
 *
 * @returns Merged Zod object schema
 */
function mergeObjects(objectSchemas: z.ZodObject<any>[]): z.ZodObject<any> {
  if (objectSchemas.length === 1) {
    return objectSchemas[0]!
  }

  const allProperties = new Map<string, { schemas: z.ZodTypeAny[], count: number }>()

  for (const schema of objectSchemas) {
    for (const [key, value] of Object.entries(schema.shape)) {
      const zodValue = value as z.ZodTypeAny
      if (!allProperties.has(key)) {
        allProperties.set(key, {
          schemas: [zodValue],
          count: 1,
        })
      }
      else {
        const prop = allProperties.get(key)!
        prop.schemas.push(zodValue)
        prop.count++
      }
    }
  }

  const mergedShape: Record<string, z.ZodTypeAny> = {}

  for (const [key, { schemas: propSchemas, count }] of allProperties) {
    const hasOptionalVariant = propSchemas.some(isOptionalSchema)
    const mergedProp = merge(propSchemas.map(unwrapOptionalSchema))

    const shouldBeOptional = count !== objectSchemas.length || hasOptionalVariant
    mergedShape[key] = shouldBeOptional
      ? mergedProp.optional()
      : mergedProp
  }

  return z.object(mergedShape)
}

/**
 * Infers a Zod object schema from a given object value
 *
 * @param value Object to infer the schema from
 *
 * @returns Inferred Zod object schema
 */
function inferObject(value: object, options?: InferOptions): z.ZodType {
  const shape: Record<string, any> = {}

  for (const [key, val] of Object.entries(value)) {
    shape[key] = inferFromValue(val, options)
  }

  return z.object(shape)
}

/**
 * Gets a score for a potential discriminator key based on its name and presence in the config
 *
 * @param key Candidate discriminator key
 * @param discriminators Optional list of preferred discriminator keys from the config
 *
 * @returns Score indicating how suitable the key is as a discriminator (higher is better)
 */
function getDiscriminatorNameScore(key: string, discriminators?: string[] | boolean): number {
  // Preferred discriminator names from config
  if (Array.isArray(discriminators) && discriminators.includes(key)) {
    return 100
  }

  // Fallback: common discriminator names (preferred if config.discriminators is true)
  if (!Array.isArray(discriminators) && discriminators && /^(?:type|kind|variant|tag|category|status)$/i.test(key)) {
    return 100
  }

  const lastWord = /[A-Z]?[a-z]+$|[A-Z]+$/.exec(key)?.[0] ?? ''

  // Keys that end with a common discriminator word (e.g. "user_type", "orderStatus", "event.type")
  if (/^(?:type|kind|variant|tag|category|status|role)$/i.test(lastWord)) {
    return 30
  }

  return 0
}

/**
 * Infers a Zod array schema from a given array of values
 *
 * @param value Array of values to infer the schema from
 *
 * @returns Array of inferred Zod schemas
 */
function inferArray(value: any[], options?: InferOptions): z.ZodArray {
  if (value.length === 0) {
    return z.array(z.any())
  }

  if (value.length === 1) {
    return z.array(inferFromValue(value[0]!, options))
  }

  const itemSchemas = value.map(item => inferFromValue(item, options))
  const uniqueSchemas = dedupeSchemas(itemSchemas)

  if (uniqueSchemas.length === 1) {
    return z.array(uniqueSchemas[0]!)
  }

  const discriminatorCandidates = new Set<string>()

  const first = value[0]
  const candidateKeys = first && typeof first === 'object' && !Array.isArray(first)
    ? Object.keys(first)
    : []

  for (const key of candidateKeys) {
    if (Array.isArray(options?.discriminators) && !options.discriminators.includes(key)) {
      continue
    }

    if (value.every(item => item && typeof item === 'object' && key in item && typeof item[key] === 'string' && item[key] !== '')) {
      discriminatorCandidates.add(key)
    }
  }

  if (options?.discriminators === false || discriminatorCandidates.size === 0) {
    return z.array(merge(uniqueSchemas))
  }

  const validDiscriminators: {
    key: string
    groupsCount: number
    repetitions: number
    schemas: [z.ZodObject<any>, ...z.ZodObject<any>[]]
    score: number
  }[] = []

  for (const discriminator of discriminatorCandidates) {
    const discriminatorNameScore = getDiscriminatorNameScore(discriminator, options?.discriminators)

    const groupedByDiscriminator = Object.groupBy(itemSchemas, (_schema, index) => value[index][discriminator])

    const groups = Object.entries(groupedByDiscriminator) as [string, z.ZodType[]][]

    if (groups.length < 2) {
      continue
    }

    const allowUniqueDiscriminator = Array.isArray(options?.discriminators) || (discriminatorNameScore > 0 && groups.length <= 10)

    // Ignore identity-like keys where every item gets its own variant, except for
    // configured keys and, in small arrays, common discriminator names (type/role/orderStatus/...).
    if (groups.length === value.length && !allowUniqueDiscriminator) {
      continue
    }

    const discriminatedSchemas: z.ZodObject<any>[] = []
    let canDiscriminate = true

    for (const [discValue, groupItemSchemas] of groups) {
      if (!groupItemSchemas.every((s: z.ZodType) => s instanceof z.ZodObject)) {
        canDiscriminate = false
        break
      }

      const merged = groupItemSchemas.length === 1
        ? groupItemSchemas[0]!
        : merge(groupItemSchemas)

      if (!(merged instanceof z.ZodObject)) {
        canDiscriminate = false
        break
      }

      discriminatedSchemas.push(merged.extend({
        [discriminator]: z.literal(discValue),
      }))
    }

    const propertySets = new Set(discriminatedSchemas.map(schema => JSON.stringify(Object.keys(schema.shape).toSorted())))
    const valuesDifferInProperties = propertySets.size === groups.length

    if (canDiscriminate && discriminatedSchemas.length >= 2 && (discriminatorNameScore >= 100 || valuesDifferInProperties)) {
      const repetitions = value.length - groups.length
      const score = discriminatorNameScore + (repetitions * 10) - groups.length

      validDiscriminators.push({
        key: discriminator,
        groupsCount: groups.length,
        repetitions,
        schemas: discriminatedSchemas as [z.ZodObject<any>, ...z.ZodObject<any>[]],
        score,
      })
    }
  }

  if (validDiscriminators.length > 0) {
    validDiscriminators.sort((a, b) => {
      if (b.score !== a.score)
        return b.score - a.score
      if (b.repetitions !== a.repetitions)
        return b.repetitions - a.repetitions
      return a.groupsCount - b.groupsCount
    })

    const best = validDiscriminators[0]!
    return z.array(z.discriminatedUnion(best.key, best.schemas))
  }

  return z.array(merge(uniqueSchemas))
}

/**
 * Recursively infers a Zod schema from a given value
 *
 * @param value Object to infer the schema from
 *
 * @returns Inferred Zod schema
 */
export function inferFromValue(value: any, options?: InferOptions): z.ZodType {
  if (value === null) {
    return nullSchema
  }

  if (Array.isArray(value)) {
    return inferArray(value, options)
  }

  if (typeof value === 'object') {
    return inferObject(value, options)
  }

  if (typeof value === 'string')
    return stringSchema
  if (typeof value === 'number')
    return numberSchema
  if (typeof value === 'boolean')
    return booleanSchema

  return z.unknown()
}

/**
 * Create runtime Zod schemas from probe results
 *
 * @param probeResults Results from probing endpoints
 * @param config Parsed discovery configuration
 *
 * @returns Array of schema results
 */
export async function parseSchemas(probeResults: ProbeResult[], config: ParsedDiscoverConfig) {
  const getBodySchema = (config: ProbeConfig) => {
    if (!config.body) {
      return undefined
    }

    return inferFromValue(config.body, { discriminators: config.discriminators })
  }

  const getResponseSchema = ({ config, samples, emptyStatuses }: Pick<ProbeResult, 'config' | 'samples' | 'emptyStatuses'>) => {
    const schema = merge(samples.map(sample => inferFromValue(JSON.parse(sample), { discriminators: config.discriminators })))

    if (!emptyStatuses?.length) {
      return schema
    }

    return samples.length > 0
      ? schema.optional()
      : z.undefined()
  }

  const schemas: SchemaResult[] = []

  for (const result of probeResults) {
    try {
      const method = result.method
      const path = result.path
      const schemaConfig = result.config
      const samples = result.samples

      await config.hooks.callHook('zod:runtime:generate', config, method, path, schemaConfig, samples)

      schemas.push({
        method,
        path,
        config: schemaConfig,
        schema: getResponseSchema(result),
        bodySchema: getBodySchema(schemaConfig),
        statuses: result.statuses,
        emptyStatuses: result.emptyStatuses,
        error: result.error && {
          schema: getResponseSchema(result.error),
          statuses: result.error.statuses,
          emptyStatuses: result.error.emptyStatuses,
        },
      })
    }
    catch (error) {
      config.logger.error(`Failed to generate runtime Zod schema for "${result.method} ${result.path}"`)
      config.logger.debug(error)
    }
  }

  await config.hooks.callHook('zod:runtime:generated', config, schemas)

  return schemas
}
