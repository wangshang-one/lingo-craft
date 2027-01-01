import assert from 'node:assert/strict'
import { closeSync, existsSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { holdProof } from '../src/main/drive/windows'
import { assertBytes, put, withWorld, type Computer } from './folder-support'
import { bytesAt } from './library-support'
import {
  expectImport,
  importRows,
  picked,
  quietProgress,
  stagedFile,
  usingFiles
} from './library-files-support'

const windows = { skip: process.platform !== 'win32' && 'requires Windows file sharing' }
const contents = Buffer.from('%PDF-1.4 only copy')

function destination(a: Computer) {
  const [row] = importRows(a)
  return a.part('files/pdf/' + row.copy + '/' + row.name)
}

function refused(operation: () => void): boolean {
  try {
    operation()
    return false
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') return true
    throw error
  }
}

function writeRefused(file: string) {
  return refused(() => closeSync(openSync(file, 'r+')))
}

test('Windows publication at the native naming boundary', windows, async (t) => {
  let occupyName: (() => void) | undefined
  const namingResults: boolean[] = []
  const observed: { before: boolean; after: boolean }[] = []
  let temporary = ''
  let target = ''
  // Windows offers no notification before a synchronous rename. Observe the
  // native calls without changing their arguments, results or sharing flags.
  const koffi = createRequire(__filename)('koffi') as typeof import('koffi')
  const prototype = Object.getPrototypeOf(koffi.load('kernel32.dll')) as Pick<
    ReturnType<typeof koffi.load>,
    'func'
  >
  const func = prototype.func
  let active = true
  prototype.func = function (...declaration: unknown[]) {
    const native = Reflect.apply(func, this, declaration)
    const name = declaration.map(String).join(' ')
    if (!/\b(?:MoveFileExW|SetFileInformationByHandle)\b/.test(name)) return native
    const before = (values: unknown[]) => {
      const naming = name.includes('MoveFileExW') || values[1] === 3 || values[1] === 22
      if (!active || !naming || !temporary || !existsSync(temporary) || existsSync(target))
        return undefined
      const locked = writeRefused(temporary)
      occupyName?.()
      return locked
    }
    const after = (locked: boolean | undefined, success: unknown) => {
      if (locked === undefined) return
      namingResults.push(Boolean(success))
      if (success) observed.push({ before: locked, after: writeRefused(target) })
    }
    return new Proxy(native, {
      apply(call, self, values) {
        const locked = before(values)
        const result = Reflect.apply(call, self, values)
        after(locked, result)
        return result
      },
      get(call, property, receiver) {
        const value = Reflect.get(call, property, receiver)
        if (property !== 'async') return value
        return (...values: unknown[]) => {
          const locked = before(values)
          const callback = values.pop() as (...result: unknown[]) => void
          return Reflect.apply(value, call, [
            ...values,
            (...result: unknown[]) => {
              try {
                after(locked, result[1])
              } finally {
                callback(...result)
              }
            }
          ])
        }
      }
    })
  }
  try {
    await t.test('S2: the same file excludes writing immediately before and after naming', () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const source = await picked(a, 'naming.pdf', contents)
        await usingFiles(
          a,
          async ({ imports }) => {
            const report = await imports.start([{ source }], quietProgress)
            await expectImport(a, report, source, contents)
            assert.deepEqual(
              observed,
              [{ before: true, after: true }],
              'both sides of naming must deny a competing writer'
            )
          },
          {
            async step(step) {
              if (step !== 'digest-noted') return
              temporary = stagedFile(a, importRows(a)[0])
              target = destination(a)
              await fs.rm(source)
            }
          }
        )
      })
    )
    await t.test('F3: a name occupied during native publication fails without a hard link', () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const source = await picked(a, 'contested.pdf', contents)
        const occupant = Buffer.from('another file owns this name')
        let rowBefore: ReturnType<typeof importRows>[number] | undefined
        namingResults.length = 0
        // This executes inside the native call wrapper, after the directory and
        // publication handle are ready. Windows makes the actual rename decision.
        occupyName = () => writeFileSync(target, occupant, { flag: 'wx' })
        let linkAttempts = 0
        const link = fs.link
        fs.link = async (from, to) => {
          linkAttempts++
          return link(from, to)
        }
        syncBuiltinESMExports()
        try {
          await usingFiles(
            a,
            async ({ imports }) => {
              const report = await imports.start([{ source }], quietProgress)
              assert.deepEqual(
                namingResults,
                [false],
                'the native rename itself refused the occupied name'
              )
              assert.equal(linkAttempts, 0)
              assert.deepEqual(report.done, [])
              assert.deepEqual(report.problems, [{ source, problem: 'failed' }])
              assert.deepEqual(a.resources.list(), [])
              assert.ok(rowBefore?.digest, 'the complete staging file has a digest')
              assert.deepEqual(importRows(a), [rowBefore])
              assertBytes(await bytesAt(source), null)
              assertBytes(await bytesAt(target), occupant)
              assertBytes(await bytesAt(temporary), contents)
            },
            {
              async step(step) {
                if (step !== 'digest-noted') return
                const [row] = importRows(a)
                rowBefore = row
                temporary = stagedFile(a, row)
                target = destination(a)
                await fs.rm(source)
              }
            }
          )
        } finally {
          fs.link = link
          syncBuiltinESMExports()
          occupyName = undefined
        }
      })
    )
  } finally {
    active = false
    prototype.func = func
  }
})

for (const fail of [false, true]) {
  test(
    'S2: published sole copy denies writes, replacement and removal until ' +
      (fail ? 'the record fails' : 'the record is written'),
    windows,
    () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        const source = await picked(a, 'published.pdf', contents)
        const replacement = await picked(a, 'other.pdf', 'replacement')
        let writable = true
        let target = ''
        let observed: boolean[] | undefined
        await usingFiles(
          a,
          async ({ imports }) => {
            const report = await imports.start([{ source }], quietProgress)
            assert.ok(observed, 'reached published with no original or record')
            assert.deepEqual(
              observed,
              [true, true, true],
              'published file must deny write, replace, and remove'
            )
            if (fail) {
              assert.deepEqual(report.problems, [{ source, problem: 'refused' }])
              assert.equal(importRows(a).length, 1)
              assertBytes(await bytesAt(target), contents)
              assert.equal(writeRefused(target), false, 'failed record closes the handle')
              const moved = path.join(a.directory, 'moved-after-failure.pdf')
              await fs.rename(target, moved)
              await fs.writeFile(moved, contents)
              await fs.rename(moved, target)
              writable = true
              await expectImport(a, await imports.resume(), source, contents)
            } else await expectImport(a, report, source, contents)
            await fs.writeFile(target, 'after the record')
            await fs.rm(target)
            assertBytes(await bytesAt(target), null)
          },
          {
            mayWrite: async () => writable,
            async step(step) {
              if (step === 'digest-noted') await fs.rm(source)
              if (step !== 'published') return
              target = destination(a)
              if (existsSync(source) || a.resources.list().length !== 0) return
              const write = writeRefused(target)
              const replace = refused(() => renameSync(replacement, target))
              if (!replace) writeFileSync(target, contents)
              const remove = refused(() => rmSync(target))
              if (!remove) writeFileSync(target, contents)
              observed = [write, replace, remove]
              writable = !fail
            }
          }
        )
      })
  )
}

test(
  'S2: a published recovery refuses a competing writer, then holds the sole copy through its record',
  windows,
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const source = await picked(a, 'restart.pdf', contents)
      let writable = true
      let file = ''
      await usingFiles(
        a,
        async ({ imports }) => {
          assert.deepEqual((await imports.start([{ source }], quietProgress)).problems, [
            { source, problem: 'refused' }
          ])
        },
        {
          mayWrite: async () => writable,
          async step(step) {
            if (step === 'digest-noted') await fs.rm(source)
            if (step === 'published') {
              file = destination(a)
              writable = false
            }
          }
        }
      )
      await a.restart()
      const [pending] = importRows(a)
      assertBytes(await bytesAt(source), null)
      assertBytes(await bytesAt(file), contents)
      let watching = false
      const checks: boolean[] = []
      await usingFiles(
        a,
        async ({ imports }) => {
          const writer = await fs.open(file, 'r+')
          try {
            const report = await imports.resume()
            assert.deepEqual(report.done, [])
            assert.ok(report.problems.length)
            assert.deepEqual(importRows(a), [pending])
            assertBytes(await bytesAt(file), contents)
          } finally {
            await writer.close()
          }
          watching = true
          const saved = await expectImport(
            a,
            await imports.resume(),
            source,
            contents,
            pending.asset_id
          )
          assert.equal(saved.resourceId, pending.resource_id)
          assert.equal(writeRefused(file), false, 'the resumed import closed its handle')
          assert.equal(
            checks.at(-1),
            true,
            'the last permission check before writing the record must be under the handle'
          )
        },
        {
          async mayWrite() {
            if (watching && a.resources.list().length === 0) checks.push(writeRefused(file))
            return true
          }
        }
      )
    })
)

test(
  'F3: a Windows naming failure retains the verified temporary without attempting a hard link',
  windows,
  () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const source = await picked(a, 'naming-busy.pdf', contents)
      const blocker: { release?: () => void } = {}
      let links = 0
      const link = fs.link
      // Count any attempted fallback even on a volume where hard links are refused.
      fs.link = async (from, to) => {
        links++
        return link(from, to)
      }
      syncBuiltinESMExports()
      try {
        await usingFiles(
          a,
          async ({ imports }) => {
            const first = await imports.start([{ source }], quietProgress)
            assert.ok(
              blocker.release,
              'an independent Windows handle blocked renaming the temporary'
            )
            blocker.release()
            delete blocker.release
            const [row] = importRows(a)
            assert.equal(first.done.length, 0)
            assert.equal(first.problems.length, 1)
            assertBytes(await bytesAt(stagedFile(a, row)), contents)
            const saved = await expectImport(
              a,
              await imports.resume(),
              source,
              contents,
              row.asset_id
            )
            assert.equal(saved.resourceId, row.resource_id)
            assert.equal(links, 0, 'a failed Windows name change must never try link()')
          },
          {
            async step(step) {
              if (step !== 'digest-noted') return
              await fs.rm(source)
              blocker.release = holdProof(stagedFile(a, importRows(a)[0])) ?? undefined
            }
          }
        )
      } finally {
        fs.link = link
        syncBuiltinESMExports()
        blocker.release?.()
      }
    })
)
