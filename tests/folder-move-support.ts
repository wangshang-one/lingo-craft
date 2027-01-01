import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import fs, { lstat, mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type { System } from '../src/main/drive/look'
import type { FolderApi } from '../src/shared/contracts/folder'
import type { FolderStatus } from '../src/shared/contracts/folder'
import type { Imports } from '../src/main/folder/imports'
import type { MoveEnd, MoveStep } from '../src/main/folder/move'
import type { FolderFiles } from '../src/main/folder/disk'
import { assertBytes, PART, put, treeOf, World, type Tree } from './folder-support'
import { samePath, withinPath, watchPathAccess } from './path-access-probe'

export type Move = {
  id: string
  from: string
  to: string
  way: 'rename' | 'copy'
  step: 'begun' | 'tried' | 'publishing' | 'ended'
  ended?: { at: 'from' | 'to'; why: string; file?: string; place?: string }
  source: string
  place?: string
  leaves: string | null
  release: boolean
}
type Former = {
  root: string
  library: string
  moved?: string
  release?: true
  partial?: { folder: string; place: string }
}
export type Choice = { format: 2; root: string; library: string; former: Former[]; move?: Move }
type Answer = NonNullable<Parameters<FolderApi['moveAnswer']>[0]>
export type DriveRoot = { root: string; name: string; place: string }
type Fault = {
  operation:
    | 'list'
    | 'read'
    | 'mkdir'
    | 'open'
    | 'statfs'
    | 'replace'
    | 'write'
    | 'append'
    | 'stat'
    | 'lstat'
    | 'realpath'
  file: string
  code?: string
  effect?: 'full' | 'other-device'
  point?: string
  after?: true
}

type Work = {
  directory: string
  mode: 'core' | 'app' | 'hold'
  points?: readonly string[]
  answer?: 'out' | 'back' | { root: string }
  cancel?: boolean
  drive?: readonly DriveRoot[]
  faults?: readonly Fault[]
  renameError?: number
  online?: string
  passDrive?: { root: string; name: string; unconfirmed?: string; confirmAfterNotices?: number }
  auditWrites?: string
  auditPartial?: string
  auditLink?: { link: string; outside: string }
  programFolders?: readonly string[]
  writer?: 'stalled' | 'failed'
}
type Message = { name: string; value?: unknown }
const deadline = 7_000
const recordFile = (directory: string) => path.join(directory, 'userData', 'folder.json')
export const partialOf = (m: Move) => path.join(m.to, PART + '.' + m.id + '.partial')
export const numberOf = async (file: string) => {
  const { dev, ino } = await lstat(file, { bigint: true })
  return dev + ':' + ino
}
export async function writeChoice(directory: string, choice: Choice) {
  await put(recordFile(directory), JSON.stringify(choice))
}
export async function readChoice(directory: string): Promise<Choice> {
  return JSON.parse(await readFile(recordFile(directory), 'utf8'))
}

export async function partialFormer(move: Move, library: string): Promise<Former> {
  const directory = partialOf(move)
  return {
    root: move.to,
    library,
    moved: 'copy',
    partial: { folder: path.basename(directory), place: await numberOf(directory) }
  }
}

export const materialBytes = Buffer.from('%PDF-1.7\nUnique study material\n%%EOF\n')
const materialCopy = 'bce8c8a1-d622-4661-8c05-7eb83dbe32c0'
export const moveMaterial = 'files/pdf/' + materialCopy + '/only.pdf'

export async function importMoveMaterial(directory: string, root: string, library: string) {
  const { usingFiles, picked, quietProgress } = await import('./library-files-support')
  const world = new World(directory, 891)
  const author = await world.computer('Material-Author', { root, library })
  try {
    const original = await picked(author, 'only.pdf', materialBytes)
    const ids = [materialCopy, randomUUID()]
    await usingFiles(
      author,
      async ({ imports }) => {
        const result = await imports.start([{ source: original }], quietProgress)
        assert.deepEqual(result.problems, [])
        assert.equal(result.done[0]?.assetId, materialCopy)
      },
      { newId: () => ids.shift()! }
    )
    await author.pass({ full: true })
    await rm(original) // Only the actual library file remains.
  } finally {
    author.close()
  }
}
export type AppState = {
  status: FolderStatus
  db: string | null
  writes: string | null
  relaunched: number
}

async function secondTemp(first: string) {
  const systemTemp = realpathSync.native(os.tmpdir())
  // Probe only temp locations. The environment variable also supports a mounted volume on Unix.
  const candidates = [process.env.LINGO_CRAFT_TEST_SECOND_TEMP]
  if (process.platform === 'win32')
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ')
      candidates.push(letter + ':\\Temp', letter + ':\\tmp')
  const device = (await stat(first, { bigint: true })).dev
  for (const dir of candidates) {
    if (!dir || !path.isAbsolute(dir) || !existsSync(dir)) continue
    try {
      const real = await fs.realpath(dir)
      if (real === systemTemp || (await stat(real, { bigint: true })).dev === device) continue
      return await mkdtemp(path.join(real, 'lingo-move-'))
    } catch {
      // A visible volume is not necessarily writable.
    }
  }
  return undefined
}

export async function withMove<T>(
  way: Move['way'],
  run: (f: { directory: string; move: Move; library: string }) => Promise<T>,
  { leaves = null, release = false }: Pick<Partial<Move>, 'leaves' | 'release'> = {}
) {
  const { mark, partOf, withTemp } = await import('./folder-app-support')
  return withTemp(async (directory) => {
    const from = path.join(directory, 'from')
    const second = way === 'copy' ? await secondTemp(directory) : undefined
    const to = path.join(second ?? directory, 'to')
    const library = randomUUID()
    try {
      await mkdir(to)
      await mark(from, library)
      const move: Move = {
        id: randomUUID(),
        from,
        to,
        way,
        step: 'begun',
        source: await numberOf(partOf(from)),
        leaves,
        release
      }
      await writeChoice(directory, { format: 2, root: from, library, former: [], move })
      return await run({ directory, move, library })
    } finally {
      if (second) await rm(second, { recursive: true, force: true })
    }
  })
}

export async function capture(root: string) {
  const { partOf } = await import('./folder-app-support')
  return treeOf(partOf(root))
}

export function remember(tree: Tree, file: string, bytes: string | Buffer) {
  tree.set(file, { bytes: Buffer.from(bytes), modified: 0 })
}

// Former Lingo Craft directories may remain when the design names them. An independently
// created contender is allowed only if the scenario explicitly names it. Never search all of
// temp or accept an unnamed duplicate as evidence. A journal extension preserves old bytes.
export async function assertMoveWhole(
  directory: string,
  wanted: Tree,
  {
    roots,
    named = [],
    extras = [],
    aliases = {},
    ignoredMove = false
  }: {
    roots: readonly string[]
    named?: readonly string[]
    extras?: readonly string[]
    aliases?: Readonly<Record<string, readonly string[]>>
    ignoredMove?: boolean
  }
) {
  const { UUID } = await import('./folder-app-support')
  const choice = await readChoice(directory)
  const absolute = (value: string) =>
    assert.ok(typeof value === 'string' && path.isAbsolute(value) && !value.includes('\0'), value)
  assert.equal(choice.format, 2)
  absolute(choice.root)
  assert.match(choice.library, UUID)
  assert.ok(Array.isArray(choice.former))
  const keys = new Set<string>()
  const partials = new Map<string, string>()
  const known = new Set([choice.root, ...named])
  for (const p of choice.former) {
    absolute(p.root)
    assert.match(p.library, UUID)
    if (p.partial) {
      const { folder, place } = p.partial
      const match = /^Lingo Craft\.(.+)\.partial$/.exec(folder)
      assert.ok(match && UUID.test(match[1]), 'invalid partial name: ' + folder)
      assert.match(place, /^\d+:\d+$/)
      assert.equal(p.moved, 'copy')
      assert.equal(p.release, undefined)
      partials.set(path.join(p.root, folder), place)
    } else {
      assert.ok(p.root !== choice.root || p.library !== choice.library)
      known.add(p.root)
    }
    const key = path.join(p.root, p.partial?.folder ?? PART) + '\0' + p.library
    assert.ok(!keys.has(key), 'duplicate former place')
    keys.add(key)
    assert.ok(p.moved === undefined || /^(copy|\d+:\d+)$/.test(p.moved))
    assert.ok(p.release === undefined || (p.release === true && p.moved === 'copy'))
  }
  const move = ignoredMove ? undefined : choice.move
  if (move) {
    assert.equal(move.from, choice.root)
    absolute(move.to)
    assert.notEqual(move.to, move.from)
    assert.match(move.id, UUID)
    assert.ok(['rename', 'copy'].includes(move.way))
    assert.ok(['begun', 'tried', 'publishing', 'ended'].includes(move.step))
    if (move.step === 'ended') {
      assert.ok(move.ended)
      assert.ok(['from', 'to'].includes(move.ended.at))
      assert.equal(typeof move.ended.why, 'string')
      assert.ok(move.ended.file === undefined || typeof move.ended.file === 'string')
      assert.ok(move.ended.place === undefined || /^\d+:\d+$/.test(move.ended.place))
    } else assert.equal(move.ended, undefined)
    assert.match(move.source, /^\d+:\d+$/)
    assert.ok(move.place === undefined || /^\d+:\d+$/.test(move.place))
    assert.ok(move.leaves === null || typeof move.leaves === 'string')
    assert.equal(typeof move.release, 'boolean')
  }
  if (move) {
    known.add(move.to)
    if (move.place) partials.set(partialOf(move), move.place)
  }
  const copies = new Map<string, Tree>()
  for (const root of new Set([...roots, ...known])) {
    const entries = await readdir(root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []
      throw error
    })
    for (const entry of entries) {
      if (entry.toLowerCase() !== PART.toLowerCase()) continue
      if (!(await lstat(path.join(root, entry))).isDirectory()) continue
      assert.ok(known.has(root), 'unrecorded second library at ' + root)
      copies.set(root, await treeOf(path.join(root, entry)))
    }
  }
  for (const [directory, place] of partials) {
    const found = await numberOf(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (found === place) copies.set(directory, await treeOf(directory))
  }
  for (const extra of extras) copies.set(extra, await treeOf(extra))
  for (const [file, { bytes }] of wanted) {
    const variants = [...copies.values()].flatMap((tree) =>
      [file, ...(aliases[file] ?? [])].map((name) => tree.get(name)?.bytes)
    )
    const same = variants.find((value) => value && Buffer.compare(value, bytes) === 0)
    const prefix = file.endsWith('.jsonl')
      ? variants
          .find(
            (value) =>
              value &&
              value.length > bytes.length &&
              Buffer.compare(value.subarray(0, bytes.length), bytes) === 0
          )
          ?.subarray(0, bytes.length)
      : undefined
    assertBytes(same ?? prefix ?? variants.find(Boolean) ?? null, bytes, 'missing whole: ' + file)
  }
  return choice
}

export function moveApi(app: object): Pick<FolderApi, 'lookMove' | 'move' | 'moveAnswer'> {
  const api = app as Pick<FolderApi, 'lookMove' | 'move' | 'moveAnswer'>
  for (const name of ['lookMove', 'move', 'moveAnswer'] as const)
    assert.equal(typeof api[name], 'function', 'FolderApi.' + name + ' is missing')
  return api
}

function systemAt(roots: readonly DriveRoot[], online: (file: string) => boolean): System {
  // Only the OS/provider answers are synthetic. Its changes to files are made by the parent.
  const named = (root: string) =>
    roots.find(
      (d) =>
        path.relative(d.root, root).split(path.sep)[0] !== '..' &&
        !path.isAbsolute(path.relative(d.root, root))
    )
  return {
    drive: (root) => named(root) ?? null,
    ask: () => 'confirmed',
    ...{ online }
  }
}

function runtimeSeams(
  work: Work,
  point: (name: string) => Promise<void>,
  beforeMoveRecord?: () => void
) {
  const windowsPath = require.resolve('../src/main/drive/windows')
  const windows = require(windowsPath) as typeof import('../src/main/drive/windows')
  let attempts = 0
  const reads = new Map<string, number>()
  const throughLink: string[] = []
  const diskReads = () => [...reads]
  const drive = systemAt(
    work.drive ?? [],
    (file) => file.endsWith(work.online ?? '\0') && !reads.has(path.resolve(file))
  )
  if (work.online)
    watchPathAccess((operation, file) => {
      if (!/^(readFile|open|createReadStream)(Sync)?$/.test(operation)) return
      const name = path.resolve(file)
      reads.set(name, (reads.get(name) ?? 0) + 1)
    })
  const link = work.auditLink
  if (link)
    watchPathAccess((operation, file) => {
      if (
        withinPath(file, link.outside) ||
        (!samePath(file, link.link) && withinPath(file, link.link))
      )
        throughLink.push(operation + ' ' + file)
    })
  require.cache[windowsPath]!.exports = {
    ...windows,
    ...(work.drive ? { windowsDrive: () => drive } : {}),
    ...(work.renameError === undefined
      ? {}
      : {
          moveNew: (from: string, to: string) => {
            if (path.basename(from) === PART && ++attempts === 1) return work.renameError
            return windows.moveNew(from, to)
          }
        })
  }
  const fsNames = {
    list: 'readdir',
    read: 'readFile',
    mkdir: 'mkdir',
    open: 'open',
    statfs: 'statfs',
    replace: 'rename',
    write: 'writeFile',
    append: 'appendFile',
    stat: 'stat',
    lstat: 'lstat',
    realpath: 'realpath'
  } as const
  const writes = new Set<keyof typeof fs>([
    'mkdir',
    'open',
    'rename',
    'writeFile',
    'appendFile',
    'link',
    'unlink',
    'rm',
    'rmdir',
    'copyFile'
  ])
  const audit = new Set<string>()
  const observeEnd =
    work.mode === 'app' &&
    work.points?.some((point) => point === 'recorded:1' || point === 'before-recorded:1')
  const observeGivingUp = work.points?.includes('ended:1')
  const observeStagedEnd = work.points?.includes('final-staged:1')
  let faults = work.faults ?? []
  const watchedOperations = new Set([...Object.values(fsNames), ...writes])
  for (const operation of watchedOperations) {
    const original = fs[operation] as (...args: unknown[]) => Promise<unknown>
    const watched = work.faults?.filter((f) => fsNames[f.operation] === operation) ?? []
    if (
      !watched.length &&
      !(work.auditWrites && writes.has(operation)) &&
      !(operation === 'writeFile' && observeStagedEnd) &&
      !(operation === 'rename' && (observeEnd || observeGivingUp || beforeMoveRecord))
    )
      continue
    Reflect.set(fs, operation, async (...args: unknown[]) => {
      const file = String(operation === 'rename' ? args[1] : args[0]).replaceAll('\\', '/')
      const rule = watched.find((f) => faults.includes(f) && new RegExp(f.file, 'i').test(file))
      if (
        work.auditWrites &&
        writes.has(operation) &&
        (operation !== 'open' || !['r', 0].includes(args[1] as string | number))
      ) {
        for (const argument of operation === 'rename' ||
        operation === 'link' ||
        operation === 'copyFile'
          ? args.slice(0, 2)
          : args.slice(0, 1)) {
          const relative = path.relative(work.auditWrites, String(argument))
          if (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..')
            audit.add(operation + ' ' + relative)
        }
      }
      if (rule?.code)
        throw Object.assign(Error(rule.code + ': disk refused (test)'), { code: rule.code })
      const diskPoint =
        rule && !rule.effect && (operation !== 'open' || /[wa+]/.test(String(args[1])))
          ? 'disk:' + (rule.point ?? rule.operation)
          : undefined
      if (diskPoint && !rule?.after) await point(diskPoint)
      const observedRecord =
        operation === 'rename' &&
        (observeEnd || observeGivingUp) &&
        String(args[1]) === recordFile(work.directory)
      const current = observedRecord ? await readChoice(work.directory) : undefined
      const next = observedRecord
        ? (JSON.parse(await fs.readFile(String(args[0]), 'utf8')) as Choice)
        : undefined
      const finalRecord = observeEnd && current?.move && next && !next.move
      if (finalRecord) await point('before-recorded')
      if (operation === 'rename' && String(args[1]) === recordFile(work.directory))
        beforeMoveRecord?.()
      const result = await original(...args)
      if (
        observeStagedEnd &&
        operation === 'writeFile' &&
        String(args[0]).startsWith(recordFile(work.directory) + '.') &&
        !(JSON.parse(String(args[1])) as Choice).move &&
        (await readChoice(work.directory)).move
      )
        await point('final-staged')
      if (diskPoint && rule?.after) await point(diskPoint)
      // The final folder.json write belongs to the app, outside the database-free
      // mover. Observe it directly too, so the kill has the same meaning there.
      if (finalRecord) await point('recorded')
      if (observeGivingUp && current?.move?.step !== 'ended' && next?.move?.step === 'ended')
        await point('ended')
      if (rule?.effect === 'full') {
        const space = result as Awaited<ReturnType<typeof fs.statfs>>
        return {
          ...space,
          bavail: typeof space.bavail === 'bigint' ? 0n : 0,
          bfree: typeof space.bfree === 'bigint' ? 0n : 0
        }
      }
      if (rule?.effect === 'other-device') {
        const info = result as Awaited<ReturnType<typeof fs.stat>>
        assert.ok(info)
        return Object.assign(info, {
          dev: typeof info.dev === 'bigint' ? info.dev + 1000n : info.dev + 1000
        })
      }
      return result
    })
  }
  syncBuiltinESMExports()
  return {
    drive,
    audit,
    diskReads,
    throughLink,
    renameAttempts: () => attempts,
    clearFaults: () => {
      faults = []
    }
  }
}

async function runWorker(work: Work) {
  const send = (name: string, value?: unknown) => process.send!({ name, value })
  const counts = new Map<string, number>()
  const releases = new Map<string, () => void>()
  const commands = new Map<string, (arg: any) => unknown>()
  const unpaused = new Set<string>()
  const nextPoints = new Set<string>()
  let cancelled = work.cancel ?? false
  commands.set('cancel-core', () => {
    cancelled = true
  })
  commands.set('unpause', (name: string) => {
    unpaused.add(name)
  })
  commands.set('pause-next-point', (name: string) => {
    const key = name + ':' + ((counts.get(name) ?? 0) + 1)
    nextPoints.add(key)
    return key
  })
  process.on('message', async ({ name, value }: Message) => {
    if (name === 'continue') return releases.get(String(value))?.()
    const command = commands.get(name)
    try {
      assert.ok(command, 'unknown worker command: ' + name)
      send('reply:' + name, await command(value))
    } catch (error) {
      send('error', (error as Error).stack ?? String(error))
    }
  })
  async function point(name: string) {
    const number = (counts.get(name) ?? 0) + 1
    counts.set(name, number)
    const key = name + ':' + number
    if (
      !nextPoints.delete(key) &&
      (unpaused.has(name) || (!work.points?.includes(key) && !work.points?.includes(name)))
    )
      return
    await new Promise<void>((resolve) => {
      releases.set(key, resolve)
      send(key)
    })
    releases.delete(key)
  }
  if (work.mode === 'hold') {
    // A second process denies delete-sharing on the real directory on Windows.
    const kernel = require('koffi').load('kernel32.dll')
    const open = kernel.func(
      'intptr_t __stdcall CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)'
    )
    // Generic read participates in sharing checks. Reading attributes alone does not.
    const handle = open(
      path.toNamespacedPath(work.directory),
      0x80000000,
      1,
      null,
      3,
      0x02000000,
      null
    )
    assert.notEqual(Number(handle), -1, 'could not hold the test directory')
    send('held')
    return
  }
  // App support imports the app and its mover. Keep all three cold until the worker seams are set.
  for (const entry of [
    '../src/main/folder-app',
    '../src/main/folder/move',
    '../src/main/folder/move-rename'
  ])
    assert.equal(
      require.cache[require.resolve(entry)],
      undefined,
      entry + ' loaded before worker seams'
    )
  let importRunning = false
  const testLiveImport = work.mode === 'app' && work.points?.includes('import-copying:1')
  const { drive, audit, diskReads, throughLink, renameAttempts, clearFaults } = runtimeSeams(
    work,
    point,
    testLiveImport
      ? () =>
          assert.equal(
            importRunning,
            false,
            'folder.json may only be published after the import ends'
          )
      : undefined
  )
  commands.set('disk-reads', diskReads)
  commands.set('rename-attempts', renameAttempts)
  commands.set('clear-faults', clearFaults)
  const partialAccess: { operation: string; file: string }[] = []
  const auditedPartial = work.auditPartial
  if (auditedPartial)
    watchPathAccess((operation, file) => {
      if (withinPath(file, auditedPartial)) partialAccess.push({ operation, file })
    })
  const readsInsidePartial = (events: readonly { operation?: string; file: string }[] = []) =>
    [...partialAccess, ...events].filter(
      ({ operation, file }) =>
        !auditedPartial ||
        !samePath(file, auditedPartial) ||
        !/^(lstat|stat|realpath|access|exists)/.test(operation ?? '')
    )
  if (work.mode === 'core') {
    const { advanceMove } = await import('../src/main/folder/move')
    const { createDiskFiles } = await import('../src/main/folder/disk')
    const choice = await readChoice(work.directory)
    assert.ok(choice.move)
    const files = createDiskFiles()
    // The adapter is the record writer only. It never finalizes a move or resolves an answer.
    await point('before')
    const copyFiles: FolderFiles = {
      ...files,
      take: async (file, may) => {
        const result = await files.take(file, may)
        if (result === 'removed') await point('cleanup')
        return result
      },
      remove: async (file, proof) => {
        const existed = existsSync(file)
        await files.remove(file, proof)
        if (existed && !existsSync(file)) await point('cleanup')
      }
    }
    const result = await advanceMove(choice.move, choice.library, {
      files: copyFiles,
      note: async (move: Move) => {
        const file = recordFile(work.directory)
        const sibling = file + '.test-tmp'
        await fs.writeFile(sibling, JSON.stringify({ ...choice, move }), { flush: true })
        await fs.rename(sibling, file)
      },
      progress: () => {},
      cancelled: () => cancelled,
      answer: work.answer,
      drive: work.drive ? drive : null,
      step: (step: MoveStep) => point(step)
    })
    send('audit-writes', [...audit])
    if (work.auditLink) send('audit-link', throughLink)
    if (auditedPartial) send('partial-content-access', readsInsidePartial())
    send('result', result satisfies MoveEnd)
    process.disconnect!()
    return
  }

  // Supply the public MoveStep callback without moving anything in the test host itself.
  if (work.points?.some((point) => !point.startsWith('import-')) || work.drive) {
    const movePath = require.resolve('../src/main/folder/move')
    const core = require(movePath) as typeof import('../src/main/folder/move')
    require.cache[movePath]!.exports = {
      ...core,
      advanceMove: (...[move, library, deps]: Parameters<typeof core.advanceMove>) =>
        core.advanceMove(move, library, {
          ...deps,
          drive: work.drive ? drive : deps.drive,
          step: async (step: MoveStep) => {
            await deps.step?.(step)
            await point(step)
          }
        })
    }
  }
  const { Program, partOf, until, within } = await import('./folder-app-support')
  const program = new Program(work.directory)
  let endImport: (() => Promise<void>) | undefined
  if (testLiveImport) program.endWriters = async () => endImport?.()
  if (work.writer)
    program.endWriters = async () => {
      send('writer-ending')
      if (work.writer === 'failed') throw new Error('fixture writer could not end')
      await new Promise<void>((resolve) => commands.set('finish-writer', () => resolve()))
    }
  program.programFolders = work.programFolders
  program.moveDrive(work.passDrive)
  if (work.auditPartial) program.auditPaths(work.auditPartial)
  const app = () => program.app
  const api = () => moveApi(app())
  let order: (() => void) | undefined
  async function start(open: boolean) {
    const starting = open ? program.open() : program.start()
    try {
      moveApi(app())
      await starting
    } catch (error) {
      // The app may have begun its database startup. Report the original failure
      // and let the parent reap the whole process and its thread.
      void starting.catch(() => {})
      throw error
    }
  }
  commands.set('start', () => start(false))
  commands.set('open', () => start(true))
  commands.set('open-for-import', () => program.open().then(() => undefined))
  const state = async (): Promise<AppState> => ({
    status: await app().status(),
    db: app().database()?.status.libraryId ?? null,
    writes: await app().mayWrite(),
    relaunched: program.relaunched
  })
  commands.set('state', state)
  commands.set('move-statuses', () => program.messages.map(({ status }) => status.move ?? null))
  commands.set('target-writes', () => [...audit])
  commands.set('partial-content-access', () =>
    readsInsidePartial(program.board.events().filter((event) => event.what === 'filesystem'))
  )
  commands.set('restart', async () => {
    await program.close()
    await start(true)
  })
  commands.set('wait-state', async (condition: 'ask' | 'next-ask' | 'end' | 'open') => {
    let resolve!: () => void
    const at = (status: FolderStatus) =>
      condition === 'ask' || condition === 'next-ask'
        ? !!status.move?.ask
        : condition === 'end'
          ? !!status.moved
          : !!app().database() && !status.running
    const changed = new Promise<void>((done) => {
      resolve = done
    })
    program.onChanged = ({ status }) => {
      if (at(status)) resolve()
    }
    try {
      if (condition === 'next-ask' || !at(await app().status()))
        await within('program status ' + condition, changed, deadline)
      return state()
    } finally {
      program.onChanged = undefined
    }
  })
  commands.set('answer', (answer: Answer) => api().moveAnswer(answer))
  commands.set('tick', (ms: number = 1000) => program.clock.pass(ms))
  commands.set('timer-pass', async () => {
    const before = (await app().status()).report ?? 0
    await program.clock.pass(30000)
    await until(
      'the complete pass requested by the timer',
      async () => {
        const status = await app().status()
        return !status.running && (status.report ?? 0) > before
      },
      deadline
    )
    return app().status()
  })
  commands.set('offer', (picked: string | null) => {
    program.picked = picked
    return api().lookMove()
  })
  commands.set(
    'move',
    ({ offer, synced }: { offer: Parameters<FolderApi['move']>[0]; synced: boolean }) =>
      api().move(offer, synced)
  )
  commands.set('save-refused', () => {
    program.save = async () => false
  })
  commands.set('save-allowed', () => {
    program.save = async () => true
  })
  commands.set('save-edit', async () => {
    const note = await program.note('Draft', 'before the save')
    program.save = async () => {
      await program.edit(note, '最後に入力')
      return true
    }
    return note
  })
  let importService: Imports | undefined
  async function importer() {
    if (importService) return importService
    const { createImports } = await import('../src/main/folder/imports')
    const { createDiskFiles } = await import('../src/main/folder/disk')
    const root = await app().mayWrite()
    assert.ok(root)
    const { computer } = await program.db.call('material.state', null)
    importService = createImports({
      root: () => partOf(root),
      database: program.db,
      computer,
      files: createDiskFiles(),
      mayWrite: async () => (await app().mayWrite()) === root,
      changed: () => undefined,
      step: (step) => point('import-' + step),
      ...{ former: () => app().former() }
    })
    return importService
  }
  commands.set('import-during-move', async (source: string) => {
    const file = require.resolve('../src/main/folder/imports')
    const real = require(file) as typeof import('../src/main/folder/imports')
    require.cache[file]!.exports = {
      ...real,
      createImports: (deps: Parameters<typeof real.createImports>[0]) =>
        real.createImports({
          ...deps,
          step: (step) => point('import-' + step)
        })
    }
    const { createResourcesBridge } = await import('../src/main/resources-bridge')
    const resources = await createResourcesBridge(
      app(),
      program.db,
      program.userData,
      async () => [source],
      async () => null
    )
    const picked = await resources.api.pick('files')
    assert.ok(picked)
    importRunning = true
    endImport = async () => {
      const ending = resources.end()
      send('writer-ending')
      await ending
      importRunning = false
      endImport = undefined
    }
    return resources.api.begin(picked.id, [0])
  })
  commands.set('import', async (source: string) => (await importer()).start([{ source }], () => {}))
  commands.set('resume-import', async () => (await importer()).resume())
  commands.set('keep-import', async (copy: string) => (await importer()).keep(copy))
  commands.set('unfinished-imports', async () => (await importer()).unfinished())
  commands.set('find-asset', (assetId: string) => program.db.call('resources.find', { assetId }))
  commands.set('pass', () => program.pass('full'))
  commands.set('ordinary-pass', () => program.pass('focus'))
  commands.set('release', (report: number) => app().release(report))
  commands.set('drive', (drive: Parameters<typeof program.moveDrive>[0]) =>
    program.moveDrive(drive)
  )
  commands.set('word', (word: string) => program.word(word))
  let noticesBeforePause = 0
  commands.set('pause-append-notice', (file: string) => {
    order?.()
    noticesBeforePause = program.events('appended', file)
    order = program.order(['appended'], file, 'hold')
  })
  commands.set('append-notice', (file: string) =>
    until(
      'the log is flushed before notifying the drive',
      () => program.events('appended', file) > noticesBeforePause,
      deadline
    )
  )
  commands.set('drive-notices', () =>
    program.board
      .events()
      .filter(({ what, when }) => what === 'appended' && when === 'returned')
      .map(({ file }) => file)
  )
  commands.set('headwords', () => program.headwords())
  commands.set('guard', ({ file, code }: { file: string; code: string }) => {
    order?.()
    order = program.order(['list'], file, { code })
  })
  type TakePoint = { file: string; when: 'before' | 'after' | 'permitted' }
  commands.set('pause-take', ({ file, when }: TakePoint) => {
    order?.()
    order = program.order(
      when === 'permitted' ? ['removing'] : ['take'],
      file,
      'hold',
      when === 'permitted' ? 'before' : when
    )
  })
  commands.set('reached-take', ({ file, when }: TakePoint) =>
    until(
      'the former file removal ' + when,
      () =>
        (when === 'permitted'
          ? program.events('removing', file)
          : program.events('take', file, when)) > 0,
      deadline
    )
  )
  commands.set('unblock', () => {
    order?.()
    order = undefined
  })
  commands.set('choose', (root: string) => program.choose(root))
  commands.set('look', ({ root, find }: { root: string; find?: true }) => program.look(root, find))
  commands.set('choose-offer', (offer: Parameters<typeof program.app.choose>[0]) =>
    program.app.choose(offer, 'open')
  )
  commands.set('texts', () => program.texts())
  commands.set('close', async () => {
    await program.close()
    setImmediate(() => process.disconnect!())
  })
  send('ready')
}

export async function processFor<T>(work: Work, run: (child: Running) => Promise<T>): Promise<T> {
  const { within } = await import('./folder-app-support')
  const proc = fork(__filename, ['--move-worker', JSON.stringify(work)], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true
  })
  let output = ''
  for (const stream of [proc.stdout!, proc.stderr!])
    stream.on('data', (bytes) => {
      output = (output + String(bytes)).slice(-10_000)
    })
  const closed = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
    proc.once('close', (code, signal) => resolve({ code, signal }))
  )
  const inbox = new Map<string, unknown>()
  const waiting = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  let broken: Error | undefined
  function fail(error: Error) {
    broken ??= error
    for (const listener of waiting.values()) listener.reject(error)
    waiting.clear()
  }
  proc.on('error', fail)
  proc.on('message', ({ name, value }: Message) => {
    if (name === 'error') return fail(new Error(String(value)))
    const listener = waiting.get(name)
    if (listener) listener.resolve(value)
    else inbox.set(name, value)
  })
  void closed.then((result) =>
    fail(new Error('worker exited ' + JSON.stringify(result) + '\n' + output))
  )
  async function event<V>(name: string): Promise<V> {
    if (inbox.has(name)) {
      const value = inbox.get(name)
      inbox.delete(name)
      return value as V
    }
    if (broken) throw broken
    assert.ok(!waiting.has(name), name)
    try {
      return (await within(
        'child event ' + name,
        new Promise<unknown>((resolve, reject) => {
          waiting.set(name, { resolve, reject })
        }),
        deadline
      )) as V
    } finally {
      waiting.delete(name)
    }
  }
  const send = (name: string, value?: unknown) => {
    proc.send({ name, value })
  }
  try {
    return await run({
      event,
      call: async (name, value) => {
        send(name, value)
        return event('reply:' + name)
      },
      continue: (name) => send('continue', name),
      kill: async () => {
        assert.ok(proc.kill('SIGKILL'), 'worker was alive at the stop')
        assert.equal((await within('killed process is closed', closed, deadline)).signal, 'SIGKILL')
      },
      exit: async () => {
        assert.equal((await within('worker closes', closed, deadline)).code, 0, output)
      }
    })
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
    await within('process and its handles are closed', closed, deadline)
  }
}

export type Running = {
  event<T = void>(name: string): Promise<T>
  call<T = void>(name: string, value?: unknown): Promise<T>
  continue(name: string): void
  kill(): Promise<void>
  exit(): Promise<void>
}

export async function core(work: Omit<Work, 'mode'>, action?: (child: Running) => Promise<void>) {
  return processFor({ ...work, mode: 'core' }, async (child) => {
    await action?.(child)
    const result = await child.event<MoveEnd>('result')
    await child.exit()
    return result
  })
}

export async function withHeldMoveDirectory(file: string, run: () => Promise<void>) {
  await processFor({ directory: file, mode: 'hold' }, async (child) => {
    await child.event('held')
    await run()
    await child.kill()
  })
}

if (process.argv[2] === '--move-worker') {
  void runWorker(JSON.parse(process.argv[3])).catch((error) => {
    process.send?.({ name: 'error', value: (error as Error).stack ?? String(error) }, () =>
      process.exit(1)
    )
  })
}
