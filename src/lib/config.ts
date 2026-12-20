import type { ConsolaOptions } from 'consola'

import type { DiscoverHooks } from '../types'

import { createConsola } from 'consola'
import { Hookable } from 'hookable'
import { z } from 'zod'

/**
 * HTTP methods supported for API probes
 */
const httpMethodSchema = z.enum([
  'get',
  'put',
  'post',
  'patch',
  'delete',
])

/**
 * HTTP headers schema
 */
const httpHeadersSchema = z.record(z.string(), z.string())

/**
 * Schema for a specific probe endpoint configuration
 */
const probeConfigSchema = z.object({
  params: z.record(z.string(), z.union([
    z.string(),
    z.number(),
    z.boolean(),
  ])).optional(),
  query: z.record(z.string(), z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.union([
      z.string(),
      z.number(),
      z.boolean(),
    ])),
  ])).optional(),
  headers: httpHeadersSchema.optional(),
  body: z.any().optional(),
  response: z.any().optional(),
  status: z.int().refine(status => (status >= 200 && status < 300) || (status >= 400 && status < 600), 'Only success codes (200-299) and error codes (400-599) are allowed.').optional(),
  discriminators: z.array(z.string()).optional().or(z.boolean()),
})

/**
 * Schema for the main discover configuration
 */
const discoverConfigSchema = z.object({
  outputDir: z.string().optional(),
  baseUrl: z.string().optional(),
  headers: httpHeadersSchema.optional(),
  error: z.object({
    response: z.any().optional(),
    status: z.int().min(400).max(599).optional(),
  }).refine(({ response, status }) => response !== undefined || status !== undefined, 'Set "response", "status" or both.').optional(),
  probes: z.partialRecord(
    httpMethodSchema,
    z.record(z.string(), z.union([
      probeConfigSchema,
      z.array(probeConfigSchema),
    ])),
  ),
  generate: z.object({
    openapi: z.object({
      typescript: z.union([
        z.boolean(),
        z.record(z.string(), z.unknown()),
      ]).optional(),
    }).or(z.boolean()).optional(),
    json: z.boolean().optional(),
    zod: z.boolean().optional(),
    markdown: z.union([
      z.boolean(),
      z.object({
        timestamp: z.boolean().optional(),
      }),
    ]).optional(),
    typescript: z.boolean().optional(),
  }).optional(),
  clear: z.boolean().optional(),
  minify: z.boolean().optional(),
  sequential: z.boolean().optional(),
  logger: z.any().transform(v => v as Partial<ConsolaOptions>).optional(),
  hooks: z.any().transform(v => v as Partial<DiscoverHooks>).optional(),
})

/**
 * Schema for discovery configuration with defaults applied
 */
export const discoverConfigSchemaWithDefaults = discoverConfigSchema.omit({
  outputDir: true,
  probes: true,
  generate: true,
  clear: true,
  logger: true,
  hooks: true,
}).extend({
  outputDir: discoverConfigSchema.shape.outputDir.default('autodisco'),
  probes: discoverConfigSchema.shape.probes.transform((probes) => {
    const transformed: Record<string, Record<string, ProbeConfig[]>> = {}

    for (const [method, endpoints] of Object.entries(probes)) {
      transformed[method] = {}

      for (const [endpoint, config] of Object.entries(endpoints)) {
        if (Array.isArray(config)) {
          transformed[method][endpoint] = config
        }
        else {
          transformed[method][endpoint] = [config]
        }

        const successes = transformed[method][endpoint].filter(({ status = 200 }) => status < 400)
        const errors = transformed[method][endpoint].filter(({ status = 200 }) => status >= 400)

        for (const probeConfigs of [successes, errors]) {
          const discriminators = probeConfigs.find(probeConfig => probeConfig.discriminators !== undefined)?.discriminators

          for (const probeConfig of probeConfigs) {
            probeConfig.discriminators ??= discriminators
          }
        }
      }
    }

    return transformed
  }),
  generate: discoverConfigSchema.shape.generate.transform((generate) => {
    return {
      openapi: typeof generate?.openapi === 'object' && typeof generate?.openapi?.typescript === 'object'
        ? { typescript: generate.openapi.typescript as Record<string, unknown> }
        : generate?.openapi,
      json: generate?.json,
      zod: generate?.zod,
      markdown: generate?.markdown,
      typescript: generate?.typescript,
    }
  }),
  clear: discoverConfigSchema.shape.clear.default(true),
  logger: discoverConfigSchema.shape.logger.transform(logger => createConsola(logger)),
  hooks: discoverConfigSchema.shape.hooks.transform((hooks) => {
    const hookable = new Hookable<DiscoverHooks>()
    if (hooks) {
      for (const [hookName, hookFn] of Object.entries(hooks)) {
        hookable.hook(hookName as keyof typeof hooks, hookFn)
      }
    }
    return hookable
  }),
})

/**
 * HTTP methods supported for API probes
 */
export type HttpMethod = z.infer<typeof httpMethodSchema>

/**
 * Endpoint probe configuration
 */
export type ProbeConfig = z.infer<typeof probeConfigSchema>

/**
 * Discovery configuration
 */
export type DiscoverConfig = z.infer<typeof discoverConfigSchema>

/**
 * Parsed discovery configuration with defaults applied
 */
export type ParsedDiscoverConfig = z.infer<typeof discoverConfigSchemaWithDefaults>
