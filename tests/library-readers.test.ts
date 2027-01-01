import assert from 'node:assert/strict'
import disk from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createAttachments } from '../src/main/attachments/service'
import { createAudio } from '../src/main/speech/audio'
import { createDictionaryLibrary } from '../src/main/dictionaries/service'
import { contentFolder, placesOf } from '../src/main/folder/places'
import { folderOf, threadHere } from './folder-app-dictionaries'
import { PNG } from './folder-app-images'
import { withLibrary } from './folder-app-support'
import { wav } from './folder-app-wav'
import { printOf, put, treeOf } from './folder-support'
import { digestOfBytes, folderPath, legacyPath, marker } from './library-support'
import { makeDictionary } from './mdict-fixtures.mjs'
import { mp3 } from './read-aloud-fixture'
import { speechDirectory, url } from './recording-support'

test('LF1 readers: all four real readers use marked former places before and after conversion', () =>
  withLibrary(async (p, root, library) => {
    const old = await p.folder('layout 1 former')
    const foreign = await p.folder('foreign former')
    const unmarked = await p.folder('unmarked former')
    await marker(root, library, 1)
    await marker(old, library, 1)
    await marker(foreign, randomUUID(), 2)
    const former = async () => [foreign, unmarked, old]
    const current = async () => root
    const database = Promise.resolve(p.db)
    const images = createAttachments({
      database,
      root: current,
      former,
      dataDirectory: path.join(p.userData, 'data'),
      workerFile: path.join(__dirname, '../src/main/attachments/worker.ts'),
      pickImage: async () => null
    })
    const audio = createAudio({ database, root: current, former, speech: () => speechDirectory(p) })
    const worker = threadHere()
    const chosenDictionaries: string[] = []
    const call = worker.call
    worker.call = (request) => {
      if (request.type === 'open') chosenDictionaries.push(request.spec.mdx)
      return call(request)
    }
    const dictionaries = createDictionaryLibrary({
      database,
      library: folderOf(current),
      former,
      worker,
      pickMdx: async () => null
    })
    try {
      const assetId = randomUUID()
      const revision = digestOfBytes(PNG)
      await p.db.call('attachments.register', {
        assetId,
        revision,
        mime: 'image/png',
        size: PNG.length,
        width: 1,
        height: 1,
        name: 'fixture.png'
      })
      const id = randomUUID()
      const recording = wav()
      const take = await p.db.call('speaking.begin', {
        id,
        text: 'formerly here',
        language: 'ja-JP',
        durationMs: 1000,
        digest: digestOfBytes(recording)
      })
      assert.equal(take.kind, 'created')
      await p.db.call('speaking.finish', { id, outcome: { kind: 'no_speech', engine: 'fixture' } })
      const key = 'a'.repeat(64)
      const said = mp3(1)
      const preferred = mp3(2)
      const mdx = makeDictionary([{ key: '甲', body: '<p>former entry</p>' }]).bytes
      const css = Buffer.from('p { color: red }')
      const dictParts = [
        { role: 'mdx', bytes: mdx, name: 'fixture.mdx' },
        { role: 'css', bytes: css, name: 'fixture.css' }
      ].map((part) => ({ ...part, digest: digestOfBytes(part.bytes), size: part.bytes.length }))
      const dictionary = await p.db.call('dictionaries.register', {
        title: 'Former',
        files: dictParts
      })
      assert.ok(dictionary.kind === 'registered')
      const dict = dictionary.record.id
      const image = `images/${revision}.png`
      const wavFile = `recordings/${id}.wav`
      const ttsFile = `${key}.${digestOfBytes(said)}.mp3`
      const manifest = [
        [image, PNG],
        [wavFile, recording],
        [`speech/${ttsFile}`, said],
        ...dictParts.map(
          ({ digest, role, bytes }) => [`dictionaries/${dict}/${digest}.${role}`, bytes] as const
        )
      ] as const
      for (const [relative, bytes] of manifest) {
        await put(legacyPath(old, library, relative), bytes)
        const modern = relative.replace(/^speech\//, 'read-aloud/')
        for (const wrong of [foreign, unmarked]) await put(folderPath(wrong, modern), bytes)
      }
      assert.equal((await p.pass('full')).state, 'older')
      assert.equal(await p.app.mayWrite(), null)
      const reads = [
        {
          request: () =>
            images.serve(new Request(`lingo-asset://notes/${library}/${assetId}/${revision}`)),
          bytes: PNG
        },
        { request: () => audio.serve(new Request(url(id))), bytes: recording },
        { request: () => audio.serve(new Request(`lingo-asset://speech/${key}.mp3`)), bytes: said }
      ]
      async function expectReadable() {
        for (const { request, bytes } of reads) {
          const response = await request()
          assert.equal(response.status, 200)
          assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(bytes))
        }
        const looked = await dictionaries.lookup(['甲'])
        assert.ok(looked.some(({ id, entries }) => id === dict && entries.length === 1))
        const style = await dictionaries.serve(
          new Request(`lingo-asset://dict/${dict}/fixture.css`)
        )
        assert.equal(style.status, 200)
        assert.deepEqual(Buffer.from(await style.arrayBuffer()), css)
        await worker.stop()
      }
      const inventory = async () =>
        Promise.all(
          [root, old, foreign, unmarked].map(async (place) => printOf(await treeOf(place), true))
        )
      const before = await inventory()
      const places = await placesOf(root, await former(), library)
      assert.deepEqual(places[0], { base: folderPath(root), layout: 2 })
      assert.ok(
        places.some(
          (place) => contentFolder(place, 'read-aloud') === legacyPath(old, library, 'speech')
        )
      )
      assert.ok(
        !places.some(({ base }) => base === folderPath(foreign) || base === folderPath(unmarked))
      )
      await expectReadable()
      assert.equal((await p.pass('full')).state, 'older')
      assert.deepEqual(await inventory(), before)
      await disk.rename(legacyPath(old, library), legacyPath(root, library))
      await expectReadable()
      await disk.rename(legacyPath(root, library), legacyPath(old, library))

      assert.equal(await p.app.convert(), 'done')
      await p.sent()
      await expectReadable()
      for (const [file, bytes] of [
        [image, PNG],
        [wavFile, recording]
      ] as const)
        await put(folderPath(root, file), bytes)
      const preferredPath = folderPath(root, `read-aloud/${key}.${digestOfBytes(preferred)}.mp3`)
      await put(preferredPath, preferred)
      for (const { digest, role, bytes } of dictParts)
        await put(folderPath(root, `dictionaries/${dict}/${digest}.${role}`), bytes)
      assert.ok(
        (await dictionaries.lookup(['甲'])).some(({ id, entries }) => id === dict && entries.length)
      )
      assert.equal(
        chosenDictionaries.at(-1),
        folderPath(root, `dictionaries/${dict}/${dictParts[0].digest}.mdx`)
      )
      await worker.stop()
      const observed: string[] = []
      const read = disk.readFile
      disk.readFile = ((...args: Parameters<typeof read>) => {
        observed.push(String(args[0]))
        return read(...args)
      }) as typeof read
      syncBuiltinESMExports()
      try {
        for (const [index, { request, bytes }] of reads.entries()) {
          const response = await request()
          assert.equal(response.status, 200)
          assert.deepEqual(
            Buffer.from(await response.arrayBuffer()),
            Buffer.from(index === 2 ? preferred : bytes)
          )
        }
      } finally {
        disk.readFile = read
        syncBuiltinESMExports()
      }
      assert.ok(!observed.some((file) => file.startsWith(legacyPath(old, library) + path.sep)))
      // Leave only one part in the current library. The dictionary reader must join the
      // files across places, even if a damaged same-length MDX is present at the first one.
      const bad = (bytes: Uint8Array) => Buffer.alloc(bytes.length, 7)
      await put(folderPath(root, image), bad(PNG))
      await put(folderPath(root, wavFile), bad(recording))
      await put(preferredPath, bad(preferred))
      await put(folderPath(root, `dictionaries/${dict}/${dictParts[0].digest}.mdx`), bad(mdx))
      await put(folderPath(root, `dictionaries/${dict}/${dictParts[1].digest}.css`), css)
      await disk.rm(legacyPath(old, library, `dictionaries/${dict}/${dictParts[1].digest}.css`))
      await expectReadable()
      const beforeRejected = await inventory()
      await marker(old, randomUUID(), 1)
      // All copies still lie there, including the child bearing our ID.
      for (const { request } of reads) assert.equal((await request()).ok, false)
      assert.ok(
        !(await dictionaries.lookup(['甲'])).some(
          ({ id, entries }) => id === dict && entries.length
        )
      )
      assert.deepEqual((await inventory()).slice(2), beforeRejected.slice(2))
    } finally {
      await worker.stop()
      await images.close()
    }
  }))
