import {
  AI_ATTACHMENT_LIMITS,
  AI_ATTACHMENT_TYPES,
  type AiAttachment,
  type AiAttachmentType,
  type AiAttachProblem
} from '../../../shared/contracts/ai'

// Files for the assistant (0117): images and PDFs the user attached. Pure rules:
// what a file is (from its first bytes, never its name), whether it may be
// sent, a bounded in-memory holder, and how each service receives it.

const ID = /^[A-Za-z0-9-]{1,64}$/
const NAME_LIMIT = 120

const startsWith = (bytes: Uint8Array, prefix: readonly number[], at = 0) =>
  bytes.length >= at + prefix.length && prefix.every((value, index) => bytes[at + index] === value)
const ascii = (text: string) => Array.from(text, (character) => character.charCodeAt(0))

// The type from the file's header: PNG, JPEG, WebP or PDF; anything else is null.
export function attachmentType(bytes: Uint8Array): AiAttachmentType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'image/webp'
  if (startsWith(bytes, ascii('%PDF-'))) return 'application/pdf'
  return null
}

export const attachmentLimit = (type: AiAttachmentType): number =>
  type === 'application/pdf' ? AI_ATTACHMENT_LIMITS.pdfBytes : AI_ATTACHMENT_LIMITS.imageBytes

// A name to show: the last part of a path, without control characters, short.
export function attachmentName(value: string): string {
  const base = value.split(/[\\/]/).pop() ?? ''
  const printable = Array.from(base).filter((character) => {
    const code = character.codePointAt(0)!
    return code > 0x1f && code !== 0x7f
  })
  return Array.from(printable.join('').trim()).slice(0, NAME_LIMIT).join('') || 'file'
}

// Whether these bytes may be attached, and as what.
export function checkAttachment(
  bytes: Uint8Array
): { kind: 'ok'; type: AiAttachmentType } | { kind: 'rejected'; code: AiAttachProblem } {
  if (!bytes.length) return { kind: 'rejected', code: 'unreadable' }
  const type = attachmentType(bytes)
  if (!type) return { kind: 'rejected', code: 'unsupported' }
  if (bytes.length > attachmentLimit(type)) return { kind: 'rejected', code: 'too_large' }
  return { kind: 'ok', type }
}

// A file description as the page sends it back (with a question or to save).
export function validAttachment(value: unknown): value is AiAttachment {
  if (!value || typeof value !== 'object') return false
  const item = value as AiAttachment
  return (
    typeof item.id === 'string' &&
    ID.test(item.id) &&
    typeof item.name === 'string' &&
    item.name.length > 0 &&
    item.name.length <= NAME_LIMIT * 2 &&
    (AI_ATTACHMENT_TYPES as readonly unknown[]).includes(item.type) &&
    Number.isSafeInteger(item.size) &&
    item.size > 0 &&
    item.size <= attachmentLimit(item.type) &&
    (item.missing === undefined || typeof item.missing === 'boolean')
  )
}

export interface HeldAttachment extends AiAttachment {
  readonly bytes: Uint8Array
}

// New files need room. Files taken for a sent question are already accepted.
export function createAttachmentHolder(
  newId: () => string,
  limit: number = AI_ATTACHMENT_LIMITS.heldBytes
) {
  const held = new Map<string, HeldAttachment>()
  const total = () => [...held.values()].reduce((sum, item) => sum + item.size, 0)
  return {
    add(
      name: string,
      bytes: Uint8Array
    ): { kind: 'added'; attachment: AiAttachment } | { kind: 'rejected'; code: AiAttachProblem } {
      const checked = checkAttachment(bytes)
      if (checked.kind === 'rejected') return checked
      if (total() + bytes.length > limit) return { kind: 'rejected', code: 'full' }
      const attachment: AiAttachment = {
        id: newId(),
        name: attachmentName(name),
        type: checked.type,
        size: bytes.length
      }
      held.set(attachment.id, { ...attachment, bytes })
      return { kind: 'added', attachment }
    },
    get: (id: string): HeldAttachment | null => held.get(id) ?? null,
    release(ids: readonly string[]) {
      for (const id of ids) held.delete(id)
    },
    // Each question gets its own identity, even when the bytes are shared.
    // A late commit can release only the version handed to that save.
    hold(items: readonly HeldAttachment[]) {
      for (const item of items) held.set(item.id, { ...item })
    },
    saved(items: readonly HeldAttachment[]) {
      for (const item of items) if (held.get(item.id) === item) held.delete(item.id)
    },
    total
  }
}

// A file as a request carries it.
export interface ChatFile {
  readonly name: string
  readonly type: AiAttachmentType
  readonly data: string
}

export const toChatFile = (item: HeldAttachment): ChatFile => ({
  name: item.name,
  type: item.type,
  data: Buffer.from(item.bytes).toString('base64')
})

// OpenAI Responses (also the ChatGPT plan route): text, then the files.
export function responsesContent(
  content: string,
  files: readonly ChatFile[] | undefined
): string | Record<string, unknown>[] {
  if (!files?.length) return content
  return [
    { type: 'input_text', text: content },
    ...files.map((file) =>
      file.type === 'application/pdf'
        ? {
            type: 'input_file',
            filename: file.name,
            file_data: `data:${file.type};base64,${file.data}`
          }
        : { type: 'input_image', image_url: `data:${file.type};base64,${file.data}` }
    )
  ]
}

// Gemini: the files as inline data, then the text.
export function geminiParts(
  content: string,
  files: readonly ChatFile[] | undefined
): Record<string, unknown>[] {
  return [
    ...(files ?? []).map((file) => ({ inlineData: { mimeType: file.type, data: file.data } })),
    { text: content }
  ]
}

// Claude: images and documents first, then the text (as Anthropic advises).
export function claudeContent(
  content: string,
  files: readonly ChatFile[] | undefined
): string | Record<string, unknown>[] {
  if (!files?.length) return content
  return [
    ...files.map((file) =>
      file.type === 'application/pdf'
        ? {
            type: 'document',
            source: { type: 'base64', media_type: file.type, data: file.data },
            title: file.name
          }
        : { type: 'image', source: { type: 'base64', media_type: file.type, data: file.data } }
    ),
    { type: 'text', text: content }
  ]
}
