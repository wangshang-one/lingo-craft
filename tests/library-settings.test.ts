import assert from 'node:assert/strict'
import { mkdir, rename } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { createFolderStore } from '../src/main/database/folder-store'
import { currentDatabaseFormat } from '../src/main/database/migrations'
import type { SettingKey } from '../src/shared/contracts/settings'
import {
  Drive,
  journal,
  latest,
  lineText,
  printOf,
  put,
  rebuilt,
  rest,
  withWorld,
  type Computer
} from './folder-support'
import { bytesAt, libraryAt, marker, unchanged } from './library-support'
import { chooseSetting, settingsOf } from './library-settings-support'

const choices = [
  ['reading.language', 'en-US'],
  ['review.kind', 'recall'],
  ['speech.voice.google.ja-JP', 'ja-JP-Chirp3-HD-Charon'],
  ['speech.voice.google.en-US', 'en-US-Chirp3-HD-Kore'],
  ['speech.voice.azure.ja-JP', 'ja-JP-KeitaNeural'],
  ['speech.voice.azure.en-US', 'en-US-GuyNeural']
] as const satisfies readonly (readonly [SettingKey, string])[]

test('library settings: a populated version 22 library upgrades without resending and shares its first new choice', () =>
  withWorld(async (world) => {
    const a = await world.computer('A', { format: 22 })
    assert.equal(a.engine.status.formatVersion, 22)
    a.saveWord('桜')
    a.saveWord('庭')
    a.setLimit(7)
    assert.equal((await a.pass({ full: true })).waiting, 0)
    const before = printOf(await a.tree(), true)
    const oldLines = (await a.content()).lines
    const words = a.words.list()
    assert.deepEqual(a.headwords(), ['庭', '桜'])
    assert.equal(a.limit(), 7)
    assert.deepEqual(
      oldLines.filter(({ kind }) => kind === 'review-settings').map(({ data }) => data),
      [{ newLimit: 7 }]
    )
    const b = await world.join(a, 'B')
    await b.pass({ full: true })
    const drive = new Drive(a.root, b.root)
    assert.deepEqual(await drive.pending(), [])

    await a.restart()
    assert.equal(a.engine.status.formatVersion, currentDatabaseFormat)
    assert.deepEqual(a.words.list(), words)
    assert.equal(a.limit(), 7)
    assert.equal(await settingsOf(a).read('review.kind'), undefined)
    a.forget()
    assert.equal((await a.pass({ full: true })).waiting, 0)
    assert.deepEqual(
      a.points.filter(({ what }) => what === 'append'),
      []
    )
    assert.deepEqual(printOf(await a.tree(), true), before)
    assert.deepEqual(await drive.pending(), [])

    await chooseSetting(a, 'review.kind', 'recall')
    await rest(drive, a, b)
    for (const computer of [a, b]) {
      const { lines } = await computer.content()
      assert.deepEqual(
        lines.filter(({ kind }) => kind !== 'setting'),
        oldLines
      )
      const added = lines.filter(({ kind }) => kind === 'setting')
      assert.deepEqual(
        added.map(({ id, data, file }) => ({ id, data, file })),
        [
          {
            id: 'review.kind',
            data: { value: 'recall' },
            file: journal('setting', world.iso().slice(0, 7), a.id)
          }
        ]
      )
      assert.equal(await settingsOf(computer).read('review.kind'), 'recall')
      assert.deepEqual(computer.headwords(), ['庭', '桜'])
      assert.equal(computer.limit(), 7)
    }
  }))

for (const [key, value] of choices) {
  test(`library setting ${key}: one record reaches a peer, survives restart and rebuilds after a move`, () =>
    withWorld(async (world) => {
      const { a, b, drive } = await world.pair()
      assert.equal(await settingsOf(a).read(key), undefined)
      await chooseSetting(a, key, value)
      await rest(drive, a, b)
      const records = (await a.content()).lines.filter(({ kind }) => kind === 'setting')
      assert.deepEqual(
        records.map(({ id, data, file }) => ({ id, data, file })),
        [{ id: key, data: { value }, file: journal('setting', world.iso().slice(0, 7), a.id) }]
      )
      assert.equal(await settingsOf(b).read(key), value)
      await a.restart()
      assert.equal(await settingsOf(a).read(key), value)

      const moved = path.join(world.directory, 'moved')
      await mkdir(moved)
      await rename(a.part(), path.join(moved, a.place()))
      a.root = moved
      await a.restart()
      await a.pass({ full: true })
      assert.equal(await settingsOf(a).read(key), value)
      assert.deepEqual((await a.content()).lines, records)
      const emptyDatabase = await rebuilt(a, 'empty-database')
      assert.equal(await settingsOf(emptyDatabase).read(key), value)
    }))
}

test('library settings: later offline choice wins in both copies, and independent keys survive', () =>
  withWorld(async (world) => {
    const { a, b, drive } = await world.pair()
    await chooseSetting(b, 'review.kind', 'listening')
    await chooseSetting(a, 'review.kind', 'recall')
    await chooseSetting(b, 'reading.language', 'en-US')
    await chooseSetting(a, 'speech.voice.google.ja-JP', 'ja-JP-Chirp3-HD-Charon')
    await a.pass()
    await b.pass()
    assert.equal(await settingsOf(b).read('review.kind'), 'listening', 'before sharing')
    await rest(drive, a, b)
    for (const computer of [a, b]) {
      const store = settingsOf(computer)
      assert.equal(await store.read('review.kind'), 'recall')
      assert.equal(await store.read('reading.language'), 'en-US')
      assert.equal(await store.read('speech.voice.google.ja-JP'), 'ja-JP-Chirp3-HD-Charon')
    }
  }))

test('library settings: a temporarily unavailable folder still allows a durable local choice', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const parked = path.join(world.directory, 'parked')
    await rename(a.part(), parked)
    await chooseSetting(a, 'review.kind', 'recall')
    await a.restart()
    assert.equal(await settingsOf(a).read('review.kind'), 'recall')
    assert.equal(await bytesAt(a.part('vault.json')), null)
    await rename(parked, a.part())
    await a.pass({ full: true })
    assert.equal(await settingsOf(await rebuilt(a, 'fresh')).read('review.kind'), 'recall')
  }))

async function writePeerRecords(
  computer: Computer,
  records: readonly (readonly [id: string, data: Record<string, unknown>])[]
) {
  const { world, libraryId } = computer
  const device = world.newId()
  const file = computer.part(journal('setting', world.iso().slice(0, 7), device))
  const raw =
    records
      .map(([id, data]) =>
        lineText({
          library: libraryId,
          kind: 'setting',
          id,
          device,
          change: world.newId(),
          time: world.iso(),
          data
        })
      )
      .join('\n') + '\n'
  await put(file, raw)
  return { file, raw }
}

test('library settings: opaque values survive intake, another choice and re-export from a former place', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    await chooseSetting(a, 'review.kind', 'recall')
    await a.pass()
    world.tick()
    const opaque = [
      ['display.Future-Font.2', { value: { names: ['未対応', null, true], scale: 1.25 } }],
      ['review.kind', { value: 'future-kind' }],
      ['reading.language', { value: 5 }],
      ['speech.voice.azure.en-US', { value: 'en-US-FutureNeural' }]
    ] as const
    const source = await writePeerRecords(a, opaque)
    await a.pass({ full: true })
    const assertOpaque = async (computer: Computer) => {
      const folderStore = createFolderStore(computer.engine, {
        now: computer.now,
        newId: world.newId
      })
      const rows = folderStore.page(false, 0, folderStore.upperBound()).rows
      for (const [id, data] of opaque) {
        const found = rows.find(
          ({ item }) => 'kind' in item && item.kind === 'setting' && item.id === id
        )?.item
        assert.ok(found && 'kind' in found, `the store retains ${id}`)
        assert.deepEqual(found.data, data)
        assert.deepEqual(latest((await computer.content()).lines, 'setting', id)?.data, data)
      }
      const settings = settingsOf(computer)
      assert.equal(await settings.read('review.kind'), undefined)
      assert.equal(await settings.read('reading.language'), undefined)
      assert.equal(await settings.read('speech.voice.azure.en-US'), undefined)
    }
    await assertOpaque(a)
    await chooseSetting(a, 'speech.voice.google.ja-JP', 'ja-JP-Chirp3-HD-Charon')
    await a.pass({ full: true })
    await assertOpaque(a)
    await unchanged(source.file, source.raw)

    const next = path.join(world.directory, 'next')
    await marker(next, a.libraryId, 2)
    const current = await world.computer('current', { root: next, library: a.libraryId })
    await libraryAt(current, [a.root]).pass({ full: true })
    await assertOpaque(current)
    assert.equal(
      await settingsOf(current).read('speech.voice.google.ja-JP'),
      'ja-JP-Chirp3-HD-Charon'
    )
    await unchanged(source.file, source.raw)
  }))

test('library settings: an invalid local choice never replaces a valid record', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    await chooseSetting(a, 'review.kind', 'recall')
    await a.pass()
    const before = printOf(await a.tree(), true)
    const store = settingsOf(a)
    for (const [key, value] of [
      ['review.kind', { value: 'recognition' }],
      ['review.kind', 'future-kind'],
      ['reading.language', 'en'],
      ['speech.voice.google.ja-JP', 'en-US-Chirp3-HD-Kore'],
      ['theme', 'dark']
    ]) {
      assert.deepEqual(await store.set(key, value), { ok: false, code: 'invalid_request' })
    }
    assert.equal(await store.read('review.kind'), 'recall')
    await a.pass({ full: true })
    assert.deepEqual(printOf(await a.tree(), true), before)
  }))

test('library settings: a failed database save leaves the last choice and its log intact', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    await chooseSetting(a, 'review.kind', 'recall')
    await a.pass()
    const before = printOf(await a.tree(), true)
    const store = settingsOf(a)
    a.refuse = true
    try {
      assert.deepEqual(await store.set('review.kind', 'listening'), { ok: false, code: 'failed' })
    } finally {
      a.refuse = false
    }
    assert.ok(a.refused > 0)
    await a.restart()
    assert.equal(await settingsOf(a).read('review.kind'), 'recall')
    await a.pass({ full: true })
    assert.deepEqual(printOf(await a.tree(), true), before)
  }))

test('library settings: intake accepts 100-character keys and 4096-byte JSON values and excludes malformed records', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const key = 'future.Key-'.padEnd(100, '1')
    const value = 'é'.repeat(2047)
    const good = [
      [key, { value }],
      ['future.null', { value: null }]
    ] as const
    const invalid = [
      ['', { value: true }],
      [key + '1', { value: true }],
      ['future_key', { value: true }],
      ['future.oversize', { value: value + 'x' }],
      ['future.missing', {}]
    ] as const
    const source = await writePeerRecords(a, [...good, ...invalid])
    const next = path.join(world.directory, 'next')
    const current = await world.computer('current', { root: next, library: a.libraryId })
    await libraryAt(current, [a.root]).pass({ full: true })
    const settings = (await current.content()).lines.filter(({ kind }) => kind === 'setting')
    assert.deepEqual(settings.map(({ id }) => id).sort(), good.map(([id]) => id).sort())
    for (const [id, data] of good) assert.deepEqual(latest(settings, 'setting', id)?.data, data)
    await unchanged(source.file, source.raw)
  }))
