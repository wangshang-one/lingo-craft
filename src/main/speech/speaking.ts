import path from 'node:path'
import { waitingDigest, digestOf } from './audio'
import {
  ASSESSMENT_ENGINE,
  assessmentRequest,
  failureFor,
  isLanguage,
  parseAssessment,
  speechText,
  wavDurationMs,
  type SpeechHttpRequest
} from '../modules/speech'
import {
  SPEAKING_MAX_BYTES,
  type AssessRequest,
  type AssessResult,
  type AttemptsResult,
  type SpeakingAttempt
} from '../../shared/contracts/speech'
import { ASSET_SCHEME } from '../../shared/contracts/reader'
import type { DatabaseClient } from '../database'
import type { SpeechStore } from './store'
import type { SpeakingOutcome, SpeakingRecord } from '../use-cases/speaking'
import { parseSpeakingSource } from '../use-cases/speaking'

// Host side of speaking practice (0089). Order matters (0019): the recording is
// written to disk and the attempt saved as "pending" before Azure is asked, so a
// failure never loses the recording and can be retried. Assessing the same
// attempt twice at once is merged; an attempt already assessed is not sent again.

export const RECORDINGS_PATH = 'recordings'
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function createSpeakingHost(deps: {
  view: ReturnType<typeof import('./space-service').createSpeechSpace>['view']
  read: ReturnType<typeof import('./audio').createAudio>['recording']
  speech: (db: DatabaseClient) => string
  isClosing?: () => boolean
  saved?: (id: string) => void
  readonly store: SpeechStore
  readonly database: Promise<DatabaseClient | null>
  readonly send: (request: SpeechHttpRequest) => Promise<{ status: number; body: Uint8Array }>
}) {
  const { store } = deps
  const saves = new Map<string, Promise<AssessResult | DatabaseClient>>()
  const saving = new Set<Promise<AssessResult | DatabaseClient>>()
  let paused: Promise<void> | undefined
  let resume: (() => void) | undefined
  const running = new Map<string, Promise<AssessResult>>()

  const view = async (record: SpeakingRecord): Promise<SpeakingAttempt> => {
    const location = await deps.view(record.id)
    return {
      ...(record.source ? { source: record.source } : {}),
      id: record.id,
      text: record.text,
      language: record.language,
      status: record.status,
      result: record.result,
      error: record.error,
      durationMs: record.durationMs,
      createdAt: record.createdAt,
      recording:
        location.recordingState === 'available'
          ? `${ASSET_SCHEME}://speech/${RECORDINGS_PATH}/${record.id}.wav`
          : null,
      ...location
    }
  }

  async function run(client: DatabaseClient, id: string, initial: boolean): Promise<AssessResult> {
    if (await client.call('speaking.held', { id })) return failed('record_newer')
    const attempt = await client.call('speaking.get', { id })
    if (!attempt) return { ok: false, code: 'not_found' }
    if (attempt.status === 'assessed' || attempt.status === 'no_speech')
      return { ok: true, attempt: await view(attempt) }
    const finish = async (outcome: SpeakingOutcome): Promise<AssessResult> => {
      const saved = await client.call('speaking.finish', { id, outcome })
      if (saved && 'kind' in saved) return failed(saved.reason)
      return saved ? { ok: true as const, attempt: await view(saved) } : failed('failed')
    }
    const credentials = await store.credentials('azure')
    if (!credentials) return finish({ kind: 'failed', error: 'not_configured' })
    const wav = await deps.read(id)
    if (typeof wav === 'number')
      return failed(wav === 404 ? 'not_found' : wav === 422 ? 'audio_damaged' : 'audio_unreadable')
    let answer: { status: number; body: Uint8Array } | null = null
    for (let round = 0; round < 2 && !answer; round++) {
      // An initial save can finish during a cancelled close. Only resume it
      // after the pages are taking input again. A retry ends on close.
      if (initial) while (paused) await paused
      const current = await client.call('recording.get', { id })
      if (current?.held) return failed('record_newer')
      if (
        !current ||
        current.digest !== attempt.digest ||
        current.status !== 'pending' ||
        paused ||
        deps.isClosing?.()
      )
        return failed('failed')
      try {
        answer = await deps.send(
          assessmentRequest(credentials, attempt.language, attempt.text, wav)
        )
      } catch {
        if (round) return finish({ kind: 'failed', error: 'network' })
        continue
      }
      if (answer.status >= 500 && round === 0) answer = null
    }
    if (!answer) return finish({ kind: 'failed', error: 'network' })
    if (answer.status < 200 || answer.status >= 300) {
      const reason = failureFor(
        'azure',
        answer.status,
        new TextDecoder().decode(answer.body.slice(0, 4096))
      )
      return finish({ kind: 'failed', error: reason.code })
    }
    const outcome = parseAssessment(answer.body)
    if (outcome.kind === 'invalid') return finish({ kind: 'failed', error: 'failed' })
    return finish(
      outcome.kind === 'assessed'
        ? { kind: 'assessed', result: outcome.result, engine: ASSESSMENT_ENGINE }
        : { kind: 'no_speech', engine: ASSESSMENT_ENGINE }
    )
  }

  const failed = (code: Exclude<AssessResult, { ok: true }>['code']): AssessResult => ({
    ok: false,
    code
  })

  function once(client: DatabaseClient, id: string, initial = false): Promise<AssessResult> {
    const pending = running.get(id)
    if (pending) return pending
    const work = run(client, id, initial)
      .catch((error: unknown) => {
        console.error('Assessment failed', error instanceof Error ? error.message : 'unknown')
        return failed('failed')
      })
      .finally(() => running.delete(id))
    running.set(id, work)
    return work
  }

  async function save(request: AssessRequest): Promise<AssessResult | DatabaseClient> {
    const audio = request?.audio instanceof Uint8Array ? request.audio : null
    const text = speechText(request?.text)
    const source = request?.source === undefined ? null : parseSpeakingSource(request.source)
    const durationMs = audio && audio.byteLength <= SPEAKING_MAX_BYTES ? wavDurationMs(audio) : null
    if (
      typeof request?.requestId !== 'string' ||
      !ID.test(request.requestId) ||
      !text ||
      (request?.source !== undefined && (!source || speechText(source.anchor.text) !== text)) ||
      !isLanguage(request.language) ||
      durationMs === null
    )
      return failed('invalid_request')
    const client = await deps.database
    if (!client) return failed('database_unavailable')
    try {
      if (await client.call('speaking.held', { id: request.requestId }))
        return failed('record_newer')

      const id = request.requestId
      const digest = digestOf(audio!)
      const file = path.join(deps.speech(client), 'recordings', id + '.wav')
      const waiting = await waitingDigest(file)
      const existing = await client.call('recording.get', { id })
      if (existing?.held) return failed('record_newer')
      if ((existing && existing.digest !== digest) || (waiting && waiting !== digest))
        return failed('invalid_request')
      if (!existing && !waiting) {
        if (await client.call('speaking.held', { id })) return failed('record_newer')
        await store.recordings.write(file, audio!)
      }
      const begun = await client.call('speaking.begin', {
        id,
        digest,
        text,
        language: request.language,
        durationMs,
        ...(source ? { source } : {})
      })
      if (begun.kind === 'rejected') return failed(begun.reason)
    } catch (error) {
      console.error('Saving the recording failed', error instanceof Error ? error.message : '')
      return failed('failed')
    }
    deps.saved?.(request.requestId)
    return client
  }
  return {
    pause() {
      paused ??= new Promise<void>((resolve) => {
        resume = resolve
      })
    },
    resume() {
      resume?.()
      paused = undefined
    },
    async settle() {
      return (await Promise.all([...saving])).every((result) => !('ok' in result))
    },
    async assess(request: AssessRequest): Promise<AssessResult> {
      const id = request?.requestId
      const work = (saves.get(id) ?? Promise.resolve()).then(() => save(request))
      saves.set(id, work)
      saving.add(work)
      try {
        const result = await work
        if ('ok' in result) return result
        return once(result, request.requestId, true)
      } finally {
        saving.delete(work)
        if (saves.get(id) === work) saves.delete(id)
      }
    },
    async retryAssessment(attemptId: string): Promise<AssessResult> {
      if (typeof attemptId !== 'string' || !ID.test(attemptId)) return failed('invalid_request')
      const client = await deps.database
      if (!client) return failed('database_unavailable')
      return once(client, attemptId)
    },
    async attempts(text: string, language: string): Promise<AttemptsResult> {
      const client = await deps.database
      if (!client) return { ok: false, code: 'database_unavailable' }
      try {
        const list = await client.call('speaking.list', { text, language })
        if (!list) return { ok: false, code: 'invalid_request' }
        return { ok: true, attempts: await Promise.all(list.map(view)) }
      } catch {
        return { ok: false, code: 'failed' }
      }
    }
  }
}

export type SpeakingHost = ReturnType<typeof createSpeakingHost>
