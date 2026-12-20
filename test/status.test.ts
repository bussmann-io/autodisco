import { readdir, readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

import discover from '../src/index'
import { getTestBaseConfig } from './setup/config'

describe('status codes', () => {
  it('should use the status code that the API returned', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    await discover({
      baseUrl,
      outputDir,
      probes: {
        get: { '/users': {} },
        post: {
          '/users': {
            body: { name: 'Jane Doe' },
          },
        },
      },
    })

    const schemaJson = JSON.parse(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8'))

    expect(schemaJson.paths['/users'].get.responses).toEqual({
      200: { $ref: '#/components/responses/GetUsersResponse' },
    })
    expect(schemaJson.paths['/users'].post.responses).toEqual({
      201: { $ref: '#/components/responses/PostUsersResponse' },
    })
    expect(schemaJson).toHaveProperty('components.responses.PostUsersResponse.description', '201 Created')
  })

  it('should keep endpoints that answer without a body', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    await discover({
      baseUrl,
      outputDir,
      probes: {
        delete: {
          '/users/{id}': {
            params: { id: 1 },
          },
        },
        get: {
          '/users': {},
        },
      },
      generate: {
        openapi: { typescript: true },
        typescript: true,
        zod: true,
        json: true,
        markdown: true,
      },
    })

    const schemaJson = JSON.parse(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8'))

    expect(schemaJson.paths['/users/{id}'].delete.responses).toEqual({
      204: { description: '204 No Content' },
    })
    expect(Object.keys(schemaJson.components.schemas)).toEqual(['GetUsers'])

    expect(await readFile(`${outputDir}/typescript/delete/Users.ts`, 'utf-8')).toBe('export type Users = undefined;')
    expect(await readFile(`${outputDir}/zod/delete/Users.ts`, 'utf-8')).toContain('export const Users = z.undefined();')
    expect(await readdir(`${outputDir}/json`)).toEqual(['get'])
    expect(await readdir(`${outputDir}/json/get`)).toEqual(['Users.json'])
  })

  it('should describe an endpoint with the configured status codes', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    await discover({
      baseUrl,
      outputDir,
      probes: {
        get: {
          '/users': [
            {
              response: { id: 1 },
            },
            {
              response: { id: 1 },
              status: 202,
            },
            { status: 204 },
          ],
        },
      },
      generate: {
        openapi: true,
        typescript: true,
        zod: true,
        json: true,
      },
    })

    const schemaJson = JSON.parse(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8'))

    expect(schemaJson.paths['/users'].get.responses).toEqual({
      200: { $ref: '#/components/responses/GetUsersResponse' },
      202: { $ref: '#/components/responses/GetUsersResponse' },
      204: { description: '204 No Content' },
    })
    expect(schemaJson).toHaveProperty('components.responses.GetUsersResponse.description', '200 OK, 202 Accepted')
    expect(schemaJson).toHaveProperty('components.schemas.GetUsers.type', 'object')

    expect(await readFile(`${outputDir}/typescript/get/Users.ts`, 'utf-8')).toBe('export type Users = {\n  "id": number\n} | undefined;')
    expect(await readFile(`${outputDir}/zod/get/Users.ts`, 'utf-8')).toContain('}).optional();')
    expect(JSON.parse(await readFile(`${outputDir}/json/get/Users.json`, 'utf-8'))).toHaveProperty('type', 'object')
  })

  it('should list results that hooks add without status codes as 200 and default', async () => {
    const { outputDir } = getTestBaseConfig()

    await discover({
      outputDir,
      probes: {},
      hooks: {
        'probes:completed': (_config, results) => {
          results.push({
            method: 'get',
            path: '/users',
            config: {},
            samples: ['{"id":1}'],
            error: {
              config: {},
              samples: ['{"message":"Something went wrong"}'],
            },
          })
        },
      },
    })

    const schemaJson = JSON.parse(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8'))

    expect(schemaJson.paths['/users'].get.responses).toEqual({
      200: { $ref: '#/components/responses/GetUsersResponse' },
      default: { $ref: '#/components/responses/GetUsersErrorResponse' },
    })
    expect(schemaJson).toHaveProperty('components.schemas.GetUsers.type', 'object')
    expect(schemaJson).toHaveProperty('components.schemas.GetUsersError.type', 'object')
  })

  it.each([199, 300, 399, 600])('should reject %i as the status of a configured response', async (status) => {
    const { outputDir } = getTestBaseConfig()

    await expect(discover({
      outputDir,
      probes: {
        get: {
          '/users': { response: [], status },
        },
      },
    })).rejects.toThrow(/Only success codes \(200-299\) and error codes \(400-599\)/)
  })
})
