import type { DictionaryEntry } from '../shared/contracts/dictionary'
import type {
  ReviewAnswerResult,
  ReviewApi,
  ReviewCard,
  ReviewQueueResult
} from '../shared/contracts/review'
import type { DatabaseClient } from './database'
import { createReviewSessions, type ReviewDependencies } from './review-sessions'

// Host side of review (0087): works out "today" in local time, adds meanings from
// the base pack for words that have no exercise yet, and builds the snapshot an
// exercise keeps when it is first answered.

export const NEW_PER_DAY = 20
const MEANINGS = 3

const meaningsOf = (entry: DictionaryEntry | undefined) =>
  (entry?.senses ?? []).slice(0, MEANINGS).map((sense) => sense.glosses.join('; ').slice(0, 300))

export function createReviewBridge(deps: ReviewDependencies): ReviewApi {
  const sessions = createReviewSessions(deps)
  const now = deps.now ?? (() => new Date())
  // Midnight today on this computer's clock.
  const dayStart = () => {
    const day = now()
    day.setHours(0, 0, 0, 0)
    return day.toISOString()
  }

  return {
    ...sessions,
    async queue(options): Promise<ReviewQueueResult> {
      if (options) return sessions.queue(options)
      const client = await deps.database
      if (!client) return { ok: false, code: 'database_unavailable' }
      try {
        const queue = await client.call('review.queue', {
          dayStart: dayStart()
        })
        const items = [...queue.due, ...queue.fresh]
        const missing = items.flatMap((item) =>
          !item.prompt && item.source ? [item.source.sourceId] : []
        )
        const { entries } = await deps.pack.entries(missing)
        const cards = items.map((item): ReviewCard => ({
          entryId: item.entryId,
          headword: item.prompt?.headword ?? item.headword,
          reading: item.prompt?.reading ?? item.reading,
          meanings:
            item.prompt?.meanings ??
            (item.source ? meaningsOf(entries.get(item.source.sourceId)) : []),
          context: item.context,
          isNew: item.schedule.reps === 0,
          state: item.schedule.state,
          reps: item.schedule.reps,
          lapses: item.schedule.lapses,
          preview: item.preview
        }))
        return {
          ok: true,
          cards,
          counts: {
            due: queue.counts.due,
            newAvailable: queue.counts.freshAvailable,
            reviewedToday: queue.counts.reviewedToday,
            newToday: queue.counts.newToday,
            newLimit: queue.counts.newLimit
          },
          nextDue: queue.nextDue
        }
      } catch (error) {
        console.error('Review queue failed', error)
        return { ok: false, code: 'failed' }
      }
    },
    async answer(requestId, entryId, rating): Promise<ReviewAnswerResult> {
      const client = await deps.database
      if (!client) return { ok: false, code: 'database_unavailable' }
      try {
        // The snapshot is used only if this is the first answer for the word.
        const word = await client.call('words.detail', { entryId })
        if (!word) return { ok: false, code: 'not_found' }
        const meanings = word.source
          ? meaningsOf(
              (await deps.pack.entries([word.source.sourceId])).entries.get(word.source.sourceId)
            )
          : []
        const result = await client.call('review.answer', {
          requestId,
          entryId,
          rating,
          prompt: { headword: word.headword, reading: word.reading, meanings }
        })
        if (result.kind === 'answered') return { ok: true, due: result.schedule.due }
        return {
          ok: false,
          code:
            result.reason === 'record_newer'
              ? result.reason
              : result.reason === 'not_found'
                ? 'not_found'
                : result.reason === 'invalid_request'
                  ? 'invalid_request'
                  : 'failed'
        }
      } catch (error) {
        console.error('Review answer failed', error)
        return { ok: false, code: 'failed' }
      }
    }
  }
}
