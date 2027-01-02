import { holdProof } from '../drive/windows'
import { parseFiles, storedName } from '../modules/dictionary'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { lstat, rmdir } from 'node:fs/promises'
import type { Item } from '../database'
import type { Options, ReadFile, Skip } from './index'
import { compareFile, temporaryNumber } from './material'
import { plainParents, sameFolder, separate, formerState, folderKey, type Place } from './places'
import { fileDigest, fileVersion } from './disk'
import { libraryRoot, isWritten } from './layout'
import { signed, type Line } from './forms'
import { evidence } from './evidence'

export interface FormerReport {
  place: string
  left: number
  waiting: number
  returned?: number
}
export interface Source {
  version: string
  file: string
  relative: string
  report: FormerReport
  marked: boolean
  location: Place
  input: boolean
}
interface Waiting {
  token: string
  version: string
  returned: boolean
}
interface Pass {
  scan: {
    allListed: boolean
    found: Map<string, number>
    sources: Source[]
    directories: { dir: string; location: Place; marked: boolean }[]
    cache: Map<string, ReadFile>
  }
  published: Map<string, Item[]>
  rows: Item[]
  skipped: Skip[]
  release: boolean
  previous: Map<string, Waiting>
  changedPaths: Set<string>
  mayChange: () => Promise<boolean>
}
interface Checked {
  version: string
  digest: string
  size: number
  dev: bigint
  ino: bigint
}
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const version = (file: string) => fileVersion(lstatSync(file, { bigint: true }))
export function createCarry({ files, root, store, drive, active = () => true }: Options) {
  const base = libraryRoot(root)
  let waiting = new Map<string, Waiting>()
  let comparisons = new Map<string, Checked>()
  function begin() {
    const previous = waiting
    waiting = new Map()
    return previous
  }
  function retain(previous: Map<string, Waiting>, sources: Source[], partial: Set<Place>) {
    for (const { file, version, location } of sources) {
      const known = previous.get(file)
      if (version && known?.version === version && !partial.has(location)) waiting.set(file, known)
    }
    return waiting
  }
  function count(sources: Source[]) {
    for (const { file, report } of sources) {
      const known = waiting.get(file)
      if (!known) continue
      report.waiting++
      if (known.returned) report.returned = (report.returned ?? 0) + 1
    }
  }
  async function finish({
    scan,
    published,
    rows,
    skipped,
    release,
    previous,
    changedPaths,
    mayChange
  }: Pass) {
    // Keep verified output separate from the scan cache. A new proof can be
    // counted now but cannot be covered by an earlier order.
    const counted = new Map<string, Waiting>()
    const observed = new Map(scan.cache)
    for (const [file, items] of published) {
      try {
        const bytes = await files.read(file)
        const raw = Buffer.from(bytes).toString('latin1')
        const lines = new Set(file.endsWith('.jsonl') ? raw.split('\n') : [raw])
        const verified = items.filter((item) =>
          lines.has(Buffer.from(signed(item, store.library)).toString('latin1'))
        )
        observed.set(file, {
          items: verified,
          fingerprint: digest(bytes),
          size: bytes.length,
          modified: 0,
          skipped: []
        })
      } catch {
        skipped.push({ file, reason: 'unopened' })
      }
    }
    const { line, proof } = evidence(store, rows, observed)
    const material = new Map<string, Line>()
    for (const row of rows)
      if ('kind' in row && row.kind === 'asset' && row.format === 2)
        material.set(String(row.data.relativePath), row)
    const imports = store.completedImports()
    const removed = new Set<Source>()
    const next = new Map<string, Checked>()
    const notified = new Set<string>()
    const candidates: {
      source: Source
      targetDigest?: string
      digest: string
      size: number
      needed: Set<readonly string[]>
      current: () => boolean
    }[] = []
    async function compare(file: string, content: boolean) {
      const info = await lstat(file, { bigint: true })
      if (!info.isFile() || !info.ino) throw Error('No plain file')
      const stamp = fileVersion(info)
      const known = next.get(file) ?? (content ? comparisons.get(file) : undefined)
      if (known?.version === stamp) {
        next.set(file, known)
        return known
      }
      const hash = content ? await fileDigest(file) : digest(await files.read(file))
      if (version(file) !== stamp) throw Error('Changed during comparison')
      const result = {
        version: stamp,
        digest: hash,
        size: Number(info.size),
        dev: info.dev,
        ino: info.ino
      }
      next.set(file, result)
      return result
    }
    // An absent record never grants disposal. The file name alone proves a digest,
    // but without a marker it cannot tell us which library owns the file.
    function contentOf(source: Source) {
      const [area, name, part] = source.relative.split('/')
      if (area === 'recordings') {
        const file = source.relative.slice('recordings/'.length)
        const id = (part ?? name).split('.')[0]
        const record = store.recordings.get(id)
        const history = store.recordings.former(file)
        if (
          !record?.digest ||
          record.held ||
          !store.settled('speaking-attempt', id) ||
          !store.settled('recording-keep', id)
        )
          return
        if (file !== id + '.wav' && file !== record.current && !history?.known) return
        const withdrawn = !!part && file !== record.current && record.undo === file
        return {
          digest: record.digest,
          discard: !record.kept && !!history?.removed,
          target: record.kept || withdrawn ? 'recordings/' + record.current : source.relative
        }
      }
      if (area === 'dictionaries') {
        const record = line('dictionary', name)
        if (!store.settled('dictionary', name)) return
        const hash = part.split('.')[0]
        if (!source.marked) {
          if (!record || typeof record.data.files !== 'string') return
          try {
            if (
              !parseFiles(JSON.parse(record.data.files))?.some((file) => storedName(file) === part)
            )
              return
          } catch {
            return
          }
        }
        if (record && (record.deleted || !source.marked) && !store.current(record)) return
        return { digest: hash, discard: !!record?.deleted }
      }
      if (area === 'files') {
        const record = material.get(source.relative)
        if (
          record &&
          !record.deleted &&
          record.data.relativePath === source.relative &&
          typeof record.data.fingerprint === 'string' &&
          /^[a-f0-9]{64}$/.test(record.data.fingerprint) &&
          store.settled('asset', record.id) &&
          store.current(record)
        )
          return { digest: record.data.fingerprint, discard: false }
        return
      }
      if (area === 'images') {
        const [hash, ext] = name.split('.')
        const record = store.imageRecords(new Set([hash])).get(hash)
        if (
          record?.held ||
          (!source.marked && record?.mime !== 'image/' + (ext === 'jpg' ? 'jpeg' : ext))
        )
          return
        return { digest: hash, discard: false }
      }
      if (area === 'read-aloud' && source.marked)
        return { digest: name.split('.')[1], discard: false }
    }
    async function allowed(source: Pick<Source, 'location' | 'marked'>) {
      if (!active() || !(await mayChange())) return false
      if (!(await separate(source.location.base, base))) return false
      return (await formerState(files, source.location)) === (source.marked ? 'ours' : 'none')
    }
    for (const source of scan.sources) {
      if (
        !source.input &&
        source.relative !== 'vault.json' &&
        !source.relative.endsWith('.import') &&
        !isWritten(source.relative)
      )
        continue
      const { file } = source
      if (!(await allowed(source)) || !plainParents(source.location.base, file)) continue
      if (source.relative === 'vault.json' || source.relative.endsWith('.import')) {
        try {
          const marker = source.relative === 'vault.json'
          const row = marker
            ? undefined
            : imports.find((row) => temporaryNumber(row.staged, source.relative))
          const record = row && [...material.values()].find((r) => r.id === row.done)
          if (
            !marker &&
            (!record ||
              record.deleted ||
              !store.current(record) ||
              !store.settled('asset', record.id))
          )
            continue
          if (marker && (!source.location.former?.moved || !source.marked)) continue
          const target = path.join(
            base,
            marker ? source.relative : String(record!.data.relativePath)
          )
          if (!plainParents(base, target)) continue
          const original = await compare(file, true)
          const copy = await compare(target, true)
          if (
            record &&
            (copy.digest !== record.data.fingerprint ||
              original.size > copy.size ||
              (await compareFile(target, original.size)).digest !== original.digest)
          )
            continue
          if (
            !(await allowed(source)) ||
            version(file) !== original.version ||
            version(target) !== copy.version
          )
            continue
          candidates.push({
            source,
            digest: original.digest,
            targetDigest: copy.digest,
            size: original.size,
            needed: new Set([[target]]),
            current: () => !record || (store.current(record) && store.settled('asset', record.id))
          })
        } catch {
          skipped.push({ file, reason: 'refused' })
        }
        continue
      }
      if (source.input) {
        const info = scan.cache.get(file)
        if (
          !info?.fingerprint ||
          info.foreign ||
          info.skipped.length ||
          skipped.some((s) => s.file === file)
        )
          continue
        const evidence = proof(info.items)
        if (evidence)
          candidates.push({ source, ...evidence, digest: info.fingerprint, size: info.size })
        continue
      }
      const content = contentOf(source)
      if (!content) continue
      const target = path.join(base, content.target ?? source.relative)
      const current = () => {
        const now = contentOf(source)
        return (
          now?.digest === content.digest &&
          now.discard === content.discard &&
          now.target === content.target
        )
      }
      let at = file
      try {
        const original = await compare(file, true)
        if (original.digest !== content.digest) {
          skipped.push({ file, reason: 'damaged' })
          continue
        }
        const needed = new Set<readonly string[]>()
        if (!content.discard) {
          at = target
          if (!plainParents(base, target)) throw Error('Not a directory')
          let copy = await compare(target, true).catch((error) => {
            if (error.code !== 'ENOENT') throw error
            return null
          })
          if (!copy) {
            const permit = async () =>
              (await allowed(source)) && active() && current() && plainParents(base, target)
            if (!(await permit())) continue
            changedPaths.add(target)
            if (files.carryNew) await files.carryNew(target, file, original.digest, permit)
            else {
              const bytes = await files.read(file)
              if (digest(bytes) !== original.digest || !(await permit())) continue
              await files.writeNew(target, bytes)
            }
            copy = await compare(target, true)
          }
          if (source.relative.startsWith('files/')) scan.found.set(source.relative, copy.size)
          if (copy.digest !== original.digest) {
            skipped.push({ file: target, reason: 'damaged' })
            continue
          }
          needed.add([target])
        }
        candidates.push({ source, digest: original.digest, size: original.size, needed, current })
      } catch {
        skipped.push({ file: at, reason: at === file ? 'unopened' : 'refused' })
      }
    }
    comparisons = next
    if (skipped.some((s) => s.reason === 'unopened')) return
    // The only removal of a former file. Bind both the drive's answer and the
    // one-pass order to the verified versions, including the whole of each log.
    async function releaseSource(
      {
        source,
        digest: expected,
        targetDigest,
        size,
        needed,
        current
      }: (typeof candidates)[number],
      holds: Set<() => void>
    ) {
      const { file, report } = source
      const prior = source.location.former!
      const folder = folderKey(source.location.base)
      const key = process.platform === 'win32' ? source.relative.toLowerCase() : source.relative
      const returned = store.wasRemoved(folder, key)
      const standing = prior.release && !returned
      if (!current() || !(await allowed(source))) return
      const provider = drive?.drive(root)
      const named = !!provider
      const sameDrive = () => {
        const now = drive?.drive(root)
        return now?.name === provider?.name && now?.place === provider?.place
      }
      const targets = new Map<string, Checked>()
      const original = lstatSync(file, { bigint: true })
      const sourceVersion = fileVersion(original)
      const tried = new Set<string>()
      let covered = true
      // Each required record needs one usable copy. Reuse the same checked
      // journal when it also proves other records in this source.
      for (const alternatives of needed) {
        if (alternatives.some((name) => targets.has(name))) continue
        for (const target of alternatives) {
          if (tried.has(target)) continue
          tried.add(target)
          if (!plainParents(base, target)) continue
          const checked = await compare(target, !source.input).catch(() => null)
          if (
            !checked ||
            checked.digest !==
              (source.input ? observed.get(target)?.fingerprint : (targetDigest ?? expected)) ||
            (original.dev === checked.dev && original.ino === checked.ino)
          )
            continue
          if (named || release || standing) {
            const close = holdProof(target)
            if (!close) continue
            holds.add(close)
            if (version(target) !== checked.version) {
              holds.delete(close)
              close()
              continue
            }
            const answer = named ? drive!.ask(target) : 'confirmed'
            if (answer !== 'confirmed') {
              // Notification can need write access. This copy was not selected.
              holds.delete(close)
              close()
              if (
                answer === 'unconfirmed' &&
                target.endsWith('.jsonl') &&
                !notified.has(target) &&
                (await allowed(source)) &&
                active() &&
                plainParents(base, target) &&
                version(target) === checked.version
              ) {
                notified.add(target)
                await files.appended?.(target, checked.ino)
              }
              continue
            }
          }
          targets.set(target, checked)
          break
        }
        if (!alternatives.some((name) => targets.has(name))) covered = false
      }
      if (!covered) return
      const unchanged = () => {
        if (!plainParents(source.location.base, file)) return false
        const original = lstatSync(file, { bigint: true })
        if (!original.isFile() || fileVersion(original) !== sourceVersion) return false
        return [...targets].every(([name, check]) => {
          const now = lstatSync(name, { bigint: true })
          return (
            plainParents(base, name) &&
            now.isFile() &&
            (now.dev !== original.dev || now.ino !== original.ino) &&
            fileVersion(now) === check.version
          )
        })
      }
      if (!unchanged() || !current()) return
      const token = JSON.stringify([
        expected,
        sourceVersion,
        [...targets].map(([name, check]) => [name, check.digest, check.version]).sort()
      ])
      if (
        (returned || (!named && !standing)) &&
        (!release ||
          previous.get(file)?.token !== token ||
          [...targets.keys()].some((name) => changedPaths.has(name)))
      ) {
        counted.set(file, { token, version: sourceVersion, returned })
        return
      }
      const stage = phase(source)
      if (stage === 1 && !(await stageReady(source.location, true))) return
      if (stage === 2) {
        if (source.marked) return
        if (!checked.has(source.location))
          checked.set(source.location, await stageReady(source.location, false))
        if (!checked.get(source.location)) return
      }
      // A marker may be replaced while the source is opened or hashed.
      function markers() {
        const live = version(path.join(base, 'vault.json'))
        try {
          return live + '/' + version(path.join(source.location.base, 'vault.json'))
        } catch (error) {
          if (!source.marked && (error as NodeJS.ErrnoException).code === 'ENOENT') return live
          throw error
        }
      }
      const before = markers()
      if (!(await allowed(source)) || !sameDrive()) return
      const outcome = await files.take?.(file, (bytes) => {
        const match =
          bytes instanceof Uint8Array
            ? bytes.length === size && digest(bytes) === expected
            : bytes.size === size && bytes.sha256 === expected
        return (
          match &&
          active() &&
          sameDrive() &&
          (!named || [...targets.keys()].every((name) => drive!.ask(name) === 'confirmed')) &&
          active() &&
          current() &&
          markers() === before &&
          unchanged() &&
          (!prior.partial || sameFolder(source.location.base, prior.partial.place)) &&
          store.noteRemoval(folder, key)
        )
      })
      if (outcome === 'removed' || outcome === 'gone') {
        previous.delete(file)
        report.left--
        if (imports.length && outcome === 'removed') removed.add(source)
        if (stage === 1) unmarked.add(source.location)
      } else skipped.push({ file, reason: 'refused' })
    }
    async function stageReady(place: Place, marker: boolean) {
      if ((await formerState(files, place)) !== (marker ? 'ours' : 'none')) return false
      async function listed(dir: string): Promise<boolean> {
        if (!plainParents(place.base, path.join(dir, 'entry'))) return false
        const entries = await files.list(dir)
        if (!entries) return false
        for (const entry of entries) {
          if (entry.size < 0) return false
          const file = path.join(dir, entry.name)
          if (entry.directory) {
            if (
              (await formerState(files, place)) !== (marker ? 'ours' : 'none') ||
              !(await listed(file))
            )
              return false
          } else if (
            marker &&
            dir === path.join(place.base, 'read-aloud') &&
            isWritten('read-aloud/' + entry.name)
          ) {
            if (
              (await formerState(files, place)) !== 'ours' ||
              !plainParents(place.base, file) ||
              !(await lstat(file)).isFile()
            )
              return false
            if ((await fileDigest(file)) === entry.name.split('.')[1]) return false
          }
        }
        return true
      }
      return listed(place.base)
    }
    const phase = (source: Source) =>
      !source.location.former?.moved || source.relative.startsWith('read-aloud/')
        ? 0
        : source.relative === 'vault.json'
          ? 1
          : 2
    const unmarked = new Set<Place>()
    const checked = new Map<Place, boolean>()
    for (const candidate of candidates.sort((a, b) => phase(a.source) - phase(b.source))) {
      const { source } = candidate
      const holds = new Set<() => void>()
      try {
        if (unmarked.has(source.location)) source.marked = false
        await releaseSource(candidate, holds)
      } catch {
        skipped.push({ file: candidate.source.file, reason: 'refused' })
      } finally {
        for (const close of holds) close()
      }
    }
    if (scan.allListed)
      for (const row of imports) {
        if (
          !scan.sources.some(
            (s) =>
              !removed.has(s) &&
              (temporaryNumber(row.staged, s.relative) ||
                s.relative === ['files', row.kind, row.copy, row.name].join('/'))
          )
        )
          store.forgetImport(row.copy)
      }
    if (active() && (await mayChange()))
      for (const directory of scan.directories.reverse()) {
        if (!active()) break
        if (
          directory.location.former?.moved &&
          (await formerState(files, directory.location)) === 'none'
        )
          directory.marked = false
        if (
          (!directory.marked && !directory.location.former?.moved) ||
          !(await allowed(directory)) ||
          !plainParents(directory.location.base, path.join(directory.dir, 'entry'))
        )
          continue
        await rmdir(directory.dir).catch(() => {}) // Never recursive. Late arrivals keep the directory.
      }
    waiting = counted
  }
  return { begin, retain, count, finish }
}
