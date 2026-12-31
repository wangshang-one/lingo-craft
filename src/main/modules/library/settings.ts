import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { LibrarySettings } from './service'

// Device settings are separate from portable library data and credentials.
export function createLibrarySettings(filePath: string): LibrarySettings {
  return {
    async readRoot() {
      let text: string
      try {
        text = await readFile(filePath, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
      const config: unknown = JSON.parse(text)
      if (
        typeof config !== 'object' ||
        !config ||
        !('root' in config) ||
        typeof config.root !== 'string' ||
        !path.isAbsolute(config.root)
      )
        throw new Error('Invalid device library setting')
      return config.root
    },
    async writeRoot(root) {
      if (!path.isAbsolute(root)) throw new Error('Library path must be absolute')
      await mkdir(path.dirname(filePath), { recursive: true })
      const temporaryPath = `${filePath}.${randomUUID()}.tmp`
      try {
        await writeFile(temporaryPath, JSON.stringify({ root }), { encoding: 'utf8', flag: 'wx' })
        await rename(temporaryPath, filePath)
      } finally {
        await unlink(temporaryPath).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
        })
      }
    }
  }
}
