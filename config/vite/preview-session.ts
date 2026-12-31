import { randomUUID } from 'node:crypto'
import { mkdirSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

// electron-vite can finish a rebuild before a closing Electron process exits,
// remove its exit listener, and start a replacement. Share just the user's stop
// intent with replacements in this one dev session; no supervisor or IPC API.
export function previewSessionPlugin(root = process.cwd()): Plugin {
  const directory = path.join(root, '.test-output')
  mkdirSync(directory, { recursive: true })
  const stopFile = path.join(directory, `preview-stopped-${randomUUID()}`)
  process.once('exit', () => {
    try {
      unlinkSync(stopFile)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.error('Could not remove preview stop marker', error)
    }
  })
  const virtualId = 'virtual:lingo-craft-preview-session'
  const resolvedId = `\0${virtualId}`
  const entry = path.join(root, 'src/main/index.ts').replaceAll('\\', '/')
  return {
    name: 'lingo-craft:preview-session',
    transform(code, id) {
      if (id.replaceAll('\\', '/') === entry) return `import '${virtualId}'\n${code}`
    },
    resolveId(id) {
      if (id === virtualId) return resolvedId
    },
    load(id) {
      if (id !== resolvedId) return
      return `
        import { app } from 'electron'
        import { existsSync, writeFileSync } from 'node:fs'
        const stopFile = ${JSON.stringify(stopFile)}
        if (existsSync(stopFile)) {
          app.exit(0)
        } else {
          app.on('browser-window-created', (_event, window) => {
            const stop = () => writeFileSync(stopFile, 'closed')
            window.once('close', stop)
            // A renderer's window.close() can go directly to 'closed'.
            window.once('closed', stop)
          })
        }
      `
    }
  }
}
