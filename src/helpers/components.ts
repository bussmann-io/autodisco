import type { SchemaResult } from '../types'

import { resolveErrorNames, resolveTypeNames } from './path'

export function resolveComponents(schemaResults: SchemaResult[], baseUrl?: string) {
  const names = resolveTypeNames(schemaResults, baseUrl)
  const errorNames = resolveErrorNames(schemaResults, names)

  return schemaResults.flatMap(({ method, path, schema, errorSchema }) => [
    {
      name: names.get(`${method} ${path}`)!,
      path,
      method,
      output: schema,
    },
    ...(errorSchema
      ? [
          {
            name: errorNames.get(`${method} ${path}`)!,
            path,
            method,
            output: errorSchema,
            isError: true as const,
          },
        ]
      : []),
  ])
}
