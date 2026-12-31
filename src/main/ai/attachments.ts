import { open } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import {
  AI_ATTACHMENT_LIMITS,
  type AiAttachment,
  type AiAttachProblem,
  type AiChosenFile,
  type AiAttachResult
} from '../../shared/contracts/ai'
import {
  attachmentName,
  createAttachmentHolder,
  toChatFile,
  checkAttachment,
  validAttachment,
  type HeldAttachment
} from '../modules/ai'

// Files for the assistant (0117), host side: the file dialog, reading what the
// user chose, and the in-memory holder. Nothing is written to disk here; saved
// conversations keep their files through the chat service.
const LARGEST = Math.max(AI_ATTACHMENT_LIMITS.imageBytes, AI_ATTACHMENT_LIMITS.pdfBytes)

export function createAttachmentHost(deps: {
  // Paths the user chose in the system dialog (none when cancelled).
  readonly pick: () => Promise<readonly string[]>
  readonly stored?: (ids: readonly string[]) => Promise<readonly HeldAttachment[]>
  readonly newId?: () => string
}) {
  const holder = createAttachmentHolder(deps.newId ?? randomUUID)

  // At most the largest allowed size is read; a bigger file, or one with no
  // room left in the holder, is refused unread.
  async function readChosen(file: string): Promise<Uint8Array | AiAttachProblem> {
    let handle: Awaited<ReturnType<typeof open>> | null = null
    try {
      handle = await open(file, 'r')
      const info = await handle.stat()
      if (!info.isFile()) return 'unreadable'
      if (info.size > LARGEST) return 'too_large'
      if (holder.total() + info.size > AI_ATTACHMENT_LIMITS.heldBytes) return 'full'
      const bytes = new Uint8Array(info.size)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      return bytes.subarray(0, offset)
    } catch {
      return 'unreadable'
    } finally {
      await handle?.close().catch(() => undefined)
    }
  }

  // Read only. A failed take must leave even the files it found as they were.
  async function read(ids: readonly string[]) {
    const found = new Map<string, HeldAttachment>()
    for (const id of ids) {
      const item = holder.get(id)
      if (item) found.set(id, item)
    }
    const wanted = ids.filter((id) => !found.has(id))
    if (wanted.length && deps.stored) {
      for (const item of await deps.stored(wanted)) {
        if (!(item.bytes instanceof Uint8Array)) continue
        const checked = checkAttachment(item.bytes)
        if (
          wanted.includes(item.id) &&
          validAttachment(item) &&
          checked.kind === 'ok' &&
          checked.type === item.type &&
          item.size === item.bytes.length
        )
          found.set(item.id, item)
      }
    }
    return { items: [...found.values()], missing: ids.filter((id) => !found.has(id)) }
  }

  const overLimit = (items: readonly HeldAttachment[]) =>
    items.reduce((sum, item) => sum + item.bytes.length, 0) > AI_ATTACHMENT_LIMITS.requestBytes

  function receive(
    files: readonly { name: string; bytes: Uint8Array | AiAttachProblem }[]
  ): AiAttachResult {
    const added: AiAttachment[] = []
    const rejected: { name: string; code: AiAttachProblem }[] = []
    for (const file of files) {
      const name = attachmentName(file.name)
      if (typeof file.bytes === 'string') {
        rejected.push({ name, code: file.bytes })
        continue
      }
      const result = holder.add(name, file.bytes)
      if (result.kind === 'added') added.push(result.attachment)
      else rejected.push({ name, code: result.code })
    }
    return { ok: true, added, rejected }
  }

  return {
    async pick(onFile?: (file: AiChosenFile) => void): Promise<AiAttachResult> {
      let paths: readonly string[]
      try {
        paths = await deps.pick()
      } catch {
        return { ok: false, code: 'failed' }
      }
      async function read(name: string, index: number) {
        const bytes: Uint8Array | AiAttachProblem =
          index < AI_ATTACHMENT_LIMITS.perMessage ? await readChosen(name) : 'too_many'
        return { name, bytes }
      }
      // With one answer, preserve the order of the dialog. With several, hold
      // each file only until we can hand it to the page.
      if (!onFile || paths.length < 2) return receive(await Promise.all(paths.map(read)))
      onFile({ names: paths.map(attachmentName) })
      await Promise.all(
        paths.map(async (name, index) => {
          const file = await read(name, index)
          onFile({ index, result: receive([file]) })
        })
      )
      return { ok: true, added: [], rejected: [] }
    },
    add(name: string, bytes: Uint8Array): AiAttachResult {
      return receive([{ name, bytes: bytes.length > LARGEST ? 'too_large' : bytes }])
    },
    release: holder.release,
    saved: holder.saved,
    held: holder.get,
    async take(ids: readonly string[]) {
      try {
        const { items, missing } = await read(ids)
        if (missing.length) return { ok: false, code: 'attachment_missing', missing } as const
        if (overLimit(items)) return { ok: false, code: 'failed', missing: [] } as const
        holder.hold(items)
        return { ok: true } as const
      } catch {
        return { ok: false, code: 'failed', missing: [] } as const
      }
    },
    async files(ids: readonly string[]) {
      try {
        const { items, missing } = await read(ids)
        if (missing.length || overLimit(items)) return { ok: false, missing } as const
        return {
          ok: true,
          files: new Map(items.map((item) => [item.id, toChatFile(item)]))
        } as const
      } catch {
        return { ok: false, missing: [] } as const
      }
    }
  }
}

export type AttachmentHost = ReturnType<typeof createAttachmentHost>
