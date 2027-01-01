import assert from 'node:assert/strict'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { createSpeechHost, type SpeechSend } from '../src/main/speech/api'
import { createSpeechStore, type Cipher } from '../src/main/speech/store'
import type { AssessRequest } from '../src/shared/contracts/speech'
import type { DatabaseClient } from '../src/main/database'
import type { SpeechSpaceApi } from '../src/shared/contracts/speech-space'
import { digestOf, mark, ownOf, Program, query, until, watch } from './folder-app-support'
import { wav } from './folder-app-wav'
import { DAY, latest, lineText, put, readPart, type FoundLine } from './folder-support'

export const key = 'recording-fixture-key-0123456789abcdef'
// Provider and OS key encryption stand in for Azure and Electron safeStorage. All audio and
// settings are synthetic. The host sends through the same request boundary as bootstrap.
const cipher: Cipher = {
  available: async () => true,
  encrypt: async (text) => Buffer.from(text.split('').reverse().join('')),
  decrypt: async (bytes) => bytes.toString().split('').reverse().join('')
}

export const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export const proof = (bytes: Uint8Array) => `${bytes.length}:${sha(bytes)}`

export function sample(sound = 0, requestId: string = randomUUID()): AssessRequest {
  const audio = wav()
  audio[44] = sound
  return { requestId, text: '食べる。', language: 'ja-JP', audio }
}

export const url = (id: string) => `lingo-asset://speech/recordings/${id}.wav`
export const initial = (id: string) => `recordings/${id}.wav`
export const placement = (id: string, change: string, kept: boolean) =>
  `recordings/${kept ? 'kept/' : ''}${id}.${change}.wav`
export const speechDirectory = (p: Program) =>
  path.join(p.userData, 'data', 'speech', p.db.status.libraryId)
export const waiting = (p: Program, id: string) => path.join(speechDirectory(p), initial(id))
export const inDrive = (p: Program, root: string, file: string) =>
  ownOf(root, p.db.status.libraryId, file)
export const recordingPath = '/recordings/(kept/)?[^/]+[.]wav$'

export async function whole(file: string, bytes: Uint8Array | null) {
  assert.equal(await digestOf(file), bytes && proof(bytes), file)
}

export async function assertRecord(p: Program, id: string, digest: string) {
  const rows = await query(
    p.db.status.file,
    'SELECT recording_digest FROM speaking_attempts WHERE id = ?',
    id
  )
  assert.deepEqual(rows, [{ recording_digest: digest }])
}

export async function days(p: Program, count: number, check?: () => Promise<void>) {
  for (let day = 0; day < count; day++) {
    p.clock.tick(DAY)
    await p.pass()
    await check?.()
  }
}

export const score = {
  pronunciation: 86.3,
  accuracy: 82.5,
  fluency: 90,
  completeness: 100,
  recognized: '食べる。',
  words: []
}

export function azureScore() {
  return Response.json({
    RecognitionStatus: 'Success',
    NBest: [
      {
        Display: score.recognized,
        PronScore: 86.3,
        AccuracyScore: 82.5,
        FluencyScore: 90,
        CompletenessScore: 100
      }
    ]
  })
}

export function speechOf(
  p: Program,
  options: {
    fetch?: SpeechSend
    database?: DatabaseClient | null
    wait?: (ms: number) => Promise<void>
  } = {}
) {
  const calls: Parameters<SpeechSend>[0][] = []
  let closing = false
  // Only this composition adapter needs the implementation's names. The design specifies the
  // contracts and paths, but leaves the injection of the folder host into the speech host open.
  const deps = {
    store: createSpeechStore(path.join(p.userData, 'speech'), cipher, p.clock.now),
    database: Promise.resolve(options.database === undefined ? p.db : options.database),
    speech: speechDirectory(p),
    root: async () => (await p.app.status()).root,
    mayWrite: () => p.app.mayWrite(),
    requestPass: () => p.app.request('focus'),
    clock: p.clock,
    isClosing: () => closing,
    wait: options.wait,
    fetch: async (...args: Parameters<SpeechSend>) => {
      calls.push(args[0])
      return options.fetch ? options.fetch(...args) : azureScore()
    }
  }
  const host = createSpeechHost(deps)
  p.pauseSending = () => {
    closing = true
    host.pause()
  }
  p.resumeSending = () => {
    closing = false
    host.resume()
  }
  return {
    host,
    api: host.api,
    calls,
    get space(): SpeechSpaceApi {
      assert.ok(host.space, 'the speech host exposes the recording space API')
      return host.space
    }
  }
}

export type RecordingHost = ReturnType<typeof speechOf>

export async function configure(speech: RecordingHost) {
  assert.deepEqual(await speech.api.saveCredentials('azure', { key, region: 'japaneast' }), {
    ok: true
  })
}

export async function assessed(speech: RecordingHost, request = sample()) {
  const answer = await speech.api.assess(request)
  assert.ok(answer.ok, JSON.stringify(answer))
  return answer.attempt
}

export async function view(speech: RecordingHost, request: AssessRequest) {
  const found = await speech.api.attempts(request.text, request.language)
  assert.ok(found.ok)
  const attempt = found.attempts.find(({ id }) => id === request.requestId)
  assert.ok(attempt, 'attempt is listed')
  return attempt
}

export async function serve(
  speech: RecordingHost,
  id: string,
  status: number,
  bytes?: Uint8Array,
  range?: string
) {
  const response = await speech.host.serve(
    new Request(url(id), range ? { headers: { Range: range } } : undefined)
  )
  assert.equal(response.status, status)
  if (bytes) assert.equal(proof(new Uint8Array(await response.arrayBuffer())), proof(bytes))
  return response
}

export async function wish(p: Program, id: string, kept: boolean, change: string | null) {
  p.clock.tick()
  // The real transaction, independently of the host's immediate pass scheduling.
  const answer = await p.db.call('recording.keep', { id, kept, change })
  assert.equal(answer.kind, 'saved', JSON.stringify(answer))
}

export async function line(root: string, id: string, kind = 'speaking-attempt') {
  const found = latest((await readPart(root)).lines, kind, id)
  assert.ok(found, `the folder has ${kind} for ${id}`)
  return found
}

export async function deliver(p: Program, root: string, record: FoundLine) {
  // A later local click in these scenarios is causally after the delivered wish. Keep
  // these two fixture clocks aligned for that click. Ordinary journal lines change no clock.
  if (record.kind === 'recording-keep')
    p.board.time = Math.max(p.board.time, Date.parse(record.time))
  const file = inDrive(p, root, record.file)
  await mkdir(path.dirname(file), { recursive: true })
  await appendFile(file, record.raw + '\n')
}

export const copyBytes = async (from: string, to: string) => put(to, await readFile(from))

export async function withPeer<T>(p: Program, run: (peer: Program, root: string) => Promise<T>) {
  const peer = new Program(p.directory, path.join(p.directory, 'peer-profile'))
  const root = await peer.folder('peer-folder')
  await mark(root, p.db.status.libraryId)
  try {
    await peer.start()
    await peer.choose(root)
    return await run(peer, root)
  } finally {
    await peer.clean()
  }
}

export async function newer(
  p: Program,
  root: string,
  request: AssessRequest,
  kind: 'speaking-attempt' | 'recording-keep'
) {
  // An older program cannot produce these lines. Use the real checksummed envelope and
  // simulate only the unrecognised format of the future writer.
  const device = randomUUID()
  const file = inDrive(p, root, `learning/speaking/2026-12.${device}.jsonl`)
  await put(
    file,
    lineText({
      library: p.db.status.libraryId,
      kind,
      device,
      id: request.requestId,
      format: 999,
      change: randomUUID(),
      time: p.clock.now().toISOString(),
      data: { future: true }
    }) + '\n'
  )
  return file
}

export async function atCall<T>(what: string, event: () => boolean, work: Promise<T>) {
  const watched = watch(work)
  await until(what, () => event() || watched.done, 3500)
  if (!event()) await work
  assert.ok(event(), `the operation never reached ${what}`)
}
