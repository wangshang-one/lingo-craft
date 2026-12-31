import { test } from 'node:test'
import assert from 'node:assert/strict'
import { importsIn, importViolation, isSourceFile } from '../scripts/architecture/rules'

test('Japanese tokenizer stays inside its worker adapter', () => {
  assert.equal(importViolation('src/main/japanese/tokenizer.ts', 'kuromoji'), null)
  for (const source of [
    'src/main/bootstrap.ts',
    'src/main/modules/japanese/units.ts',
    'src/renderer/src/features/reader/PdfReader.tsx'
  ])
    assert.ok(importViolation(source, 'kuromoji'))
})

test('assistant Markdown dependencies stay inside their feature', () => {
  for (const name of ['react-markdown', 'remark-gfm', 'unified', 'remark-parse']) {
    assert.equal(importViolation('src/renderer/src/features/assistant/Markdown.tsx', name), null)
    for (const source of [
      'src/renderer/src/app/App.tsx',
      'src/renderer/src/ui/card.tsx',
      'src/renderer/src/features/notes/NotesPage.tsx',
      'src/main/modules/ai/chat.ts'
    ])
      assert.ok(importViolation(source, name))
  }
})

test('native executor lifetime adapters have a public boundary without reversing application ownership', () => {
  assert.equal(importViolation('src/main/bootstrap.ts', './runtime'), null)
  const source = 'src/main/runtime/executor-lifetime.ts'
  for (const target of [
    'node:net',
    'node:worker_threads',
    '../use-cases/library-lifecycle',
    './lifetime-protocol'
  ])
    assert.equal(importViolation(source, target), null)
  for (const target of [
    'electron',
    'node-sqlite3',
    '../bootstrap',
    '../ipc/library',
    '../modules/notes'
  ])
    assert.ok(importViolation(source, target), target)
  assert.ok(importViolation('src/main/bootstrap.ts', './runtime/executor-lifetime'))
  assert.ok(importViolation('src/main/use-cases/library-lifecycle.ts', '../runtime'))
  assert.ok(importViolation('src/main/modules/notes/changes.ts', '../../runtime'))
  assert.ok(importViolation('src/renderer/src/app/App.tsx', '../../../main/runtime'))
})

test('local database adapter is reached only through its public entry and never from domain code', () => {
  assert.equal(importViolation('src/main/bootstrap.ts', './database'), null)
  const source = 'src/main/database/connection.ts'
  for (const target of [
    'node:sqlite',
    'node:worker_threads',
    './migrations',
    '../use-cases/note-operations',
    '../modules/notes',
    '../../shared/contracts/notes'
  ])
    assert.equal(importViolation(source, target), null, target)
  for (const target of [
    'electron',
    'better-sqlite3',
    '../bootstrap',
    '../ipc/library',
    '../runtime',
    '../modules/notes/changes'
  ])
    assert.ok(importViolation(source, target), target)
  for (const target of ['./database/worker', './database/connection', './database/protocol'])
    assert.ok(importViolation('src/main/bootstrap.ts', target), target)
  assert.ok(importViolation('src/main/use-cases/note-operations.ts', '../database'))
  assert.ok(importViolation('src/main/modules/notes/changes.ts', '../../database'))
  assert.ok(importViolation('src/main/runtime/executor-lifetime.ts', '../database'))
  assert.ok(importViolation('src/renderer/src/app/App.tsx', '../../../main/database'))
  assert.ok(importViolation('src/preload/index.ts', '../main/database'))
})

test('note application use case composes public domains without depending on IO or host implementations', () => {
  const source = 'src/main/use-cases/note-operations.ts'
  for (const target of [
    '../modules/notes',
    '../modules/operations',
    '../../shared/contracts/notes'
  ])
    assert.equal(importViolation(source, target), null)
  for (const target of [
    'node:sqlite',
    'electron',
    '../bootstrap',
    '../ipc/library',
    '../modules/notes/changes',
    '../modules/operations/request'
  ])
    assert.ok(importViolation(source, target), target)
  assert.ok(importViolation('src/main/modules/notes/changes.ts', '../../use-cases/note-operations'))
  assert.ok(
    importViolation('src/renderer/src/app/App.tsx', '../../../main/use-cases/note-operations')
  )
})

test('note domain validation stays independent of editor, storage and other module implementations', () => {
  assert.equal(importViolation('src/main/bootstrap.ts', './modules/notes'), null)
  assert.equal(
    importViolation('src/main/modules/notes/body.ts', '../../../shared/contracts/notes'),
    null
  )
  for (const imported of ['electron', 'node:sqlite', '@tiptap/core', '../operations', '../library'])
    assert.ok(importViolation('src/main/modules/notes/changes.ts', imported))
  assert.ok(importViolation('src/renderer/src/app/App.tsx', '../../../main/modules/notes'))
  assert.ok(importViolation('src/main/bootstrap.ts', './modules/notes/body'))
  assert.ok(importViolation('src/shared/contracts/notes.ts', '../../main/modules/notes'))
})

test('request comparison is a pure module reached through its public entry', () => {
  assert.equal(importViolation('src/main/bootstrap.ts', './modules/operations'), null)
  assert.equal(
    importViolation(
      'src/main/modules/operations/request.ts',
      '../../../shared/contracts/operations'
    ),
    null
  )
  assert.ok(importViolation('src/main/bootstrap.ts', './modules/operations/request'))
  assert.ok(importViolation('src/main/modules/operations/request.ts', 'node:sqlite'))
  assert.ok(importViolation('src/main/modules/operations/request.ts', 'electron'))
  assert.ok(importViolation('src/main/modules/operations/request.ts', '../library'))
  assert.ok(importViolation('src/renderer/src/app/App.tsx', '../../../main/modules/operations'))
  assert.ok(importViolation('src/shared/contracts/operations.ts', '../../main/modules/operations'))
})

test('renamed business code cannot import IO or reach adapters through the public barrel', () => {
  for (const name of ['renamed.ts', 'nested/logic.ts', 'logic.js', 'logic.mjs', 'logic.cts']) {
    const source = `src/main/modules/library/${name}`
    assert.ok(importViolation(source, 'node:fs/promises'))
    assert.ok(importViolation(source, 'fs'))
  }
  for (const target of ['./scanner', './settings.ts', './scanner.js', '.', './index']) {
    assert.ok(importViolation('src/main/modules/library/renamed.ts', target), target)
  }
  assert.equal(importViolation('src/main/modules/library/scanner.ts', 'node:fs/promises'), null)
  assert.equal(importViolation('src/main/modules/library/index.ts', './scanner'), null)
  assert.equal(importViolation('src/main/modules/library/service.ts', './types'), null)
})

test('directory and alias imports preserve layer boundaries; runtime JS is scanned', () => {
  for (const target of ['../app', '../app/', '@/app', '@/app/']) {
    assert.ok(importViolation('src/renderer/src/ui/example.ts', target), target)
  }
  assert.ok(importViolation('src/renderer/src/features/library/Page.tsx', '@/app'))
  assert.ok(importViolation('src/renderer/src/theme/index.tsx', '@/ui'))
  assert.ok(importViolation('src/renderer/src/i18n/index.tsx', '@/ui'))
  for (const extension of ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs']) {
    assert.equal(isSourceFile(`src/example.${extension}`), true)
    assert.deepEqual(
      importsIn(`src/example.${extension}`, "import('node:fs')").map((i) => i.specifier),
      ['node:fs']
    )
  }
  assert.equal(isSourceFile('src/style.css'), false)
  assert.ok(importViolation('src/renderer/public/startup-theme.js', 'node:fs'))
})

test('architecture permits the composition root and rejects cross-layer/internal imports', () => {
  assert.equal(importViolation('src/main/bootstrap.ts', './modules/library'), null)
  assert.equal(importViolation('src/renderer/src/app/App.tsx', '../features/library'), null)
  assert.equal(importViolation('src/preload/index.ts', '../shared/contracts/library'), null)
  assert.ok(importViolation('src/renderer/src/main.tsx', 'node:fs'))
  assert.ok(importViolation('src/renderer/src/app/App.tsx', '../features/library/LibraryPage'))
  assert.ok(importViolation('src/main/bootstrap.ts', './modules/library/scanner'))
  assert.ok(importViolation('src/main/modules/library/service.ts', 'electron'))
  assert.ok(importViolation('src/main/modules/library/service.ts', 'node:fs'))
  assert.ok(importViolation('src/shared/contracts/library.ts', '../../main/bootstrap'))
  assert.ok(importViolation('src/main/bootstrap.ts', '../../tests/desktop/entry'))
  assert.ok(importViolation('src/main/modules/ai/service.ts', '../library'))
  assert.ok(importViolation('src/renderer/src/features/ai/Page.tsx', '../library'))
  assert.ok(importViolation('src/preload/index.ts', '../main/bootstrap'))
  assert.equal(importViolation('src/renderer/src/app/App.tsx', '@/ui/button'), null)
  assert.equal(importViolation('src/renderer/src/ui/button.tsx', 'radix-ui'), null)
  assert.equal(importViolation('src/renderer/src/ui/resizable.tsx', 'react-resizable-panels'), null)
  assert.ok(importViolation('src/renderer/src/app/App.tsx', '@/features/library/LibraryPage'))
  assert.ok(importViolation('src/renderer/src/ui/button.tsx', '@/features/library'))
  assert.ok(importViolation('src/renderer/src/ui/button.tsx', '@/app/App'))
  assert.ok(importViolation('src/renderer/src/main.tsx', '@/../../main/bootstrap'))
  assert.ok(importViolation('src/main/bootstrap.ts', '@/ui/button'))
  assert.ok(importViolation('src/renderer/src/main.tsx', 'unknown-ui-package'))
  assert.ok(importViolation('src/renderer/src/main.tsx', '@vitejs/plugin-react'))
  assert.ok(importViolation('src/renderer/src/main.tsx', '@/../../../../config/vite/dev-preview'))
  assert.equal(importViolation('src/renderer/src/ui/sidebar.tsx', '@/i18n'), null)
  assert.equal(
    importViolation('src/renderer/src/features/settings/SettingsPage.tsx', '@/i18n'),
    null
  )
  assert.ok(importViolation('src/renderer/src/i18n/index.tsx', '@/features/settings'))
  assert.ok(importViolation('src/renderer/src/i18n/index.tsx', '@/app/App'))
  assert.ok(importViolation('src/renderer/src/i18n/index.tsx', 'radix-ui'))
  assert.equal(
    importViolation('src/renderer/src/features/settings/ThemeSettingsPage.tsx', '@/theme'),
    null
  )
  assert.ok(importViolation('src/renderer/src/theme/index.tsx', '@/features/settings'))
  assert.ok(importViolation('src/renderer/src/theme/index.tsx', '@/app/App'))
})

test('architecture examines export, dynamic import, require, import-equals and type imports', () => {
  const imports = importsIn(
    'test.ts',
    `import type { A } from './a'; export { B } from './b';
    const x = import('./c'); const y = require('node:fs'); import z = require('./d');
    type T = import('./e').T; import(variable);`
  )
  assert.deepEqual(
    imports.map((item) => item.specifier),
    ['./a', './b', './c', 'node:fs', './d', './e', '<dynamic>']
  )
})

test('the note editor is confined to the notes feature; dictionary candidates stay out of src', () => {
  const editor = [
    '@tiptap/core',
    '@tiptap/starter-kit',
    '@tiptap/extension-unique-id',
    '@tiptap/extension-table',
    '@tiptap/pm/model'
  ]
  for (const imported of editor)
    assert.equal(importViolation('src/renderer/src/features/notes/editor.ts', imported), null)
  for (const imported of [...editor, '@tiptap/pm/model', '@tiptap/markdown', 'sax', 'js-mdict']) {
    for (const source of [
      'src/renderer/src/features/library/LibraryPage.tsx',
      'src/renderer/src/app/App.tsx',
      'src/renderer/src/ui/button.tsx',
      'src/main/modules/notes/index.ts',
      'src/preload/index.ts',
      'src/shared/contracts/notes.ts'
    ])
      assert.ok(importViolation(source, imported), `${source}: ${imported}`)
    assert.equal(importViolation('tests/desktop/editor-renderer.mjs', imported), null)
  }
  for (const unverified of ['@tiptap/markdown', '@tiptap/react', 'sax'])
    assert.ok(importViolation('src/renderer/src/features/notes/editor.ts', unverified), unverified)
  assert.ok(importViolation('src/renderer/src/app/App.tsx', '../features/notes/editor'))
  assert.equal(importViolation('src/renderer/src/app/App.tsx', '../features/notes'), null)
})

test('pdf.js is confined to the reader feature pdf.ts and its verified entries (0083)', () => {
  const entries = [
    'pdfjs-dist',
    'pdfjs-dist/web/pdf_viewer.mjs',
    'pdfjs-dist/web/pdf_viewer.css',
    'pdfjs-dist/build/pdf.worker.min.mjs?url'
  ]
  for (const imported of entries)
    assert.equal(importViolation('src/renderer/src/features/reader/pdf.ts', imported), null)
  for (const imported of entries)
    for (const source of [
      'src/renderer/src/features/reader/PdfReader.tsx',
      'src/renderer/src/features/notes/editor.ts',
      'src/renderer/src/app/App.tsx',
      'src/main/reader-bridge.ts',
      'src/main/modules/reader/anchor.ts',
      'src/preload/index.ts',
      'src/shared/contracts/reader.ts'
    ])
      assert.ok(importViolation(source, imported), `${source}: ${imported}`)
  for (const unverified of [
    'pdfjs-dist/legacy/build/pdf.mjs',
    'pdfjs-dist/build/pdf.sandbox.mjs',
    'pdfjs-dist/build/pdf.worker.mjs'
  ])
    assert.ok(importViolation('src/renderer/src/features/reader/pdf.ts', unverified), unverified)
  assert.ok(importViolation('src/renderer/src/app/App.tsx', '../features/reader/pdf'))
  assert.equal(importViolation('src/renderer/src/app/App.tsx', '../features/reader'), null)
})

test('the XML parser is confined to the JMdict reader (0084)', () => {
  assert.equal(importViolation('src/main/modules/language-pack/jmdict.ts', 'sax'), null)
  for (const source of [
    'src/main/modules/language-pack/search.ts',
    'src/main/language-pack/pack-file.ts',
    'src/main/database/worker.ts',
    'src/main/use-cases/tasks.ts',
    'src/renderer/src/features/dictionary/DictionaryPage.tsx',
    'src/preload/index.ts',
    'src/shared/contracts/dictionary.ts'
  ])
    assert.ok(importViolation(source, 'sax'), source)
  // The language-pack module stays free of IO; the host owns files and threads.
  assert.ok(importViolation('src/main/modules/language-pack/search.ts', 'node:fs'))
  assert.equal(importViolation('src/main/language-pack/pack-file.ts', 'node:sqlite'), null)
  assert.ok(importViolation('src/renderer/src/app/App.tsx', '../features/dictionary/EntryView'))
  assert.equal(importViolation('src/renderer/src/app/App.tsx', '../features/dictionary'), null)
})

test('the MDict parser is confined to its wrapper (0085)', () => {
  assert.equal(importViolation('src/main/dictionaries/mdict-file.ts', 'js-mdict'), null)
  for (const source of [
    'src/main/dictionaries/service.ts',
    'src/main/dictionaries/worker.ts',
    'src/main/modules/dictionary/mdict.ts',
    'src/main/database/worker.ts',
    'src/renderer/src/features/dictionary/DictionaryFrame.tsx',
    'src/preload/index.ts',
    'src/shared/contracts/dictionary.ts'
  ])
    assert.ok(importViolation(source, 'js-mdict'), source)
  // The dictionary module has no IO; the host reads files and runs the thread.
  assert.ok(importViolation('src/main/modules/dictionary/package.ts', 'node:fs'))
  assert.ok(
    importViolation('src/renderer/src/app/App.tsx', '../features/dictionary/DictionaryFrame')
  )
})

test('the FSRS library is confined to the scheduler wrapper (0087)', () => {
  assert.equal(importViolation('src/main/modules/review/scheduler.ts', 'ts-fsrs'), null)
  for (const source of [
    'src/main/modules/review/prompt.ts',
    'src/main/use-cases/review.ts',
    'src/main/database/review.ts',
    'src/main/review-bridge.ts',
    'src/renderer/src/features/words/ReviewSession.tsx',
    'src/preload/index.ts',
    'src/shared/contracts/review.ts'
  ])
    assert.ok(importViolation(source, 'ts-fsrs'), source)
  // Use cases reach the scheduler only through the module's public entry.
  assert.equal(importViolation('src/main/use-cases/review.ts', '../modules/review'), null)
  assert.ok(importViolation('src/main/use-cases/review.ts', '../modules/review/scheduler'))
})

test('read-aloud keeps keys and IO in the host; pages get it from the app (0088)', () => {
  // The speech core is plain logic: no Electron, no files, no hashing of its own.
  assert.ok(importViolation('src/main/modules/speech/service.ts', 'electron'))
  assert.ok(importViolation('src/main/modules/speech/service.ts', 'node:crypto'))
  assert.ok(importViolation('src/main/modules/speech/providers.ts', 'node:fs/promises'))
  assert.equal(importViolation('src/main/speech/store.ts', 'node:fs/promises'), null)
  assert.equal(importViolation('src/main/speech/api.ts', '../modules/speech'), null)
  assert.ok(importViolation('src/main/speech/api.ts', '../modules/speech/providers'))
  // Other features receive the read-aloud button from the app, not by importing it.
  assert.ok(importViolation('src/renderer/src/features/words/ReviewSession.tsx', '../speech'))
  assert.ok(
    importViolation('src/renderer/src/features/dictionary/EntryView.tsx', '../speech/SpeakButton')
  )
  assert.equal(importViolation('src/renderer/src/app/App.tsx', '../features/speech'), null)
  assert.ok(
    importViolation(
      'src/renderer/src/features/speech/SpeakButton.tsx',
      '../../../../main/speech/api'
    )
  )
})

test('the AI connection keeps tokens, network and the callback listener in the host (0091)', () => {
  assert.ok(importViolation('src/main/modules/ai/oauth.ts', 'node:http'))
  assert.ok(importViolation('src/main/modules/ai/oauth.ts', 'node:crypto'))
  assert.ok(importViolation('src/main/modules/ai/responses.ts', 'electron'))
  assert.equal(importViolation('src/main/ai/chatgpt.ts', 'node:http'), null)
  assert.equal(importViolation('src/main/ai/chatgpt.ts', '../modules/ai'), null)
  assert.ok(importViolation('src/main/ai/chatgpt.ts', '../modules/ai/oauth'))
  assert.ok(
    importViolation('src/renderer/src/features/ai/AiSettingsPage.tsx', '../../../../main/ai/api')
  )
  assert.ok(importViolation('src/renderer/src/features/ai/AiSettingsPage.tsx', '../speech'))
  assert.equal(importViolation('src/renderer/src/app/App.tsx', '../features/ai'), null)
})

// 0092: pages use the shadcn/ui components in src/renderer/src/ui, never raw form
// controls or tables (their native look ignores the app theme).
test('pages use shadcn/ui components instead of raw controls (0092)', async () => {
  const { readdir, readFile } = await import('node:fs/promises')
  const pathModule = await import('node:path')
  const roots = ['src/renderer/src/features', 'src/renderer/src/app']
  const offenders: string[] = []
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = pathModule.join(directory, entry.name)
      if (entry.isDirectory()) await walk(file)
      else if (file.endsWith('.tsx')) {
        const text = await readFile(file, 'utf8')
        for (const raw of ['<select', '<input', '<textarea', '<table', '<label', '<progress'])
          if (text.includes(raw)) offenders.push(`${file}: ${raw}`)
      }
    }
  }
  for (const root of roots) await walk(root)
  assert.deepEqual(offenders, [])
})

test('all application layers reject the former Supabase clients', () => {
  for (const source of [
    'src/main/cloud/account.ts',
    'src/main/cloud/realtime.ts',
    'src/main/modules/notes/index.ts',
    'src/renderer/src/App.tsx',
    'src/preload/index.ts',
    'src/shared/contracts/notes.ts'
  ])
    for (const client of ['@supabase/auth-js', '@supabase/realtime-js']) {
      assert.ok(importViolation(source, client), source)
      assert.ok(importViolation(source, client + '/dist'), source)
    }
})

test('the Anthropic SDK is confined to the Claude wrapper (0093)', () => {
  assert.equal(importViolation('src/main/ai/anthropic.ts', '@anthropic-ai/sdk'), null)
  for (const source of [
    'src/main/ai/api.ts',
    'src/main/modules/ai/responses.ts',
    'src/renderer/src/features/ai/AiSettingsPage.tsx',
    'src/preload/index.ts'
  ])
    assert.ok(importViolation(source, '@anthropic-ai/sdk'), source)
})

test('Koffi is loaded only by the two files that call Windows', () => {
  assert.equal(importViolation('src/main/windows-native.ts', 'koffi'), null)
  assert.equal(importViolation('src/main/drive/windows.ts', 'koffi'), null)
  for (const source of [
    'src/main/bootstrap.ts',
    'src/main/windows-end.ts',
    'src/main/drive/index.ts',
    'src/main/drive/look.ts'
  ])
    assert.ok(importViolation(source, 'koffi'))
})
