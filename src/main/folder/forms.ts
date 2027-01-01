import { createHash } from 'node:crypto'
export type Counts = Record<string, number>
export interface Line {
  v: number
  kind: string
  id: string
  format: number
  deleted: boolean
  device: string
  change: string
  time: string
  data: Record<string, unknown>
}
export interface NoteFile {
  v: number
  id: string
  format: number
  counts: Counts
  from: string | null
  savedAt: string
  createdAt: string
  device: string
  revision: string
  titleRevision: string
  bodyRevision: string
  title: string
  body: string
}
export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
// A UUID-shaped ID from SHA-256 of the parts (version nibble 8 = custom, 0086):
// the same parts give the same ID on every computer.
export function derived(...parts: string[]): string {
  const hex = hash(parts.join('\u0000'))
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export const ordered = (counts: Counts) =>
  Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)))
export function covers(a: Counts, b: Counts) {
  return Object.entries(b).every(([key, n]) => (a[key] ?? 0) >= n)
}
export function joinCounts(a: Counts, b: Counts) {
  const result = { ...a }
  for (const [key, n] of Object.entries(b)) result[key] = Math.max(result[key] ?? 0, n)
  return ordered(result)
}
export function signed(item: Line | NoteFile, library?: string) {
  const { v, ...rest } = item
  const bare = JSON.stringify(library ? { v, library, ...rest } : item)
  return bare.slice(0, -1) + ',"sum":"' + hash(bare).slice(0, 16) + '"}'
}
export function decode(raw: string, envelope?: { library?: unknown }) {
  const end = /,"sum":"([0-9a-f]{16})"\}$/.exec(raw)
  if (!end) return
  const bare = raw.slice(0, end.index) + '}'
  if (hash(bare).slice(0, 16) !== end[1]) return
  try {
    const { library, ...item } = JSON.parse(bare)
    if (envelope) envelope.library = library
    return item
  } catch {
    return
  }
}
export function validTime(time: unknown): time is string {
  return (
    typeof time === 'string' &&
    /^\d{4}-/.test(time) &&
    Number.isFinite(Date.parse(time)) &&
    new Date(time).toISOString() === time
  )
}
const uuid = (s: unknown) =>
  typeof s === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s)
function counts(value: unknown) {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.entries(value).every(([k, n]) => uuid(k) && Number.isSafeInteger(n) && n > 0)
  )
}
export function validText(t: NoteFile) {
  return (
    uuid(t.id) &&
    counts(t.counts) &&
    Object.keys(t.counts).length > 0 &&
    (t.from === null || (uuid(t.from) && t.from !== t.id)) &&
    validTime(t.createdAt) &&
    validTime(t.savedAt) &&
    [t.device, t.revision, t.titleRevision, t.bodyRevision, t.title, t.body].every(
      (x) => typeof x === 'string'
    )
  )
}
export function validLine(l: Line) {
  if (
    !l.data ||
    typeof l.data !== 'object' ||
    Array.isArray(l.data) ||
    typeof l.deleted !== 'boolean' ||
    typeof l.device !== 'string' ||
    typeof l.change !== 'string' ||
    !l.change ||
    !validTime(l.time)
  )
    return false
  switch (l.kind) {
    case 'note':
      return uuid(l.id) && !l.deleted && typeof l.data.trashed === 'boolean'
    case 'note-deletion':
      return (
        uuid(l.id) &&
        !l.deleted &&
        counts(l.data.counts) &&
        (l.data.from === null || (uuid(l.data.from) && l.data.from !== l.id))
      )
    case 'dictionary-style-version':
      return (
        ['dictionaryId', 'revision', 'style', 'savedAt'].every(
          (key) => typeof l.data[key] === 'string'
        ) && validTime(l.data.savedAt)
      )
    default:
      return true
  }
}
export function wins(a: Line, b: Line) {
  if (a.kind === 'dictionary' && a.deleted !== b.deleted) return a.deleted
  const later = a.time !== b.time ? a.time > b.time : a.change > b.change
  return a.kind === 'exercise' ? !later && a.change !== b.change : later
}
export const copyOf = (file: NoteFile) =>
  derived(file.id, JSON.stringify(ordered(file.counts)), file.title, file.body)
export const same = (a: NoteFile, b: NoteFile) => a.title === b.title && a.body === b.body
export const later = (a: NoteFile, b: NoteFile) =>
  a.savedAt !== b.savedAt
    ? a.savedAt > b.savedAt
    : a.revision !== b.revision
      ? a.revision > b.revision
      : hash(JSON.stringify([a.title, a.body])) > hash(JSON.stringify([b.title, b.body]))
