import type { AiExamples } from '../../../shared/contracts/ai'
import { examplePayload } from '../../../shared/contracts/example-output'

export const EXAMPLE_TOOL = 'example_candidates'
export const EXAMPLE_DESCRIPTION =
  'Return a complete group of Japanese example sentences with full kana readings and Chinese translations. This only displays candidates; it never saves data.'
export const EXAMPLE_SCHEMA = {
  type: 'object' as const,
  properties: {
    examples: {
      type: 'array',
      minItems: 1,
      maxItems: 20,
      items: {
        type: 'object',
        properties: { ja: { type: 'string' }, reading: { type: 'string' }, zh: { type: 'string' } },
        required: ['ja', 'reading', 'zh'],
        additionalProperties: false
      }
    },
    note: { type: 'string', description: 'One short explanation, or an empty string.' }
  },
  required: ['examples', 'note'],
  additionalProperties: false
}

export { readExamples } from '../../../shared/contracts/example-output'

// Models sometimes return the examples as a JSON block with adjacent sources.
export function readExamplesJson(
  text: string,
  options: { readonly withSources?: boolean } = {}
): AiExamples | null {
  return examplePayload(text, options.withSources === true)?.examples ?? null
}
