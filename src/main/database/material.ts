import type { DatabaseEngine } from './connection'
import { randomUUID } from 'node:crypto'
import { ASSET_FORMAT, RESOURCE_FORMAT } from './resources'
import { isEdition } from '../modules/resources'
import { materialPath } from '../modules/library'
export interface PendingFile {
  copy: string
  asset_id: string
  resource_id: string
  staged: string
  source: string
  source_file: string
  source_size: number
  source_modified: string
  name: string
  kind: string
  digest: string | null
  started_at: string
  original: string
  kept: string | null
  done?: string | null
}
type Mutation =
  | { action: 'note'; row: PendingFile }
  | { action: 'release'; copy: string }
  | { action: 'discard'; copy: string }
  | { action: 'digest'; copy: string; digest: string }
  | { action: 'redraw'; copy: string; next: string }
  | { action: 'record'; row: PendingFile; place: string; retain?: string[] }

export function materialState(engine: DatabaseEngine) {
  return engine.transaction((db) => ({
    computer: String(db.prepare('SELECT computer FROM folder_state').get()!.computer),
    pending: db
      .prepare('SELECT * FROM file_imports ORDER BY started_at')
      .all() as unknown as PendingFile[]
  }))
}
export function changeMaterial(engine: DatabaseEngine, input: Mutation) {
  return engine.transaction((db) => {
    if (input.action === 'release') {
      db.prepare("UPDATE file_imports SET source_file='' WHERE copy=? AND digest IS NULL").run(
        input.copy
      )
      return null
    }
    const remove = db.prepare('DELETE FROM file_imports WHERE copy=?')
    if (input.action === 'discard') {
      remove.run(input.copy)
      return null
    }
    if (input.action === 'digest') {
      db.prepare(
        'UPDATE file_imports SET digest=? WHERE copy=? AND (digest IS NULL OR digest=?)'
      ).run(input.digest, input.copy, input.digest)
      return null
    }
    if (input.action === 'redraw') {
      db.prepare('UPDATE file_imports SET copy=? WHERE copy=?').run(input.next, input.copy)
      return null
    }
    const row = input.row
    const { asset_id: id, resource_id: item, source_size: size, original, kind, digest, copy } = row
    if (db.prepare("SELECT 1 FROM folder_newer WHERE kind='asset' AND id=?").get(id))
      throw Error('record_newer')
    if (input.action === 'note') {
      db.prepare('INSERT INTO file_imports VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)').run(
        copy,
        id,
        item,
        row.staged,
        row.source,
        row.source_file,
        size,
        row.source_modified,
        row.name,
        kind,
        digest,
        row.started_at,
        original,
        row.kept
      )
      return null
    }
    const { place } = input
    if (
      !db
        .prepare(
          'SELECT 1 FROM file_imports WHERE copy=? AND asset_id=? AND resource_id=? AND staged=? AND digest=? AND done IS NULL'
        )
        .get(copy, id, item, row.staged, digest)
    )
      throw Error('Import changed')
    if (!isEdition(digest)) throw Error('Invalid digest')
    if (
      !place.startsWith('files/' + kind + '/') ||
      !materialPath(place) ||
      db
        .prepare('SELECT 1 FROM assets WHERE relative_path=? AND format_version=2 AND deleted=0')
        .get(place)
    )
      throw Error('Invalid destination')
    const now = new Date().toISOString()
    const device = engine.status.deviceId
    const change = db.prepare(
      'INSERT INTO local_changes(entity,entity_id,revision,created_at) VALUES(?,?,?,?)'
    )

    db.prepare(
      `INSERT INTO resources(id,name,kind,created_at,change_id,dirty,deleted,device_id,updated_at,format_version)
 VALUES(?,?,?,?,?,1,0,?,?,?)`
    ).run(item, original, kind, now, randomUUID(), device, now, RESOURCE_FORMAT)
    change.run('resource', item, now, now)

    const fields = [place, original, size, digest, randomUUID(), device, now, ASSET_FORMAT]
    db.prepare(
      `INSERT INTO assets(relative_path,original_name,size,fingerprint,change_id,device_id,updated_at,format_version,id,resource_id,dirty,deleted) VALUES(?,?,?,?,?,?,?,?,?,?,1,0)`
    ).run(...fields, id, item)
    change.run('asset', id, now, now)
    for (const key of [copy, row.kept]) {
      if (!key) continue
      if (input.retain?.includes(key))
        db.prepare('UPDATE file_imports SET done=? WHERE copy=?').run(id, key)
      else remove.run(key)
    }
    return null
  })
}
