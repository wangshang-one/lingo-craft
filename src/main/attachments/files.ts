import { constants, createReadStream } from 'node:fs'
import {
  mkdir,
  writeFile,
  readFile,
  copyFile,
  rename,
  readdir,
  stat,
  lstat,
  rm
} from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { whenFree } from '../json-file'
import { imageInfo, IMAGE_BYTES } from '../modules/resources'
import type { ImageAsset } from '../../shared/contracts/attachments'
import { openEngine, newComputer, currentDatabaseFormat } from '../database'
export const hash = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
export async function fileHash(file: string, limit = Number.MAX_SAFE_INTEGER) {
  const h = createHash('sha256')
  let size = 0
  for await (const piece of createReadStream(file)) {
    size += piece.length
    if (size > limit) throw new Error('too_large')
    h.update(piece)
  }
  return h.digest('hex')
}
async function publishObject(temp: string, target: string, data: Uint8Array, revision: string) {
  try {
    await writeFile(temp, data, { flag: 'wx', flush: true })
    await whenFree(() => rename(temp, target))
    if ((await fileHash(target, IMAGE_BYTES)) !== revision) throw Error('invalid_image')
  } finally {
    await rm(temp, { force: true })
  }
}

export async function prepareFile(input: {
  root: string
  requestId: string
  assetId: string
  file?: string
  bytes?: Uint8Array
}): Promise<ImageAsset> {
  await mkdir(path.join(input.root, 'objects'), { recursive: true })
  await mkdir(path.join(input.root, 'staging'), { recursive: true })
  let data: Uint8Array
  if (input.bytes) data = input.bytes
  else {
    if (!input.file) throw new Error('invalid_image')
    const found = await stat(input.file)
    if (!found.isFile() || found.size > IMAGE_BYTES) throw new Error('too_large')
    const pieces: Buffer[] = []
    let size = 0
    for await (const p of createReadStream(input.file)) {
      size += p.length
      if (size > IMAGE_BYTES) throw new Error('too_large')
      pieces.push(p)
    }
    data = Buffer.concat(pieces)
    const after = await stat(input.file)
    if (after.size !== found.size || after.mtimeMs !== found.mtimeMs)
      throw new Error('invalid_image')
  }
  if (!/^[\w-]{1,100}$/.test(input.assetId) || !/^[\w-]{1,100}$/.test(input.requestId))
    throw Error('invalid_image')
  const info = imageInfo(data)
  const revision = hash(data)
  const temp = path.join(input.root, 'staging', input.assetId + '.partial')
  const target = path.join(input.root, 'objects', revision + '.' + input.assetId)
  await publishObject(temp, target, data, revision)
  return {
    assetId: input.assetId,
    revision,
    ...info,
    size: data.byteLength,
    name: input.file
      ? path
          .basename(input.file)
          .replace(/[\x00-\x1f]/g, '')
          .slice(0, 200)
      : 'clipboard'
  }
}
const MANIFEST_BYTES = 16 * 1024 * 1024
interface Manifest {
  format: 1
  kind: 'note-images'
  libraryId: string
  deviceId: string
  createdAt: string
  databaseDigest: string
  assets: ImageAsset[]
}
function snapshotAssets(file: string, libraryId: string): ImageAsset[] {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    if (
      version < 14 ||
      version > currentDatabaseFormat ||
      db.prepare('PRAGMA application_id').get()?.application_id !== 0x4c435246 ||
      db.prepare('SELECT library_id FROM library_meta').get()?.library_id !== libraryId ||
      db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok'
    )
      throw new Error('Invalid database snapshot')
    return db
      .prepare('SELECT * FROM managed_assets ORDER BY id')
      .all()
      .map((r) => ({
        assetId: String(r.id),
        revision: String(r.revision),
        mime: r.mime as ImageAsset['mime'],
        size: Number(r.size),
        width: Number(r.width),
        height: Number(r.height),
        name: String(r.name)
      }))
  } finally {
    db.close()
  }
}
function validAsset(a: ImageAsset) {
  return (
    a &&
    /^[\w-]{1,100}$/.test(a.assetId) &&
    /^[a-f0-9]{64}$/.test(a.revision) &&
    ['image/png', 'image/jpeg', 'image/webp'].includes(a.mime) &&
    Number.isSafeInteger(a.size) &&
    a.size > 0 &&
    a.size <= IMAGE_BYTES &&
    Number.isSafeInteger(a.width) &&
    Number.isSafeInteger(a.height) &&
    a.width > 0 &&
    a.height > 0 &&
    a.width * a.height <= 20_000_000
  )
}
async function verifyPackage(directory: string): Promise<Manifest> {
  if ((await stat(path.join(directory, 'manifest.json'))).size > MANIFEST_BYTES)
    throw new Error('Manifest too large')
  const text = await readFile(path.join(directory, 'manifest.json'), 'utf8'),
    m = JSON.parse(text) as Manifest,
    c = JSON.parse(await readFile(path.join(directory, 'complete.json'), 'utf8'))
  if (
    m.format !== 1 ||
    m.kind !== 'note-images' ||
    !/^[\w-]{1,100}$/.test(m.libraryId) ||
    !/^[\w-]{1,100}$/.test(m.deviceId) ||
    !Array.isArray(m.assets) ||
    c.format !== 1 ||
    c.manifestDigest !== hash(text)
  )
    throw new Error('Invalid backup manifest')
  if ((await fileHash(path.join(directory, 'library.sqlite'))) !== m.databaseDigest)
    throw new Error('Invalid backup database')
  if (
    JSON.stringify(snapshotAssets(path.join(directory, 'library.sqlite'), m.libraryId)) !==
    JSON.stringify(m.assets)
  )
    throw new Error('Incomplete asset manifest')
  if (!m.assets.every(validAsset)) throw Error('Invalid asset')
  return m
}
async function databaseCopy(file: string) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const libraryId = String(db.prepare('SELECT library_id FROM library_meta').get()?.library_id)
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    if (
      version < 1 ||
      version > currentDatabaseFormat ||
      db.prepare('PRAGMA application_id').get()?.application_id !== 0x4c435246 ||
      db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok'
    )
      throw Error('Invalid database snapshot')
    return { libraryId, deviceId: randomUUID(), assets: [], databaseDigest: await fileHash(file) }
  } finally {
    db.close()
  }
}
// Restores data into a caller-selected EMPTY profile only; no merging or replacement.
export async function restoreCopy(
  source: string,
  destination: string,
  step?: (at: 'copied' | 'verified' | 'new-computer' | 'closed' | 'published') => Promise<void>
) {
  const full = (await stat(source)).isDirectory()
  const database = full ? path.join(source, 'library.sqlite') : source
  const m = full ? await verifyPackage(source) : await databaseCopy(database)
  await mkdir(destination, { recursive: true })
  if ((await readdir(destination)).length) throw new Error('Restore requires an empty directory')
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(m.libraryId))
    throw Error('Invalid library')
  const data = path.join(destination, 'data')
  const home = path.join(data, 'libraries', m.libraryId)
  await mkdir(path.dirname(home), { recursive: true })
  await mkdir(home)
  const file = path.join(home, 'restore.tmp')
  const objects = path.join(data, 'attachments', m.libraryId, 'objects')
  await mkdir(objects, { recursive: true })
  await copyFile(database, file, constants.COPYFILE_EXCL)
  await step?.('copied')
  if ((await fileHash(file)) !== m.databaseDigest) throw new Error('Restore database mismatch')
  for (const asset of m.assets) {
    const from = path.join(source, 'objects', asset.revision)
    let bytes
    try {
      const info = await lstat(from)
      if (!info.isFile() || info.size > IMAGE_BYTES) continue
      bytes = await readFile(from)
    } catch {
      continue
    }
    if (hash(bytes) !== asset.revision) continue
    const target = path.join(objects, asset.revision + '.' + asset.assetId)
    await publishObject(target + '.partial', target, bytes, asset.revision)
  }
  await step?.('verified')
  const engine = await openEngine({
    file,
    libraryId: m.libraryId,
    deviceId: m.deviceId,
    backupDirectory: path.join(home, 'backups')
  })
  try {
    newComputer(engine)
    await step?.('new-computer')
  } finally {
    engine.close()
  }
  await step?.('closed')
  // Only the closed, self-contained file can get the name opened by the program.
  const final = path.join(home, 'library.sqlite')
  if (
    await lstat(final).then(
      () => true,
      (error) => {
        if (error.code === 'ENOENT') return false
        throw error
      }
    )
  )
    throw Error('Restore target occupied')
  await rename(file, final)
  await step?.('published')
  return m.libraryId
}
