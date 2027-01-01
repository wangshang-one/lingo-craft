import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { readFile, rename, stat, utimes } from 'node:fs/promises'
import path from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import { connectDatabase } from '../src/main/database'
import { serveDatabase, type ServerPort } from '../src/main/database/worker'
import { createDiskFiles, inspectVault } from '../src/main/folder'
import { createImports, type ImportDeps, type ImportReport } from '../src/main/folder/imports'
import { createReaderBridge } from '../src/main/reader-bridge'
import { createWordsBridge } from '../src/main/words-bridge'
import { bytesAt, digestOfBytes } from './library-support'
import { assertBytes, assertSomeFileBytes, type Computer, put, treeOf } from './folder-support'

type ImportOptions = Partial<Omit<ImportDeps, 'database' | 'computer'>>

// Each MessagePort callback carries its computer clock through the worker queue.
// Other test code, including a surrounding MockTimers clock, keeps its own Date.
const databaseTime = new AsyncLocalStorage<() => Date>()
let clocksInUse = 0
let savedDate: DateConstructor

function useDatabaseClock() {
  if (clocksInUse++ === 0) {
    savedDate = globalThis.Date
    globalThis.Date = new Proxy(savedDate, {
      construct(target, args, newTarget) {
        const now = databaseTime.getStore()
        return Reflect.construct(
          target,
          now && args.length === 0 ? [now().getTime()] : args,
          newTarget
        )
      },
      apply(target, receiver, args) {
        const now = databaseTime.getStore()
        return now ? now().toString() : Reflect.apply(target, receiver, args)
      },
      get(target, key, receiver) {
        const now = databaseTime.getStore()
        if (key === 'now' && now) return () => now().getTime()
        return Reflect.get(target, key, receiver)
      }
    })
  }
  return () => {
    if (--clocksInUse === 0) globalThis.Date = savedDate
  }
}

function fileServices(computer: Computer, options: ImportOptions = {}) {
  const { port1, port2 } = new MessageChannel()
  const portClosed = once(port1, 'close')
  const server: ServerPort = {
    postMessage: (message) => port2.postMessage(message),
    on: (event, listener) =>
      port2.on(event, (message) => databaseTime.run(computer.now, () => listener(message))),
    close: () => port2.close()
  }
  serveDatabase(server, computer.engine, computer.folder)
  const client = connectDatabase(port1, computer.engine.status, portClosed)
  const root = options.root ?? (() => computer.part())
  const deps = {
    database: client,
    root,
    computer: computer.id,
    files: options.files ?? createDiskFiles(),
    mayWrite:
      options.mayWrite ??
      (async () => {
        const current = root()
        return (
          current !== null &&
          (await inspectVault(createDiskFiles(), path.dirname(current), computer.libraryId))
            .kind === 'ours'
        )
      }),
    changed: () => {},
    newId: randomUUID,
    ...options
  }
  const imports = createImports(deps)
  const bridge = createReaderBridge({
    root: async () => root(),
    database: Promise.resolve(client),
    pdfjsData: path.join(computer.directory, 'pdfjs')
  })
  const words = createWordsBridge({
    database: Promise.resolve(client),
    pack: { entries: async () => ({ entries: new Map() }) }
  })
  return {
    imports,
    bridge,
    client,
    words,
    async disconnect() {
      port1.close()
      port2.close()
      await portClosed
    }
  }
}

export async function usingFiles<T>(
  computer: Computer,
  run: (services: ReturnType<typeof fileServices>) => Promise<T>,
  options?: ImportOptions
) {
  const restoreClock = useDatabaseClock()
  try {
    const services = fileServices(computer, options)
    try {
      return await run(services)
    } finally {
      await services.disconnect()
    }
  } finally {
    restoreClock()
  }
}

export const quietProgress = () => {}
export const digest = (bytes: string | Uint8Array) => digestOfBytes(Buffer.from(bytes))

export async function streamedDigest(file: string) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(file)) hash.update(bytes)
  return hash.digest('hex')
}

export async function expectImport(
  computer: Computer,
  report: ImportReport,
  source: string,
  expected: string | Uint8Array,
  assetId?: string,
  retained: readonly string[] = []
) {
  assert.deepEqual(report.problems, [])
  assert.equal(report.done.length, 1)
  const [done] = report.done
  assert.equal(done.source, source)
  if (assetId) assert.equal(done.assetId, assetId)
  const asset = computer.resources.find(done.assetId)
  assert.ok(asset)
  assert.equal(asset.format, 2)
  assert.ok(asset.copy)
  assert.equal(asset.size, Buffer.byteLength(expected))
  assert.equal(asset.fingerprint, digest(expected))
  assert.equal(asset.relativePath.split('/')[2], asset.copy)
  assertBytes(await bytesAt(computer.part(asset.relativePath)), Buffer.from(expected))
  await noImportCopies(computer, [done.assetId, asset.copy], retained)
  return { ...asset, copy: asset.copy, fingerprint: asset.fingerprint }
}

export interface ImportRow {
  copy: string
  asset_id: string
  resource_id: string
  staged: string
  digest: string | null
  name: string
}

export const importRows = (computer: Computer) =>
  computer.sql<ImportRow>(
    'SELECT copy, asset_id, resource_id, staged, digest, name FROM file_imports'
  )

export function stagedFile(computer: Computer, row: ImportRow) {
  assert.ok(!path.posix.isAbsolute(row.staged) && !path.win32.isAbsolute(row.staged), row.staged)
  assert.ok(!path.win32.parse(row.staged).root, 'a staged path cannot be relative to a drive')
  assert.ok(!row.staged.split(/[\\/]/).includes('..'), row.staged)
  return computer.part(row.staged)
}

export async function picked(computer: Computer, name: string, bytes: string | Uint8Array) {
  const file = path.join(computer.directory, 'chosen-元の場所', name)
  await put(file, bytes)
  return file
}

export async function replaceSameSizeAndTime(file: string, replacement: Buffer) {
  const before = await stat(file, { bigint: true })
  assert.equal(BigInt(replacement.length), before.size)
  const sibling = file + '.replacement'
  await put(sibling, replacement)
  await utimes(sibling, Number(before.atimeMs) / 1000, Number(before.mtimeMs) / 1000)
  await rename(sibling, file)
  const after = await stat(file, { bigint: true })
  assert.equal(after.size, before.size)
  assert.equal(after.mtimeNs, before.mtimeNs)
  assert.notEqual(after.ino, before.ino, 'the original is a different file on this filesystem')
}

// The test's inventory is from the filesystem, independent of the database,
// the pass, and the importer's notion of whether a temporary file is complete.
export async function copiesOnDisk(computer: Computer) {
  return treeOf(computer.part(), 'files')
}

export async function assertSurvives(computer: Computer, source: string | null, expected: Buffer) {
  const files = [...(await copiesOnDisk(computer)).values()].map((file) => file.bytes)
  const original = source === null ? null : await bytesAt(source)
  if (original !== null) files.push(original)
  assertSomeFileBytes(files, expected, 'the bytes picked still exist whole')
}

export async function assertWholeRecords(computer: Computer) {
  const paths = new Set<string>()
  const records = computer.sql<{ relative_path: string; size: number; fingerprint: string }>(
    'SELECT relative_path, size, fingerprint FROM assets WHERE deleted = 0 AND format_version = 2'
  )
  for (const record of records) {
    assert.ok(!paths.has(record.relative_path), 'a published path has at most one record')
    paths.add(record.relative_path)
    const bytes = await readFile(computer.part(record.relative_path))
    assert.equal(bytes.length, record.size)
    assert.equal(digest(bytes), record.fingerprint, record.relative_path)
  }
}

export async function openFile(bridge: ReturnType<typeof createReaderBridge>, assetId: string) {
  const opened = await bridge.open(assetId)
  assert.ok(opened.ok, JSON.stringify(opened))
  return opened
}

export async function exchange(from: Computer, to: Computer, file: (relative: string) => boolean) {
  for (const [relative, entry] of await treeOf(from.part()))
    if (file(relative)) await put(to.part(relative), entry.bytes)
}

export async function noImportCopies(
  computer: Computer,
  copies?: readonly string[],
  retained: readonly string[] = []
) {
  const staged = [...(await copiesOnDisk(computer)).keys()].filter(
    (file) => file.endsWith('.import') && !retained.includes(file)
  )
  assert.deepEqual(
    copies
      ? staged.filter((file) =>
          copies.some((id) => path.basename(file).startsWith('.~' + id + '.'))
        )
      : staged,
    []
  )
}
