import path from 'node:path'
import { readdir, lstat } from 'node:fs/promises'
import { setImmediate as yieldThread } from 'node:timers/promises'
import type { FolderStore } from '../database'
import { fileVersion, type FolderFiles } from './disk'
import { isAttemptId } from '../use-cases/speaking'
import { matches, publisher } from './bring'
import type { Skip } from './index'

export const audioName = /^[a-f0-9]{64}\.([a-f0-9]{64})\.mp3$/
// Expiry and user deletion share one mark. ENOENT can mean the other unlink won,
// even if the drive has already returned a file under this name.
export async function removalRefused(file: string, error: unknown) {
  if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return false
  try {
    return (await lstat(file)).isFile()
  } catch {
    return false
  }
}

export function recordingId(name: string, kept = false) {
  const [id, change, ext, ...extra] = name.split('.')
  if (!isAttemptId(id) || extra.length) return null
  if (ext === undefined) return !kept && change === 'wav' ? id : null
  return ext === 'wav' && isAttemptId(change) ? id : null
}
async function localFiles(directory: string) {
  try {
    return (await readdir(directory, { withFileTypes: true }))
      .filter((e) => e.isFile())
      .map((e) => e.name)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null
  }
}

export function createAudioPass(
  {
    files,
    store,
    speech,
    active = () => true,
    now
  }: {
    files: FolderFiles
    store: FolderStore
    speech?: string
    active?: () => boolean
    now: () => Date
  },
  base: string
) {
  const records = store.recordings
  const local = path.join(speech ?? '', 'recordings')
  const audio = path.join(speech ?? '', 'audio')
  const directory = path.join(base, 'recordings')
  const held = path.join(directory, 'kept')
  async function waitingFiles() {
    if (!speech) return 0
    const wav = await localFiles(local)
    const mp3 = await localFiles(audio)
    if (!wav || !mp3 || !active()) return null
    const ids = new Set(records.ids())
    return (
      wav.filter((name) => name.endsWith('.wav') && ids.has(name.slice(0, -4))).length +
      mp3.filter((name) => audioName.test(name)).length
    )
  }
  async function pass(
    skipped: Skip[],
    mayChange: () => Promise<boolean>,
    complete: boolean,
    former: ReadonlySet<string> | null
  ) {
    if (!speech || !active()) return
    const computer = store.computer()
    async function listing(dir: string) {
      try {
        const entries = await files.names(dir)
        return new Set((entries ?? []).filter((e) => e.file).map((e) => e.name))
      } catch {
        skipped.push({ file: dir, reason: 'unopened' })
        return null
      }
    }
    async function recordings() {
      const wav = await localFiles(local)
      if (!wav) {
        skipped.push({ file: local, reason: 'unopened' })
        return
      }
      const waiting = new Set(wav)
      const plain = await listing(directory)
      if (!plain) return
      const kept = await listing(held)
      if (!kept || !(await mayChange()) || !active()) return
      const ordinary = publisher(directory, plain, computer, files, skipped, mayChange, active)
      const protectedFiles = publisher(held, kept, computer, files, skipped, mayChange, active)
      const names = new Map<string, string[]>()
      function include(file: string, inKept: boolean) {
        const id = recordingId(file, inKept)
        if (!id) return
        const list = names.get(id) ?? []
        list.push((inKept ? 'kept/' : '') + file)
        names.set(id, list)
      }
      for (const file of plain) include(file, false)
      for (const file of kept) include(file, true)
      const date = now().toISOString().slice(0, 10)
      const ids = new Set(records.ids())
      for (const [id, list] of names)
        if (!ids.has(id)) for (const name of list) records.observe(id, name)
      for (const id of ids) {
        await yieldThread()
        if (!active()) return
        const info = records.get(id)
        if (!info?.digest || info.held) continue
        const { digest, current, change, undo, known } = info
        const source = path.join(local, id + '.wav')
        const copies = new Set(names.get(id))
        const output = info.kept ? protectedFiles : ordinary
        const target = path.posix.basename(current)
        const valid = (expire = false) => {
          if (!active()) return false
          const latest = records.get(id)
          return (
            !!latest &&
            !latest.held &&
            latest.digest === digest &&
            latest.current === current &&
            latest.undo === undo &&
            (!expire || latest.status !== 'pending')
          )
        }
        // Cache a whole read only for this version of the kept file. Removals never rely on it.
        async function identity() {
          try {
            const stat = await lstat(path.join(directory, current), { bigint: true })
            return stat.isFile() ? digest + ':' + fileVersion(stat) : null
          } catch {
            return null
          }
        }
        let published = false
        const seen = (version: string | null) => {
          published = true
          copies.add(current)
          records.observe(id, current)
          if (info.kept) {
            records.kept(current, true)
            records.verified(current, version ? digest + ':' + version : null)
          }
        }
        let uncertain = false
        async function read(name: string) {
          try {
            const bytes = await files.read(path.join(directory, name))
            return matches(bytes, digest) ? bytes : null
          } catch {
            uncertain = true
            return null
          }
        }
        async function allowed() {
          if (!valid() || !(await mayChange())) return false
          try {
            await lstat(source)
            return false
          } catch (error) {
            return (error as NodeJS.ErrnoException).code === 'ENOENT' && valid()
          }
        }
        async function remove(name: string, bytes: Uint8Array, expire: boolean) {
          const file = path.join(directory, name)
          let marked = false
          try {
            await files.remove(file, {
              expected: bytes,
              required: [],
              validate: allowed,
              stillCurrent: () => {
                if (!valid(expire)) return false
                if (expire) {
                  records.expiry(id, name, true)
                  marked = true
                }
                return true
              }
            })
            return true
          } catch (error) {
            if (marked && (await removalRefused(file, error)) && active())
              records.expiry(id, name, false)
            skipped.push({ file, reason: 'refused' })
            return false
          }
        }
        const due = new Set<string>()
        function count(name: string) {
          if (records.observe(id, name, !undo && known.includes(name) ? date : undefined))
            due.add(name)
        }
        for (const name of copies) count(name)
        if (waiting.has(id + '.wav')) {
          if (!(await output.bring(source, target, digest, seen, valid))) continue
        } else if (info.kept || undo) {
          const stamp = info.kept && copies.has(current) ? await identity() : null
          if (!valid()) continue
          const already = stamp && info.verified === stamp
          if (info.verified && !already) records.verified(current, null)
          if (!already) {
            let bytes = copies.has(current) ? await read(current) : null
            if (bytes && info.kept && (!stamp || stamp !== (await identity()))) continue
            if (bytes && valid() && info.kept) {
              records.kept(current, true)
              records.verified(current, stamp)
            }
            if (!bytes) {
              for (const name of copies) {
                if (name === current) continue
                bytes = await read(name)
                if (bytes) break
              }
              if (bytes) {
                const written = await output.publish(target, bytes, valid)
                if (!written) continue
                seen(written.version)
              } else if (undo) continue
              else if (
                info.kept &&
                !uncertain &&
                former !== null &&
                !former.has(id) &&
                (info.seen || copies.size) &&
                (await mayChange()) &&
                valid()
              ) {
                records.kept(current, false)
              }
            }
          }
        }
        if (!valid()) continue
        if (undo) {
          // Only the machine that saved this exact no can consume the order.
          if (copies.has(undo)) {
            const bytes = await read(undo)
            if (
              !bytes ||
              !(await output.publish(target, bytes, valid)) ||
              !(await remove(undo, bytes, false))
            )
              continue
            copies.add(current)
          }
          if (!valid()) continue
          records.done(id, change)
        }
        if (!info.kept && published && !undo) count(current)
        // Older names need the current copy as evidence. Consider that copy last.
        if (due.delete(current)) due.add(current)
        for (const name of due) {
          if (!complete || undo || !valid(true)) break
          const bytes = await read(name)
          if (!bytes) continue
          if (name !== current) {
            // A visible destination alone is insufficient, even after restart.
            const proof = await read(current)
            if (!proof || !(await output.publish(target, proof, valid))) continue
          }
          await remove(name, bytes, true)
        }
      }
      await ordinary.clean((name) => !!recordingId(name), now())
      await protectedFiles.clean((name) => !!recordingId(name, true), now())
    }
    await recordings()
    if (!active()) return
    const remote = path.join(base, 'read-aloud')
    const listed = await listing(remote)
    if (!listed) return
    const output = publisher(remote, listed, computer, files, skipped, mayChange, active)
    const mp3 = await localFiles(audio)
    if (!mp3) {
      skipped.push({ file: audio, reason: 'unopened' })
      return
    }
    for (const name of mp3) {
      const digest = audioName.exec(name)?.[1]
      if (digest) await output.bring(path.join(audio, name), name, digest, () => {}, active)
    }
    await output.clean((name) => audioName.test(name), now())
  }
  return { pass, waitingFiles }
}
