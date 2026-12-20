import { readFile } from 'node:fs/promises'
import { setTimeout } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'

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

describe('probe query parameters', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('should send lists as repeated parameters', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    await discover({
      baseUrl,
      outputDir,
      probes: {
        get: {
          '/suggest': {
            query: {
              'ids[]': [1, 2],
            },
          },
        },
      },
    })

    expect(decodeURIComponent(String(fetchSpy.mock.calls[0]?.[0]))).toBe(`${baseUrl}/suggest?ids[]=1&ids[]=2`)
  })
})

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

describe('configured responses', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('should infer the configured response instead of sending the probe', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    await discover({
      baseUrl,
      outputDir,
      probes: {
        delete: {
          '/users/{id}': {
            params: { id: 1 },
            response: { deleted: true },
          },
        },
      },
      generate: {
        typescript: true,
      },
    })

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(await readFile(`${outputDir}/typescript/delete/Users.ts`, 'utf-8')).toContain('"deleted": boolean')
  })

  it('should merge configured and received responses of one endpoint', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    await discover({
      baseUrl,
      outputDir,
      probes: {
        get: {
          '/users/{id}': [
            {
              params: { id: 1 },
            },
            {
              params: { id: 2 },
              response: { id: 2, name: null },
            },
          ],
        },
      },
      generate: {
        typescript: true,
      },
    })

    const types = await readFile(`${outputDir}/typescript/get/Users.ts`, 'utf-8')

    expect(types).toContain('"id": number')
    expect(types).toContain('"name": (string | null)')
    expect(types).toContain('"email": string | undefined')
  })

  it('should call probe:response with an empty string for error responses', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    const responses: string[] = []

    await discover({
      baseUrl,
      outputDir,
      logger: { level: -999 },
      probes: {
        get: {
          '/users/{id}': {
            params: { id: 'not-found' },
          },
        },
      },
      hooks: {
        'probe:response': (_method, _path, _probeConfig, response) => {
          responses.push(response)
        },
      },
    })

    expect(responses).toEqual([''])
  })

  it('should use discriminators that are set on one probe for the whole endpoint', async () => {
    const { outputDir } = getTestBaseConfig()

    const events = [
      { type: 'a', event: 'x', size: 1 },
      { type: 'b', event: 'y', color: 'red' },
    ]

    await discover({
      outputDir,
      probes: {
        get: {
          '/events': [
            {
              discriminators: ['event'],
              response: events,
            },
            { response: events },
          ],
        },
      },
      generate: {
        typescript: true,
      },
    })

    const types = await readFile(`${outputDir}/typescript/get/Events.ts`, 'utf-8')

    expect(types).toContain('"event": "x"')
    expect(types).toContain('"type": string')
  })
})
