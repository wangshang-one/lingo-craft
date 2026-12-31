import type { DatabaseEngine } from './connection'
import type { ImageAsset } from '../../shared/contracts/attachments'
export function attachmentOperations(engine: DatabaseEngine) {
  const parse = (row: Record<string, unknown>): ImageAsset => ({
    assetId: String(row.id),
    revision: String(row.revision),
    mime: row.mime as ImageAsset['mime'],
    size: Number(row.size),
    width: Number(row.width),
    height: Number(row.height),
    name: String(row.name)
  })
  return {
    list: () =>
      engine.transaction((db) =>
        db.prepare('SELECT * FROM managed_assets WHERE deleted=0 ORDER BY id').all().map(parse)
      ),
    get: (id: string) =>
      engine.transaction((db) => {
        const row = db.prepare('SELECT * FROM managed_assets WHERE id=? AND deleted=0').get(id)
        return row ? parse(row) : null
      }),
    register(value: ImageAsset) {
      if (
        !value ||
        !/^[\w-]{1,100}$/.test(value.assetId) ||
        !/^[a-f0-9]{64}$/.test(value.revision) ||
        !['image/png', 'image/jpeg', 'image/webp'].includes(value.mime) ||
        !Number.isSafeInteger(value.size) ||
        value.size < 1 ||
        value.size > 10 * 1024 * 1024 ||
        !Number.isSafeInteger(value.width) ||
        !Number.isSafeInteger(value.height) ||
        value.width < 1 ||
        value.height < 1 ||
        value.width * value.height > 20_000_000 ||
        typeof value.name !== 'string' ||
        value.name.length > 200
      )
        throw new Error('Invalid managed image')
      return engine.transaction((db) => {
        const existing = db.prepare('SELECT * FROM managed_assets WHERE id=?').get(value.assetId)
        if (existing) {
          const parsed = parse(existing)
          if ((Object.keys(parsed) as (keyof ImageAsset)[]).some((k) => parsed[k] !== value[k]))
            throw new Error('Asset identity conflict')
          return parsed
        }
        const at = new Date().toISOString()
        db.prepare(
          `INSERT INTO managed_assets (id,revision,mime,size,width,height,name,change_id,dirty,device_id,updated_at,format_version) VALUES (?,?,?,?,?,?,?,?,1,?,?,1)`
        ).run(
          value.assetId,
          value.revision,
          value.mime,
          value.size,
          value.width,
          value.height,
          value.name,
          value.assetId,
          engine.status.deviceId,
          at
        )
        return value
      })
    }
  }
}
