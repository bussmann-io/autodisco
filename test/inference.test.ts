import { describe, expect, it } from 'vitest'

import { discoverConfigSchemaWithDefaults } from '../src/lib/config'
import { parseSchemas } from '../src/lib/parse/schema'

const config = discoverConfigSchemaWithDefaults.parse({ probes: {} })

/**
 * Infer the runtime schema of an endpoint from the response samples it returned
 *
 * @param samples Parsed response bodies, one per probe of the endpoint
 *
 * @returns The inferred schema, or undefined if inference failed
 */
async function inferSchema(...samples: unknown[]) {
  const [result] = await parseSchemas([
    {
      method: 'get',
      path: '/sample',
      config: { discriminators: true },
      samples: samples.map(sample => JSON.stringify(sample)),
    },
  ], config)

  return result?.schema
}

describe('schema inference', () => {
  // Parsing a sample must give the sample back unchanged: a dropped element type
  // makes parsing throw, and a dropped object property gets stripped from the result.
  // Each schema must also reject a value of an unrelated type, so a catch-all
  // schema such as z.unknown() does not count as a fix.
  describe('arrays with mixed element types', () => {
    it.each([
      {
        sample: ['a', null],
        rejects: [1],
      },
      {
        sample: [
          { a: 1 },
          2,
        ],
        rejects: ['a'],
      },
      {
        sample: [
          { a: 1 },
          null,
        ],
        rejects: ['a'],
      },
      {
        sample: [1, 'a'],
        rejects: [true],
      },
      {
        sample: [
          [1],
          ['a'],
        ],
        rejects: [
          [true],
        ],
      },
      {
        sample: [
          {
            tags: ['a'],
          },
          {
            tags: [1],
          },
        ],
        rejects: [
          {
            tags: [true],
          },
        ],
      },
    ])('should infer a schema that accepts $sample', async ({ sample, rejects }) => {
      const schema = await inferSchema(sample)

      expect(schema).toBeDefined()
      expect(schema!.parse(sample)).toEqual(sample)
      expect(schema!.safeParse(rejects).success).toBe(false)
    })
  })

  describe('arrays that start with null', () => {
    it.each([
      {
        sample: [null, 'a'],
        rejects: [1],
      },
      {
        sample: [
          null,
          { a: 1 },
        ],
        rejects: ['a'],
      },
      {
        sample: {
          items: [null, 'a'],
        },
        rejects: {
          items: [1],
        },
      },
    ])('should infer a schema that accepts $sample', async ({ sample, rejects }) => {
      const schema = await inferSchema(sample)

      expect(schema).toBeDefined()
      expect(schema!.parse(sample)).toEqual(sample)
      expect(schema!.safeParse(rejects).success).toBe(false)
    })
  })

  describe('deeply nested arrays', () => {
    it('should infer arrays nested 20 levels deep', async () => {
      const nest = (depth: number): unknown[] => depth === 0
        ? []
        : [
            {
              kind: 'folder',
              items: nest(depth - 1),
            },
            { kind: 'folder', items: [] },
            { kind: 'file' },
          ]

      const sample = nest(20)
      const schema = await inferSchema(sample)

      expect(schema).toBeDefined()
      expect(schema!.parse(sample)).toEqual(sample)
    })
  })

  describe('arrays with several text properties', () => {
    it('should only narrow the discriminator to literal values', async () => {
      const schema = await inferSchema([
        { owner: 'x', type: 'a', size: 1 },
        { owner: 'y', type: 'b' },
        { owner: 'y', type: 'b' },
      ])

      expect(schema).toBeDefined()
      expect(schema!.safeParse([
        { owner: 'z', type: 'a', size: 3 },
      ]).success).toBe(true)
      expect(schema!.safeParse([
        { owner: 'x', type: 'c', size: 3 },
      ]).success).toBe(false)
    })
  })

  describe('discriminator selection', () => {
    it('should split by a text property when each value has its own properties', async () => {
      const schema = await inferSchema([
        { event: 'login', user: 1 },
        { event: 'login', user: null },
        { event: 'logout', reason: 'timeout' },
      ])

      expect(schema).toBeDefined()
      expect(schema!.safeParse([
        { event: 'signup', user: 1 },
      ]).success).toBe(false)
    })

    it.each([
      'title',
      'percentage',
      'categoryName',
      'orderStatus',
      'role',
    ])('should not split by "%s" when its values share the same properties', async (key) => {
      const schema = await inferSchema([
        { [key]: 'a', price: 1 },
        { [key]: 'a', price: null },
        { [key]: 'b', price: 1 },
      ])

      expect(schema).toBeDefined()
      expect(schema!.safeParse([
        { [key]: 'c', price: 1 },
      ]).success).toBe(true)
    })

    it.each([
      'role',
      'orderStatus',
      'event_type',
    ])('should split by "%s" when every item has a different value with its own properties', async (key) => {
      const schema = await inferSchema([
        { name: 'x', [key]: 'a' },
        { name: 'y', [key]: 'b', size: 1 },
        { name: 'z', [key]: 'c', color: 'red' },
      ])

      expect(schema).toBeDefined()
      expect(schema!.safeParse([
        { name: 'other', [key]: 'a' },
      ]).success).toBe(true)
      expect(schema!.safeParse([
        { name: 'x', [key]: 'd' },
      ]).success).toBe(false)
    })

    it.each([
      'name',
      'percentage',
      'categoryName',
    ])('should not split by "%s" when every item has a different value', async (key) => {
      const schema = await inferSchema([
        { [key]: 'a' },
        { [key]: 'b', size: 1 },
      ])

      expect(schema).toBeDefined()
      expect(schema!.safeParse([
        { [key]: 'c' },
      ]).success).toBe(true)
    })

    it('should not split lists of more than 10 items when every item has a different value', async () => {
      const schema = await inferSchema(Array.from({ length: 11 }, (_, index) => ({
        role: `role-${index}`,
        [`property-${index}`]: index,
      })))

      expect(schema).toBeDefined()
      expect(schema!.safeParse([
        { role: 'other' },
      ]).success).toBe(true)
    })

    it('should split by values that are named like built-in object properties', async () => {
      const sample = [
        { type: 'constructor', inputs: [] },
        { type: 'function', name: 'a' },
        {
          type: 'function',
          name: 'b',
          inputs: [1],
        },
      ]

      const schema = await inferSchema(sample)

      expect(schema).toBeDefined()
      expect(schema!.parse(sample)).toEqual(sample)
    })

    it.each([
      { discriminators: false },
      {
        discriminators: ['event'],
      },
    ])('should not split responses and request bodies by type with $discriminators as discriminators', async ({ discriminators }) => {
      const list = [
        { type: 'a', size: 1 },
        { type: 'a', size: 2 },
        { type: 'b', color: 'red' },
      ]

      const [result] = await parseSchemas([
        {
          method: 'post',
          path: '/sample',
          config: { discriminators, body: list },
          samples: [
            JSON.stringify(list),
          ],
        },
      ], config)

      for (const schema of [result!.schema, result!.bodySchema!]) {
        expect(schema.safeParse([
          { type: 'c', size: 1, color: 'red' },
        ]).success).toBe(true)
      }
    })

    it('should split lists of more than 10 items by a configured key when every item has a different value', async () => {
      const list = Array.from({ length: 11 }, (_, index) => ({ event: `event-${index}`, size: index }))

      const [result] = await parseSchemas([
        {
          method: 'get',
          path: '/sample',
          config: {
            discriminators: ['event'],
          },
          samples: [
            JSON.stringify([
              ...list,
              { event: 'event-11' },
            ]),
          ],
        },
      ], config)

      expect(result!.schema.safeParse([
        { event: 'event-0', size: 1 },
      ]).success).toBe(true)
      expect(result!.schema.safeParse([
        { event: 'other', size: 1 },
      ]).success).toBe(false)
    })

    it('should split by a configured key even if a common discriminator name fits better', async () => {
      const [result] = await parseSchemas([
        {
          method: 'get',
          path: '/sample',
          config: {
            discriminators: ['event'],
          },
          samples: [
            JSON.stringify([
              { type: 'a', event: 'x', size: 1 },
              { type: 'a', event: 'y', size: 2 },
              { type: 'a', event: 'z', size: 3 },
              { type: 'b', event: 'z', color: 'red' },
            ]),
          ],
        },
      ], config)

      expect(result!.schema.safeParse([
        { type: 'other', event: 'x', size: 1 },
      ]).success).toBe(true)
      expect(result!.schema.safeParse([
        { type: 'a', event: 'other', size: 1 },
      ]).success).toBe(false)
    })
  })

  describe('endpoints with multiple probes', () => {
    it('should merge array responses from every probe', async () => {
      // e.g. the same list endpoint probed with different query parameters
      const samples = [
        [
          { id: 1 },
        ],
        [
          { id: 2, title: 'b' },
        ],
      ]

      const schema = await inferSchema(...samples)

      expect(schema).toBeDefined()

      for (const sample of samples) {
        expect(schema!.parse(sample)).toEqual(sample)
      }
    })
  })
})
