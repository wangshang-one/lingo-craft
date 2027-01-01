import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { PlaceRef } from '../src/shared/contracts/reader'
import { noteFragment } from '../src/renderer/src/features/assistant/note-markdown'
import { assertFileBytes, latest, lineText, put, withWorld, type Computer } from './folder-support'
import {
  digest,
  exchange,
  expectImport,
  openFile,
  picked,
  quietProgress,
  usingFiles
} from './library-files-support'

type Services = Parameters<Parameters<typeof usingFiles>[1]>[0]

async function savePlaces(
  a: Computer,
  services: Services,
  opened: Awaited<ReturnType<typeof openFile>>,
  text: string
) {
  const { resourceId, assetId, edition, name } = opened.resource
  const source = { resourceId, assetId, edition }
  const anchor = {
    kind: 'pdf-text' as const,
    page: 6,
    text,
    rects: [[0.1, 0.2, 0.3, 0.1] as const]
  }
  const saved = await services.words.saveExcerpt(randomUUID(), { ...source, anchor })
  assert.deepEqual(saved, { ok: true })
  const excerpts = await services.words.excerpts()
  assert.ok(excerpts.ok)
  const excerpt = excerpts.excerpts.find((one) => one.text === text)
  assert.ok(excerpt)
  assert.equal(excerpt.edition, edition)
  const note = a.submit('notes.create', {
    title: text,
    bodyJson: noteFragment({
      text,
      contexts: [{ id: 'one', kind: 'selection', text, sourceName: name, source, page: 6, anchor }],
      libraryId: a.libraryId,
      append: false,
      sourceLabel: '出处：',
      provenance: 'fixture'
    })
  })
  assert.equal(note.kind, 'committed')
  const noteBody = a.noteNow(note.noteId).note.bodyJson
  assert.ok(noteBody.includes('sha256:' + edition))
  const attempt = a.speak(text, undefined, { ...source, name, anchor })
  assert.equal(a.speaking.get(attempt)?.source?.edition, edition)
  assert.deepEqual(
    await services.bridge.savePosition(resourceId, { kind: 'pdf-page', page: 6 }, edition),
    { ok: true }
  )
  return [
    { kind: 'excerpt', id: excerpt.excerptId, assetId, edition },
    { kind: 'position', id: resourceId, assetId, edition },
    { kind: 'note', id: note.noteId, assetId, edition },
    { kind: 'speaking-attempt', id: attempt, assetId, edition }
  ] satisfies PlaceRef[]
}

async function saveFile(a: Computer, services: Services, name: string, bytes: string) {
  const source = await picked(a, name, bytes)
  return expectImport(a, await services.imports.start([{ source }], quietProgress), source, bytes)
}

for (const same of [true, false]) {
  test(
    '5: two offline imports of ' +
      (same ? 'the same bytes' : 'different bytes') +
      ' stay separate through both delivery orders',
    () =>
      withWorld(async (world) => {
        const { a, b } = await world.pair()
        const aBytes = 'edition A'
        const bBytes = same ? aBytes : 'edition B'
        const left = await usingFiles(a, (s) => saveFile(a, s, 'book.pdf', aBytes))
        const right = await usingFiles(b, (s) => saveFile(b, s, 'book.pdf', bBytes))
        assert.notEqual(left.assetId, right.assetId)
        assert.notEqual(left.resourceId, right.resourceId)
        assert.notEqual(left.relativePath, right.relativePath)
        for (const peer of [a, b]) await peer.pass({ full: true })
        await exchange(
          a,
          b,
          (file) => file.startsWith('files/index/') && file.endsWith('.' + a.id + '.jsonl')
        )
        let report = await b.pass({ full: true })
        assert.ok(report.material?.missing.includes(left.assetId))
        await exchange(b, a, (file) => file === right.relativePath)
        report = await a.pass({ full: true })
        assert.ok(report.material?.unrecorded.includes(right.relativePath))
        assert.ok(!a.resources.find(right.assetId))
        await exchange(a, b, (file) => file === left.relativePath)
        await exchange(
          b,
          a,
          (file) => file.startsWith('files/index/') && file.endsWith('.' + b.id + '.jsonl')
        )
        for (const peer of [a, b]) {
          report = await peer.pass({ full: true })
          assert.deepEqual(new Set(report.material?.here), new Set([left.assetId, right.assetId]))
          assert.deepEqual(report.material?.unrecorded, [])
          await assertFileBytes(peer.part(left.relativePath), aBytes)
          await assertFileBytes(peer.part(right.relativePath), bBytes)
        }
      })
  )
}

test('5: a page kept open across an arriving edition still saves every kind of place with its own digest', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    await usingFiles(a, async (services) => {
      const { bridge } = services
      const original = await saveFile(a, services, 'book.pdf', 'edition A')
      const opened = await openFile(bridge, original.assetId)
      await a.pass({ full: true })
      const line = latest((await a.content()).lines, 'asset', original.assetId)
      assert.ok(line)
      const next = 'edition B'
      const copy = randomUUID()
      const relativePath = 'files/pdf/' + copy + '/book.pdf'
      await put(a.part(relativePath), next)
      await put(
        a.part('files/index/new-edition.jsonl'),
        lineText({
          ...line,
          time: world.iso(60_000),
          change: randomUUID(),
          device: randomUUID(),
          data: {
            ...line.data,
            copy,
            relativePath,
            fingerprint: digest(next),
            size: Buffer.byteLength(next)
          }
        }) + '\n'
      )
      await a.pass({ full: true })
      assert.equal((await openFile(bridge, original.assetId)).resource.edition, digest(next))
      const stale = await bridge.serve(new Request(opened.resource.url))
      assert.equal(stale.status, 409)
      await stale.body?.cancel()
      const refs = await savePlaces(a, services, opened, 'from the edition that was open')
      assert.deepEqual(
        a.sql('SELECT edition FROM reading_positions WHERE id=?', original.resourceId),
        [{ edition: original.fingerprint }]
      )
      assert.equal((await openFile(bridge, original.assetId)).position, null)
      for (const ref of refs)
        assert.deepEqual(await bridge.place(ref), { kind: 'other-edition' }, ref.kind)
      const other = await saveFile(a, services, 'other copy.pdf', 'edition A')
      for (const ref of refs)
        assert.deepEqual(
          await bridge.place(ref),
          { kind: 'here', assetId: other.assetId },
          ref.kind
        )
      await assertFileBytes(a.part(original.relativePath), 'edition A')
    })
  }))
