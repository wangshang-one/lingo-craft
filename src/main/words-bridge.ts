import type { DictionaryEntry } from '../shared/contracts/dictionary'
import type {
  ExcerptView,
  ExcerptsResult,
  WordsListResult,
  WordsApi,
  WordsActionResult,
  WordsProblem,
  WordsRequestOutcome
} from '../shared/contracts/words'
import type { ExampleTargetResult, ExampleSaveResult } from '../shared/contracts/words'
import type { DatabaseClient } from './database'

// Host side of saved words and excerpts (0086). Adds what the database thread does
// not have: the base pack's meanings and the names of registered resources.

type Excerpt = {
  readonly excerptId: string
  readonly resourceId: string
  readonly assetId: string
  readonly assetSize: number
  readonly anchor: ExcerptView['anchor']
  readonly text: string
  readonly createdAt: string
}

export function createWordsBridge(deps: {
  readonly database: Promise<DatabaseClient | null>
  readonly pack: {
    entries(sourceIds: readonly number[]): Promise<{
      readonly entries: ReadonlyMap<number, DictionaryEntry>
    }>
  }
}): WordsApi {
  const failed = (code: WordsProblem) => ({ ok: false, code }) as const
  const rejected = (reason: string): WordsProblem =>
    reason === 'record_newer'
      ? reason
      : reason === 'not_found'
        ? 'not_found'
        : reason === 'invalid_request'
          ? 'invalid_request'
          : 'failed'

  async function withClient<T>(
    work: (client: DatabaseClient) => Promise<T>,
    fallback: T
  ): Promise<T> {
    const client = await deps.database
    if (!client) return fallback
    try {
      return await work(client)
    } catch (error) {
      console.error('Words request failed', error)
      return fallback
    }
  }

  async function views(client: DatabaseClient, excerpts: readonly Excerpt[]) {
    const assets = new Map<string, { name: string; size: number } | null>()
    for (const excerpt of excerpts)
      if (!assets.has(excerpt.assetId)) {
        const asset = await client.call('resources.find', { assetId: excerpt.assetId })
        assets.set(excerpt.assetId, asset ? { name: asset.resourceName, size: asset.size } : null)
      }
    return excerpts.map((excerpt): ExcerptView => {
      const asset = assets.get(excerpt.assetId) ?? null
      return {
        excerptId: excerpt.excerptId,
        text: excerpt.text,
        createdAt: excerpt.createdAt,
        anchor: excerpt.anchor,
        resourceId: excerpt.resourceId,
        assetId: excerpt.assetId,
        resourceName: asset?.name ?? null,
        sameVersion: asset ? asset.size === excerpt.assetSize : null
      }
    })
  }

  return {
    exampleTarget: (target) =>
      withClient<ExampleTargetResult>(
        (client) => client.call('words.exampleTarget', target),
        failed('database_unavailable')
      ),
    saveExamples: (request) =>
      withClient<ExampleSaveResult>(
        (client) => client.call('words.saveExamples', request),
        failed('database_unavailable')
      ),
    requestOutcome: (lookup) =>
      withClient<WordsRequestOutcome>(
        (client) => client.call('words.requestOutcome', lookup),
        failed('database_unavailable')
      ),
    deleteExample: (id) =>
      withClient<WordsActionResult>(
        (client) => client.call('words.deleteExample', { id }),
        failed('database_unavailable')
      ),
    list: (query) =>
      withClient<WordsListResult>(async (client) => {
        const words = await client.call('words.list', query === undefined ? null : { query })
        const ids = words.flatMap((word) => (word.source ? [word.source.sourceId] : []))
        const { entries } = await deps.pack.entries(ids)
        return {
          ok: true as const,
          words: words.map((word) => ({
            entryId: word.entryId,
            headword: word.headword,
            reading: word.reading,
            source: word.source,
            savedAt: word.savedAt,
            encounters: word.encounters,
            gloss: word.source
              ? (entries.get(word.source.sourceId)?.senses[0]?.glosses[0] ?? null)
              : null
          }))
        }
      }, failed('database_unavailable')),
    save: (request) =>
      withClient(async (client) => {
        const result = await client.call('words.save', request)
        return result.kind === 'saved'
          ? { ok: true as const, entryId: result.entryId }
          : failed(rejected(result.reason))
      }, failed('database_unavailable')),
    unsave: (entryId) =>
      withClient(async (client): Promise<WordsActionResult> => {
        const result = await client.call('words.unsave', { entryId })
        return result.kind === 'removed' ? { ok: true } : failed(rejected(result.reason))
      }, failed('database_unavailable')),
    restore: (entryId) =>
      withClient(async (client): Promise<WordsActionResult> => {
        const result = await client.call('words.restore', { entryId })
        return result.kind === 'restored' ? { ok: true } : failed(rejected(result.reason))
      }, failed('database_unavailable')),
    detail: (entryId) =>
      withClient(async (client) => {
        const word = await client.call('words.detail', { entryId })
        if (!word) return failed('not_found')
        const dictionary = word.source
          ? ((await deps.pack.entries([word.source.sourceId])).entries.get(word.source.sourceId) ??
            null)
          : null
        const encounters = await views(client, word.encounters)
        return {
          ok: true as const,
          word: {
            entryId: word.entryId,
            headword: word.headword,
            reading: word.reading,
            source: word.source,
            saved: word.saved,
            examples: word.examples,
            dictionary,
            encounters: encounters.map((view, index) => ({
              ...view,
              encounterId: word.encounters[index].encounterId
            }))
          }
        }
      }, failed('database_unavailable')),
    saveExcerpt: (requestId, excerpt) =>
      withClient(async (client): Promise<WordsActionResult> => {
        const result = await client.call('words.saveExcerpt', { requestId, excerpt })
        return result.kind === 'saved' ? { ok: true } : failed(rejected(result.reason))
      }, failed('database_unavailable')),
    excerpts: () =>
      withClient<ExcerptsResult>(
        async (client) => ({
          ok: true as const,
          excerpts: await views(client, await client.call('words.excerpts', null))
        }),
        failed('database_unavailable')
      ),
    savedSources: (sourceIds) =>
      withClient(
        (client) => client.call('words.savedSources', { sourceIds }),
        [] as { sourceId: number; entryId: string }[]
      )
  }
}
