import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs, { appendFile, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { isKey, isRegion, speechText } from '../src/main/modules/speech'
import { azureRequest, failureFor, googleRequest } from '../src/main/modules/speech/providers'
import { createSpeechStore, type Cipher } from '../src/main/speech/store'
import { createSpeechHost, type SpeechSend } from '../src/main/speech/api'
import type { SpeechHttpRequest } from '../src/main/modules/speech'
import { withLibrary, type Program } from './folder-app-support'
import { journal, lineText, put, readPart } from './folder-support'
import { folderPath, unchanged } from './library-support'
import { speechOf } from './recording-support'

// Read-aloud (0088). Plain Node: fake Google/Azure answers, real files, a fake
// system cipher. No real service is ever called.

const GOOGLE_KEY = 'AIzaTestKey-0123456789'
const AZURE_KEY = '0123456789abcdef0123456789abcdef'
const AUDIO = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4])

// Reversible and obviously not plain text.
const cipher = (available = true): Cipher => ({
  available: async () => available,
  encrypt: async (text) => Buffer.from('enc:' + [...text].reverse().join(''), 'utf8'),
  decrypt: async (data) => [...data.toString('utf8').slice(4)].reverse().join('')
})

type Answer = { status: number; body?: unknown; delayMs?: number } | 'network'
function fakeServices(answers: Partial<Record<'google' | 'azure', Answer[]>> = {}) {
  const calls: { provider: 'google' | 'azure'; request: SpeechHttpRequest }[] = []
  const send: SpeechSend = async (request) => {
    const provider = request.url.includes('googleapis') ? 'google' : 'azure'
    calls.push({ provider, request })
    const answer = answers[provider]?.shift() ?? { status: 200 }
    if (answer === 'network') throw new TypeError('fetch failed')
    if (answer.delayMs) await new Promise((resolve) => setTimeout(resolve, answer.delayMs))
    if (answer.status !== 200)
      return new Response(JSON.stringify(answer.body ?? { error: 'no' }), {
        status: answer.status
      })
    return provider === 'google'
      ? new Response(JSON.stringify({ audioContent: Buffer.from(AUDIO).toString('base64') }))
      : new Response(AUDIO)
  }
  return { calls, send }
}

async function withHost(
  run: (context: {
    directory: string
    host: ReturnType<typeof createSpeechHost>
    calls: ReturnType<typeof fakeServices>['calls']
  }) => Promise<void>,
  options: { answers?: Parameters<typeof fakeServices>[0]; encryption?: boolean } = {}
): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-speech-'))
  try {
    const services = fakeServices(options.answers)
    const store = createSpeechStore(
      directory,
      cipher(options.encryption ?? true),
      () => new Date(2026, 10, 14)
    )
    const host = createSpeechHost({
      store,
      fetch: services.send,
      wait: async () => {}
    })
    await run({ directory, host, calls: services.calls })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function withFolderHost(
  run: (context: {
    host: ReturnType<typeof createSpeechHost>
    calls: ReturnType<typeof fakeServices>['calls']
    program: Program
    root: string
    library: string
  }) => Promise<void>,
  options: { answers?: Parameters<typeof fakeServices>[0] } = {}
) {
  await withLibrary(async (program, root, library) => {
    const { send, calls } = fakeServices(options.answers)
    const { host } = speechOf(program, { fetch: send, wait: async () => {} })
    await run({ host, calls, program, root, library })
  })
}

test('requests carry keys in headers, never in the address; Azure text is escaped', () => {
  const google = googleRequest(
    { key: GOOGLE_KEY, region: null },
    'ja-JP',
    'ja-JP-Chirp3-HD-Aoede',
    '食べる'
  )
  assert.equal(google.url, 'https://texttospeech.googleapis.com/v1/text:synthesize')
  assert.equal(google.headers['X-Goog-Api-Key'], GOOGLE_KEY)
  assert.deepEqual(JSON.parse(String(google.body)), {
    input: { text: '食べる' },
    voice: { languageCode: 'ja-JP', name: 'ja-JP-Chirp3-HD-Aoede' },
    audioConfig: { audioEncoding: 'MP3' }
  })
  const azure = azureRequest(
    { key: AZURE_KEY, region: 'japaneast' },
    'ja-JP',
    'ja-JP-NanamiNeural',
    'A&B <tag> "x"'
  )
  assert.equal(azure.url, 'https://japaneast.tts.speech.microsoft.com/cognitiveservices/v1')
  assert.equal(azure.headers['Ocp-Apim-Subscription-Key'], AZURE_KEY)
  assert.ok(!azure.url.includes(AZURE_KEY) && !google.url.includes(GOOGLE_KEY))
  assert.match(String(azure.body), /A&amp;B &lt;tag&gt; &quot;x&quot;/)
  assert.throws(() => azureRequest({ key: AZURE_KEY, region: 'evil.example/' }, 'ja-JP', 'v', 'x'))
  assert.ok(isRegion('japaneast') && !isRegion('Japan East') && !isRegion('a.b'))
  assert.ok(isKey(GOOGLE_KEY) && !isKey('short') && !isKey('has space in it 123'))
  assert.equal(speechText('  食べる\n '), '食べる')
  assert.equal(speechText(''), null)
  assert.equal(speechText('あ'.repeat(501)), null)
})

test('service answers are mapped to reasons the page can explain', () => {
  assert.equal(failureFor('google', 400, '{"reason":"API_KEY_INVALID"}').code, 'unauthorized')
  assert.equal(failureFor('google', 400, '{"error":"bad voice"}').code, 'invalid_request')
  assert.equal(failureFor('google', 403, 'SERVICE_DISABLED').code, 'unauthorized')
  assert.equal(failureFor('azure', 401, '').code, 'unauthorized')
  assert.equal(failureFor('azure', 403, 'Out of call volume quota').code, 'rate_limited')
  assert.equal(failureFor('azure', 429, '').code, 'rate_limited')
  assert.deepEqual(failureFor('azure', 503, ''), { code: 'service_unavailable', retry: true })
})

test('keys are saved encrypted, never shown again, and refused without encryption', async () => {
  await withHost(async ({ directory, host }) => {
    const { api } = host
    assert.deepEqual(await api.saveCredentials('google', { key: 'short' }), {
      ok: false,
      code: 'invalid_request'
    })
    assert.deepEqual(
      await api.saveCredentials('azure', { key: AZURE_KEY, region: 'bad region!' }),
      {
        ok: false,
        code: 'invalid_request'
      }
    )
    assert.deepEqual(await api.saveCredentials('google', { key: ` ${GOOGLE_KEY} ` }), { ok: true })
    assert.deepEqual(
      await api.saveCredentials('azure', { key: AZURE_KEY, region: ' JapanEast ' }),
      { ok: true }
    )
    const file = await readFile(path.join(directory, 'credentials.json'), 'utf8')
    assert.ok(!file.includes(GOOGLE_KEY) && !file.includes(AZURE_KEY))
    const status = await api.status()
    assert.ok(status.ok)
    assert.ok(!JSON.stringify(status).includes(GOOGLE_KEY))
    assert.equal(status.providers.google.configured, true)
    assert.equal(status.providers.azure.region, 'japaneast')
    assert.equal(status.providers.google.voices['ja-JP'], 'ja-JP-Chirp3-HD-Aoede')
    assert.deepEqual(await api.clearCredentials('google'), { ok: true })
    const after = await api.status()
    assert.ok(after.ok && !after.providers.google.configured && after.providers.azure.configured)
  })
  await withHost(
    async ({ directory, host }) => {
      assert.deepEqual(await host.api.saveCredentials('google', { key: GOOGLE_KEY }), {
        ok: false,
        code: 'encryption_unavailable'
      })
      assert.deepEqual(await readdir(directory), [])
      const status = await host.api.status()
      assert.ok(status.ok && !status.encryption)
    },
    { encryption: false }
  )
})

test('library voice changes have their own audio; the credentials test always calls the provider', async (context) => {
  await withFolderHost(async ({ host, calls, program, root, library }) => {
    const { api } = host
    const oldFile = path.join(program.userData, 'speech', 'settings.json')
    const oldData = JSON.stringify({ voices: { google: { 'ja-JP': 'ja-JP-Chirp3-HD-Kore' } } })
    await put(oldFile, oldData)
    const reads = context.mock.method(fs, 'readFile')
    const status = await api.status()
    assert.ok(status.ok)
    assert.equal(
      reads.mock.calls.some(({ arguments: [file] }) => file === oldFile),
      false
    )
    assert.equal(status.providers.google.voices['ja-JP'], 'ja-JP-Chirp3-HD-Aoede')
    const peer = randomUUID()
    const file = folderPath(
      root,
      journal('setting', program.clock.now().toISOString().slice(0, 7), peer)
    )
    const record = (value: string) =>
      lineText({
        library,
        kind: 'setting',
        id: 'speech.voice.google.ja-JP',
        device: peer,
        change: randomUUID(),
        time: program.clock.now().toISOString(),
        data: { value }
      }) + '\n'
    const unavailable = record('ja-JP-FutureVoice')
    await put(file, unavailable)
    await program.pass('full')
    assert.deepEqual(await api.speak({ text: '食べる', language: 'ja-JP' }), {
      ok: false,
      code: 'not_configured',
      provider: 'google'
    })
    await api.saveCredentials('google', { key: GOOGLE_KEY })
    const first = await api.speak({ text: '食べる', language: 'ja-JP' })
    assert.equal(calls.length, 1)
    assert.ok(first.ok)
    assert.equal(first.provider, 'google')
    assert.equal(first.voice, 'ja-JP-Chirp3-HD-Aoede')
    assert.equal(first.cached, false)
    assert.match(first.url, /^lingo-asset:\/\/speech\/[0-9a-f]{64}\.mp3$/)
    const replay = await api.speak({ text: '  食べる  ', language: 'ja-JP' })
    assert.ok(replay.ok && replay.cached)
    assert.equal(replay.url, first.url)
    assert.equal(calls.length, 1)
    // The audio protocol must still refuse non-audio names.
    assert.equal(
      (await host.serve(new Request('lingo-asset://speech/../credentials.json'))).status,
      404
    )
    assert.equal((await host.serve(new Request('lingo-asset://speech/settings.json'))).status, 404)
    // The default in place of a voice that is not here is written nowhere, this computer's log included.
    await program.pass('full')
    assert.deepEqual(
      (await readPart(root, library)).lines
        .filter(({ kind }) => kind === 'setting')
        .map(({ data }) => data),
      [{ value: 'ja-JP-FutureVoice' }]
    )
    await unchanged(file, unavailable)
    // Another voice is another recording.
    program.clock.tick()
    const chosen = record('ja-JP-Chirp3-HD-Charon')
    await appendFile(file, chosen)
    await program.pass('full')
    const charon = await api.speak({ text: '食べる', language: 'ja-JP' })
    assert.ok(charon.ok && !charon.cached && charon.url !== first.url)
    assert.equal(calls.length, 2)
    // The test button always asks the service, so a new key is really checked.
    const tested = await api.test('google', 'ja-JP')
    assert.ok(tested.ok)
    assert.equal(calls.length, 3)
    const retest = await api.test('google', 'ja-JP')
    assert.ok(retest.ok && !retest.cached)
    assert.equal(calls.length, 4)
    assert.equal(
      reads.mock.calls.some(({ arguments: [file] }) => file === oldFile),
      false
    )
    reads.mock.restore()
    await unchanged(oldFile, oldData)
    await unchanged(file, unavailable + chosen)
  })
})

test('temporary trouble is retried once; Azure takes over and says so', async () => {
  await withFolderHost(
    async ({ host, calls }) => {
      const { api } = host
      await api.saveCredentials('google', { key: GOOGLE_KEY })
      await api.saveCredentials('azure', { key: AZURE_KEY, region: 'japaneast' })
      // 1st: Google 503 then OK on the retry.
      const retried = await api.speak({ text: '猫', language: 'ja-JP' })
      assert.ok(retried.ok && retried.provider === 'google' && !retried.fallbackFrom)
      assert.deepEqual(
        calls.map((call) => call.provider),
        ['google', 'google']
      )
      // 2nd: Google refuses the key; Azure reads it and the page is told.
      const fallback = await api.speak({ text: '犬', language: 'ja-JP' })
      assert.ok(fallback.ok)
      assert.equal(fallback.provider, 'azure')
      assert.equal(fallback.fallbackFrom, 'google')
      assert.equal(fallback.voice, 'ja-JP-NanamiNeural')
      // Asking for Azure explicitly never touches Google.
      const before = calls.length
      const azure = await api.speak({ text: '鳥', language: 'ja-JP', provider: 'azure' })
      assert.ok(azure.ok && azure.provider === 'azure')
      assert.deepEqual(
        calls.slice(before).map((call) => call.provider),
        ['azure']
      )
      // Both failing: the reason from the preferred service is reported.
      const failed = await api.speak({ text: '魚', language: 'ja-JP' })
      assert.deepEqual(failed, { ok: false, code: 'network', provider: 'google' })
      // Only temporary trouble is retried; a refused key goes straight to Azure.
      assert.deepEqual(
        calls.map((call) => call.provider),
        ['google', 'google', 'google', 'azure', 'azure', 'google', 'google', 'azure']
      )
    },
    {
      answers: {
        google: [
          { status: 503 },
          { status: 200 },
          { status: 400, body: { reason: 'API_KEY_INVALID' } },
          'network',
          'network'
        ],
        azure: [{ status: 200 }, { status: 200 }, { status: 401 }]
      }
    }
  )
})

test('a request that joined another one moves on to the next service when that send fails', async () => {
  await withFolderHost(
    async ({ host, calls }) => {
      const { api } = host
      await api.saveCredentials('google', { key: GOOGLE_KEY })
      await api.saveCredentials('azure', { key: AZURE_KEY, region: 'japaneast' })
      // The second request starts while the first one's Google send is out, so it
      // joins that send, which is then refused.
      const first = api.speak({ text: '桜', language: 'ja-JP', provider: 'google' })
      while (!calls.length) await new Promise((resolve) => setTimeout(resolve, 1))
      const [chosen, automatic] = await Promise.all([
        first,
        api.speak({ text: '桜', language: 'ja-JP' })
      ])
      assert.equal(chosen.ok, false)
      assert.ok(automatic.ok && automatic.provider === 'azure')
      assert.deepEqual(
        calls.map((call) => call.provider),
        ['google', 'azure'],
        'one Google send shared by both'
      )
    },
    {
      answers: {
        google: [
          {
            status: 400,
            body: { error: { details: [{ reason: 'API_KEY_INVALID' }] } },
            delayMs: 100
          }
        ],
        azure: [{ status: 200 }]
      }
    }
  )
})

test('bad requests are refused before any service is called', async () => {
  await withHost(async ({ host, calls }) => {
    await host.api.saveCredentials('google', { key: GOOGLE_KEY })
    for (const request of [
      { text: '', language: 'ja-JP' },
      { text: 'あ'.repeat(501), language: 'ja-JP' },
      { text: 'x', language: 'fr-FR' },
      { text: 'x', language: 'ja-JP', provider: 'other' }
    ])
      assert.equal(
        (await host.api.speak(request as Parameters<typeof host.api.speak>[0])).ok,
        false
      )
    assert.equal(calls.length, 0)
  })
})
