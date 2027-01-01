import { blockDrive, observeDrive } from './image-drive'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import path from 'node:path'
import disk from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import type { SpeakRequest, SpeakResult } from '../src/shared/contracts/speech'
import {
  breathe,
  digestOf,
  markerOf,
  namesIn,
  rowsOf,
  watch,
  withLibrary,
  withPipe,
  within
} from './folder-app-support'
import { printOf, put, treeOf } from './folder-support'
import { locked } from './image-lock'
import { AZURE, GOOGLE, audioName, mp3 } from './read-aloud-fixture'
import {
  atCall,
  inDrive,
  proof,
  speechDirectory,
  speechOf,
  whole,
  withPeer,
  type RecordingHost
} from './recording-support'

const request = { text: 'ここで読みます。', language: 'ja-JP' } satisfies SpeakRequest
const realDelay = delay

function latch() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

function voice(providerUrl: string, bytes: Buffer) {
  return providerUrl.includes('googleapis')
    ? Response.json({ audioContent: bytes.toString('base64') })
    : new Response(new Uint8Array(bytes))
}

async function keys(host: RecordingHost) {
  assert.ok((await host.api.saveCredentials('google', { key: GOOGLE })).ok)
  assert.ok((await host.api.saveCredentials('azure', { key: AZURE, region: 'japaneast' })).ok)
}

function played(result: SpeakResult) {
  assert.ok(result.ok, JSON.stringify(result))
  return result.url
}

async function heard(host: RecordingHost, url: string, bytes: Uint8Array, range?: string) {
  const answer = await host.host.serve(
    new Request(url, range ? { headers: { Range: range } } : undefined)
  )
  assert.equal(answer.status, range ? 206 : 200)
  assert.equal(answer.headers.get('content-type'), 'audio/mpeg')
  assert.equal(proof(new Uint8Array(await answer.arrayBuffer())), proof(bytes))
}

test('B16 a keyless computer tries a damaged and a whole variant of the same request', () =>
  withLibrary(async (a) =>
    withPeer(a, async (b, other) => {
      const first = mp3(1)
      const second = mp3(2)
      const host = speechOf(a, { fetch: async (outgoing) => voice(outgoing.url, first) })
      await keys(host)
      const url = played(await host.api.speak(request))
      assert.equal(host.calls.length, 1)
      const names = [audioName(url, first), audioName(url, second)].sort()
      const destination = inDrive(b, other, 'read-aloud')
      const bad = path.join(destination, names[0])
      const good = path.join(destination, names[1])
      const goodBytes = names[1] === audioName(url, first) ? first : second
      // The simulated drive delivers these variants independently of the sender's pass.
      await put(bad, goodBytes.subarray(0, 90))
      await put(good, goodBytes)
      await b.pass()
      const peer = speechOf(b)
      const credentials = await peer.api.status()
      assert.ok(
        credentials.ok &&
          !credentials.providers.google.configured &&
          !credentials.providers.azure.configured
      )
      assert.equal(played(await peer.api.speak(request)), url)
      await heard(peer, url, goodBytes)
      await heard(peer, url, goodBytes.subarray(4, 12), 'bytes=4-11')
      assert.equal(peer.calls.length, 0)
      await whole(bad, goodBytes.subarray(0, 90))
      await whole(good, goodBytes)
    })
  ))

test('B16 unreadable audio stops both paid providers; only Make it again buys', () =>
  withLibrary(async (a) =>
    withPeer(a, async (p, root) => {
      const original = mp3(3)
      const sender = speechOf(a, { fetch: async (outgoing) => voice(outgoing.url, original) })
      await keys(sender)
      const url = played(await sender.api.speak(request))
      assert.equal(sender.calls.length, 1)
      const replacement = mp3(5)
      const host = speechOf(p, { fetch: async (outgoing) => voice(outgoing.url, replacement) })
      await keys(host)
      const file = inDrive(p, root, `read-aloud/${audioName(url, original)}`)
      const corrupt = mp3(4)
      await put(file, corrupt) // same length, wrong content hash
      const refused = async () => {
        const answer = await host.api.speak(request)
        assert.equal(host.calls.length, 0, 'a bad file never spends on Google or Azure')
        assert.ok(!answer.ok && answer.code === 'audio_unreadable', JSON.stringify(answer))
      }
      await refused()
      assert.equal((await host.host.serve(new Request(url))).status, 422)
      await put(file, original)
      if (process.platform === 'win32') {
        await locked(file, async () => {
          await refused()
          assert.equal((await host.host.serve(new Request(url))).status, 503)
        })
      }
      await put(file, corrupt)
      const block = p.order(['replace'], '/read-aloud/[^/]+[.]mp3$', { code: 'EIO' })
      try {
        assert.equal(played(await host.api.speak({ ...request, again: true })), url)
        assert.equal(host.calls.length, 1)
        assert.ok(host.calls[0].url.includes('googleapis'))
        const made = audioName(url, replacement)
        await whole(path.join(speechDirectory(p), 'audio', made), replacement)
        await heard(host, url, replacement)
        await whole(file, corrupt)
        assert.equal(played(await host.api.speak(request)), url)
        assert.equal(host.calls.length, 1)
      } finally {
        block()
      }
    })
  ))

test('B16 a paid failure is reported when the fallback lookup becomes unreadable', () =>
  withLibrary(async (p, root) => {
    const marker = markerOf(root)
    const original = await disk.readFile(marker)
    const host = speechOf(p, {
      fetch: async (outgoing) => {
        if (outgoing.url.includes('googleapis')) {
          // Google could only be called after a complete miss. Now the drive withdraws
          // the marker, so the Azure lookup cannot establish another miss.
          await disk.rm(marker)
          return new Response('{}', { status: 401 })
        }
        throw new Error('Azure must not be called')
      }
    })
    await keys(host)
    try {
      const answer = await host.api.speak(request)
      assert.equal(host.calls.length, 1)
      assert.match(host.calls[0].url, /googleapis/)
      await assert.rejects(disk.stat(marker), { code: 'ENOENT' })
      assert.deepEqual(answer, { ok: false, code: 'unauthorized', provider: 'google' })
    } finally {
      await put(marker, original)
    }
  }))

test('B16 without an open library no read-aloud or voice test calls a service', () =>
  withLibrary(async (p) => {
    const host = speechOf(p, {
      database: null,
      fetch: async () => new Response('{}', { status: 401 })
    })
    await keys(host)
    const actions = [
      ['speak', () => host.api.speak(request)],
      ['Make it again', () => host.api.speak({ ...request, again: true })],
      ['voice test', () => host.api.test('google', request.language)]
    ] as const
    const counts: Record<string, number> = {}
    for (const [action, run] of actions) {
      const before = host.calls.length
      assert.equal((await run()).ok, false)
      counts[action] = host.calls.length - before
    }
    assert.deepEqual(counts, { speak: 0, 'Make it again': 0, 'voice test': 0 })
  }))

test('B16 an unfinished folder list cannot authorize a purchase or fallback', () =>
  withLibrary(async (p, root) => {
    const host = speechOf(p, { fetch: async (outgoing) => voice(outgoing.url, mp3(6)) })
    await keys(host)
    const directory = inDrive(p, root, 'read-aloud')
    // Ask the real volume for its entries, then refuse the answer. The local volume does not
    // give a controllable late drive enumeration failure after yielding its entries.
    await put(path.join(directory, 'unrelated.txt'), 'inert')
    const { readdir, opendir } = disk
    let incomplete = 0
    const interrupted = () => {
      incomplete++
      return Object.assign(Error('enumeration lost its answer (fixture)'), { code: 'EIO' })
    }
    const isSpeech = (target: unknown) => path.resolve(String(target)) === directory
    disk.readdir = (async (...args: Parameters<typeof readdir>) => {
      const entries = await readdir(...args)
      if (isSpeech(args[0])) throw interrupted()
      return entries
    }) as typeof readdir
    disk.opendir = async (...args: Parameters<typeof opendir>) => {
      const dir = await opendir(...args)
      if (!isSpeech(args[0])) return dir
      // Let the program receive one real entry from a streaming listing before it fails.
      const read = dir.read.bind(dir)
      let first = true
      const next = async () => {
        if (!first) throw interrupted()
        first = false
        return read()
      }
      dir.read = ((
        callback?: (
          error: NodeJS.ErrnoException | null,
          entry?: Awaited<ReturnType<typeof next>>
        ) => void
      ) => {
        const result = next()
        if (callback) void result.then((entry) => callback(null, entry), callback)
        else return result
      }) as typeof dir.read
      dir[Symbol.asyncIterator] = async function* () {
        try {
          const entry = await next()
          if (entry) yield entry
          await next()
        } finally {
          await dir.close()
        }
        return undefined
      }
      return dir
    }
    syncBuiltinESMExports()
    try {
      const answer = await host.api.speak(request)
      assert.ok(!answer.ok && answer.code === 'audio_unreadable', JSON.stringify(answer))
      assert.equal(incomplete, 1)
      assert.equal(host.calls.length, 0)
    } finally {
      disk.readdir = readdir
      disk.opendir = opendir
      syncBuiltinESMExports()
    }
    // Same request and real directory, now with a complete list: one legitimate purchase.
    assert.ok((await host.api.speak(request)).ok)
    assert.equal(host.calls.length, 1)
    assert.ok(host.calls[0].url.includes('googleapis'))
    const away = root + '-away'
    await p.move(root, away)
    try {
      const other = { ...request, text: 'フォルダーが離れています。' }
      const blocked = await host.api.speak(other)
      assert.ok(!blocked.ok && blocked.code === 'audio_unreadable')
      assert.equal(host.calls.length, 1)
      assert.ok((await host.api.speak({ ...other, again: true })).ok)
      assert.equal(host.calls.length, 2)
      assert.ok(host.calls.every(({ url }) => url.includes('googleapis')))
    } finally {
      await p.move(away, root)
    }
  }))

test(
  'B16 a real hung drive times out without calling either service',
  { skip: process.platform !== 'win32' },
  (t) =>
    withLibrary(async (p, root) =>
      withPipe(async (pipe) => {
        const host = speechOf(p, { fetch: async (outgoing) => voice(outgoing.url, mp3(10)) })
        await keys(host)
        const directory = inDrive(p, root, 'read-aloud')
        await disk.mkdir(directory, { recursive: true })
        // As in the image queue tests, one real Win32 read is held. Advance only the
        // application deadline, so the native call is still out when the answer arrives.
        const blocked = blockDrive(directory, pipe.name)
        const realNow = performance.now.bind(performance)
        let elapsed = 0
        const clock = t.mock.method(performance, 'now', () => realNow() + elapsed)
        t.mock.timers.enable({ apis: ['setTimeout'] })
        const lookup = watch(host.api.speak(request))
        try {
          const limit = realNow() + 3500
          while (!pipe.count() && !lookup.done && realNow() < limit) await realDelay(2)
          assert.equal(host.calls.length, 0)
          assert.equal(pipe.count(), 1, 'lookup reached the real pipe')
          elapsed = 10_001
          t.mock.timers.tick(elapsed)
          t.mock.timers.reset()
          await p.clock.pass(elapsed)
          const answer = await within('speech lookup has its deadline', lookup.promise, 3500)
          assert.ok(!answer.ok && answer.code === 'audio_unreadable', JSON.stringify(answer))
          assert.equal(blocked.drive.calls, 1)
          assert.equal(host.calls.length, 0)
        } finally {
          t.mock.timers.reset()
          clock.mock.restore()
          pipe.end()
          await blocked.finish()
          await within('lookup after release', lookup.promise, 3500)
        }
        await breathe()
        assert.equal(host.calls.length, 0, 'the late directory answer cannot authorize a purchase')
      })
    )
)

test('B16 two clicks join before lookup, even if a duplicate lookup would answer late', () =>
  withLibrary(async (p, root) => {
    const audio = mp3(7)
    const openFirst = latch()
    const openDuplicate = latch()
    const send = latch()
    let lookups = 0
    const host = speechOf(p, {
      fetch: async (outgoing) => {
        await send.promise
        return voice(outgoing.url, audio)
      }
    })
    await keys(host)
    const block = p.order(['replace'], '/read-aloud/[^/]+[.]mp3$', { code: 'EIO' })
    const directory = inDrive(p, root, 'read-aloud')
    await disk.mkdir(directory, { recursive: true })
    // These are real enumerations. Park any second submission until after the first audio
    // lies on this computer. Neither elapsed time nor just counting service calls can prove joining.
    const drive = observeDrive(directory, (_call, operation, file) => {
      if (
        !/^(readdir|opendir)$/.test(operation) ||
        file !== path.normalize(directory).toLowerCase()
      )
        return
      lookups++
      return lookups === 1 ? openFirst.promise : openDuplicate.promise
    })
    const first = watch(host.api.speak(request))
    let second: Promise<SpeakResult> | undefined
    let url: string
    try {
      await atCall('first audio directory lookup', () => lookups > 0, first.promise)
      second = host.api.speak(request)
      openFirst.release()
      await atCall('first paid send', () => host.calls.length > 0, first.promise)
      assert.equal(first.done, false, 'the paid call is still out')
      send.release()
      url = played(await within('first audio response', first.promise, 3500))
      await whole(path.join(speechDirectory(p), 'audio', audioName(url, audio)), audio)
      openDuplicate.release()
      assert.equal(played(await within('joined response', second, 3500)), url)
      assert.equal(lookups, 1, 'second click never starts an enumeration')
      assert.equal(host.calls.length, 1, 'one paid invocation, including the late lookup case')
      drive.check()
    } finally {
      openFirst.release()
      openDuplicate.release()
      send.release()
      await Promise.allSettled([first.promise, second])
      drive.restore()
      block()
    }
    await heard(host, url, audio)
  }))

test('B17 refused read-aloud waits, is served before a key, and arrives; space list is pure', () =>
  withLibrary(async (p, root) => {
    const bytes = mp3(8)
    const host = speechOf(p, { fetch: async (outgoing) => voice(outgoing.url, bytes) })
    await keys(host)
    const refusal = p.order(['replace'], '/read-aloud/[^/]+[.]mp3$', { code: 'ENOSPC' })
    const url = played(await host.api.speak(request))
    const name = audioName(url, bytes)
    const local = path.join(speechDirectory(p), 'audio', name)
    const remote = inDrive(p, root, `read-aloud/${name}`)
    const legacy = path.join(p.userData, 'speech', 'cache', path.basename(url))
    await put(legacy, mp3(9))
    try {
      // Real preparation and IO, with an ENOSPC answer at the worker disk port rather than
      // filling a shared volume. No automatic request or purchase may follow.
      const failed = p.events('replace', '/read-aloud/[^/]+[.]mp3$', 'failed')
      assert.equal((await p.pass()).waiting, 1)
      assert.ok(p.events('replace', '/read-aloud/[^/]+[.]mp3$', 'failed') > failed)
      await whole(local, bytes)
      await whole(remote, null)
      await host.api.clearCredentials('google')
      await host.api.clearCredentials('azure')
      assert.equal(played(await host.api.speak(request)), url)
      await heard(host, url, bytes)
      assert.equal(host.calls.length, 1)

      await pure()
    } finally {
      refusal()
    }
    await p.sent()
    assert.equal((await p.app.status()).waiting, 0)
    await whole(local, null)
    await whole(remote, bytes)
    await pure()
    await heard(host, url, bytes)
    assert.deepEqual(await namesIn(path.dirname(remote)), [name])
    await whole(legacy, mp3(9))
    assert.equal(await digestOf(path.join(p.userData, 'speech', 'space.sqlite')), null)
    assert.equal(host.calls.length, 1)

    async function pure() {
      const folder = inDrive(p, root, '')
      const before = printOf(await treeOf(folder), true)
      const profile = printOf(await treeOf(speechDirectory(p)), true)
      const rows = await rowsOf(p.db.status.file)
      const passes = p.passes()
      let opened = 0
      const observation = observeDrive([speechDirectory(p), folder], (_call, operation, file) => {
        if (file.endsWith('.mp3') && /(?:open|read|stream)/i.test(operation)) opened++
      })
      try {
        for (let n = 0; n < 4; n++) {
          const list = JSON.stringify(await host.space.list())
          assert.match(list, new RegExp(`"bytes":${bytes.length}(?=[,}])`))
        }
        await breathe()
      } finally {
        observation.restore()
      }
      assert.equal(opened, 0)
      assert.equal(p.passes(), passes)
      assert.deepEqual(await rowsOf(p.db.status.file), rows)
      assert.deepEqual(printOf(await treeOf(folder), true), before)
      assert.deepEqual(printOf(await treeOf(speechDirectory(p)), true), profile)
    }
  }))
