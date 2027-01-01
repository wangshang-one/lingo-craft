import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { createDiskFiles } from '../src/main/folder'
import { fileName } from '../src/main/modules/library/names'
import {
  assertBytes,
  assertTreeBytes,
  put,
  treeOf,
  withDiskFaults,
  withWorld
} from './folder-support'
import { bytesAt, marker } from './library-support'
import {
  assertSurvives,
  assertWholeRecords,
  expectImport,
  importRows,
  picked,
  quietProgress,
  replaceSameSizeAndTime,
  stagedFile,
  usingFiles
} from './library-files-support'

test('2, 24: zero bytes and separate copies for the same name, bytes and picked file', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const empty = await picked(a, '空-e\u0301.pdf', '')
    const twin = await picked(a, 'another-name.pdf', '')
    const sameName = path.join(a.directory, 'different-parent', path.basename(empty))
    await put(sameName, 'second edition')
    const sources = [empty, twin, sameName, empty]
    let requestedPasses = 0
    await usingFiles(
      a,
      async ({ imports }) => {
        const progress: number[][] = []
        const result = await imports.start(
          sources.map((source) => ({ source })),
          (done, of) => progress.push([done, of])
        )
        assert.deepEqual(result.problems, [])
        assert.deepEqual(
          result.done.map((one) => one.source),
          sources
        )
        assert.equal(new Set(result.done.map((one) => one.assetId)).size, 4)
        assert.equal(new Set(a.resources.list().map((one) => one.resourceId)).size, 4)
        assert.equal(new Set(a.resources.list().map((one) => one.relativePath)).size, 4)
        assert.equal(requestedPasses, 1)
        assert.deepEqual(progress.at(-1), [4, 4])
        for (const { source, assetId } of result.done) {
          const asset = a.resources.find(assetId)
          assert.ok(asset)
          assert.equal(asset.copy, assetId)
          assert.equal(asset.originalName, path.basename(source).normalize('NFC'))
          assert.equal(path.basename(asset.relativePath), fileName(path.basename(source), 120))
          assertBytes(await bytesAt(a.part(asset.relativePath)), await bytesAt(source))
        }
        await assertWholeRecords(a)
        assert.deepEqual(importRows(a), [])
      },
      {
        changed: () => {
          requestedPasses++
          assert.equal(a.resources.list().length, 4)
          assert.deepEqual(importRows(a), [])
        }
      }
    )
  }))

for (const change of ['size', 'time', 'identity'] as const) {
  test('2: a source changes during copying (' + change + ')', () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const bytes = Buffer.alloc(4 * 1024 * 1024, 0x61)
      const source = await picked(a, 'changes.pdf', bytes)
      await fs.utimes(source, 1_800_000_000, 1_800_000_000)
      let changed = false
      await usingFiles(
        a,
        async ({ imports }) => {
          const report = await imports.start([{ source }], quietProgress)
          assert.ok(changed)
          assert.deepEqual(report.done, [])
          assert.deepEqual(report.problems, [{ source, problem: 'changed' }])
          assert.deepEqual(a.resources.list(), [])
        },
        {
          async step(step) {
            if (step !== 'copying' || changed) return
            const [row] = importRows(a)
            const staged = await fs.stat(stagedFile(a, row))
            if (staged.size >= bytes.length) return
            changed = true
            if (change === 'size') await fs.appendFile(source, 'more')
            if (change === 'time') await fs.utimes(source, 1_800_000_009, 1_800_000_009)
            if (change === 'identity')
              await replaceSameSizeAndTime(source, Buffer.alloc(bytes.length, 0x62))
          }
        }
      )
    })
  )
}

for (const changed of ['deleted', 'replaced'] as const) {
  test('2, 3: the original is ' + changed + ' after the copy is checked', () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const source = await picked(a, 'original.pdf', 'picked bytes')
      await usingFiles(
        a,
        async ({ imports }) => {
          await expectImport(
            a,
            await imports.start([{ source }], quietProgress),
            source,
            'picked bytes'
          )
          assertBytes(
            await bytesAt(source),
            changed === 'deleted' ? null : Buffer.from('later bytes!')
          )
        },
        {
          async step(step) {
            if (step !== 'digest-noted') return
            await fs.rm(source)
            if (changed === 'replaced') await put(source, 'later bytes!')
          }
        }
      )
    })
  )
}

test('2, F5: a source is opened read-only and stays put; a link is followed, an inside target refused', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'readonly.pdf', 'outside')
    const outside = path.join(a.directory, 'outside junction')
    const inside = path.join(a.directory, 'inside junction')
    const internal = a.part('files/pdf/user/internal.pdf')
    await put(internal, 'inside')
    // Directory junctions exercise real link resolution without Windows symlink privileges.
    await fs.symlink(path.dirname(source), outside, 'junction')
    await fs.symlink(path.dirname(internal), inside, 'junction')
    await fs.chmod(source, 0o444)
    const alias = path.join(outside, path.basename(source))
    const internalAlias = path.join(inside, path.basename(internal))
    const before = await fs.stat(source, { bigint: true })
    const open = fs.open
    const sourceFlags: (string | number)[] = []
    const watched: typeof fs.open = async (file, flags = 'r', mode) => {
      if ([source, alias].includes(String(file))) sourceFlags.push(flags)
      return open(file, flags, mode)
    }
    fs.open = watched
    syncBuiltinESMExports()
    try {
      await usingFiles(a, async ({ imports }) => {
        await expectImport(
          a,
          await imports.start([{ source: alias }], quietProgress),
          alias,
          'outside'
        )
        const result = await imports.start(
          [{ source: internalAlias }, { source: internal }],
          quietProgress
        )
        assert.deepEqual(result.done, [])
        assert.deepEqual(result.problems, [
          { source: internalAlias, problem: 'inside' },
          { source: internal, problem: 'inside' }
        ])
      })
    } finally {
      fs.open = open
      syncBuiltinESMExports()
      await fs.chmod(source, 0o644)
    }
    for (const flags of sourceFlags) {
      if (typeof flags === 'string') assert.equal(flags, 'r')
      else assert.equal(flags & 3, 0, 'no write access bits')
    }
    assertBytes(await bytesAt(source), Buffer.from('outside'))
    const after = await fs.stat(source, { bigint: true })
    assert.equal(after.ino, before.ino)
    assert.equal(after.mtimeNs, before.mtimeNs)
    assertBytes(await bytesAt(internal), Buffer.from('inside'))
  }))

test('2: no space on creation of the temporary file reports no-space and leaves the source', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'disk-full.pdf', 'keep all of this')
    const open = fs.open
    let refused = false
    // A deterministic ENOSPC seam. Filling the shared system volume is unsuitable for this test.
    fs.open = async (file, flags, mode) => {
      if (String(file).endsWith('.import')) {
        refused = true
        throw Object.assign(new Error('fixture volume is full'), { code: 'ENOSPC' })
      }
      return open(file, flags, mode)
    }
    syncBuiltinESMExports()
    try {
      await usingFiles(a, async ({ imports }) => {
        const result = await imports.start([{ source }], quietProgress)
        assert.ok(refused)
        assert.deepEqual(result.problems, [{ source, problem: 'no-space' }])
        assert.deepEqual(result.done, [])
        assert.deepEqual(a.resources.list(), [])
      })
      assertBytes(await bytesAt(source), Buffer.from('keep all of this'))
    } finally {
      fs.open = open
      syncBuiltinESMExports()
    }
  }))

test('2: a completed temporary file is flushed before its digest is durable', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'flush.pdf', 'indispensable')
    let tested = false
    await withDiskFaults({}, async (flushed) => {
      await usingFiles(
        a,
        async ({ imports }) => {
          await expectImport(
            a,
            await imports.start([{ source }], quietProgress),
            source,
            'indispensable'
          )
          assert.ok(tested)
        },
        {
          step(step) {
            if (step === 'digest-noted') {
              const [row] = importRows(a)
              assert.ok(row.digest)
              assert.ok(
                flushed.includes(stagedFile(a, row).split(path.sep).join('/')),
                'successful flush precedes digest'
              )
              tested = true
            }
          }
        }
      )
    })
  }))

for (const change of ['marker', 'root', 'permission'] as const) {
  for (const step of ['noted', 'digest-noted', 'published'] as const) {
    test('2, 24: ' + change + ' changes at ' + step + '; only our library can be written', () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const foreign = await world.computer('other')
        const source = await picked(a, 'ours.pdf', 'the only contents')
        const beforeForeign = await treeOf(foreign.part())
        let refused = false
        let touched = false
        await usingFiles(
          a,
          async ({ imports }) => {
            const result = await imports.start([{ source }], quietProgress)
            assert.ok(touched)
            assert.deepEqual(result.done, [])
            assert.deepEqual(result.problems, [{ source, problem: 'refused' }])
            assert.deepEqual(a.resources.list(), [])
            assertTreeBytes(await treeOf(foreign.part()), beforeForeign)
            if (step !== 'noted') assert.equal(importRows(a).length, 1)
            await assertSurvives(
              a,
              step === 'noted' ? source : null,
              Buffer.from('the only contents')
            )
            if (step !== 'noted') await fs.rm(source)
            refused = false
            await marker(a.root, a.libraryId, 2)
            if (step === 'noted') {
              // The contract only requires retention after the last byte.
              if (importRows(a).length) await imports.resume()
              else await imports.start([{ source }], quietProgress)
              assert.equal(a.resources.list().length, 1)
            } else {
              await expectImport(a, await imports.resume(), source, 'the only contents')
            }
          },
          {
            root: () => (change === 'root' && refused ? foreign.part() : a.part()),
            ...(change === 'permission' ? { mayWrite: async () => !refused } : {}),
            files: createDiskFiles(),
            async step(actual) {
              if (actual !== step || touched) return
              touched = true
              refused = true
              if (change === 'marker') await marker(a.root, foreign.libraryId, 2)
            }
          }
        )
      })
    )
  }
}

test('2: a missing or unsupported source does not count as an import', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const unknown = await picked(a, 'unknown.txt', 'ordinary text')
    const missing = path.join(a.directory, 'absent.pdf')
    await usingFiles(a, async ({ imports }) => {
      const result = await imports.start([{ source: unknown }, { source: missing }], quietProgress)
      assert.deepEqual(result.done, [])
      assert.deepEqual(result.problems, [
        { source: unknown, problem: 'unsupported' },
        { source: missing, problem: 'unreadable' }
      ])
      assert.deepEqual(a.resources.list(), [])
      assertBytes(await bytesAt(unknown), Buffer.from('ordinary text'))
    })
  }))

test('2, 3: collision at first publication leaves the occupant and the whole staged copy', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = await picked(a, 'collision.pdf', 'what the user chose')
    let occupant: string | undefined
    await usingFiles(
      a,
      async ({ imports }) => {
        const result = await imports.start([{ source }], quietProgress)
        assert.ok(occupant)
        assert.deepEqual(result.done, [])
        assert.deepEqual(result.problems, [{ source, problem: 'failed' }])
        assertBytes(await bytesAt(occupant), Buffer.from('someone else’s bytes'))
        assertBytes(await bytesAt(source), null)
        const [row] = importRows(a)
        assertBytes(await bytesAt(stagedFile(a, row)), Buffer.from('what the user chose'))
        assert.deepEqual(a.resources.list(), [])
      },
      {
        async step(step) {
          if (step !== 'digest-noted') return
          const [row] = importRows(a)
          occupant = a.part('files/pdf/' + row.copy + '/collision.pdf')
          await put(occupant, 'someone else’s bytes')
          await fs.rm(source)
        }
      }
    )
  }))

for (const point of ['copying', 'publishing'] as const) {
  test('2: disk fills during ' + point, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const bytes = Buffer.alloc(2 * 1024 * 1024, 0x61)
      const source = await picked(a, 'full.pdf', bytes)
      const { open, mkdir, rename, link } = fs
      let destination: string | undefined
      let faulted = false
      const full = () => {
        faulted = true
        throw Object.assign(new Error('fixture disk is full'), { code: 'ENOSPC' })
      }
      const publication = (file: unknown) =>
        destination !== undefined &&
        [destination, path.dirname(destination)].includes(path.normalize(String(file)))
      // Inject one disk operation while keeping source, staging and database real.
      fs.open = async (file, flags, mode) => {
        if (publication(file)) full()
        const handle = await open(file, flags, mode)
        if (point === 'copying' && String(file).endsWith('.import')) {
          const write = handle.write.bind(handle)
          const partial = async () => {
            await write(bytes.subarray(0, 1024))
            full()
          }
          Object.assign(handle, { write: partial, writeFile: partial })
        }
        return handle
      }
      fs.mkdir = (async (file, options) => {
        if (publication(file)) full()
        return mkdir(file, options)
      }) as typeof mkdir
      fs.rename = async (from, to) => {
        if (publication(to)) full()
        return rename(from, to)
      }
      fs.link = async (from, to) => {
        if (publication(to)) full()
        return link(from, to)
      }
      syncBuiltinESMExports()
      try {
        await usingFiles(
          a,
          async ({ imports }) => {
            const report = await imports.start([{ source }], quietProgress)
            assert.ok(faulted)
            assert.deepEqual(report.done, [])
            assert.deepEqual(report.problems, [{ source, problem: 'no-space' }])
            assert.deepEqual(a.resources.list(), [])
            assertBytes(await bytesAt(source), bytes)
            if (point === 'publishing') {
              assert.equal(importRows(a).length, 1)
              await assertSurvives(a, null, bytes)
              destination = undefined
              await expectImport(a, await imports.resume(), source, bytes)
            }
          },
          {
            step(step) {
              if (point === 'publishing' && step === 'digest-noted') {
                const [row] = importRows(a)
                destination = a.part('files/pdf/' + row.copy + '/full.pdf')
              }
            }
          }
        )
      } finally {
        Object.assign(fs, { open, mkdir, rename, link })
        syncBuiltinESMExports()
      }
    })
  )
}

for (const failure of ['disk full', 'transaction abort'] as const) {
  test('3: step 5 ' + failure + ' preserves the only copy; resume commits after recovery', () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const source = await picked(a, 'commit.pdf', 'the only copy')
      const bytes = Buffer.from('the only copy')
      let armed = false
      await usingFiles(
        a,
        async ({ imports }) => {
          const failed = await imports.start([{ source }], quietProgress)
          assert.ok(armed)
          assert.deepEqual(failed.done, [])
          assert.deepEqual(failed.problems, [
            { source, problem: failure === 'disk full' ? 'no-space' : 'failed' }
          ])
          assertBytes(await bytesAt(source), null)
          assert.deepEqual(a.sql('SELECT id FROM assets'), [])
          assert.deepEqual(a.sql('SELECT id FROM resources'), [])
          assert.equal(importRows(a).length, 1)
          await assertSurvives(a, null, bytes)
          a.engine.transaction((db) => {
            db.exec('DROP TRIGGER fail_import; PRAGMA max_page_count=1073741823')
            if (failure === 'disk full') db.exec('DROP TABLE test_fill')
          })
          await expectImport(a, await imports.resume(), source, bytes)
          assert.deepEqual(importRows(a), [])
        },
        {
          async step(step) {
            if (step !== 'published' || armed) return
            await fs.rm(source)
            a.engine.transaction((db) => {
              if (failure === 'disk full') {
                db.exec('CREATE TABLE test_fill (payload BLOB);')
                db.exec(
                  'PRAGMA max_page_count=' +
                    Number(db.prepare('PRAGMA page_count').get()?.page_count)
                )
              }
              const fault =
                failure === 'disk full'
                  ? 'INSERT INTO test_fill VALUES (zeroblob(1048576));'
                  : "SELECT RAISE(ABORT, 'test transaction failure');"
              db.exec('CREATE TRIGGER fail_import BEFORE INSERT ON assets BEGIN ' + fault + ' END')
            })
            armed = true
          }
        }
      )
    })
  )
}

test('2: a longer sibling folder stays outside the library', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const source = path.join(a.part() + ' beside', 'book.pdf')
    await put(source, 'outside the library')
    await usingFiles(
      a,
      async ({ imports }) => {
        await expectImport(
          a,
          await imports.start([{ source }], quietProgress),
          source,
          'outside the library'
        )
        assertBytes(await bytesAt(source), Buffer.from('outside the library'))
      },
      { root: () => a.part() + path.sep }
    )
  }))

test(
  '2: alternate spellings of Lingo Craft cannot bypass inside',
  { skip: process.platform !== 'win32' },
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      await put(a.part('book.pdf'), 'already inside')
      const sources = ['LINGO CRAFT', 'lingo craft', 'lInGo CrAfT'].map((name) =>
        path.join(a.root, name, 'book.pdf')
      )
      await usingFiles(a, async ({ imports }) => {
        const result = await imports.start(
          sources.map((source) => ({ source })),
          quietProgress
        )
        assert.deepEqual(result.done, [])
        assert.deepEqual(
          result.problems,
          sources.map((source) => ({ source, problem: 'inside' }))
        )
        assertBytes(await bytesAt(a.part('book.pdf')), Buffer.from('already inside'))
      })
    })
)
