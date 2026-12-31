import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import type { RegisteredAsset, ResourceKind } from '../modules/resources'
import type { ResourceStore, ResourceTransaction } from '../use-cases/resources'
import type { DatabaseEngine } from './connection'

// Row format of the synchronized resources/assets tables.
export const RESOURCE_FORMAT = 1

const ASSET_COLUMNS = `a.id AS asset_id, a.resource_id, a.relative_path, a.original_name, a.size,
  r.name AS resource_name, r.kind`

function toAsset(row: Record<string, unknown> | undefined): RegisteredAsset | null {
  if (!row) return null
  return {
    assetId: String(row.asset_id),
    resourceId: String(row.resource_id),
    resourceName: String(row.resource_name ?? row.original_name),
    kind: String(row.kind ?? 'pdf') as ResourceKind,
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
        const run = (text: string, ...params: SQLInputValue[]) => sql(db, text).run(...params)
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
          findAssetByPath(relativePath) {
            return toAsset(
              get(
                `SELECT ${ASSET_COLUMNS} FROM assets a LEFT JOIN resources r ON r.id = a.resource_id
                 WHERE a.relative_path = ? AND a.deleted = 0 LIMIT 1`,
                relativePath
              )
            )
          },
          findAsset(assetId) {
            return toAsset(
              get(
                `SELECT ${ASSET_COLUMNS} FROM assets a LEFT JOIN resources r ON r.id = a.resource_id
                 WHERE a.id = ? AND a.deleted = 0`,
                assetId
              )
            )
          },
          insertResource(resource, meta) {
            run(
              `INSERT INTO resources (id, name, kind, created_at, server_seq, change_id, dirty,
               deleted, device_id, updated_at, format_version)
               VALUES (?, ?, ?, ?, NULL, ?, 1, 0, ?, ?, ?)`,
              resource.id,
              resource.name,
              resource.kind,
              meta.at,
              meta.changeId,
              meta.deviceId,
              meta.at,
              RESOURCE_FORMAT
            )
          },
          insertAsset(asset, meta) {
            run(
              `INSERT INTO assets (id, resource_id, relative_path, original_name, size, fingerprint,
               server_seq, change_id, dirty, deleted, device_id, updated_at, format_version)
               VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, 1, 0, ?, ?, ?)`,
              asset.id,
              asset.resourceId,
              asset.relativePath,
              asset.originalName,
              asset.size,
              meta.changeId,
              meta.deviceId,
              meta.at,
              RESOURCE_FORMAT
            )
          },
          moveAsset(assetId, relativePath, size, meta) {
            run(
              `UPDATE assets SET relative_path = ?, size = ?, change_id = ?, dirty = 1,
               device_id = ?, updated_at = ? WHERE id = ? AND deleted = 0`,
              relativePath,
              size,
              meta.changeId,
              meta.deviceId,
              meta.at,
              assetId
            )
          },
          recordChange(entity, id, at) {
            return Number(
              run(
                'INSERT INTO local_changes (entity, entity_id, revision, created_at) VALUES (?, ?, ?, ?)',
                entity,
                id,
                at,
                at
              ).lastInsertRowid
            )
          }
        }
        return work(tx)
      })
    }
  }
}
