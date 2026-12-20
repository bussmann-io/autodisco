import type { SchemaResult } from '../types'

import { resolveErrorNames, resolveTypeNames } from './path'

/**
 * Resolves and returns the components for the given schema results.
 *
 * @param schemaResults The array of schema results to resolve components for.
 * @param baseUrl The base URL of the API, used for generating unique type names.
 *
 * @returns An array of resolved components, including both successful and error schemas.
 */
export function resolveComponents(schemaResults: SchemaResult[], baseUrl?: string) {
  const names = resolveTypeNames(schemaResults, baseUrl)
  const errorNames = resolveErrorNames(schemaResults, names)

  return schemaResults.flatMap(({ method, path, schema, error }) => [
    {
      name: names.get(`${method} ${path}`)!,
      path,
      method,
      output: schema,
    },
    ...(error
      ? [
          {
            name: errorNames.get(`${method} ${path}`)!,
            path,
            method,
            output: error.schema,
            isError: true as const,
          },
        ]
      : []),
  ])
}
