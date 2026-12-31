import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Plugin } from 'vite'

// Private tokenizer data, not renderer assets. Same relative path in development,
// production, isolated desktop tests and the eventual app package.
export function japaneseDataPlugin(): Plugin {
  return {
    name: 'lingo-craft:japanese-data',
    async generateBundle() {
      const root = path.join(
        path.dirname(createRequire(import.meta.url).resolve('kuromoji/package.json')),
        'dict'
      )
      for (const name of await readdir(root))
        if (name.endsWith('.dat.gz'))
          this.emitFile({
            type: 'asset',
            fileName: `japanese-dict/${name}`,
            source: await readFile(path.join(root, name))
          })
    }
  }
}
