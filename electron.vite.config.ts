import { defineConfig } from 'electron-vite'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { devPreviewConfig } from './config/vite/dev-preview'
import { previewSessionPlugin } from './config/vite/preview-session'
import { pdfjsDataPlugin } from './config/vite/pdfjs-data'
import { japaneseDataPlugin } from './config/vite/japanese-data'

export default defineConfig(({ command }) => {
  const preview = command === 'serve' ? devPreviewConfig() : {}
  return {
    main: {
      plugins: [japaneseDataPlugin(), ...(command === 'serve' ? [previewSessionPlugin()] : [])],
      build: {
        license: { fileName: 'licenses.json' },
        rollupOptions: {
          // The database thread is a separate production entry (0075 single writer).
          input: {
            // 0110: saved assistant conversations have their own thread and file.
            'chat-worker': fileURLToPath(
              new URL('./src/main/chats/chat-worker.ts', import.meta.url)
            ),
            'attachment-worker': fileURLToPath(
              new URL('./src/main/attachments/worker.ts', import.meta.url)
            ),
            'japanese-worker': fileURLToPath(
              new URL('./src/main/japanese/worker.ts', import.meta.url)
            ),
            index: fileURLToPath(new URL('./src/main/index.ts', import.meta.url)),
            'database-worker': fileURLToPath(
              new URL('./src/main/database/worker.ts', import.meta.url)
            ),
            // 0084: converting the base language pack runs in its own thread.
            'language-pack-worker': fileURLToPath(
              new URL('./src/main/language-pack/build-worker.ts', import.meta.url)
            ),
            // 0136: what Windows says of the files, in a thread that may hang.
            'drive-worker': fileURLToPath(new URL('./src/main/drive/worker.ts', import.meta.url)),
            // 0085: MDX/MDD dictionaries are opened and read in their own thread.
            'dictionary-worker': fileURLToPath(
              new URL('./src/main/dictionaries/worker.ts', import.meta.url)
            )
          }
        }
      }
    },
    preload: { build: { license: { fileName: 'licenses.json' } } },
    renderer: {
      ...preview,
      build: { ...preview.build, license: { fileName: 'licenses.json' } },
      base: './',
      plugins: [react(), tailwindcss(), pdfjsDataPlugin(), ...(preview.plugins ?? [])],
      resolve: { alias: { '@': fileURLToPath(new URL('./src/renderer/src', import.meta.url)) } }
    }
  }
})
