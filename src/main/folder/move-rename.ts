import path from 'node:path'
import { plainParents } from './places'
import { moveNew } from '../drive/windows'
import { compareFile } from './material'
import { inventory } from './move-offer'
import type { Dependencies } from './move'
export async function renameFolder(
  base: string,
  target: string,
  original: () => Promise<boolean>,
  deps: Dependencies,
  reading: (file?: string) => void
) {
  const { cancelled, drive, progress, files } = deps
  const attempt = async () =>
    !cancelled() && (await original()) && !cancelled() ? moveNew(base, target) : 1
  let error = await attempt()
  if (error && error !== 17 && drive?.online && (await original())) {
    const online = [...(await inventory(base, files, true)).entries.keys()].filter((file) =>
      drive.online!(path.join(base, file))
    )
    let done = 0
    for (const file of online) {
      reading(file)
      if (cancelled()) return 1
      if (!(await original())) return 1
      progress(done, online.length)
      const source = path.join(base, file)
      if (!plainParents(base, source)) throw Error('Redirected file')
      await compareFile(source)
      progress(++done, online.length)
    }
    reading()
    if (online.length) error = await attempt()
  }
  return error
}
