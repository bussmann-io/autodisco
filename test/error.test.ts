import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import discover from '../src/index'
import { getTestBaseConfig } from './setup/config'

describe('error types', () => {
  it('should add the configured error to every output', async () => {
    const { outputDir } = getTestBaseConfig()

    const error = { code: 500, message: 'Something went wrong' }

    await discover({
      outputDir,
      probes: {
        delete: {
          '/users/{id}': {
            params: { id: 1 },
            response: { deleted: true },
            error,
          },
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

    const read = async (path: string) => readFile(`${outputDir}/${path}`, 'utf-8')

    expect(await read('typescript/delete/Users.ts')).toBe('export type Users = {\n  "deleted": boolean\n};')
    expect(await read('typescript/delete/UsersError.ts')).toBe('export type UsersError = {\n  "code": number\n  "message": string\n};')

    const { UsersError } = await import(resolve(outputDir, 'zod/delete/UsersError.ts'))

    expect(UsersError.parse(error)).toEqual(error)
    expect(UsersError.safeParse({ deleted: true }).success).toBe(false)

    expect(JSON.parse(await read('json/delete/UsersError.json'))).toHaveProperty('properties.code.type', 'number')

    const openapi = JSON.parse(await read('openapi/schema.json'))

    expect(openapi.paths['/users/{id}'].delete.responses).toEqual({
      200: { $ref: '#/components/responses/DeleteUsersResponse' },
      default: { $ref: '#/components/responses/DeleteUsersErrorResponse' },
    })
    expect(openapi).toHaveProperty(
      [
        'components',
        'responses',
        'DeleteUsersErrorResponse',
        'content',
        'application/json',
        'schema',
        '$ref',
      ],
      '#/components/schemas/DeleteUsersError',
    )
    expect(openapi).toHaveProperty('components.schemas.DeleteUsersError.properties.message.type', 'string')

    expect(await read('openapi/types.d.ts')).toContain('default: components["responses"]["DeleteUsersErrorResponse"]')

    const markdown = await read('API.md')

    expect(markdown.slice(markdown.indexOf('##### Error Schemas'))).toContain('"code": number')
    expect(markdown).toContain('[UsersError.ts](./typescript/delete/UsersError.ts)')
  })

  it('should still send a probe that only configures an error', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    await discover({
      baseUrl,
      outputDir,
      probes: {
        get: {
          '/users': {
            error: { message: 'Something went wrong' },
          },
        },
      },
      generate: {
        typescript: true,
      },
    })

    expect(await readFile(`${outputDir}/typescript/get/Users.ts`, 'utf-8')).toContain('"email": string')
    expect(await readFile(`${outputDir}/typescript/get/UsersError.ts`, 'utf-8')).toContain('"message": string')
  })

  it('should use the top-level error for endpoints without their own error', async () => {
    const { outputDir } = getTestBaseConfig()

    await discover({
      outputDir,
      error: { message: 'Something went wrong' },
      probes: {
        get: {
          '/users': {
            response: [],
          },
          '/products': [
            {
              response: [],
            },
            {
              response: [],
              error: { code: 500 },
            },
          ],
        },
      },
      generate: {
        typescript: true,
      },
    })

    expect(await readFile(`${outputDir}/typescript/get/UsersError.ts`, 'utf-8')).toBe('export type UsersError = {\n  "message": string\n};')
    expect(await readFile(`${outputDir}/typescript/get/ProductsError.ts`, 'utf-8')).toBe('export type ProductsError = {\n  "code": number\n};')
  })

  it('should merge the errors of all probes of an endpoint, including failed ones', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    await discover({
      baseUrl,
      outputDir,
      logger: { level: -999 },
      probes: {
        get: {
          '/users/{id}': [
            {
              params: { id: 1 },
              error: { code: 500 },
            },
            {
              params: { id: 'does-not-exist' },
              error: { code: 404, resource: 'user' },
            },
          ],
        },
      },
      generate: {
        typescript: true,
      },
    })

    expect(await readFile(`${outputDir}/typescript/get/UsersError.ts`, 'utf-8')).toBe('export type UsersError = {\n  "code": number\n  "resource": string | undefined\n};')
  })

  it('should not add error types when no error is configured', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    await discover({
      baseUrl,
      outputDir,
      probes: {
        get: { '/users': {} },
      },
      generate: {
        openapi: true,
        typescript: true,
      },
    })

    expect(await readdir(`${outputDir}/typescript/get`)).toEqual(['Users.ts'])
    expect(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8')).not.toContain('Error')
    expect(await readFile(`${outputDir}/API.md`, 'utf-8')).not.toContain('Error')
  })
})
