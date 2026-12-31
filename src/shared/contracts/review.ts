// Reviewing saved words with FSRS (0087). Opening the review only shows what is
// due; pressing a rating records one answer. Answers are kept forever and the
// schedule is worked out from them on each computer.

export const reviewChannels = {
  queue: 'review:queue',
  answer: 'review:answer',
  begin: 'review:begin',
  end: 'review:end',
  submit: 'review:submit',
  undo: 'review:undo',
  settings: 'review:settings',
  stats: 'review:stats'
} as const

// 1 = again, 2 = hard, 3 = good, 4 = easy.
export type ReviewRating = 1 | 2 | 3 | 4
export type ReviewKind = 'recognition' | 'recall' | 'listening'
export interface ReviewContext {
  readonly text: string
  readonly source: 'example' | 'excerpt'
  readonly sourceId: string
  readonly masked?: string
}
export interface ReviewChoice {
  readonly id: string
  readonly text: string
  readonly reading: string
}

export interface ReviewCard {
  readonly cardId?: string
  readonly kind?: ReviewKind
  readonly exerciseId?: string
  readonly choices?: readonly ReviewChoice[]
  readonly correctChoiceId?: string
  readonly example?: ReviewContext | null
  readonly entryId: string
  readonly headword: string
  readonly reading: string
  // From the exercise's snapshot; for a word never reviewed, from the base pack.
  readonly meanings: readonly string[]
  // The latest sentence the word was met in, if any.
  readonly context: string | null
  readonly isNew: boolean
  readonly isNewWord?: boolean
  readonly state: 'new' | 'learning' | 'review' | 'relearning'
  readonly reps: number
  readonly lapses: number
  // When it would next be due for each rating if answered now.
  readonly preview: Readonly<Record<ReviewRating, string>>
}

export type ReviewQueueResult =
  | {
      readonly ok: true
      // Due cards first (oldest first), then new ones within today's limit.
      readonly cards: readonly ReviewCard[]
      readonly counts: {
        readonly due: number
        readonly newAvailable: number
        readonly reviewedToday: number
        readonly newToday: number
        readonly newLimit: number
      }
      readonly nextDue: string | null
      readonly unavailable?: {
        readonly meanings: number
        readonly choices: number
        readonly skipped?: number
      }
    }
  | { readonly ok: false; readonly code: 'database_unavailable' | 'failed' }

export type ReviewAnswerResult =
  | { readonly ok: true; readonly due: string | null }
  | {
      readonly ok: false
      readonly code:
        | 'database_unavailable'
        | 'invalid_request'
        | 'not_found'
        | 'stale'
        | 'record_newer'
        | 'failed'
    }

export interface ReviewApi {
  queue(options?: ReviewQueueOptions): Promise<ReviewQueueResult>
  // `requestId`: chosen once per button press; retrying it records nothing new.
  answer(requestId: string, entryId: string, rating: ReviewRating): Promise<ReviewAnswerResult>
  begin(): Promise<{ readonly ok: true; readonly sessionId: string } | ReviewFailure>
  end(sessionId: string): Promise<void>
  submit(input: ReviewSubmission): Promise<ReviewAnswerResult>
  undo(
    sessionId: string,
    requestId: string
  ): Promise<
    { readonly ok: true; readonly kind: ReviewKind; readonly entryId: string } | ReviewFailure
  >
  settings(newLimit: number): Promise<{ readonly ok: true } | ReviewFailure>
  stats(
    kind?: ReviewKind
  ): Promise<{ readonly ok: true; readonly stats: ReviewStats } | ReviewFailure>
}
export type ReviewFailure = {
  readonly ok: false
  readonly code:
    'database_unavailable' | 'invalid_request' | 'not_found' | 'stale' | 'record_newer' | 'failed'
}
export interface ReviewQueueOptions {
  readonly sessionId: string
  readonly kind: ReviewKind
  readonly examples: boolean
  readonly skipCardId?: string
  readonly resetSkipped?: boolean
}
export interface ReviewSubmission {
  readonly sessionId: string
  readonly cardId: string
  readonly requestId: string
  readonly rating: ReviewRating
  readonly choiceId?: string
}
export interface ReviewStats {
  readonly days: readonly {
    readonly date: string
    readonly reviews: number
    readonly newWords: number
  }[]
  readonly ratings: Readonly<Record<ReviewRating, number>>
  readonly timeZone: string
}
