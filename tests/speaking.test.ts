import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { sharedFolder } from './shared-folder'
import { withLibrary } from './folder-app-support'
import { speechOf, waiting, whole, type RecordingHost } from './recording-support'
import { assessmentRequest, parseAssessment, wavDurationMs } from '../src/main/modules/speech'
import { createMicrophoneGate } from '../src/main/microphone'
import { openEngine } from '../src/main/database/connection'
import { createSpeakingStore } from '../src/main/database/speaking'
import { createSpeakingOperations } from '../src/main/use-cases/speaking'

// Speaking practice (0089). Plain Node: a fake Azure, real WAV files, real SQLite
// through the database thread protocol, and sync to a second computer.

const AZURE_KEY = '0123456789abcdef0123456789abcdef'
function wav(seconds: number, rate = 16_000): Uint8Array {
  const samples = Math.round(seconds * rate)
  const bytes = new Uint8Array(44 + samples * 2)
  const view = new DataView(bytes.buffer)
  const ascii = (offset: number, text: string) =>
    [...text].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)))
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + samples * 2, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, samples * 2, true)
  for (let i = 0; i < samples; i++) view.setInt16(44 + i * 2, Math.sin(i / 8) * 8000, true)
  return bytes
}

const AZURE_OK = {
  RecognitionStatus: 'Success',
  DisplayText: '食べる。',
  NBest: [
    {
      Display: '食べる。',
      PronunciationAssessment: {
        AccuracyScore: 82.5,
        FluencyScore: 90,
        CompletenessScore: 100,
        PronScore: 86.3
      },
      Words: [
        { Word: '食べ', PronunciationAssessment: { AccuracyScore: 95, ErrorType: 'None' } },
        {
          Word: 'る',
          PronunciationAssessment: { AccuracyScore: 41, ErrorType: 'Mispronunciation' }
        }
      ]
    }
  ]
}
const body = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))

test('the microphone opens only for the main page, audio only, right after Record', () => {
  let clock = 1_000
  const gate = createMicrophoneGate(() => clock)
  const audio = {
    fromMainWindow: true,
    permission: 'media',
    isMainFrame: true,
    mediaTypes: ['audio']
  }
  assert.equal(gate.allows(audio), false, 'not armed')
  gate.arm()
  assert.equal(gate.allows({ ...audio, mediaTypes: ['audio', 'video'] }), false, 'no camera')
  assert.equal(gate.allows({ ...audio, isMainFrame: false }), false, 'not from a frame inside')
  assert.equal(gate.allows({ ...audio, fromMainWindow: false }), false, 'not another window')
  assert.equal(gate.allows({ ...audio, permission: 'notifications' }), false)
  assert.equal(gate.allows({ ...audio, mediaTypes: [] }), false)
  assert.equal(gate.allows(audio), true)
  assert.equal(gate.allows(audio), false, 'one request per press')
  gate.arm()
  clock += 10_001
  assert.equal(gate.allows(audio), false, 'arming expires')
})

test('recordings are checked; Azure answers are read without inventing scores', () => {
  assert.equal(wavDurationMs(wav(1.5)), 1500)
  assert.equal(wavDurationMs(wav(1, 44_100)), null, 'only 16 kHz')
  assert.equal(wavDurationMs(wav(31)), null, 'at most 30 seconds')
  assert.equal(wavDurationMs(new Uint8Array(10)), null)
  const broken = wav(1)
  broken[8] = 0
  assert.equal(wavDurationMs(broken), null)

  const request = assessmentRequest(
    { key: AZURE_KEY, region: 'japaneast' },
    'ja-JP',
    '食べる',
    wav(1)
  )
  assert.equal(
    request.url,
    'https://japaneast.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=ja-JP&format=detailed'
  )
  assert.ok(!request.url.includes(AZURE_KEY))
  assert.equal(request.headers['Ocp-Apim-Subscription-Key'], AZURE_KEY)
  assert.deepEqual(
    JSON.parse(Buffer.from(request.headers['Pronunciation-Assessment'], 'base64').toString('utf8')),
    {
      ReferenceText: '食べる',
      GradingSystem: 'HundredMark',
      Granularity: 'Word',
      Dimension: 'Comprehensive',
      EnableMiscue: true
    }
  )

  const read = parseAssessment(body(AZURE_OK))
  assert.equal(read.kind, 'assessed')
  if (read.kind === 'assessed') {
    assert.equal(read.result.pronunciation, 86.3)
    assert.equal(read.result.fluency, 90)
    assert.deepEqual(read.result.words[1], {
      word: 'る',
      accuracy: 41,
      errorType: 'Mispronunciation'
    })
  }
  // Older layout (scores on the result itself), a missing score stays null.
  const flat = parseAssessment(
    body({
      RecognitionStatus: 'Success',
      NBest: [{ Display: 'x', AccuracyScore: 70, PronScore: 72 }]
    })
  )
  assert.ok(flat.kind === 'assessed' && flat.result.accuracy === 70 && flat.result.fluency === null)
  assert.equal(parseAssessment(body({ RecognitionStatus: 'NoMatch' })).kind, 'no_speech')
  // "Success" in the shape Azure gives for a silent recording: no speech, not a 0 score.
  const silent = {
    RecognitionStatus: 'Success',
    DisplayText: '.',
    NBest: [
      {
        Display: '.',
        PronunciationAssessment: {
          AccuracyScore: 0,
          FluencyScore: 0,
          CompletenessScore: 0,
          PronScore: 0
        },
        Words: [{ Word: '食べる', PronunciationAssessment: { ErrorType: 'Omission' } }]
      }
    ]
  }
  assert.equal(parseAssessment(body(silent)).kind, 'no_speech')
  assert.equal(
    parseAssessment(body({ RecognitionStatus: 'InitialSilenceTimeout' })).kind,
    'no_speech'
  )
  assert.equal(parseAssessment(new TextEncoder().encode('<html>')).kind, 'invalid')
  const outOfRange = parseAssessment(
    body({ RecognitionStatus: 'Success', NBest: [{ Display: 'x', AccuracyScore: 400 }] })
  )
  assert.ok(outOfRange.kind === 'assessed' && outOfRange.result.accuracy === null, 'not shown')
})

async function withSetup(
  answers: ({ status: number; body?: unknown } | 'network')[],
  run: (context: {
    host: RecordingHost['host']
    calls: () => number
    waitingFile: (id: string) => string
  }) => Promise<void>
) {
  await withLibrary(async (program) => {
    const speech = speechOf(program, {
      fetch: async () => {
        const answer = answers.shift() ?? { status: 200, body: AZURE_OK }
        if (answer === 'network') throw new TypeError('fetch failed')
        return Response.json(answer.body ?? {}, { status: answer.status })
      }
    })
    await run({
      host: speech.host,
      calls: () => speech.calls.length,
      waitingFile: (id) => waiting(program, id)
    })
  })
}

test('an attempt is saved before Azure is asked; failures keep it for a retry', () =>
  withSetup(
    ['network', 'network', { status: 200, body: AZURE_OK }],
    async ({ waitingFile, host, calls }) => {
      const { api } = host
      const requestId = randomUUID()
      const request = { requestId, text: '食べる', language: 'ja-JP' as const, audio: wav(1.2) }
      // Azure not set up: the recording is kept and the reason is given.
      const missing = await api.assess(request)
      assert.ok(missing.ok)
      assert.equal(missing.attempt.status, 'pending')
      assert.equal(missing.attempt.error, 'not_configured')
      assert.equal(calls(), 0)
      await whole(waitingFile(requestId), request.audio)
      await api.saveCredentials('azure', { key: AZURE_KEY, region: 'japaneast' })
      // Network down twice (one retry): still pending, nothing scored.
      const offline = await api.retryAssessment(requestId)
      assert.ok(
        offline.ok && offline.attempt.status === 'pending' && offline.attempt.error === 'network'
      )
      assert.equal(calls(), 2)
      // Back online: the same attempt gets its result.
      const done = await api.retryAssessment(requestId)
      assert.ok(done.ok)
      assert.equal(done.attempt.status, 'assessed')
      assert.equal(done.attempt.result?.pronunciation, 86.3)
      assert.equal(done.attempt.error, null)
      assert.match(
        done.attempt.recording ?? '',
        new RegExp(`^lingo-asset://speech/recordings/${requestId}\\.wav$`)
      )
      // Already assessed: asking again sends nothing and keeps the result.
      const again = await api.retryAssessment(requestId)
      assert.ok(again.ok && again.attempt.result?.pronunciation === 86.3)
      assert.equal(calls(), 3)
      // Sending the same recording again does not make a second attempt.
      const repeat = await api.assess(request)
      assert.ok(repeat.ok && repeat.attempt.id === requestId)
      assert.equal(calls(), 3)
      // The recording is served; other names are not.
      const served = await host.serve(new Request(done.attempt.recording!))
      assert.equal(served.status, 200)
      assert.equal(served.headers.get('content-type'), 'audio/wav')
      assert.equal(
        (await host.serve(new Request('lingo-asset://speech/recordings/x.wav'))).status,
        404
      )
      const list = await api.attempts('食べる', 'ja-JP')
      assert.ok(list.ok && list.attempts.length === 1)
    }
  ))

test('nothing heard is "record again", refused keys are explained, bad input is refused', () =>
  withSetup(
    [
      { status: 200, body: { RecognitionStatus: 'NoMatch' } },
      { status: 401, body: {} }
    ],
    async ({ host, calls }) => {
      const { api } = host
      await api.saveCredentials('azure', { key: AZURE_KEY, region: 'japaneast' })
      const silent = await api.assess({
        requestId: randomUUID(),
        text: '猫',
        language: 'ja-JP',
        audio: wav(1)
      })
      assert.ok(
        silent.ok && silent.attempt.status === 'no_speech' && silent.attempt.result === null
      )
      const refused = await api.assess({
        requestId: randomUUID(),
        text: '猫',
        language: 'ja-JP',
        audio: wav(1)
      })
      assert.ok(refused.ok && refused.attempt.status === 'pending')
      assert.equal(refused.attempt.error, 'unauthorized')
      assert.equal(calls(), 2)
      for (const bad of [
        { requestId: 'x', text: '猫', language: 'ja-JP', audio: wav(1) },
        { requestId: randomUUID(), text: '', language: 'ja-JP', audio: wav(1) },
        { requestId: randomUUID(), text: '猫', language: 'fr-FR', audio: wav(1) },
        { requestId: randomUUID(), text: '猫', language: 'ja-JP', audio: wav(1, 8000) },
        { requestId: randomUUID(), text: '猫', language: 'ja-JP', audio: new Uint8Array(3) }
      ])
        assert.deepEqual(
          await api.assess(bad as Parameters<typeof api.assess>[0]),
          { ok: false, code: 'invalid_request' },
          JSON.stringify(bad.text + bad.language)
        )
      assert.equal(calls(), 2)
      const list = await api.attempts('猫', 'ja-JP')
      assert.ok(list.ok && list.attempts.length === 2, 'newest first, both kept')
    }
  ))

test('results sync to another computer, which shows them without assessing again', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-speaking-sync-'))
  const open = (name: string, join?: string) =>
    openEngine({
      file: path.join(directory, name, 'library.sqlite'),
      deviceId: randomUUID(),
      backupDirectory: path.join(directory, name, 'backups'),
      newLibraryId: join
    })
  const a = await open('A')
  const b = await open('B', a.status.libraryId)
  const { pass } = sharedFolder(directory)
  const ops = (engine: typeof a) =>
    createSpeakingOperations({
      store: createSpeakingStore(engine),
      newId: randomUUID,
      now: () => new Date()
    })
  try {
    const id = randomUUID()
    const onA = ops(a)
    assert.equal(
      onA.begin(a.status.deviceId, {
        id,
        text: '食べる',
        language: 'ja-JP',
        durationMs: 1200,
        digest: createHash('sha256').update(wav(1.2)).digest('hex')
      }).kind,
      'created'
    )
    const read = parseAssessment(body(AZURE_OK))
    assert.ok(read.kind === 'assessed')
    onA.finish(a.status.deviceId, id, { kind: 'assessed', result: read.result, engine: 'test' })
    await pass(a)
    await pass(b)
    const onB = ops(b).list('食べる', 'ja-JP')
    assert.ok(onB && onB.length === 1)
    assert.equal(onB[0].status, 'assessed')
    assert.equal(onB[0].result?.pronunciation, 86.3)
    // A late, failed answer on A cannot turn the result back into "pending".
    onA.finish(a.status.deviceId, id, { kind: 'failed', error: 'network' })
    assert.equal(onA.get(id)?.status, 'assessed')
  } finally {
    a.close()
    b.close()
    await rm(directory, { recursive: true, force: true })
  }
})
