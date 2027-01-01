import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { recordingStore } from '../src/main/database/recordings'
import { createFolderStore } from '../src/main/database/folder-store'
import { createDiskFiles } from '../src/main/folder'
import { decode } from '../src/main/folder/forms'
import { wav } from './folder-app-wav'
import { latest, put, withWorld, type FoundLine, type World } from './folder-support'
import {
  bytesAt,
  confirmedDrive,
  digestOfBytes,
  folderPath,
  legacyLine,
  legacyPath,
  libraryAt,
  marker,
  unchanged
} from './library-support'
import { makeDictionary } from './mdict-fixtures.mjs'

const full = { full: true } as const

async function former(world: World, layout: 1 | 2) {
  const a = await world.computer('destination')
  const sender = await world.computer('sender', { library: a.libraryId })
  const old = path.join(world.directory, 'former')
  await marker(old, a.libraryId, layout)
  const at = (file: string) =>
    layout === 1 ? legacyPath(old, a.libraryId, file) : folderPath(old, file)
  async function deliver(name: string, line: FoundLine) {
    await put(
      at(layout === 1 ? `records/peer/${name}.jsonl` : `learning/speaking/${name}.jsonl`),
      (layout === 1 ? legacyLine(line) : line.raw) + '\n'
    )
  }
  return { a, sender, old, at, deliver }
}

for (const layout of [1, 2] as const) {
  test(`LF1 carry: layout ${layout} waits for a missing or held recording record and a late Keep`, () =>
    withWorld(async (world) => {
      const { a, sender, old, at, deliver } = await former(world, layout)
      const ordinary = sender.speak('record arrives later', {
        kind: 'no_speech',
        engine: 'fixture'
      })
      const kept = sender.speak('Keep arrives later', { kind: 'no_speech', engine: 'fixture' })
      assert.equal(
        recordingStore(sender.engine).keep({ id: kept, kept: true, change: null }).kind,
        'saved'
      )
      await sender.pass(full)
      const { lines } = await sender.content()
      const record = latest(lines, 'speaking-attempt', ordinary)!
      const other = latest(lines, 'speaking-attempt', kept)!
      const wish = latest(lines, 'recording-keep', kept)!
      assert.ok(record && other && wish)
      const plainName = `recordings/${ordinary}.wav`
      const keptName = `recordings/kept/${kept}.${wish.change}.wav`
      const bytes = wav()
      await put(at(plainName), bytes)
      await put(at(keptName), bytes)
      await deliver('kept-attempt', other)
      const pass = libraryAt(a, [old], confirmedDrive)
      await pass.pass(full)
      for (const name of [plainName, keptName]) {
        await unchanged(at(name), bytes)
        assert.equal(await bytesAt(a.part(name)), null)
      }
      await deliver('ordinary-attempt', record)
      const older = libraryAt(a, [old], confirmedDrive, undefined, { 'speaking-attempt': 0 })
      const held = await older.pass(full)
      assert.ok(
        held.skipped.some(
          ({ file, reason }) =>
            file ===
              at(
                layout === 1
                  ? 'records/peer/ordinary-attempt.jsonl'
                  : 'learning/speaking/ordinary-attempt.jsonl'
              ) && reason === 'newer'
        )
      )
      assert.equal(recordingStore(a.engine).get(ordinary), null)
      await unchanged(at(plainName), bytes)
      assert.equal(await bytesAt(a.part(plainName)), null)
      await unchanged(at(keptName), bytes)
      await deliver('keep', wish)
      const updated = libraryAt(a, [old], confirmedDrive)
      await updated.pass(full)
      await updated.pass(full)
      for (const name of [plainName, keptName]) {
        await unchanged(a.part(name), bytes)
        if (process.platform === 'win32') assert.equal(await bytesAt(at(name)), null)
      }
    }))

  test(`LF1 carry: layout ${layout} preserves unknown and trashed dictionaries and carries every registered part`, () =>
    withWorld(async (world) => {
      const { a, sender, old, at, deliver } = await former(world, layout)
      const parts = [
        {
          role: 'mdx' as const,
          bytes: makeDictionary([{ key: '語', body: 'dictionary entry' }]).bytes
        },
        {
          role: 'mdd' as const,
          bytes: makeDictionary([{ key: 'test.txt', body: Buffer.from('dictionary resource') }], {
            resource: true
          }).bytes
        },
        { role: 'css' as const, bytes: Buffer.from('p { color: green }') }
      ].map(({ role, bytes }) => ({
        role,
        bytes,
        digest: digestOfBytes(bytes),
        name: `source.${role}`,
        size: bytes.length
      }))
      const result = sender.dictionaries.register(sender.deviceId, {
        title: 'travelling dictionary',
        files: parts
      })
      assert.ok(result.kind === 'registered')
      const id = result.record.id
      const files = parts.map((part) => ({
        ...part,
        file: `dictionaries/${id}/${part.digest}.${part.role}`
      }))
      for (const { file, bytes } of files) await put(at(file), bytes)
      const pass = libraryAt(a, [old], confirmedDrive)
      await pass.pass(full)
      for (const { file, bytes } of files) {
        const current = await bytesAt(a.part(file))
        await unchanged(current ? a.part(file) : at(file), bytes)
      }
      sender.changeDictionary({ kind: 'trash', id })
      await sender.pass(full)
      const trashed = latest((await sender.content()).lines, 'dictionary', id)!
      assert.ok(trashed && !trashed.deleted && trashed.data.trashedAt)
      await deliver('dictionary-trash', trashed)
      await pass.pass(full)
      for (const { file, bytes } of files) {
        const current = await bytesAt(a.part(file))
        await unchanged(current ? a.part(file) : at(file), bytes)
      }
      sender.changeDictionary({ kind: 'restore', id })
      await sender.pass(full)
      const active = latest((await sender.content()).lines, 'dictionary', id)!
      assert.ok(active && !active.deleted && !active.data.trashedAt)
      await deliver('dictionary-restore', active)
      await pass.pass(full)
      await pass.pass(full)
      for (const { file, bytes } of files) {
        await unchanged(a.part(file), bytes)
        if (process.platform === 'win32') assert.equal(await bytesAt(at(file)), null)
      }
    }))
}

for (const removal of ['expired', 'deleted'] as const)
  for (const policy of [
    'confirmed',
    'release order',
    'unconfirmed',
    'different kept bytes',
    'no Keep',
    'Keep during take'
  ] as const)
    test(
      `LF1 carry: ${removal} plain WAV with ${policy}`,
      { skip: process.platform !== 'win32' },
      () =>
        withWorld(async (world) => {
          const { a, sender, old, at, deliver } = await former(world, 2)
          const id = sender.speak('a recording with only one WAV left', {
            kind: 'no_speech',
            engine: 'fixture'
          })
          const peer = recordingStore(sender.engine)
          assert.equal(peer.keep({ id, kept: true, change: null }).kind, 'saved')
          await sender.pass(full)
          const { lines } = await sender.content()
          await deliver('attempt', latest(lines, 'speaking-attempt', id)!)
          const keep = latest(lines, 'recording-keep', id)!
          assert.ok(keep)
          await libraryAt(a, [old]).pass(full)
          const records = recordingStore(a.engine)
          const name = id + '.wav'
          const digest = digestOfBytes(wav())
          assert.equal(records.get(id)?.digest, digest)
          if (removal === 'expired') records.expiry(id, name, true)
          else
            assert.ok(
              typeof records.deletion({ id, name, confirmation: { digest, change: null } }) ===
                'object'
            )
          assert.equal(records.former(name)?.removed, removal)
          const source = at('recordings/' + name)
          const target = a.part(`recordings/kept/${id}.${keep.change}.wav`)
          await put(source, wav())
          assert.equal(await bytesAt(a.part('recordings/' + name)), null)
          if (policy !== 'no Keep' && policy !== 'Keep during take') await deliver('wish', keep)
          const wrong = Buffer.from('different bytes at the kept name')
          if (policy === 'different kept bytes') await put(target, wrong)
          let arrived = false
          let verified = false
          let proofWhenTaken: Buffer | null = null
          const disk = createDiskFiles((step, file) => {
            if (file === target && step === 'verified') verified = true
          })
          const pass = libraryAt(
            a,
            [old],
            policy === 'release order'
              ? null
              : {
                  drive: () => ({ name: 'Fixture Drive' }),
                  ask: (file) =>
                    policy === 'unconfirmed' && file === target ? 'unconfirmed' : 'confirmed'
                },
            {
              ...disk,
              take(file, may) {
                if (file !== source) return disk.take(file, may)
                return disk.take(file, (bytes) => {
                  if (policy === 'Keep during take' && !arrived) {
                    const item = decode(keep.raw)
                    assert.ok(item)
                    writeFileSync(at('learning/speaking/late-keep.jsonl'), keep.raw + '\n')
                    createFolderStore(a.engine, { now: a.now, newId: world.newId }).intake(
                      [
                        {
                          item,
                          raw: keep.raw,
                          source: at('learning/speaking/late-keep.jsonl'),
                          newer: false,
                          text: false
                        }
                      ],
                      keep.time,
                      { notes: new Set(), copies: [], other: false }
                    )
                    arrived = true
                  }
                  if (existsSync(target)) proofWhenTaken = readFileSync(target)
                  return may(bytes)
                })
              }
            }
          )
          const report = await pass.pass(full)
          if (policy === 'no Keep') {
            assert.equal(await bytesAt(source), null)
            assert.equal(await bytesAt(target), null)
            assert.equal(await bytesAt(a.part('recordings/' + name)), null)
            return
          }
          if (policy === 'Keep during take') {
            assert.ok(arrived, 'the peer Keep reached the store inside the removal callback')
            assert.equal(records.get(id)?.current, `kept/${id}.${keep.change}.wav`)
            assert.ok(await bytesAt(source), 'a Keep arriving inside take must prevent disposal')
            assert.equal(await bytesAt(target), null)
            await pass.pass(full)
          }
          assert.equal(records.get(id)?.kept, true, 'the peer Keep won')
          if (policy === 'different kept bytes') {
            assert.ok(await bytesAt(source), 'other content at the kept name must prevent disposal')
            await unchanged(source, wav())
            await unchanged(target, wrong)
            assert.ok(report.skipped.some(({ file }) => file === target))
            return
          }
          assert.ok(
            (await bytesAt(target))?.equals(wav()),
            'the former plain WAV must reach the kept name'
          )
          assert.ok(verified, 'the kept file was read back')
          assert.equal(await bytesAt(a.part('recordings/' + name)), null)
          if (policy === 'release order' || policy === 'unconfirmed') {
            await unchanged(source, wav())
            if (policy === 'unconfirmed') return
            assert.ok(report.former.some(({ waiting }) => waiting > 0))
            await pass.pass({ ...full, release: true })
          }
          assert.ok(
            (proofWhenTaken as Buffer | null)?.equals(wav()),
            'take saw the verified kept copy'
          )
          assert.equal(await bytesAt(source), null)
        })
    )
