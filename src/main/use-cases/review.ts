import { refuseNewer, failNewer } from './refusal'
import {
  isRating,
  parsePrompt,
  parseExercise,
  isKind,
  preview,
  replay,
  SCHEDULER,
  type ExercisePrompt,
  type ReviewAnswer,
  type ReviewRating,
  type Schedule
} from '../modules/review'
import { isRecordId, isRequestId, parseSource } from '../modules/words'
import type { EntrySource } from '../../shared/contracts/words'
import type { ReviewKind } from '../../shared/contracts/review'
export interface ReviewEvent extends ReviewAnswer {
  readonly id: string
  readonly exerciseId: string
  readonly entryId: string
  readonly kind: ReviewKind
  readonly deviceId: string
  readonly responseJson: string | null
  readonly retracted: boolean
}

// Review of saved words (0087). Opening the review shows what is due; only an
// answer button records anything. Each answer is one short transaction that adds
// an event (and the exercise the first time). Retrying with the same request ID
// adds nothing.

export interface ReviewChangeMeta {
  readonly deviceId: string
  readonly changeId: string
  readonly at: string
}

export interface ReviewTransaction {
  savedEntries(limit: number): readonly {
    entryId: string
    headword: string
    reading: string
    sourceJson: string | null
    savedAt: string
  }[]
  // The text of the most recent excerpt each entry was met in.
  latestExcerpts(entryIds: readonly string[]): ReadonlyMap<string, string>
  exercisesFor(
    entryIds: readonly string[],
    kind?: ReviewKind
  ): ReadonlyMap<string, { id: string; promptJson: string }>
  allAnswers(): readonly ReviewEvent[]
  setting(): number
  setSetting(id: string, limit: number, meta: ReviewChangeMeta): void
  receipt(key: string): { intent: string; result: string } | null
  putReceipt(key: string, intent: string, result: string, meta: ReviewChangeMeta): void
  insertRetraction(id: string, eventId: string, meta: ReviewChangeMeta): void
  answersFor(
    exerciseIds: readonly string[]
  ): ReadonlyMap<string, readonly (ReviewAnswer & { id: string })[]>
  findExercise(
    id: string
  ): { readonly entryId: string; readonly kind: string; readonly promptJson: string } | null
  insertExercise(
    row: { id: string; entryId: string; kind: string; promptJson: string; createdAt: string },
    meta: ReviewChangeMeta
  ): void
  // False when an answer with that ID already exists.
  insertAnswer(
    row: {
      id: string
      exerciseId: string
      rating: ReviewRating
      reviewedAt: string
      scheduler: string
      responseJson?: string | null
    },
    meta: ReviewChangeMeta
  ): boolean
}

export interface ReviewStore {
  transaction<T>(work: (tx: ReviewTransaction) => T): T
}

export interface ReviewCaller {
  readonly libraryId: string
  readonly deviceId: string
}

export interface ReviewItem {
  readonly introduced: boolean
  readonly entryId: string
  readonly exerciseId: string
  readonly kind: ReviewKind
  readonly headword: string
  readonly reading: string
  readonly source: EntrySource | null
  // Where the word was last met, to show with the answer.
  readonly context: string | null
  // The exercise's own snapshot; null before the first answer creates it.
  readonly prompt: ExercisePrompt | null
  readonly schedule: Schedule
  // When it would next be due for each rating if answered now.
  readonly preview: Record<ReviewRating, string>
}

export interface ReviewQueue {
  readonly due: readonly ReviewItem[]
  readonly fresh: readonly ReviewItem[]
  readonly counts: {
    readonly due: number
    readonly freshAvailable: number
    readonly reviewedToday: number
    readonly newToday: number
    readonly newLimit: number
  }
  // The earliest time something becomes due, when nothing is due now.
  readonly nextDue: string | null
}

const SAVED_LIMIT = 5000
const QUEUE_LIMIT = 50
export const RECOGNITION = 'recognition'

export function createReviewOperations(deps: {
  readonly store: ReviewStore
  readonly newId: () => string
  readonly now: () => Date
  readonly stableId: (parts: readonly string[]) => string
}) {
  const exerciseIdOf = (entryId: string, kind: ReviewKind = RECOGNITION) =>
    deps.stableId(['exercise', entryId, kind])

  function queue(options: {
    dayStart: string
    dayEnd?: string
    newLimit?: number
    kind?: ReviewKind
    scan?: boolean
    restoreEntryId?: string
  }): ReviewQueue {
    const now = deps.now()
    const dayStart = Date.parse(options.dayStart)
    return deps.store.transaction((tx) => {
      const entries = tx.savedEntries(SAVED_LIMIT)
      const kind = options.kind ?? RECOGNITION
      const newLimit = options.newLimit ?? tx.setting()
      const exercises = tx.exercisesFor(
        entries.map((entry) => entry.entryId),
        kind
      )
      const ids = entries.map((entry) => exerciseIdOf(entry.entryId, kind))
      const answers = tx.answersFor(ids)
      const contexts = tx.latestExcerpts(entries.map((entry) => entry.entryId))
      const due: ReviewItem[] = []
      const fresh: ReviewItem[] = []
      const effective = tx.allAnswers().filter((e) => !e.retracted)
      const first = new Map<string, string>()
      for (const e of effective) if (!first.has(e.entryId)) first.set(e.entryId, e.reviewedAt)
      const end = options.dayEnd ? Date.parse(options.dayEnd) : dayStart + 86400000
      const today = (at: string) => Date.parse(at) >= dayStart && Date.parse(at) < end
      const reviewedToday = effective.filter((e) => today(e.reviewedAt)).length
      const newToday = [...first.values()].filter(today).length
      let nextDue: string | null = null
      for (const entry of entries) {
        const exerciseId = exerciseIdOf(entry.entryId, kind)
        const given = answers.get(exerciseId) ?? []
        const stored = exercises.get(entry.entryId)
        let prompt: ExercisePrompt | null = null
        if (stored)
          try {
            prompt = parseExercise(JSON.parse(stored.promptJson), kind)
          } catch {
            prompt = null
          }
        const schedule = replay(given)
        let source: EntrySource | null = null
        if (entry.sourceJson)
          try {
            source = parseSource(JSON.parse(entry.sourceJson)) ?? null
          } catch {
            source = null
          }
        const item: ReviewItem = {
          introduced: first.has(entry.entryId),
          entryId: entry.entryId,
          exerciseId,
          kind,
          headword: entry.headword,
          reading: entry.reading,
          source,
          context: contexts.get(entry.entryId) ?? null,
          prompt,
          schedule,
          preview: preview(given, now)
        }
        if (!given.length) fresh.push(item)
        else if (schedule.due && Date.parse(schedule.due) <= now.getTime()) due.push(item)
        else if (schedule.due && (!nextDue || schedule.due < nextDue)) nextDue = schedule.due
      }
      due.sort((a, b) => (a.schedule.due! < b.schedule.due! ? -1 : 1))
      let room = Math.max(0, newLimit - newToday)
      const eligible = fresh.filter(
        (item) =>
          item.entryId === options.restoreEntryId ||
          first.has(item.entryId) ||
          (options.scan ? room > 0 : room-- > 0)
      )
      return {
        due: due.slice(0, QUEUE_LIMIT),
        fresh: eligible.slice(0, QUEUE_LIMIT),
        counts: {
          due: due.length,
          freshAvailable: fresh.length,
          reviewedToday,
          newToday,
          newLimit
        },
        nextDue: due.length ? null : nextDue
      }
    })
  }

  // Records one answer. `prompt` is used only when the exercise is created.
  function answer(
    caller: ReviewCaller,
    input: unknown
  ):
    | { kind: 'answered'; schedule: Schedule; eventId: string }
    | { kind: 'rejected'; reason: string } {
    const {
      requestId,
      entryId,
      rating,
      prompt,
      kind = RECOGNITION,
      response = null
    } = (input ?? {}) as Record<string, unknown>
    if (!isRequestId(requestId) || !isRecordId(entryId) || !isRating(rating))
      return { kind: 'rejected', reason: 'invalid_request' }
    if (!isKind(kind)) return { kind: 'rejected', reason: 'invalid_request' }
    const parsedPrompt = response ? parseExercise(prompt, kind) : parsePrompt(prompt)
    if (!response && kind !== RECOGNITION) return { kind: 'rejected', reason: 'invalid_request' }
    const intent = JSON.stringify({ entryId, kind, rating, prompt: parsedPrompt, response })
    return deps.store.transaction((tx) => {
      const key = `review-answer:${caller.libraryId}:${requestId}`
      const receipt = tx.receipt(key)
      if (receipt)
        return receipt.intent === intent
          ? JSON.parse(receipt.result)
          : { kind: 'rejected', reason: 'invalid_request' }
      const saved = tx.savedEntries(SAVED_LIMIT).some((entry) => entry.entryId === entryId)
      const exerciseId = exerciseIdOf(entryId, kind)
      const at = deps.now().toISOString()
      const meta = (): ReviewChangeMeta => ({
        deviceId: caller.deviceId,
        changeId: deps.newId(),
        at
      })
      const stored = tx.findExercise(exerciseId)
      const existing = tx
        .allAnswers()
        .find((e) => e.id === deps.stableId(['review', caller.libraryId, requestId]))
      if (
        existing &&
        (existing.exerciseId !== exerciseId ||
          existing.rating !== rating ||
          existing.responseJson !== (response ? JSON.stringify(response) : null))
      )
        return { kind: 'rejected', reason: 'invalid_request' }
      if (!response && !existing) {
        const effective = tx.allAnswers().filter((e) => !e.retracted)
        const first = new Map<string, string>()
        for (const e of effective) if (!first.has(e.entryId)) first.set(e.entryId, e.reviewedAt)
        if (!first.has(entryId)) {
          const start = new Date(deps.now())
          start.setHours(0, 0, 0, 0)
          const end = new Date(start)
          end.setDate(end.getDate() + 1)
          if (
            [...first.values()].filter((t) => t >= start.toISOString() && t < end.toISOString())
              .length >= tx.setting()
          )
            return { kind: 'rejected', reason: 'stale' }
        }
      }
      if (response) {
        const r = response as Record<string, unknown>
        if (
          !parsedPrompt ||
          !isRequestId(r.sessionId) ||
          !Number.isSafeInteger(r.sequence) ||
          (r.sequence as number) < 1
        )
          return { kind: 'rejected', reason: 'invalid_request' }
        if (!saved) return { kind: 'rejected', reason: 'not_found' }
        if (
          typeof r.dayStart !== 'string' ||
          typeof r.dayEnd !== 'string' ||
          !Number.isFinite(Date.parse(r.dayStart)) ||
          !Number.isFinite(Date.parse(r.dayEnd))
        )
          return { kind: 'rejected', reason: 'invalid_request' }
        const effective = tx.allAnswers().filter((e) => !e.retracted)
        if (!effective.some((e) => e.entryId === entryId)) {
          const first = new Map<string, string>()
          for (const e of effective) if (!first.has(e.entryId)) first.set(e.entryId, e.reviewedAt)
          const introduced = [...first.values()].filter(
            (at) => at >= (r.dayStart as string) && at < (r.dayEnd as string)
          ).length
          if (introduced >= tx.setting()) return { kind: 'rejected', reason: 'stale' }
        }
        if (
          stored &&
          JSON.stringify(parseExercise(JSON.parse(stored.promptJson), kind)) !==
            JSON.stringify(parsedPrompt)
        )
          return { kind: 'rejected', reason: 'stale' }
        if (kind === 'listening') {
          const p = parsedPrompt as ExercisePrompt
          if (
            !p.choices?.some((c) => c.id === r.choiceId) ||
            (r.choiceId !== p.correctChoiceId && rating !== 1) ||
            (r.choiceId === p.correctChoiceId && rating === 1)
          )
            return { kind: 'rejected', reason: 'invalid_request' }
        }
      }
      if (!stored) {
        // A word must be in the list to start reviewing it.
        if (!saved) return { kind: 'rejected', reason: 'not_found' }
        if (!parsedPrompt) return { kind: 'rejected', reason: 'invalid_request' }
        tx.insertExercise(
          {
            id: exerciseId,
            entryId,
            kind,
            promptJson: JSON.stringify(parsedPrompt),
            createdAt: at
          },
          meta()
        )
      }
      tx.insertAnswer(
        {
          id: deps.stableId(['review', caller.libraryId, requestId]),
          exerciseId,
          rating,
          reviewedAt: at,
          scheduler: SCHEDULER,
          responseJson: response ? JSON.stringify(response) : null
        },
        meta()
      )
      const result = {
        kind: 'answered',
        eventId: deps.stableId(['review', caller.libraryId, requestId]),
        schedule: replay(tx.answersFor([exerciseId]).get(exerciseId) ?? [])
      } as const
      tx.putReceipt(key, intent, JSON.stringify(result), meta())
      return result
    })
  }

  function undo(caller: ReviewCaller, input: unknown) {
    const { requestId, sessionId, eventId } = (input ?? {}) as Record<string, unknown>
    if (!isRequestId(requestId) || !isRequestId(sessionId) || !isRecordId(eventId))
      return { ok: false, code: 'invalid_request' } as const
    return deps.store.transaction((tx) => {
      const key = `review-undo:${caller.libraryId}:${requestId}`
      const intent = JSON.stringify({ sessionId, eventId })
      const receipt = tx.receipt(key)
      if (receipt)
        return receipt.intent === intent
          ? JSON.parse(receipt.result)
          : { ok: false, code: 'invalid_request' }
      const candidates = tx
        .allAnswers()
        .filter((e) => !e.retracted && e.deviceId === caller.deviceId)
        .flatMap((e) => {
          try {
            const r = JSON.parse(e.responseJson ?? 'null')
            return r?.sessionId === sessionId && Number.isSafeInteger(r.sequence)
              ? [{ ...e, sequence: r.sequence as number }]
              : []
          } catch {
            return []
          }
        })
        .sort((a, b) => b.sequence - a.sequence)
      const last = candidates[0]
      if (!last || last.id !== eventId) return { ok: false, code: 'stale' } as const
      const meta = {
        deviceId: caller.deviceId,
        changeId: deps.newId(),
        at: deps.now().toISOString()
      }
      tx.insertRetraction(deps.stableId(['review-retract', eventId]), eventId, meta)
      const result = { ok: true, kind: last.kind, entryId: last.entryId } as const
      tx.putReceipt(key, intent, JSON.stringify(result), meta)
      return result
    })
  }
  function settings(caller: ReviewCaller, newLimit: unknown) {
    if (!Number.isSafeInteger(newLimit) || (newLimit as number) < 0 || (newLimit as number) > 100)
      return { ok: false, code: 'invalid_request' } as const
    return deps.store.transaction((tx) => {
      tx.setSetting(deps.stableId(['review-settings', caller.libraryId]), newLimit as number, {
        deviceId: caller.deviceId,
        changeId: deps.newId(),
        at: deps.now().toISOString()
      })
      return { ok: true } as const
    })
  }
  function stats(input: {
    days: readonly { date: string; start: string; end: string }[]
    kind?: ReviewKind
  }) {
    return deps.store.transaction((tx) => {
      const events = tx.allAnswers().filter((e) => !e.retracted)
      const first = new Map<string, ReviewEvent>()
      for (const e of events) if (!first.has(e.entryId)) first.set(e.entryId, e)
      const ratings = { 1: 0, 2: 0, 3: 0, 4: 0 }
      const days = input.days.map((day, i) => {
        const inside = (at: string) => at >= day.start && at < day.end
        const given = events.filter(
          (e) => (!input.kind || e.kind === input.kind) && inside(e.reviewedAt)
        )
        if (i === input.days.length - 1) for (const e of given) ratings[e.rating]++
        return {
          date: day.date,
          reviews: given.length,
          newWords: [...first.values()].filter(
            (e) => inside(e.reviewedAt) && (!input.kind || e.kind === input.kind)
          ).length
        }
      })
      return { days, ratings }
    })
  }
  // 0118: the saved words answered "again" most often, for the assistant. Read only.
  function weak(input: { limit: number }) {
    return deps.store.transaction((tx) => {
      const entries = tx.savedEntries(SAVED_LIMIT)
      const tally = new Map<string, { answers: number; again: number; lastReview: string }>()
      for (const event of tx.allAnswers()) {
        if (event.retracted) continue
        const current = tally.get(event.entryId) ?? { answers: 0, again: 0, lastReview: '' }
        current.answers++
        if (event.rating === 1) current.again++
        if (event.reviewedAt > current.lastReview) current.lastReview = event.reviewedAt
        tally.set(event.entryId, current)
      }
      const words = entries.flatMap((entry) => {
        const counted = tally.get(entry.entryId)
        return counted && counted.again
          ? [
              {
                entryId: entry.entryId,
                headword: entry.headword,
                reading: entry.reading,
                ...counted
              }
            ]
          : []
      })
      words.sort(
        (a, b) =>
          b.again - a.again ||
          b.again / b.answers - a.again / a.answers ||
          (a.lastReview < b.lastReview ? 1 : -1)
      )
      return {
        saved: entries.length,
        answered: entries.filter((entry) => tally.has(entry.entryId)).length,
        words: words.slice(0, input.limit),
        truncated: words.length > input.limit
      }
    })
  }
  return {
    queue,
    answer: refuseNewer(answer),
    undo: failNewer(undo),
    settings: failNewer(settings),
    stats,
    weak
  }
}
