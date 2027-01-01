import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import type { RegisteredAsset, ResourceKind } from '../modules/resources'
import type { ResourceStore, ResourceTransaction } from '../use-cases/resources'
import type { DatabaseEngine } from './connection'

// Row format of the synchronized resources/assets tables.
export const ASSET_FORMAT = 2
export const RESOURCE_FORMAT = 1

const ASSET_COLUMNS = `a.format_version,a.fingerprint,a.id AS asset_id, a.resource_id, a.relative_path, a.original_name, a.size,
  r.name AS resource_name, r.kind`

function toAsset(row: Record<string, unknown> | undefined): RegisteredAsset | null {
  if (!row) return null
  return {
    format: Number(row.format_version),
    fingerprint: String(row.fingerprint),
    copy: String(row.relative_path).split('/')[2],
    assetId: String(row.asset_id),
    resourceId: String(row.resource_id),
    resourceName: String(row.resource_name ?? row.original_name),
    kind: String(row.kind ?? String(row.relative_path).split('/')[1]) as ResourceKind,
    relativePath: String(row.relative_path),
    originalName: String(row.original_name),
    size: Number(row.size)
  }
}

export function createResourceStore(engine: DatabaseEngine): ResourceStore {
  const statements = new Map<string, StatementSync>()
  const sql = (db: DatabaseSync, text: string) => {
    let statement = statements.get(text)
    if (!statement) statements.set(text, (statement = db.prepare(text)))
    return statement
  }
  return {
    transaction(work) {
      return engine.transaction((db) => {
        const get = (text: string, ...params: SQLInputValue[]) => sql(db, text).get(...params)
        // The resource row may arrive later by sync, so assets are LEFT JOINed.
        const tx: ResourceTransaction = {
          listAssets() {
            return sql(
              db,
              `SELECT ${ASSET_COLUMNS} FROM assets a LEFT JOIN resources r ON r.id = a.resource_id
               WHERE a.deleted = 0 ORDER BY a.relative_path`
            )
              .all()
              .map((row) => toAsset(row)!)
          },
          findAsset(assetId) {
            return toAsset(
              get(
                `SELECT ${ASSET_COLUMNS} FROM assets a LEFT JOIN resources r ON r.id = a.resource_id
                 WHERE a.id = ? AND a.deleted = 0`,
                assetId
              )
            )
          }
        }
        return work(tx)
      })
    }
  }
}
