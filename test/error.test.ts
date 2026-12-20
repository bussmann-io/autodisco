import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import discover from '../src/index'
import { getTestBaseConfig } from './setup/config'

describe('error types', () => {
  it('should add a described error to every output', async () => {
    const { outputDir } = getTestBaseConfig()

    const error = { code: 500, message: 'Something went wrong' }

    await discover({
      outputDir,
      probes: {
        delete: {
          '/users/{id}': [
            {
              params: { id: 1 },
              response: { deleted: true },
            },
            {
              response: error,
              status: 500,
            },
          ],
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
      500: { $ref: '#/components/responses/DeleteUsersErrorResponse' },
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
    expect(openapi).toHaveProperty('components.responses.DeleteUsersErrorResponse.description', '500 Internal Server Error')
    expect(openapi).toHaveProperty('components.schemas.DeleteUsersError.properties.message.type', 'string')

    expect(await read('openapi/types.d.ts')).toContain('500: components["responses"]["DeleteUsersErrorResponse"]')

    const markdown = await read('API.md')

    expect(markdown.slice(markdown.indexOf('##### Error Schemas'))).toContain('"code": number')
    expect(markdown).toContain('[UsersError.ts](./typescript/delete/UsersError.ts)')
  })

  it('should still send the other probes of an endpoint that describes an error', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    await discover({
      baseUrl,
      outputDir,
      probes: {
        get: {
          '/users': [
            {},
            {
              response: { message: 'Not found' },
              status: 404,
            },
          ],
        },
      },
      generate: {
        typescript: true,
      },
    })

    expect(await readFile(`${outputDir}/typescript/get/Users.ts`, 'utf-8')).toContain('"email": string')
    expect(await readFile(`${outputDir}/typescript/get/UsersError.ts`, 'utf-8')).toBe('export type UsersError = {\n  "message": string\n};')
  })

  it('should use the error responses of the API', async () => {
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
              params: { id: 'not-found' },
            },
          ],
        },
      },
      generate: {
        openapi: true,
        typescript: true,
      },
    })

    const openapi = JSON.parse(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8'))

    expect(openapi.paths['/users/{id}'].get.responses).toEqual({
      200: { $ref: '#/components/responses/GetUsersResponse' },
      404: { $ref: '#/components/responses/GetUsersErrorResponse' },
    })
    expect(openapi.paths['/users/{id}'].get.parameters[0].schema).toEqual({ type: 'number' })
    expect(await readFile(`${outputDir}/typescript/get/UsersError.ts`, 'utf-8')).toBe('export type UsersError = {\n  "error": string\n};')
  })

  it('should combine the error responses of the API with the configured errors', async () => {
    const { baseUrl, outputDir } = getTestBaseConfig()

    await discover({
      baseUrl,
      outputDir,
      error: {
        response: { message: 'Something went wrong' },
        status: 404,
      },
      probes: {
        get: {
          '/users/{id}': [
            {
              params: { id: 1 },
            },
            {
              response: [
                { event: 'name', expected: 'string' },
                { event: 'age', minimum: 18 },
              ],
              status: 422,
              discriminators: ['event'],
            },
            {
              params: { id: 'not-found' },
            },
          ],
        },
      },
      generate: {
        openapi: true,
        typescript: true,
      },
    })

    const openapi = JSON.parse(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8'))
    const usersError = await readFile(`${outputDir}/typescript/get/UsersError.ts`, 'utf-8')

    expect(Object.keys(openapi.paths['/users/{id}'].get.responses)).toEqual(['200', '404', '422'])
    expect(usersError).toContain('"event": "name"')
    expect(usersError).toContain('"error": string')
    expect(usersError).not.toContain('"message"')
  })

  it('should type error responses without a body as undefined', async () => {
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
              params: { id: 'no-access' },
            },
          ],
        },
      },
      generate: {
        openapi: true,
        typescript: true,
      },
    })

    const openapi = JSON.parse(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8'))

    expect(openapi.paths['/users/{id}'].get.responses).toEqual({
      200: { $ref: '#/components/responses/GetUsersResponse' },
      401: { description: '401 Unauthorized' },
    })
    expect(await readFile(`${outputDir}/typescript/get/UsersError.ts`, 'utf-8')).toBe('export type UsersError = undefined;')
  })

  it('should ignore error pages and redirects', async () => {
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
              params: { id: 'error-page' },
            },
            {
              params: { id: 'not-modified' },
            },
          ],
        },
      },
      generate: {
        openapi: true,
        typescript: true,
      },
    })

    const openapi = JSON.parse(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8'))

    expect(Object.keys(openapi.paths['/users/{id}'].get.responses)).toEqual(['200'])
    expect(await readFile(`${outputDir}/typescript/get/Users.ts`, 'utf-8')).not.toContain('undefined')
    expect(await readdir(`${outputDir}/typescript/get`)).toEqual(['Users.ts'])
  })

  it('should combine all errors of an endpoint', async () => {
    const { outputDir } = getTestBaseConfig()

    await discover({
      outputDir,
      probes: {
        get: {
          '/users': [
            { response: [] },
            {
              response: { code: 404, resource: 'user' },
              status: 404,
            },
            {
              response: { code: 500 },
              status: 500,
            },
          ],
        },
      },
      generate: {
        openapi: true,
        typescript: true,
      },
    })

    const openapi = JSON.parse(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8'))

    expect(openapi.paths['/users'].get.responses).toEqual({
      200: { $ref: '#/components/responses/GetUsersResponse' },
      404: { $ref: '#/components/responses/GetUsersErrorResponse' },
      500: { $ref: '#/components/responses/GetUsersErrorResponse' },
    })
    expect(openapi).toHaveProperty('components.responses.GetUsersErrorResponse.description', '404 Not Found, 500 Internal Server Error')
    expect(await readFile(`${outputDir}/typescript/get/UsersError.ts`, 'utf-8')).toBe('export type UsersError = {\n  "code": number\n  "resource": string | undefined\n};')
  })

  it('should use the top-level error for all codes that an endpoint does not describe', async () => {
    const { outputDir } = getTestBaseConfig()

    await discover({
      outputDir,
      error: {
        response: { message: 'Something went wrong' },
      },
      probes: {
        get: {
          '/users': { response: [] },
          '/products': [
            { response: [] },
            {
              response: { message: 'Not found', resource: 'product' },
              status: 404,
            },
          ],
        },
      },
      generate: {
        openapi: true,
        typescript: true,
      },
    })

    const openapi = JSON.parse(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8'))

    expect(openapi.paths['/users'].get.responses).toEqual({
      200: { $ref: '#/components/responses/GetUsersResponse' },
      default: { $ref: '#/components/responses/GetUsersErrorResponse' },
    })
    expect(openapi.paths['/products'].get.responses).toEqual({
      200: { $ref: '#/components/responses/GetProductsResponse' },
      404: { $ref: '#/components/responses/GetProductsErrorResponse' },
      default: { $ref: '#/components/responses/GetProductsErrorResponse' },
    })
    expect(openapi).toHaveProperty('components.responses.GetUsersErrorResponse.description', 'Error')
    expect(openapi).toHaveProperty('components.responses.GetProductsErrorResponse.description', '404 Not Found, Error')

    expect(await readFile(`${outputDir}/typescript/get/UsersError.ts`, 'utf-8')).toBe('export type UsersError = {\n  "message": string\n};')
    expect(await readFile(`${outputDir}/typescript/get/ProductsError.ts`, 'utf-8')).toBe('export type ProductsError = {\n  "message": string\n  "resource": string | undefined\n};')
  })

  it('should replace the top-level error when an endpoint describes the same status', async () => {
    const { outputDir } = getTestBaseConfig()

    await discover({
      outputDir,
      error: {
        response: { message: 'Something went wrong' },
        status: 500,
      },
      probes: {
        get: {
          '/users': { response: [] },
          '/products': [
            { response: [] },
            {
              response: { code: 1 },
              status: 500,
            },
          ],
        },
      },
      generate: {
        openapi: true,
        typescript: true,
      },
    })

    const openapi = JSON.parse(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8'))

    expect(Object.keys(openapi.paths['/users'].get.responses)).toEqual(['200', '500'])
    expect(Object.keys(openapi.paths['/products'].get.responses)).toEqual(['200', '500'])
    expect(await readFile(`${outputDir}/typescript/get/UsersError.ts`, 'utf-8')).toBe('export type UsersError = {\n  "message": string\n};')
    expect(await readFile(`${outputDir}/typescript/get/ProductsError.ts`, 'utf-8')).toBe('export type ProductsError = {\n  "code": number\n};')
  })

  it('should type errors without a body as undefined', async () => {
    const { outputDir } = getTestBaseConfig()

    await discover({
      outputDir,
      error: { status: 401 },
      probes: {
        get: {
          '/users': { response: [] },
          '/products': [
            { response: [] },
            {
              response: { message: 'Not found' },
              status: 404,
            },
          ],
        },
      },
      generate: {
        openapi: true,
        typescript: true,
        json: true,
      },
    })

    const openapi = JSON.parse(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8'))

    expect(openapi.paths['/users'].get.responses).toEqual({
      200: { $ref: '#/components/responses/GetUsersResponse' },
      401: { description: '401 Unauthorized' },
    })
    expect(openapi.paths['/products'].get.responses).toEqual({
      200: { $ref: '#/components/responses/GetProductsResponse' },
      401: { description: '401 Unauthorized' },
      404: { $ref: '#/components/responses/GetProductsErrorResponse' },
    })
    expect(Object.keys(openapi.components.schemas).sort()).toEqual(['GetProducts', 'GetProductsError', 'GetUsers'])

    expect(await readFile(`${outputDir}/typescript/get/UsersError.ts`, 'utf-8')).toBe('export type UsersError = undefined;')
    expect(await readFile(`${outputDir}/typescript/get/ProductsError.ts`, 'utf-8')).toBe('export type ProductsError = {\n  "message": string\n} | undefined;')
    expect((await readdir(`${outputDir}/json/get`)).sort()).toEqual(['Products.json', 'ProductsError.json', 'Users.json'])
  })

  it('should not use the request and the discriminators of an error for other types', async () => {
    const { outputDir } = getTestBaseConfig()

    await discover({
      outputDir,
      probes: {
        post: {
          '/users': [
            {
              body: { name: 'Jane Doe' },
              response: [
                { kind: 'person', age: 30 },
                { kind: 'company', employees: 5 },
              ],
            },
            {
              body: { name: 1 },
              response: [
                { event: 'name', expected: 'string' },
                { event: 'age', minimum: 18 },
              ],
              status: 422,
              discriminators: ['event'],
            },
          ],
        },
      },
      generate: {
        openapi: true,
        typescript: true,
      },
    })

    const openapi = JSON.parse(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8'))

    expect(openapi).toHaveProperty('components.schemas.PostUsersRequestBody.properties.name.type', 'string')
    expect(await readFile(`${outputDir}/typescript/post/Users.ts`, 'utf-8')).toContain('"kind": "person"')
    expect(await readFile(`${outputDir}/typescript/post/UsersError.ts`, 'utf-8')).toContain('"event": "name"')
  })

  it('should detect discriminators in the top-level error', async () => {
    const { outputDir } = getTestBaseConfig()

    await discover({
      outputDir,
      error: {
        response: [
          { type: 'required', field: 'name' },
          { type: 'invalid', field: 'age' },
          { type: 'conflict', resource: 'user' },
        ],
      },
      probes: {
        get: {
          '/users': { response: [] },
          '/products': [
            { response: [] },
            {
              response: [
                { event: 'name', expected: 'string' },
                { event: 'age', minimum: 18 },
              ],
              status: 422,
              discriminators: ['event'],
            },
          ],
        },
      },
      generate: {
        typescript: true,
      },
    })

    expect(await readFile(`${outputDir}/typescript/get/UsersError.ts`, 'utf-8')).toContain('"type": "required"')
    expect(await readFile(`${outputDir}/typescript/get/ProductsError.ts`, 'utf-8')).toContain('"event": "name"')
  })

  it('should leave out endpoints that only describe an error', async () => {
    const { outputDir } = getTestBaseConfig()

    await discover({
      outputDir,
      logger: { level: -999 },
      probes: {
        get: {
          '/users': { response: [] },
          '/products': {
            response: { message: 'Not found' },
            status: 404,
          },
        },
      },
    })

    const openapi = JSON.parse(await readFile(`${outputDir}/openapi/schema.json`, 'utf-8'))

    expect(Object.keys(openapi.paths)).toEqual(['/users'])
  })

  it.each([
    { error: {}, message: /Set \\"response\\", \\"status\\" or both/ },
    {
      error: { status: 200 },
      message: /expected number to be >=400/,
    },
  ])('should reject $error as the top-level error', async ({ error, message }) => {
    const { outputDir } = getTestBaseConfig()

    await expect(discover({ outputDir, error, probes: {} })).rejects.toThrow(message)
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
