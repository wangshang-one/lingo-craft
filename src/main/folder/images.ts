import { publisher } from './bring'
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { setImmediate as yieldThread } from 'node:timers/promises'
import type { FolderStore } from '../database'
import { imageInfo, imageName, IMAGE_BYTES } from '../modules/resources'
import { type FolderFiles } from './disk'
import type { Skip } from './index'

const picture = /^[a-f0-9]{64}\.(png|jpg|webp)$/
export function createImagePass(
  {
    files,
    store,
    images,
    now,
    active = () => true
  }: {
    files: FolderFiles
    store: FolderStore
    images?: string
    now: () => Date
    active?: () => boolean
  },
  base: string
) {
  const directory = path.join(base, 'images')
  async function waiting() {
    const names = new Set<string>()
    if (images) {
      try {
        const entries = await readdir(images, { withFileTypes: true })
        for (const entry of entries)
          if (entry.isFile() && /^[a-f0-9]{64}(?:\.[\w-]{1,100})?$/.test(entry.name))
            names.add(entry.name)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null
      }
    }
    if (!active()) return null
    return store.imageRecords(names)
  }

  async function pass(
    skipped: Skip[],
    mayChange: () => Promise<boolean>,
    former: ReadonlySet<string> | null
  ) {
    let entries
    try {
      entries = await files.names(directory)
      // No images/ means an empty list only with its parent still readable.
      if (!entries) {
        const parent = await files.list(base)
        if (!parent || parent.some((entry) => entry.name === 'images')) entries = undefined
      }
    } catch {
      skipped.push({ file: directory, reason: 'unopened' })
      return
    }
    if (!(await mayChange())) return
    const listed = new Set((entries ?? []).filter((e) => e.file).map((e) => e.name))
    if (entries !== undefined)
      store.seenImages(
        new Set([...listed].filter((name) => picture.test(name))),
        former !== null,
        former ?? undefined
      )
    const output = publisher(directory, listed, store.computer(), files, skipped, mayChange, active)
    const local = await waiting()
    if (!active()) return
    if (!local) {
      skipped.push({ file: images!, reason: 'unopened' })
    }

    for (const [file, record] of local ?? []) {
      if (record.held) continue
      await yieldThread()
      if (!active()) return
      const source = path.join(images!, file)
      const { revision, mime } = record
      const name = imageName(revision, mime)
      await output.bring(
        source,
        name,
        revision,
        () => store.seenImages(new Set([name!]), false),
        undefined,
        IMAGE_BYTES,
        (bytes) => imageInfo(bytes).mime === mime
      )
    }
    await output.clean((name) => picture.test(name), now())
  }
  return { pass, waitingImages: async () => (await waiting())?.size ?? null }
}
