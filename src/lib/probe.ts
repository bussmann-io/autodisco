import type { ProbeResult, ResponseStatus } from '../types'
import type { HttpMethod, ParsedDiscoverConfig, ProbeConfig } from './config'

import { defu } from 'defu'
import { joinURL } from 'ufo'

import { resolvePath } from '../helpers/path'

/**
 * Serialize a configured request body.
 *
 * @param body Configured request body
 * @param headers Configured request headers
 *
 * @returns The serialized body and the headers to send it with
 */
function serializeBody(body: unknown, headers: Record<string, string> = {}) {
  if (body === undefined || body === null) {
    return { body: undefined, headers }
  }

  if (
    typeof body === 'string'
    || body instanceof FormData
    || body instanceof URLSearchParams
    || body instanceof Blob
    || body instanceof ArrayBuffer
    || body instanceof ReadableStream
  ) {
    return { body, headers }
  }

  if (ArrayBuffer.isView(body)) {
    return { body: body as Uint8Array, headers }
  }

  const hasContentType = Object.keys(headers).some(header => header.toLowerCase() === 'content-type')

  return {
    body: JSON.stringify(body),
    headers: hasContentType
      ? headers
      : { ...headers, 'Content-Type': 'application/json' },
  }
}

/**
 * Create probes for all endpoints defined in the configuration
 *
 * @param config Parsed discovery configuration
 *
 * @returns Array of promises for probe results
 */
async function createProbes(config: ParsedDiscoverConfig) {
  async function probe(method: HttpMethod, path: string, probeConfig: ProbeResult['config']) {
    if (probeConfig.response !== undefined || probeConfig.status !== undefined) {
      return {
        config: probeConfig,
        status: probeConfig.status ?? 200,
        body: JSON.stringify(probeConfig.response) ?? '',
      }
    }

    const parsedProbeConfig = {
      baseUrl: config.baseUrl,

      ...probeConfig,

      headers: {
        ...config.headers,
        ...probeConfig.headers,
      },
    }

    await config.hooks.callHook('probe:request', method, path, parsedProbeConfig)

    const { body, headers } = serializeBody(parsedProbeConfig.body, parsedProbeConfig.headers)

    const response = await fetch(joinURL(parsedProbeConfig.baseUrl ?? '', resolvePath(path, parsedProbeConfig)), {
      method,
      ...(body !== undefined
        ? { body }
        : {}),
      ...(Object.keys(headers).length > 0
        ? { headers }
        : {}),
    }).then(async (response) => {
      if (response.ok) {
        config.logger.debug(
          `Received success response fetching "${method} ${path}": ${response.statusText}`,
        )
      }
      else {
        config.logger.warn(
          `Received error response fetching "${method} ${path}": ${response.status} ${response.statusText}`,
        )
      }

      return { ok: response.ok, status: response.status, body: await response.text() }
    }).catch((error) => {
      config.logger.error(`Network error fetching "${method} ${path}"`)
      config.logger.debug(error)
      return { ok: false, status: undefined, body: '' }
    })

    await config.hooks.callHook('probe:response', method, path, parsedProbeConfig, response.ok ? response.body : '')

    return { config: probeConfig, ...response }
  }

  async function create(method: HttpMethod, path: string, probeConfigs: (ProbeConfig & { baseUrl?: string })[]) {
    const results: Awaited<ReturnType<typeof probe>>[] = []

    if (method === 'get' && !config.sequential) {
      results.push(...await Promise.all(probeConfigs.map(async probeConfig => probe(method, path, probeConfig))))
    }
    else {
      for (const probeConfig of probeConfigs) {
        results.push(await probe(method, path, probeConfig))
      }
    }

    return {
      method,
      path,
      results: results.filter(result => result.status !== undefined),
    }
  }

  const probes: ReturnType<typeof create>[] = []

  for (const [method, endpoints] of Object.entries(config.probes)) {
    for (const [path, probeConfigs] of Object.entries(endpoints)) {
      const endpoint = create(method as HttpMethod, path, probeConfigs)

      probes.push(endpoint)

      if (config.sequential) {
        await endpoint
      }
    }
  }

  return probes
}

function isJson(body: string) {
  try {
    JSON.parse(body)
    return true
  }
  catch {
    return false
  }
}

function collectSamples(results: { config: ProbeConfig, status: ResponseStatus, body: string }[]) {
  const withBody = results.filter(({ body }) => body.length > 0)
  const withoutBody = results.filter(({ body }) => body.length === 0)

  return {
    config: results.reduce((acc, curr) => defu(curr.config, acc), { discriminators: true } as ProbeConfig),
    samples: withBody.map(({ body }) => body),
    statuses: [
      ...new Set(withBody.map(({ status }) => status)),
    ],
    emptyStatuses: [
      ...new Set(withoutBody.map(({ status }) => status)),
    ],
  }
}

/**
 * Probe all endpoints defined in the configuration
 *
 * @param config Parsed discovery configuration
 *
 * @returns Array of probe results
 */
export async function probeEndpoints(config: ParsedDiscoverConfig) {
  const probes = await createProbes(config)

  const defaultError = config.error && {
    config: {},
    status: config.error.status ?? 'default' as const,
    body: JSON.stringify(config.error.response) ?? '',
  }

  return Promise.all(probes).then(probeResults => probeResults.flatMap(({ method, path, results }) => {
    const successes = results.filter(({ status }) => status < 300)

    if (successes.length === 0) {
      config.logger.error(`Did not receive any valid probe responses for "${method} ${path}"`)

      return []
    }

    const ownErrors = results.filter(({ status, body }) => status >= 400 && (body.length === 0 || isJson(body)))
    const errors = defaultError && !ownErrors.some(({ status }) => status === defaultError.status)
      ? [...ownErrors, defaultError]
      : ownErrors

    return {
      method,
      path,
      ...collectSamples(successes),
      error: errors.length > 0
        ? collectSamples(errors)
        : undefined,
    }
  }))
}
