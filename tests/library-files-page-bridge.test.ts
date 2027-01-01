import assert from 'node:assert/strict'
import fs, { rm, stat, utimes } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import type { DatabaseClient } from '../src/main/database'
import { createDiskFiles } from '../src/main/folder'
import { fileVersion } from '../src/main/folder/disk'
import type { ImportSource } from '../src/main/folder/imports'
import type { FolderApp } from '../src/main/folder-app'
import { createResourcesBridge } from '../src/main/resources-bridge'
import type { ImportEnd } from '../src/shared/contracts/resources'
import type { PassReport } from '../src/shared/contracts/folder'
import { assertFileBytes, put, withWorld, type Computer } from './folder-support'
import { libraryAt } from './library-support'
import {
  expectImport,
  importRows,
  picked,
  quietProgress,
  replaceSameSizeAndTime,
  stagedFile,
  usingFiles
} from './library-files-support'

type NativeChoices = {
  files?: readonly string[]
  directory?: string
  material?: PassReport['material']
}

function connect(a: Computer, client: DatabaseClient, choices: NativeChoices) {
  // The bootstrap boundary supplies the native file and directory choices, the
  // selected folder and write permission, and the last pass's material report.
  // The bridge, importer, database, disk reads and pass itself run on real fixtures.
  const folder = {
    status: async () => ({ root: a.root, material: choices.material ?? null }),
    mayWrite: async () => a.root,
    request: () => {}
  } as unknown as FolderApp
  return createResourcesBridge(
    folder,
    client,
    a.directory,
    async () => choices.files ?? [],
    async () => choices.directory ?? null
  )
}

function noAbsoluteNames(root: string, ...answers: unknown[]) {
  function inspect(value: unknown) {
    if (typeof value === 'string') {
      assert.equal(path.posix.isAbsolute(value) || path.win32.isAbsolute(value), false, value)
      assert.ok(!value.includes(root) && !value.includes(root.replaceAll('\\', '/')), value)
    } else if (value && typeof value === 'object') {
      for (const valueInside of Object.values(value)) inspect(valueInside)
    }
  }
  for (const answer of answers) inspect(answer)
}

test('2b bridge: unknown, replaced and consumed choices and out-of-range indices take nothing', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'one.pdf', 'first original')
    await usingFiles(a, async ({ client }) => {
      const { api } = await connect(a, client, { files: [source] })
      const older = await api.pick('files')
      const newer = await api.pick('files')
      assert.ok(older && newer)
      assert.notEqual(older.id, newer.id)
      assert.deepEqual(newer.files, [{ name: 'one.pdf', folder: '', size: 14 }])
      for (const [id, indices] of [
        [world.newId(), [0]],
        [older.id, [0]],
        [newer.id, [0, newer.files.length]]
      ] as const) {
        const rejected = await api.begin(id, indices)
        assert.deepEqual(rejected, { done: [], problems: [], cancelled: false })
        assert.deepEqual(a.resources.list(), [])
        noAbsoluteNames(a.directory, rejected)
      }
      const valid = await api.pick('files')
      assert.ok(valid)
      const end = await api.begin(valid.id, [0])
      assert.deepEqual(end.problems, [])
      assert.deepEqual(
        end.done.map(({ name }: { name: string }) => name),
        ['one.pdf']
      )
      assert.deepEqual(await api.begin(valid.id, [0]), { done: [], problems: [], cancelled: false })
      assert.equal(a.resources.list().length, 1)
      await assertFileBytes(source, 'first original')
      assert.deepEqual((await api.state()).end, end)
      noAbsoluteNames(a.directory, older, newer, end, await api.state())
      await api.closeEnd()
      assert.equal((await api.state()).end, null)
    })
  }))

test('2b bridge: a folder choice uses displayed indices and versions, even after a same-size replacement', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const directory = path.join(a.directory, 'private selection')
    await put(path.join(directory + ' extras', 'outside.pdf'), 'outside the chosen folder')
    const changed = path.join(directory, 'sub', 'change.pdf')
    await put(changed, 'edition a')
    await utimes(changed, 1_800_000_000, 1_800_000_000)
    await put(path.join(directory, 'sub', 'good.pdf'), 'verified')
    await put(path.join(directory, 'unticked.pdf'), 'left alone')
    await usingFiles(a, async ({ client }) => {
      const { api } = await connect(a, client, { directory })
      const choice = await api.pick('folder')
      assert.ok(choice)
      assert.equal(choice.truncated, false)
      assert.deepEqual(
        [...choice.files].sort((x, y) => x.name.localeCompare(y.name)),
        [
          { name: 'change.pdf', folder: 'sub', size: 9 },
          { name: 'good.pdf', folder: 'sub', size: 8 },
          { name: 'unticked.pdf', folder: '', size: 10 }
        ]
      )
      await replaceSameSizeAndTime(changed, Buffer.from('edition b'))
      await put(path.join(directory, 'aaaa arrived after listing.pdf'), 'new')
      const end = await api.begin(
        choice.id,
        ['change.pdf', 'good.pdf'].map((name) =>
          choice.files.findIndex((file: { name: string }) => file.name === name)
        )
      )
      assert.deepEqual(end.problems, [{ name: 'change.pdf', problem: 'changed' }])
      assert.deepEqual(
        end.done.map(({ name }: { name: string }) => name),
        ['good.pdf']
      )
      assert.deepEqual(
        a.resources.list().map(({ originalName }) => originalName),
        ['good.pdf']
      )
      await assertFileBytes(a.part(a.resources.list()[0].relativePath), 'verified')
      noAbsoluteNames(a.directory, choice, end, await api.state())
    })
  }))

test('2b importer: ImportSource.version rejects the replaced file before noting a row', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'version.pdf', 'edition a')
    await utimes(source, 1_800_000_000, 1_800_000_000)
    const fromListing: ImportSource = {
      source,
      version: fileVersion(await stat(source, { bigint: true }))
    }
    await replaceSameSizeAndTime(source, Buffer.from('edition b'))
    const steps: string[] = []
    await usingFiles(
      a,
      async ({ imports }) => {
        const end = await imports.start([fromListing], quietProgress)
        assert.deepEqual(end.problems, [{ source, problem: 'changed' }])
        assert.deepEqual(end.done, [])
        assert.deepEqual(steps, [])
        assert.deepEqual(importRows(a), [])
        assert.deepEqual(a.resources.list(), [])
        await assertFileBytes(source, 'edition b')
      },
      {
        async step(step) {
          steps.push(step)
        }
      }
    )
  }))

test('2b bridge: a second action returns busy while the first still holds a real source read', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'slow.pdf', 'reading the original')
    await usingFiles(a, async ({ client }) => {
      const { api } = await connect(a, client, { files: [source] })
      const choice = await api.pick('files')
      assert.ok(choice)
      let enter!: () => void
      let release!: () => void
      const entered = new Promise<void>((resolve) => {
        enter = resolve
      })
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const open = fs.open
      fs.open = async (file, flags, mode) => {
        const handle = await open(file, flags, mode)
        if (file === source && flags === 'r') {
          enter()
          await held
        }
        return handle
      }
      syncBuiltinESMExports()
      const first: Promise<ImportEnd> = api.begin(choice.id, [0])
      let competing: Promise<ImportEnd> | undefined
      const deadline = setTimeout(5000, false, { ref: false })
      try {
        await Promise.race([
          entered,
          first.then(() => assert.fail('import finished before the source-read gate')),
          deadline.then(() => assert.fail('the import did not reach the source-read gate'))
        ])
        assert.deepEqual((await api.state()).running, { done: 0, of: 1 })
        competing = api.begin(choice.id, [0])
        const second = await Promise.race([
          competing,
          deadline.then(() =>
            assert.fail('the second action did not return while the first was busy')
          )
        ])
        assert.deepEqual(second.done, [])
        assert.deepEqual(
          second.problems.map(({ problem }: { problem: string }) => problem),
          ['busy']
        )
        assert.deepEqual(a.resources.list(), [])
        noAbsoluteNames(a.directory, second, await api.state())
      } finally {
        release()
        try {
          await Promise.allSettled([first, competing])
        } finally {
          fs.open = open
          syncBuiltinESMExports()
        }
      }
      assert.equal((await first).done.length, 1)
      assert.equal((await api.state()).running, null)
    })
  }))

test('2b bridge: a fresh start lists unfinished bytes and unrecorded paths, and keep makes a new entry', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'interrupted.pdf', 'whole but unconfirmed')
    const partial = await picked(a, 'partial.pdf', 'some remaining bytes')
    await usingFiles(
      a,
      async ({ imports }) => {
        const reply = await imports.start([{ source }, { source: partial }], quietProgress)
        assert.equal(reply.problems.length, 2)
      },
      {
        async step(step, current) {
          if (step !== 'copied') return
          await rm(current)
          throw new Error('simulated stop before the digest')
        }
      }
    )
    const rows = importRows(a)
    const pending = rows.find(({ name }) => name === 'interrupted.pdf')!
    const half = rows.find(({ name }) => name === 'partial.pdf')!
    assert.equal(pending.digest, null)
    assert.equal(half.digest, null)
    await assertFileBytes(stagedFile(a, pending), 'whole but unconfirmed')
    // Put the partial in the condition of an interruption before its last byte.
    await fs.truncate(stagedFile(a, half), 'some'.length)
    await assertFileBytes(stagedFile(a, half), 'some')
    const orphan = 'files/pdf/' + world.newId() + '/unrecorded.pdf'
    await put(a.part(orphan), 'no record')
    await a.restart()
    const report = await a.pass({ full: true })
    await usingFiles(a, async ({ client }) => {
      const { api } = await connect(a, client, { material: report.material })
      const state = await api.state()
      assert.equal(state.running, null)
      assert.deepEqual(
        [...state.unfinished].sort((one: { name: string }, two: { name: string }) =>
          one.name.localeCompare(two.name)
        ),
        [
          { copy: pending.copy, name: 'interrupted.pdf', whole: true },
          { copy: half.copy, name: 'partial.pdf', whole: false }
        ]
      )
      assert.deepEqual(state.unrecorded, [orphan])
      const end = await api.keep(pending.copy)
      assert.deepEqual(end.problems, [])
      assert.equal(end.done.length, 1)
      assert.notEqual(end.done[0].assetId, pending.asset_id)
      await assertFileBytes(a.part(a.resources.list()[0].relativePath), 'whole but unconfirmed')
      await assertFileBytes(a.part(orphan), 'no record')
      assert.deepEqual((await api.state()).unfinished, [
        { copy: half.copy, name: 'partial.pdf', whole: false }
      ])
      await assertFileBytes(stagedFile(a, half), 'some')
      noAbsoluteNames(a.directory, state, end)
    })
  }))

test('2b bridge: material rows use records and the last pass for every presence state', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const disk = createDiskFiles()
    await usingFiles(a, async ({ client, imports }) => {
      const copies = []
      for (const name of ['here.pdf', 'missing.pdf', 'wrong.pdf', 'unknown.pdf']) {
        const source = await picked(a, name, 'material')
        copies.push(
          await expectImport(
            a,
            await imports.start([{ source }], quietProgress),
            source,
            'material'
          )
        )
      }
      const [here, missing, wrong, unknown] = copies
      await rm(a.part(missing.relativePath))
      await put(a.part(wrong.relativePath), 'different size')
      const locked = path.dirname(a.part(unknown.relativePath))
      const pass = libraryAt(a, [], null, {
        ...disk,
        async list(dir) {
          if (dir === locked) throw Object.assign(new Error('cannot list'), { code: 'EACCES' })
          return disk.list(dir)
        },
        async names(dir) {
          if (dir === locked) throw Object.assign(new Error('cannot list'), { code: 'EACCES' })
          return disk.names(dir)
        }
      })
      const material = (await pass.pass({ full: true })).material
      assert.ok(material)
      assert.deepEqual(material.here, [here.assetId])
      assert.deepEqual(material.missing, [missing.assetId])
      assert.deepEqual(material.size, [wrong.assetId])
      assert.deepEqual(material.unknown, [unknown.assetId])
      // The arrival after the pass must not be seen until the next pass.
      await put(a.part(missing.relativePath), 'material')
      const host = await connect(a, client, { material })
      const result = await host.current()
      assert.ok(result.ok && result.library)
      assert.deepEqual(Object.keys(result.library), ['files'])
      const rows = new Map(result.library.files.map((row) => [row.assetId, row]))
      for (const [record, state] of [
        [here, 'here'],
        [missing, 'missing'],
        [wrong, 'other-size'],
        [unknown, 'unknown']
      ] as const) {
        assert.deepEqual(rows.get(record.assetId), {
          assetId: record.assetId,
          name: record.originalName,
          size: record.size,
          kind: record.kind,
          state
        })
      }
      noAbsoluteNames(a.directory, result)
    })
  }))

test('2b bridge: the flat resource list is empty initially, uses numeric name order and keeps duplicate names distinct', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    await usingFiles(a, async ({ client, imports }) => {
      const host = await connect(a, client, {})
      assert.deepEqual(await host.current(), { ok: true, library: { files: [] } })
      const names = ['第10课.pdf', '第2课.pdf', '第2课.pdf']
      const assets = []
      for (const [index, name] of names.entries()) {
        const body = 'edition ' + index
        const source = await picked(a, 'source-' + index + '/' + name, body)
        assets.push(
          await expectImport(a, await imports.start([{ source }], quietProgress), source, body)
        )
      }
      const answer = await host.current()
      assert.ok(answer.ok && answer.library)
      assert.deepEqual(
        answer.library.files.map(({ name }) => name),
        ['第2课.pdf', '第2课.pdf', '第10课.pdf']
      )
      assert.deepEqual(
        new Set(answer.library.files.slice(0, 2).map(({ assetId }) => assetId)),
        new Set(assets.slice(1).map(({ assetId }) => assetId))
      )
      assert.notEqual(assets[1].assetId, assets[2].assetId)
      noAbsoluteNames(a.directory, answer)
    })
  }))
