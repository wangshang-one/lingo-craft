import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { DatabaseEngine } from './connection'
import type { Line } from '../folder/forms'
import { makeSql, saveItem } from './folder-stamps'
import { isAttemptId } from '../use-cases/speaking'
import { parseStoredResult } from '../modules/speech'

function place(id: string, change: string | null, kept: boolean) {
  return (kept ? 'kept/' : '') + id + (change ? '.' + change : '') + '.wav'
}
export function rememberWish(db: DatabaseSync, line: Line) {
  // Even a losing line proves the origin of its own name.
  db.prepare(
    'INSERT INTO recording_files(name,id,known) VALUES(?,?,1) ON CONFLICT(name) DO UPDATE SET known=1 WHERE known=0'
  ).run(place(line.id, line.change, !!line.data.kept), line.id)
}
export function audioHeld(db: DatabaseSync, id: string) {
  return !!db
    .prepare(
      "SELECT 1 FROM folder_newer WHERE id=? AND kind IN ('speaking-attempt','recording-keep')"
    )
    .get(id)
}
function details(db: DatabaseSync, id: string) {
  if (!isAttemptId(id)) return null
  const result = db
    .prepare(
      'SELECT recording_digest,status,result_json,created_at,target_text FROM speaking_attempts WHERE id=? AND deleted=0'
    )
    .get(id)
  if (!result) return null
  const row = db
    .prepare("SELECT change,item FROM folder_rows WHERE kind='recording-keep' AND id=?")
    .get(id)
  const change = row ? String(row.change) : null
  const kept = !!row && JSON.parse(String(row.item)).data.kept === true
  if (change !== null && !isAttemptId(change)) return null
  const current = place(id, change, kept)
  const files = db.prepare('SELECT * FROM recording_files WHERE id=?').all(id)
  const known = [
    id + '.wav',
    ...files
      .filter((r) => r.known && !String(r.name).startsWith('kept/'))
      .map((r) => String(r.name))
  ]
  if (!kept && !known.includes(current)) known.push(current)
  const here = files.find((r) => r.name === current)
  const undo = files.find((r) => r.undo && r.undo === change)
  let scored = false
  try {
    scored =
      result.status === 'assessed' && !!parseStoredResult(JSON.parse(String(result.result_json)))
  } catch {
    /* An unreadable score grants no removal. */
  }
  const status = scored
    ? ('assessed' as const)
    : result.status === 'no_speech'
      ? ('no_speech' as const)
      : ('pending' as const)
  const digest =
    typeof result.recording_digest === 'string' && /^[a-f0-9]{64}$/.test(result.recording_digest)
      ? result.recording_digest
      : null
  const verified = kept && typeof here?.verified === 'string' ? here.verified : null
  return {
    id,
    text: String(result.target_text),
    createdAt: String(result.created_at),
    digest,
    status,
    change,
    kept,
    current,
    known,
    verified,
    held: audioHeld(db, id),
    undo: undo ? String(undo.name) : null,
    seen: files.some((r) => r.seen),
    removed:
      here?.removed === 'expired'
        ? ('expired' as const)
        : here?.removed === 'deleted'
          ? ('deleted' as const)
          : ('missing' as const)
  }
}
export type RecordingInfo = NonNullable<ReturnType<typeof details>>
export interface Wish {
  id: string
  kept: boolean
  change: string | null
}
export type Deletion =
  | { id: string; name?: string; confirmation: { digest: string; change: string | null } }
  | { id: string; name: string; cancel: true }

// Keep the dates until a later observation. Refusing unlink only clears the mark.
function markRemoval(
  db: DatabaseSync,
  id: string,
  name: string,
  reason: 'expired' | 'deleted' | null
) {
  db.prepare(
    'INSERT INTO recording_files(id,name,seen,removed) VALUES(?,?,1,?) ON CONFLICT(name) DO UPDATE SET removed=excluded.removed'
  ).run(id, name, reason)
}
export function recordingStore(engine: DatabaseEngine) {
  const tx = engine.transaction
  return {
    former(name: string) {
      return tx((db) =>
        db.prepare('SELECT known,removed FROM recording_files WHERE name=?').get(name)
      )
    },
    get: (id: string) => tx((db) => details(db, id)),
    ids: () =>
      tx((db) =>
        db
          .prepare(
            'SELECT id FROM speaking_attempts WHERE deleted=0 AND recording_digest IS NOT NULL ORDER BY created_at DESC,id DESC'
          )
          .all()
          .map((r) => String(r.id))
          .filter(isAttemptId)
      ),
    keep(input: Wish) {
      return tx((db) => {
        const { id, kept, change } = input ?? {}
        if (!isAttemptId(id)) return { kind: 'rejected', reason: 'not_found' } as const
        if (audioHeld(db, id)) return { kind: 'rejected', reason: 'record_newer' } as const
        const info = details(db, id)
        if (!info) return { kind: 'rejected', reason: 'not_found' } as const
        if (!info.digest) return { kind: 'rejected', reason: 'no_recording' } as const
        if (typeof kept !== 'boolean' || info.change !== change || info.kept === kept)
          return { kind: 'rejected', reason: 'changed' } as const
        const sql = makeSql(db)
        const state = sql('SELECT last,computer FROM folder_state').get()!
        const time = new Date(
          Math.max(Date.now(), (Date.parse(String(state.last)) || 0) + 1)
        ).toISOString()
        const line: Line = {
          v: 1,
          kind: 'recording-keep',
          id,
          format: 1,
          deleted: false,
          device: String(state.computer),
          change: randomUUID(),
          time,
          data: { kept }
        }
        sql('UPDATE folder_state SET last=?').run(time)
        saveItem(sql, line, true)
        rememberWish(db, line)
        sql('UPDATE recording_files SET undo=NULL WHERE id=? AND undo IS NOT NULL').run(id)
        if (!kept)
          sql(
            'INSERT INTO recording_files(name,id,undo) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET undo=excluded.undo'
          ).run(info.current, id, line.change)
        return { kind: 'saved' } as const
      })
    },
    observe(id: string, name: string, date?: string) {
      return tx((db) => {
        db.prepare(
          "INSERT INTO recording_files(id,name,seen) VALUES(?,?,1) ON CONFLICT(name) DO UPDATE SET seen=1,days=0,last='',removed=NULL WHERE seen=0 OR removed IS NOT NULL"
        ).run(id, name)
        if (!date) return false
        db.prepare(
          'UPDATE recording_files SET last=?,days=days+1 WHERE name=? AND last<? AND days<31'
        ).run(date, name, date)
        return (
          Number(db.prepare('SELECT days FROM recording_files WHERE name=?').get(name)!.days) > 30
        )
      })
    },
    expiry(id: string, name: string, removing: boolean) {
      tx((db) => markRemoval(db, id, name, removing ? 'expired' : null))
    },
    deletion(input: Deletion) {
      return tx((db) => {
        const { id, name } = input
        if ('cancel' in input) {
          markRemoval(db, id, input.name, null)
          return null
        }
        const info = details(db, id)
        if (info?.held) return 'record_newer' as const
        if (
          !info?.digest ||
          input.confirmation.digest !== info.digest ||
          input.confirmation.change !== info.change
        )
          return 'changed' as const
        if (info.status === 'pending') return 'pending' as const
        if (info.kept || info.undo) return 'kept' as const
        if (name !== undefined) {
          if (!info.known.includes(name)) return 'changed' as const
          markRemoval(db, id, name, 'deleted')
        }
        return info
      })
    },
    done: (id: string, change: string | null) =>
      tx((db) => {
        db.prepare('UPDATE recording_files SET undo=NULL WHERE id=? AND undo=?').run(id, change)
      }),
    verified(name: string, identity: string | null) {
      tx((db) =>
        db
          .prepare('UPDATE recording_files SET verified=? WHERE name=? AND verified IS NOT ?')
          .run(identity, name, identity)
      )
    },
    kept(name: string, whole: boolean) {
      tx((db) => {
        if (whole)
          db.prepare(
            "INSERT INTO folder_images(name,state) VALUES(?,'there') ON CONFLICT(name) DO UPDATE SET state='there' WHERE state!='there'"
          ).run(name)
        else
          db.prepare(
            "INSERT INTO folder_images(name,state,finding) SELECT ?,'gone',coalesce(max(finding),0)+1 FROM folder_images WHERE true ON CONFLICT(name) DO UPDATE SET state='gone',finding=excluded.finding WHERE state='there'"
          ).run(name)
      })
    }
  }
}
