import {
  copyOf,
  covers,
  joinCounts,
  later,
  ordered,
  same,
  type Counts,
  type Line,
  type NoteFile
} from './forms'

export function deletionCounts(lines: Line[]) {
  return lines.reduce((counts, line) => joinCounts(counts, line.data.counts as Counts), {})
}

export function deletionHolds(text: NoteFile, child: Line) {
  const counts = child.data.counts as Counts
  return covers(counts, text.counts) && (!covers(text.counts, counts) || child.id === copyOf(text))
}

export function held(
  text: NoteFile,
  children: (Line | NoteFile)[],
  exists: (id: string) => boolean,
  collision: boolean
) {
  const id = copyOf(text)
  if (exists(id)) return true
  if (collision) return children.some((child) => child.id === id)
  return children.some((child) => {
    if (!('counts' in child)) return deletionHolds(text, child)
    const counts = child.counts
    return covers(counts, text.counts) && (!covers(text.counts, counts) || same(text, child))
  })
}

// Test by counts because joining identical texts can produce a new object.
export function collisions(files: NoteFile[]) {
  const first = new Map<string, NoteFile>()
  const disputed = new Set<string>()
  const key = (file: NoteFile) => JSON.stringify(ordered(file.counts))
  if (files.length > 1) {
    for (const file of files) {
      const counts = key(file)
      const other = first.get(counts)
      if (!other) first.set(counts, file)
      else if (!same(file, other)) disputed.add(counts)
    }
  }
  return (file: NoteFile) => disputed.size > 0 && disputed.has(key(file))
}

export function resolveTexts(
  local: NoteFile | undefined,
  hidden: boolean,
  disputed: boolean,
  files: NoteFile[],
  gone: Line[],
  children: (NoteFile | Line)[],
  exists: (id: string) => boolean
) {
  const copies: NoteFile[] = []
  const damage = new Set<NoteFile>()
  const deleted = deletionCounts(gone)
  const all = local && !hidden ? [local, ...files] : files
  // A hidden source still witnesses a clone, even after its copy was edited.
  const alternatives = local && hidden ? [local, ...files] : all
  const collision = collisions(alternatives)
  for (const file of alternatives) if (collision(file)) damage.add(file)
  // The other file can disappear while its edited copy still covers the winner.
  const exactOnly = (file: NoteFile) =>
    collision(file) ||
    (disputed && !!local && covers(local.counts, file.counts) && covers(file.counts, local.counts))
  const remaining = all.filter(
    (file) =>
      !(gone.length && covers(deleted, file.counts)) &&
      !held(file, children, exists, exactOnly(file))
  )
  const candidates = remaining.filter(
    (file) =>
      !remaining.some(
        (other) =>
          other !== file && covers(other.counts, file.counts) && !covers(file.counts, other.counts)
      )
  )
  const frontier: NoteFile[] = []
  for (const file of candidates) {
    const match = frontier.findIndex((other) => same(file, other))
    if (match === -1) frontier.push(file)
    else {
      const other = frontier[match]
      frontier[match] = {
        ...(later(file, other) ? file : other),
        counts: joinCounts(file.counts, other.counts)
      }
    }
  }
  for (let i = frontier.length - 1; i >= 0; i--) {
    const file = frontier[i]
    if (
      frontier.some(
        (other) => covers(other.counts, file.counts) && !covers(file.counts, other.counts)
      ) ||
      held(file, children, exists, exactOnly(file))
    )
      frontier.splice(i, 1)
  }
  frontier.sort((a, b) => (later(a, b) ? -1 : 1))
  const current = gone.length ? undefined : frontier.shift()
  for (const file of frontier) {
    const id = copyOf(file)
    if (!copies.some((copy) => copy.id === id)) copies.push({ ...file, id, from: file.id })
  }

  return { current, copies, damage, disputed: current && collision(current) }
}
