import { createEmptyCard, fsrs, FSRSVersion, generatorParameters, Rating, State } from 'ts-fsrs'
import type { Card, Grade } from 'ts-fsrs'

// The only place that uses ts-fsrs (0087). A schedule is never stored or synced:
// it is replayed from the answers, in time order, so every computer that has the
// same answers computes the same schedule (0080: derived data comes from events).
// Fuzz stays off (the library default): it would make computers disagree.

export type ReviewRating = 1 | 2 | 3 | 4
export const RATINGS: readonly ReviewRating[] = [1, 2, 3, 4]

// Recorded with every answer, so an answer can later be read with the algorithm
// that was current when it was given.
export const SCHEDULER = `ts-fsrs ${FSRSVersion}; retention 0.9; no fuzz`

const scheduler = fsrs(generatorParameters({ enable_fuzz: false, request_retention: 0.9 }))

export interface ReviewAnswer {
  readonly rating: ReviewRating
  readonly reviewedAt: string
}

export type ScheduleState = 'new' | 'learning' | 'review' | 'relearning'

export interface Schedule {
  readonly state: ScheduleState
  // When it is next due; null for a card never answered.
  readonly due: string | null
  readonly reps: number
  readonly lapses: number
  readonly lastReview: string | null
  readonly stability: number
  readonly difficulty: number
}

const STATES: Record<State, ScheduleState> = {
  [State.New]: 'new',
  [State.Learning]: 'learning',
  [State.Review]: 'review',
  [State.Relearning]: 'relearning'
}

const GRADES: Record<ReviewRating, Grade> = {
  1: Rating.Again,
  2: Rating.Hard,
  3: Rating.Good,
  4: Rating.Easy
}

export const isRating = (value: unknown): value is ReviewRating =>
  value === 1 || value === 2 || value === 3 || value === 4

const time = (value: string) => {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

// Answers sorted by time (then by the caller's tie-break order).
function card(answers: readonly ReviewAnswer[]): Card | null {
  let current: Card | null = null
  for (const answer of answers) {
    const parsed: number | null = time(answer.reviewedAt)
    if (parsed === null || !isRating(answer.rating)) continue
    // A computer whose clock was behind may report a time before the previous
    // answer; it is treated as given right after it.
    const last: number | undefined = current?.last_review?.getTime()
    const at: Date = new Date(last !== undefined && parsed < last ? last : parsed)
    const base: Card = current ?? createEmptyCard(at)
    current = scheduler.next(base, at, GRADES[answer.rating]).card
  }
  return current
}

const toSchedule = (value: Card | null): Schedule =>
  value
    ? {
        state: STATES[value.state],
        due: value.due.toISOString(),
        reps: value.reps,
        lapses: value.lapses,
        lastReview: value.last_review ? value.last_review.toISOString() : null,
        stability: value.stability,
        difficulty: value.difficulty
      }
    : { state: 'new', due: null, reps: 0, lapses: 0, lastReview: null, stability: 0, difficulty: 0 }

export function replay(answers: readonly ReviewAnswer[]): Schedule {
  return toSchedule(card(answers))
}

// When the card would next be due for each rating, if answered at `now`.
export function preview(answers: readonly ReviewAnswer[], now: Date): Record<ReviewRating, string> {
  const current: Card | null = card(answers)
  const base: Card = current ?? createEmptyCard(now)
  const last: number | undefined = current?.last_review?.getTime()
  const at = last !== undefined && now.getTime() < last ? new Date(last) : now
  const result = {} as Record<ReviewRating, string>
  for (const rating of RATINGS)
    result[rating] = scheduler.next(base, at, GRADES[rating]).card.due.toISOString()
  return result
}
