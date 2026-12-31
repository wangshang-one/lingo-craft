import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Plugin } from 'vite'

// 0083: the PDF reader's run-time data (character maps, standard fonts, image
// decoders, colour profiles) ships with the app under renderer/pdfjs/ and is
// served by the host as lingo-asset://pdfjs/. Development reads the package
// directly, so this only runs for builds. Must match PDFJS_DATA_FOLDERS.
const FOLDERS = ['cmaps', 'standard_fonts', 'wasm', 'iccs']

export function pdfjsDataPlugin(): Plugin {
  return {
    name: 'lingo-craft:pdfjs-data',
    apply: 'build',
    async generateBundle() {
      const root = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
      for (const folder of FOLDERS) {
        for (const entry of await readdir(path.join(root, folder), { withFileTypes: true })) {
          if (!entry.isFile()) continue
          // Keep the Foxit fonts for Symbol and ZapfDingbats. PDF.js uses
          // system fonts in place of the bundled Liberation Sans files.
          if (folder === 'standard_fonts' && /^(Liberation|LICENSE_LIBERATION)/.test(entry.name))
            continue
          this.emitFile({
            type: 'asset',
            fileName: `pdfjs/${folder}/${entry.name}`,
            source: await readFile(path.join(root, folder, entry.name))
          })
        }
      }
    }
  }
}
