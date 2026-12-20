import { setTimeout } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'

import discover from '../src/index'
import { getTestBaseConfig } from './setup/config'

interface EchoedRequest {
  method: string
  body: string
  contentType: string | null
}

async function probeEcho(body: unknown, headers?: Record<string, string>) {
  const { baseUrl, outputDir } = getTestBaseConfig()

  let echoed: EchoedRequest | undefined

  await discover({
    baseUrl,
    outputDir,
    headers,
    probes: {
      post: {
        '/echo': { body },
      },
    },
    hooks: {
      'probe:response': (_method, _path, _probeConfig, response) => {
        echoed = JSON.parse(response) as EchoedRequest
      },
    },
  })

  return echoed!
}

describe('probe request bodies', () => {
  it('should send object bodies as JSON', async () => {
    const echoed = await probeEcho({ title: 'New Todo', completed: false })

    expect(echoed.body).toBe('{"title":"New Todo","completed":false}')
    expect(echoed.contentType).toBe('application/json')
  })

  it('should send array bodies as JSON', async () => {
    const echoed = await probeEcho([
      { id: 1 },
      { id: 2 },
    ])

    expect(echoed.body).toBe('[{"id":1},{"id":2}]')
    expect(echoed.contentType).toBe('application/json')
  })

  it('should pass string bodies through untouched', async () => {
    const echoed = await probeEcho('raw-payload')

    expect(echoed.body).toBe('raw-payload')
    expect(echoed.contentType).toBe('text/plain;charset=UTF-8')
  })

  it('should not override an explicitly configured content type', async () => {
    const echoed = await probeEcho({ a: 1 }, { 'Content-Type': 'application/vnd.api+json' })

    expect(echoed.body).toBe('{"a":1}')
    expect(echoed.contentType).toBe('application/vnd.api+json')
  })

  it('should send no body when none is configured', async () => {
    const echoed = await probeEcho(undefined)

    expect(echoed.body).toBe('')
  })
})

describe('probe order', () => {
  it.each([
    {
      method: 'get',
      timing: 'at the same time',
      order: [
        'request',
        'request',
        'response',
        'response',
      ],
    },
    {
      method: 'post',
      timing: 'one after another',
      order: [
        'request',
        'response',
        'request',
        'response',
      ],
    },
  ])('should run $method probes of one endpoint $timing', async ({ method, order }) => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    const seen: string[] = []

    await discover({
      baseUrl,
      outputDir,
      probes: {
        [method]: {
          '/users': [{}, {}],
        },
      },
      hooks: {
        'probe:request': () => {
          seen.push('request')
        },
        'probe:response': () => {
          seen.push('response')
        },
      },
    })

    expect(seen).toEqual(order)
  })

  it('should run all probes one after another in the configured order when sequential is set', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    const seen: string[] = []

    await discover({
      baseUrl,
      outputDir,
      sequential: true,
      probes: {
        post: {
          '/users': {},
        },
        get: {
          '/users': [{}, {}],
          '/products': {},
        },
      },
      hooks: {
        'probe:request': (method, path) => {
          seen.push(`request ${method} ${path}`)
        },
        'probe:response': (method, path) => {
          seen.push(`response ${method} ${path}`)
        },
      },
    })

    expect(seen).toEqual([
      'request post /users',
      'response post /users',
      'request get /users',
      'response get /users',
      'request get /users',
      'response get /users',
      'request get /products',
      'response get /products',
    ])
  })

  it('should keep the configured order when the first response arrives last', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    const contentTypes = ['text/first', 'text/second']

    let samples: string[] = []

    await discover({
      baseUrl,
      outputDir,
      probes: {
        get: {
          '/echo': contentTypes.map(contentType => ({
            headers: { 'Content-Type': contentType },
          })),
        },
      },
      hooks: {
        'probe:response': async (_method, _path, probeConfig) => {
          if (probeConfig.headers?.['Content-Type'] === 'text/first') {
            await setTimeout(50)
          }
        },
        'probes:completed': (_config, results) => {
          samples = results[0]!.samples
        },
      },
    })

    expect(samples.map(sample => (JSON.parse(sample) as EchoedRequest).contentType)).toEqual(contentTypes)
  })
})

describe('probe hooks', () => {
  it('should pass the resolved probe config to both request and response hooks', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    const seen: Record<string, unknown>[] = []

    await discover({
      baseUrl,
      outputDir,
      headers: { 'X-Global': 'global' },
      probes: {
        get: {
          '/users': {
            headers: { 'X-Probe': 'probe' },
          },
        },
      },
      hooks: {
        'probe:request': (_method, _path, probeConfig) => {
          seen.push(probeConfig)
        },
        'probe:response': (_method, _path, probeConfig) => {
          seen.push(probeConfig)
        },
      },
    })

    expect(seen).toHaveLength(2)

    for (const probeConfig of seen) {
      expect(probeConfig).toHaveProperty('baseUrl', baseUrl)
      expect(probeConfig).toHaveProperty('headers.X-Global', 'global')
      expect(probeConfig).toHaveProperty('headers.X-Probe', 'probe')
    }
  })
})
