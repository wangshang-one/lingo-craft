import path from 'node:path'
export const LAYOUT = 2
export const PART = 'Lingo Craft'
export const libraryRoot = (root: string) => path.join(root, PART)

export function outsideOldDatabases(userData: string, file: string) {
  const relative = path.relative(path.join(userData, 'data', 'libraries'), file)
  return path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)
}
const homes = {
  settings: ['review-settings', 'setting'],
  'notes/index': ['note', 'note-deletion'],
  'images/index': ['managed-asset'],
  'learning/words': ['language-entry', 'entry-save', 'word-example', 'excerpt', 'encounter'],
  'learning/exercises': ['exercise', 'review-event', 'review-retraction'],
  'learning/reading': ['reading-position'],
  'learning/speaking': ['speaking-attempt', 'recording-keep'],
  'dictionaries/index': ['dictionary', 'dictionary-style', 'dictionary-style-version'],
  'files/index': ['resource', 'asset']
}
export const LOG_FOLDERS: readonly string[] = Object.keys(homes)
const byKind = new Map(
  Object.entries(homes).flatMap(([home, kinds]) => kinds.map((kind) => [kind, home] as const))
)
export const homeOf = (kind: string) => byKind.get(kind) ?? null
export function logFile(kind: string, time: string, computer: string) {
  const home = homeOf(kind)
  return home && home + '/' + time.slice(0, 7) + '.' + computer + '.jsonl'
}
const exactly = (name: string) => ({ test: (other: string) => other === name })
type Name = Pick<RegExp, 'test'>
// The program reads and writes on ids in capital letters too.
const ID = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}'
const DIGEST = '[0-9a-f]{64}'
const id = RegExp(`^${ID}$`)
// The finished files that the program writes, by place and name. Everything else is the
// user's, the drive's or not finished, and gives no lasting warning.
const WRITTEN: readonly (readonly Name[])[] = [
  ...LOG_FOLDERS.map((home) => [
    ...home.split('/').map(exactly),
    RegExp('^\\d{4}-\\d{2}\\.' + ID + '\\.jsonl$')
  ]),
  [exactly('notes'), id, RegExp(`^${ID}\\.json$`)],
  [exactly('files'), /^(pdf|audio|videos)$/, id, /^(?!\.~)[^\\/:*?"<>|\x00-\x1f]+$/],
  [exactly('recordings'), RegExp(`^${ID}(?:\\.${ID})?\\.wav$`)],
  [exactly('recordings'), exactly('kept'), RegExp(`^${ID}\\.${ID}\\.wav$`)],
  [exactly('read-aloud'), RegExp(`^${DIGEST}\\.${DIGEST}\\.mp3$`)],
  [exactly('images'), RegExp(`^${DIGEST}\\.(?:png|jpg|webp)$`)],
  [exactly('dictionaries'), /^[A-Za-z0-9-]{1,64}$/, RegExp(`^${DIGEST}\\.(?:mdx|mdd|css)$`)]
]

function matches(file: string, directory: boolean) {
  const parts = file.split('/')
  return WRITTEN.some(
    (pattern) =>
      (directory ? pattern.length > parts.length : pattern.length === parts.length) &&
      parts.every((name, i) => pattern[i].test(name))
  )
}
export const isWritten = (file: string) => matches(file, false)
export const isHome = (file: string) => matches(file, true)
