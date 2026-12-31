import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseClient } from './database'
import type { DictionaryEntry, JapaneseAnalysis } from '../shared/contracts/dictionary'
import type { WordsApi } from '../shared/contracts/words'
import type {
  ReviewApi,
  ReviewCard,
  ReviewKind,
  ReviewContext,
  ReviewAnswerResult,
  ReviewQueueOptions,
  ReviewQueueResult,
  ReviewSubmission
} from '../shared/contracts/review'
import { isKind, isRating, maskContext, speechKey, type ExercisePrompt } from './modules/review'

export interface ReviewDependencies {
  readonly database: Promise<DatabaseClient | null>
  readonly pack: {
    entries(
      ids: readonly number[]
    ): Promise<{ readonly entries: ReadonlyMap<number, DictionaryEntry> }>
  }
  readonly words?: Pick<WordsApi, 'detail'>
  readonly analyze?: (text: string) => Promise<JapaneseAnalysis>
  readonly now?: () => Date
}
type Issued = { card: ReviewCard; prompt: ExercisePrompt; kind: ReviewKind }
type Session = {
  id: string
  sequence: number
  generation: number
  issued: Map<string, Issued>
  history: { eventId: string; issued: Issued; undone: boolean }[]
  forced: string | null
  submits: Map<string, { intent: string; promise: Promise<ReviewAnswerResult> }>
  undos: Map<string, Promise<Awaited<ReturnType<ReviewApi['undo']>>>>
  prepared: Map<string, { intent: string; payload: unknown }>
  skipped: Set<string>
}
const failed = <
  C extends
    'record_newer' | 'failed' | 'stale' | 'invalid_request' | 'not_found' | 'database_unavailable'
>(
  code: C
) => ({ ok: false, code }) as const
const glosses = (entry?: DictionaryEntry) =>
  (entry?.senses ?? [])
    .slice(0, 3)
    .map((s) => s.glosses.join('; ').slice(0, 300))
    .filter(Boolean)
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function createReviewSessions(deps: ReviewDependencies) {
  let session: Session | null = null
  // Keep only submissions that can still be repeated with their original request.
  const held = new Map<string, Session>()
  // A commit may have succeeded even when its IPC reply was lost on leaving.
  // Only the exact last reply may be replayed, never a new rating on a closed card.
  let lastReply:
    { intent: string; sessionId: string; eventId: string; answer: ReviewAnswerResult } | undefined
  const now = deps.now ?? (() => new Date())
  function boundaries(offset = 0) {
    const from = new Date(now())
    from.setHours(0, 0, 0, 0)
    from.setDate(from.getDate() + offset)
    const to = new Date(from)
    to.setDate(to.getDate() + 1)
    const date = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, '0')}-${String(from.getDate()).padStart(2, '0')}`
    return { date, start: from.toISOString(), end: to.toISOString() }
  }
  async function queue(options: ReviewQueueOptions): Promise<ReviewQueueResult> {
    const current = session
    if (
      !current ||
      options?.sessionId !== current.id ||
      !isKind(options.kind) ||
      typeof options.examples !== 'boolean'
    )
      return failed('failed')
    const generation = ++current.generation
    if (options.resetSkipped === true) current.skipped.clear()
    if (options.skipCardId !== undefined) {
      const issued = current.issued.get(options.skipCardId)
      if (!issued?.card.exerciseId) return failed('failed')
      current.skipped.add(issued.card.exerciseId)
    }
    const client = await deps.database
    if (!client) return failed('database_unavailable')
    try {
      const day = boundaries()
      const q = await client.call('review.queue', {
        dayStart: day.start,
        dayEnd: day.end,
        scan: true,
        restoreEntryId: current.forced ?? undefined,
        kind: options.kind
      })
      const allItems = [...q.due, ...q.fresh]
      const items = allItems.filter((i) => !current.skipped.has(i.exerciseId))
      if (current.forced)
        items.sort(
          (a, b) => Number(b.entryId === current.forced) - Number(a.entryId === current.forced)
        )
      const missing = items.flatMap((i) => (!i.prompt && i.source ? [i.source.sourceId] : []))
      const extra =
        options.kind === 'listening' ? (await client.call('words.list', null)).slice(0, 100) : []
      const ids = extra.flatMap((e) => {
        try {
          const src = e.source
          return src?.kind === 'jmdict' ? [src.sourceId as number] : []
        } catch {
          return []
        }
      })
      const { entries } = await deps.pack.entries([...new Set([...missing, ...ids])])
      const candidates = extra.flatMap((e) => {
        try {
          const src = e.source
          const meanings = glosses(src ? entries.get(src.sourceId) : undefined)
          return meanings.length
            ? [{ id: e.entryId, text: e.headword, reading: e.reading, meanings }]
            : []
        } catch {
          return []
        }
      })
      const unavailable = { meanings: 0, choices: 0, skipped: allItems.length - items.length }
      let chosen: Issued | null = null
      for (const item of items) {
        const meanings =
          item.prompt?.meanings ??
          glosses(item.source ? entries.get(item.source.sourceId) : undefined)
        if (options.kind !== 'recognition' && !meanings.length) {
          unavailable.meanings++
          continue
        }
        let prompt: ExercisePrompt = item.prompt ?? {
          version: 2,
          kind: options.kind,
          headword: item.headword,
          reading: item.reading,
          meanings,
          example: null
        }
        if (!item.prompt) {
          let example: ReviewContext | null = null
          if (options.examples && deps.words) {
            const detail = await deps.words.detail(item.entryId)
            if (detail.ok) {
              const saved = detail.word.examples[0]
              const encounter = detail.word.encounters[0]
              if (saved) example = { text: saved.ja, source: 'example', sourceId: saved.id }
              else if (encounter)
                example = { text: encounter.text, source: 'excerpt', sourceId: encounter.excerptId }
              if (example && example.text.length > 4000) example = null
            }
          }
          if (example && options.kind === 'recall' && deps.analyze) {
            const analysis = await deps.analyze(example.text).catch(() => null)
            const masked = analysis?.ok
              ? maskContext(example.text, prompt.headword, analysis.tokens)
              : null
            if (masked) example = { ...example, masked }
          }
          prompt = { ...prompt, example }
          if (options.kind === 'listening') {
            const choices = [{ id: item.entryId, text: prompt.headword, reading: prompt.reading }]
            const usedMeanings = new Set(prompt.meanings.map((m) => m.toLowerCase()))
            // Conservative candidates: no homophones, duplicate spellings or
            // overlapping dictionary glosses. Never fabricate distractors.
            for (const c of candidates) {
              if (
                choices.some(
                  (p) =>
                    speechKey(p.text) === speechKey(c.text) ||
                    speechKey(p.reading) === speechKey(c.reading)
                ) ||
                c.meanings.some((m) => usedMeanings.has(m.toLowerCase()))
              )
                continue
              choices.push({ id: c.id, text: c.text, reading: c.reading })
              c.meanings.forEach((m) => usedMeanings.add(m.toLowerCase()))
              if (choices.length === 4) break
            }
            if (choices.length !== 4) {
              unavailable.choices++
              continue
            }
            // Stable order for this question; the correct option is not always first.
            choices.sort((a, b) =>
              digest([item.exerciseId, a.id]).localeCompare(digest([item.exerciseId, b.id]))
            )
            prompt = { ...prompt, choices, correctChoiceId: item.entryId }
          }
        }
        const card: ReviewCard = {
          entryId: item.entryId,
          exerciseId: item.exerciseId,
          kind: options.kind,
          headword: prompt.headword,
          reading: prompt.reading,
          meanings: prompt.meanings,
          context: prompt.version === 2 ? (prompt.example?.text ?? null) : item.context,
          example: prompt.example,
          choices: prompt.choices,
          correctChoiceId: prompt.correctChoiceId,
          isNew: item.schedule.reps === 0,
          isNewWord: !item.introduced,
          state: item.schedule.state,
          reps: item.schedule.reps,
          lapses: item.schedule.lapses,
          preview: item.preview
        }
        chosen = { card, prompt, kind: options.kind }
        break
      }
      if (session !== current || generation !== current.generation) return failed('failed')
      const cards: ReviewCard[] = []
      if (chosen) {
        if (current.issued.size >= 64) current.issued.delete(current.issued.keys().next().value!)
        const cardId = randomUUID()
        chosen.card = { ...chosen.card, cardId }
        current.issued.set(cardId, chosen)
        cards.push(chosen.card)
      }
      current.forced = null
      return {
        ok: true,
        cards,
        counts: {
          due: q.counts.due,
          newAvailable: q.counts.freshAvailable,
          reviewedToday: q.counts.reviewedToday,
          newToday: q.counts.newToday,
          newLimit: q.counts.newLimit
        },
        nextDue: q.nextDue,
        unavailable
      }
    } catch (error) {
      console.error('Review question failed', error)
      return failed('failed')
    }
  }
  return {
    queue,
    async begin() {
      if (!(await deps.database)) return failed('database_unavailable')
      session = {
        id: randomUUID(),
        sequence: 0,
        generation: 0,
        issued: new Map(),
        history: [],
        forced: null,
        submits: new Map(),
        undos: new Map(),
        prepared: new Map(),
        skipped: new Set()
      }
      return { ok: true, sessionId: session.id } as const
    },
    async end(id: string) {
      if (session?.id === id) session = null
    },
    async submit(input: ReviewSubmission): Promise<ReviewAnswerResult> {
      const intent = JSON.stringify(input)
      if (lastReply && lastReply.intent === intent && session?.id !== lastReply.sessionId)
        return lastReply.answer
      const s = held.get(input?.requestId) ?? session
      if (
        !s ||
        input?.sessionId !== s.id ||
        !isRating(input.rating) ||
        typeof input.requestId !== 'string'
      )
        return failed('invalid_request')
      const cached = s.submits.get(input.requestId)
      if (cached) return cached.intent === intent ? cached.promise : failed('invalid_request')
      const issued = s.issued.get(input.cardId)
      if (!issued || s.history.some((h) => h.issued === issued && !h.undone)) return failed('stale')
      const prior = s.prepared.get(input.requestId)
      if (prior && prior.intent !== intent) return failed('invalid_request')
      const day = boundaries()
      const payload = prior?.payload ?? {
        requestId: input.requestId,
        entryId: issued.card.entryId,
        kind: issued.kind,
        rating: input.rating,
        prompt: issued.prompt,
        response: {
          sessionId: s.id,
          sequence: ++s.sequence,
          choiceId: input.choiceId ?? null,
          promptDigest: digest(issued.prompt),
          dayStart: day.start,
          dayEnd: day.end
        }
      }
      s.prepared.set(input.requestId, { intent, payload })
      held.set(input.requestId, s)
      const promise = (async (): Promise<ReviewAnswerResult> => {
        const client = await deps.database
        if (!client) {
          s.submits.delete(input.requestId)
          return failed('database_unavailable')
        }
        try {
          const result = await client.call('review.answer', payload)
          if (held.get(input.requestId) === s) held.delete(input.requestId)
          if (result.kind !== 'answered')
            return failed(
              result.reason === 'record_newer'
                ? result.reason
                : result.reason === 'not_found'
                  ? 'not_found'
                  : result.reason === 'stale'
                    ? 'stale'
                    : 'invalid_request'
            )
          s.history.push({ eventId: result.eventId, issued, undone: false })
          const answer = { ok: true as const, due: result.schedule.due }
          lastReply = { intent, sessionId: s.id, eventId: result.eventId, answer }
          return answer
        } catch (error) {
          s.submits.delete(input.requestId)
          console.error('Review submit failed', error)
          return failed('failed')
        }
      })()
      s.submits.set(input.requestId, { intent, promise })
      return promise
    },
    async undo(id: string, requestId: string): ReturnType<ReviewApi['undo']> {
      const s = session
      if (!s || s.id !== id) return failed('stale')
      const cached = s.undos.get(requestId)
      if (cached) return cached
      const last = [...s.history].reverse().find((h) => !h.undone)
      if (!last) return failed('not_found')
      const promise = (async () => {
        const client = await deps.database
        if (!client) return failed('database_unavailable')
        try {
          const result = await client.call('review.undo', {
            sessionId: id,
            requestId,
            eventId: last.eventId
          })
          if (result.ok) {
            if (lastReply?.eventId === last.eventId) lastReply = undefined
            last.undone = true
            s.forced = last.issued.card.entryId
          }
          return result
        } catch {
          s.undos.delete(requestId)
          return failed('failed')
        }
      })()
      s.undos.set(requestId, promise)
      return promise
    },
    async settings(limit: number) {
      const client = await deps.database
      if (!client) return failed('database_unavailable')
      try {
        return await client.call('review.settings', { newLimit: limit })
      } catch {
        return failed('failed')
      }
    },
    async stats(kind?: ReviewKind) {
      if (kind !== undefined && !isKind(kind)) return failed('invalid_request')
      const client = await deps.database
      if (!client) return failed('database_unavailable')
      try {
        const stats = await client.call('review.stats', {
          days: Array.from({ length: 7 }, (_, i) => boundaries(i - 6)),
          kind
        })
        return {
          ok: true,
          stats: { ...stats, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
        } as const
      } catch {
        return failed('failed')
      }
    }
  }
}
