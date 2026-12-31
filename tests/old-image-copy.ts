import { mkdir, writeFile, copyFile } from 'node:fs/promises'
import path from 'node:path'
import { fileHash, hash } from '../src/main/attachments/files'
import type { ImageAsset } from '../src/shared/contracts/attachments'

// Format 1 on disk, independent of the discontinued writer. The caller supplies the objects.
export async function oldCopy(
  source: string,
  directory: string,
  libraryId: string,
  deviceId: string,
  assets: ImageAsset[]
) {
  await mkdir(path.join(directory, 'objects'), { recursive: true })
  const file = path.join(directory, 'library.sqlite')
  await copyFile(source, file)
  const manifest = {
    format: 1,
    kind: 'note-images',
    libraryId,
    deviceId,
    createdAt: new Date().toISOString(),
    databaseDigest: await fileHash(file),
    assets: assets
      .map(({ assetId, revision, mime, size, width, height, name }) => ({
        assetId,
        revision,
        mime,
        size,
        width,
        height,
        name
      }))
      .sort((a, b) => (a.assetId < b.assetId ? -1 : 1))
  }
  const text = JSON.stringify(manifest)
  await writeFile(path.join(directory, 'manifest.json'), text)
  await writeFile(
    path.join(directory, 'complete.json'),
    JSON.stringify({ format: 1, manifestDigest: hash(text) })
  )
  return manifest
}
