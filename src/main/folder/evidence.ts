import type { Item, FolderStore } from '../database'
import { covers, same, signed, wins, type Line } from './forms'
import { deletionCounts, held } from './settle'
import type { ReadFile } from './index'

export function evidence(store: FolderStore, rows: Item[], cache: Map<string, ReadFile>) {
  const present = new Map<string, string[]>()
  for (const [file, info] of cache)
    if (!info.former) for (const item of info.items) add(present, signed(item), file)
  const byId = new Map<string, Item[]>()
  const children = new Map<string, Item[]>()
  const styles = new Map<string, Line[]>()
  function add<T>(map: Map<string, T[]>, key: string, item: T) {
    const list = map.get(key) ?? []
    list.push(item)
    map.set(key, list)
  }
  for (const item of rows) {
    add(byId, item.id, item)
    const parent =
      'counts' in item ? item.from : item.kind === 'note-deletion' ? item.data.from : null
    if (typeof parent === 'string') add(children, parent, item)
    if ('kind' in item && item.kind === 'dictionary-style-version')
      add(styles, String(item.data.dictionaryId), item)
  }
  const line = (kind: string, id: string) =>
    (byId.get(id) ?? []).find((v): v is Line => 'kind' in v && v.kind === kind)
  function account(item: Item): Item[] | undefined {
    const current = byId.get(item.id) ?? []
    const deleted = current.filter((v): v is Line => 'kind' in v && v.kind === 'note-deletion')
    if ('counts' in item) {
      if (deleted.length && covers(deletionCounts(deleted), item.counts)) return deleted
      if (!deleted.length) {
        const text = current.find(
          (v) =>
            'counts' in v &&
            covers(v.counts, item.counts) &&
            (!covers(item.counts, v.counts) || same(item, v))
        )
        if (text && present.has(signed(text))) return [text]
      }
      const child = children
        .get(item.id)
        ?.find((v) => held(item, [v], () => false, store.disputed(item.id)))
      if (child) return [...deleted, child]
      return
    }
    if (item.kind === 'note' && deleted.length) return deleted
    if (item.kind === 'note-deletion')
      return deleted.some((v) => signed(v) === signed(item)) ? [item] : undefined
    const winner = line(item.kind, item.id)
    if (
      winner &&
      (signed(winner) === signed(item) || (winner.change !== item.change && wins(winner, item)))
    )
      return [winner]
    if (item.kind === 'dictionary-style-version' && !winner) {
      const id = String(item.data.dictionaryId)
      const dictionary = line('dictionary', id)
      if (dictionary?.deleted) return [dictionary]
      const later = styles
        .get(id)
        ?.filter(
          (v) =>
            String(v.data.savedAt) > String(item.data.savedAt) ||
            (v.data.savedAt === item.data.savedAt && v.id > item.id)
        )
      if (later?.length === 20) return later
    }
  }
  function proof(items: Item[]) {
    if (!items.length) return
    const needed = new Set<readonly string[]>()
    const records: Item[] = []
    for (const item of items) {
      const match = account(item)
      if (!match) return
      for (const row of match) {
        const alternatives = present.get(signed(row))
        if (!alternatives) return
        needed.add(alternatives)
        records.push(row)
      }
    }
    const settled = (item: Item) =>
      store.settled('counts' in item || item.kind === 'note-deletion' ? 'note' : item.kind, item.id)
    return {
      needed,
      current: () =>
        items.every(settled) && records.every((row) => settled(row) && store.current(row))
    }
  }
  return { line, proof }
}
