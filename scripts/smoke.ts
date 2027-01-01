import { spawn, type ChildProcess } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  readdir,
  cp,
  access,
  rename,
  rm,
  stat
} from 'node:fs/promises'
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import electron from 'electron'
import { build } from 'vite'
import { migrations } from '../src/main/database/migrations'
import { gzipSync } from 'node:zlib'
import { jmdictXml } from '../tests/jmdict-fixture'
import { makeDictionary } from '../tests/mdict-fixtures.mjs'
import { STORED, dictionariesIn, storedIn } from '../tests/dictionary-support'
import { registerTestDrive } from '../tests/fixtures/drive-cloud-root'
import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import os from 'node:os'
import type { AddressInfo } from 'node:net'
import { verifyPreview } from '../tests/desktop/folder-preview'
import { verifyFolderLibrary } from '../tests/desktop/run-folder-library'
import { endChild, endOwn, ownBelow } from '../tests/desktop/own-processes'
import { defaultDesktopJobs, runDesktopSuite, selectDesktopGroups } from './desktop-suite'
import {
  LOCALES,
  WINDOWS_END_REASON,
  driveWords,
  closingQuestion,
  type Locale
} from '../tests/desktop/patterns'

const LCRF = 0x4c435246

// What contradicts the design and stops no run: told at the end, so that it hides nothing else.
const wrong: string[] = []

function launch(
  entry: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = 60_000
): { exited: Promise<void> } {
  const child = spawn(electron as unknown as string, [entry], {
    env,
    stdio: 'pipe',
    windowsHide: true
  })
  let stderr = ''
  child.stderr.on('data', (value) => {
    stderr += value.toString()
  })
  const exited = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill()
      reject(new Error(`Desktop smoke timed out: ${stderr}`))
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timeout)
      reject(error)
    })
    child.on('exit', (code) => {
      clearTimeout(timeout)
      const questions = path.join(env.LINGO_CRAFT_TEST_DATA!, 'closing-questions.txt')
      if (existsSync(questions)) {
        // Decision 8.1: a closing asks about text that the user typed, and nobody has typed any.
        wrong.push(`${path.basename(entry)} asked: ${readFileSync(questions, 'utf8').trim()}`)
        rmSync(questions)
      }
      code === 0 ? resolve() : reject(new Error(`Desktop exit ${code}: ${stderr}`))
    })
  })
  return { exited }
}

async function waitForFile(file: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (
      await access(file).then(
        () => true,
        () => false
      )
    )
      return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${file}`)
}

// One folder (0136), decisions 1 to 3: a profile that has chosen this folder before. The record
// names folder and library, the marker in the folder says the same; the program makes the database.
async function chosen(data: string, root: string, library: string = randomUUID()): Promise<string> {
  await mkdir(data, { recursive: true })
  await mkdir(path.join(root, 'Lingo Craft'), { recursive: true })
  await writeFile(
    path.join(root, 'Lingo Craft', 'vault.json'),
    JSON.stringify({ layout: 2, library })
  )
  await writeFile(path.join(data, 'folder.json'), JSON.stringify({ format: 1, root, library }))
  return library
}
// Decision 2: each library has a folder of its own for its database and its copies.
function databaseOf(data: string): string {
  const { library } = JSON.parse(readFileSync(path.join(data, 'folder.json'), 'utf8'))
  return path.join(data, 'data', 'libraries', library, 'library.sqlite')
}
// These page groups do not set Keep. A pass writes the folder copy before removing the waiting one.
function recordingBytes(data: string, root: string, library: string, id: string): number {
  const name = `${id}.wav`
  const files = [
    path.join(data, 'data', 'speech', library, 'recordings', name),
    path.join(root, 'Lingo Craft', 'recordings', name)
  ]
  return Math.max(
    ...files.map((file) => {
      const entry = statSync(file, { throwIfNoEntry: false })
      return entry?.isFile() ? entry.size : 0
    })
  )
}
// The local writer's dictionary logs, named by the months of its records.
function dictionaryJournals(db: DatabaseSync): string[] {
  const { computer } = db.prepare('SELECT computer FROM folder_state').get()!
  return db
    .prepare('SELECT DISTINCT substr(updated_at, 1, 7) AS month FROM dictionaries')
    .all()
    .map(({ month }) => `index/${month}.${computer}.jsonl`)
}

// Check the index separately, and read every other file for the package checks.
async function dictionariesOf(data: string, journals: string[]): Promise<Record<string, string>> {
  const { root, library } = JSON.parse(readFileSync(path.join(data, 'folder.json'), 'utf8'))
  const names = await storedIn(root, library)
  const expected = new Set(journals)
  assert.deepEqual(
    names.filter((file) => file.startsWith('index/')),
    [...expected].sort(),
    'dictionary index files'
  )
  const files: Record<string, string> = {}
  for (const file of names) {
    if (!expected.has(file))
      files[file] = await readFile(path.join(dictionariesIn(root, library), file), 'base64')
  }
  return files
}

// Reads the library the real database thread created inside Electron.
function inspectLibrary(data: string): { formatVersion: number } {
  const db = new DatabaseSync(databaseOf(data), { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA application_id').get()?.application_id, LCRF)
    assert.equal(db.prepare('SELECT count(*) AS n FROM library_meta').get()?.n, 1)
    return { formatVersion: Number(db.prepare('PRAGMA user_version').get()?.user_version) }
  } finally {
    db.close()
  }
}

const folderPageParts = [
  ['texts', 56],
  ['conversations', 115],
  ['files', 148],
  ['files-late', 96],
  ['review', 46],
  ['speaking', 60],
  ['books', 66]
] as const

const desktopGroups: Record<
  string,
  { seconds: number; verify: (runtime: string, root: string) => Promise<void> }
> = {
  words: { seconds: 167, verify: verifyWords },
  review: { seconds: 19, verify: verifyReview },
  'notes-n2': { seconds: 32, verify: verifyNotesN2 },
  'speech-s3': { seconds: 35, verify: verifySpeechS3 },
  'speech-space': { seconds: 22, verify: verifySpeechSpace },
  dictionary: { seconds: 39, verify: verifyDictionary },
  'single-instance': { seconds: 5, verify: verifySingleInstance },
  notes: { seconds: 12, verify: verifyNotes },
  resources: { seconds: 10, verify: verifyResources },
  reader: { seconds: 12, verify: verifyReader },
  library: { seconds: 48, verify: verifyLibrary },
  'folder-base': { seconds: 152, verify: verifyFolder },
  'folder-windows-end': { seconds: 111, verify: (runtime) => verifyFolderWindowsEnd(runtime) },
  'folder-drive': { seconds: 163, verify: verifyFolderDrive },
  'folder-preview': { seconds: 60, verify: () => verifyPreview(wrong) },
  'folder-library': { seconds: 14, verify: () => verifyFolderLibrary() },
  ...Object.fromEntries(
    folderPageParts.map(([part, seconds]) => [
      `folder-pages-${part}`,
      { seconds, verify: (runtime: string) => verifyFolderPages(runtime, part) }
    ])
  ),
  update: { seconds: 57, verify: verifyUpdate }
}

async function main(): Promise<0 | 1> {
  let selection: ReturnType<typeof selectDesktopGroups>
  try {
    selection = selectDesktopGroups(
      process.argv.slice(2),
      desktopGroups,
      process.env.npm_lifecycle_event === 'test:desktop:focus'
    )
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    return 1
  }
  const { names, direct, jobs } = selection
  if (!direct) {
    const tsx = pathToFileURL(require.resolve('tsx')).href
    // Keep the child in the same console so that Ctrl+C reaches it too.
    const { exitCode } = await runDesktopSuite(names, jobs ?? defaultDesktopJobs(), (name) =>
      spawn(process.execPath, ['--import', tsx, __filename, `--${name}-only`], {
        stdio: ['ignore', 'pipe', 'pipe']
      })
    )
    return exitCode
  }
  const [scenario] = names
  if (scenario === 'folder-windows-end' && process.platform !== 'win32') {
    console.log('SKIP desktop folder Windows end: requires Windows')
    return 0
  }
  const productionEntry = await readFile(path.resolve('out/main/index.js'), 'utf8')
  assert.doesNotMatch(
    productionEntry,
    /LINGO_CRAFT_TEST_DATA|LINGO_CRAFT_TEST_ROLE|smoke\.json|capturePage|executeJavaScript|preview-stopped-|virtual:lingo-craft-preview-session/
  )
  // The database thread is a separate production entry (0075).
  const productionWorker = await readFile(path.resolve('out/main/database-worker.js'), 'utf8')
  assert.match(productionWorker, /lingo-craft-database/)
  assert.ok((await readdir('out/main/japanese-dict')).length >= 12)
  assert.doesNotMatch(productionWorker, /LINGO_CRAFT_TEST_|smoke\.json/)
  const productionHtml = await readFile('out/renderer/index.html', 'utf8')
  assert.match(productionHtml, /script-src 'self';/)
  // 0083: the reader adds only lingo-asset: for media, fonts and fetches; no eval.
  assert.match(productionHtml, /media-src lingo-asset:;/)
  assert.doesNotMatch(productionHtml, /'unsafe-eval'/)
  for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs'])
    assert.ok((await readdir(path.join('out/renderer/pdfjs', folder))).length > 0, folder)
  assert.match(productionHtml, /src="\.\/startup-theme\.js"/)
  assert.ok((await readFile('out/renderer/startup-theme.js', 'utf8')).includes('lingo-craft.theme'))
  assert.doesNotMatch(productionHtml, /nonce|react-refresh|RefreshReg|vite\/client/)
  for (const file of await readdir('out/renderer/assets')) {
    if (!file.endsWith('.js')) continue
    const code = await readFile(path.join('out/renderer/assets', file), 'utf8')
    assert.doesNotMatch(code, /\$RefreshReg\$|\$RefreshSig\$|@react-refresh|injectIntoGlobalHook/)
  }
  const runDirectory = path.resolve('.test-output', `desktop-${Date.now()}-${process.pid}`)
  const runtime = await buildDesktopRuntime(runDirectory)
  await desktopGroups[scenario].verify(runtime, path.join(runDirectory, scenario))
  assert.deepEqual(wrong, [])
  await rm(runtime, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(
    (error: Error) => console.warn(`Could not remove desktop runtime: ${error.message}`)
  )
  return 0
}

async function buildDesktopRuntime(runDirectory: string) {
  const runtime = path.join(runDirectory, 'runtime')
  // Use the production database thread; test entries replace only index.js/instance.js.
  await cp(path.resolve('out/main'), path.join(runtime, 'main'), { recursive: true })
  for (const [entry, fileName] of [
    ['tests/desktop/entry.ts', 'index.js'],
    ['tests/desktop/instance-entry.ts', 'instance.js'],
    ['tests/desktop/notes-ui-entry.ts', 'notes.js'],
    ['tests/desktop/resources-ui-entry.ts', 'resources.js'],
    ['tests/desktop/reader-ui-entry.ts', 'reader.js'],
    ['tests/desktop/dictionary-ui-entry.ts', 'dictionary.js'],
    ['tests/desktop/words-ui-entry.ts', 'words.js'],
    ['tests/desktop/review-ui-entry.ts', 'review.js'],
    ['tests/desktop/notes-n2-entry.ts', 'notes-n2.js'],
    ['tests/desktop/speech-s3-entry.ts', 'speech-s3.js'],
    ['tests/desktop/speech-space-entry.ts', 'speech-space.js'],
    ['tests/desktop/folder-entry.ts', 'folder.js']
  ])
    await build({
      configFile: false,
      plugins:
        fileName === 'folder.js'
          ? [
              {
                name: 'check-drive-before-main',
                transform(code, id) {
                  if (id.replaceAll('\\', '/').includes('/src/main/'))
                    return (
                      "if (!globalThis[Symbol.for('lingo-craft.image-drive')]) throw new Error('image-drive loaded too late')\n" +
                      code
                    )
                }
              }
            ]
          : [],
      build: {
        outDir: path.join(runtime, 'main'),
        emptyOutDir: false,
        lib: {
          entry: path.resolve(entry),
          formats: ['cjs'],
          fileName: () => fileName
        },
        // Runtime packages load from node_modules, as in the app build (0084: sax).
        rollupOptions: {
          external: [
            'electron',
            'sax',
            'js-mdict',
            'ts-fsrs',
            'kuromoji',
            'koffi',
            /^@anthropic-ai\/sdk/,
            /^node:/
          ]
        }
      }
    })
  await cp(path.resolve('out/preload'), path.join(runtime, 'preload'), { recursive: true })
  await cp(path.resolve('out/renderer'), path.join(runtime, 'renderer'), { recursive: true })
  return runtime
}

async function verifyLibrary(runtime: string, groupDirectory: string) {
  for (const scenario of [
    'empty',
    'library',
    'missing',
    'no-files',
    'system-ja',
    'system-en',
    'system-unsupported'
  ] as const) {
    const data = path.join(groupDirectory, scenario)
    await mkdir(data, { recursive: true })
    // Each scenario has its own library, and a folder belongs to one library (its marker),
    // so each scenario also gets its own copy of the folder.
    const fixture = path.join(data, '资料库')
    await mkdir(path.join(fixture, '入门'), { recursive: true })
    await mkdir(path.join(fixture, 'empty'), { recursive: true })
    await writeFile(path.join(fixture, '入门', '第 1 课.pdf'), 'test fixture, not a real PDF')
    await writeFile(path.join(fixture, '入门', '01-01.mp3'), 'test fixture, not real audio')
    const root = scenario === 'no-files' ? path.join(fixture, 'empty') : fixture
    const known = ['library', 'missing', 'no-files'].includes(scenario)
    if (known) await chosen(data, root)
    // The record stays, its folder has gone: a drive that is not there (decision 3).
    if (scenario === 'missing') await rename(fixture, path.join(data, 'elsewhere'))
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LINGO_CRAFT_TEST_DATA: data,
      LINGO_CRAFT_TEST_FIXTURE: fixture,
      LINGO_CRAFT_TEST_CHOSEN: String(known)
    }
    env.LINGO_CRAFT_TEST_LANGUAGES = JSON.stringify(
      scenario === 'system-ja'
        ? ['ja-JP']
        : scenario === 'system-en'
          ? ['en-US']
          : scenario === 'system-unsupported'
            ? ['de-DE']
            : ['zh-CN']
    )
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    // The library scenario also checks the assistant's panel and floating window
    // in every language and theme (0116), so it gets the longer limit.
    await launch(path.join(runtime, 'main/index.js'), env, 120_000).exited
    if (known) assert.equal(inspectLibrary(data).formatVersion, migrations.length)
    // Decision 5: without a library nothing is saved, so there is no database.
    else assert.deepEqual(await readdir(path.join(data, 'data')).catch(() => []), [])
    const result = JSON.parse(await readFile(path.join(data, 'smoke.json'), 'utf8'))
    assert.match(result.title, /Lingo Craft/)
    assert.equal(result.nodeExposed, false)
    assert.equal(
      result.locale,
      scenario === 'system-ja' ? 'ja' : scenario.startsWith('system-') ? 'en' : 'zh-CN'
    )
    if (known) assert.match(result.text, /本地资料库/)
    if (scenario === 'library') {
      assert.equal(result.snapshot.library.files.length, 2)
      // Decision 1: the marker alone says whose folder it is, and the database is that library.
      const marker = JSON.parse(
        await readFile(path.join(fixture, 'Lingo Craft', 'vault.json'), 'utf8')
      )
      const db = new DatabaseSync(databaseOf(data), { readOnly: true })
      try {
        assert.equal(
          marker.library,
          db.prepare('SELECT library_id FROM library_meta').get()?.library_id
        )
      } finally {
        db.close()
      }
      // Decisions 1 and 9: no old marker and no copy in the user's folder; the user's own
      // files are untouched. (The copy beside the database: tests/folder-app-copies.test.ts.)
      assert.deepEqual((await readdir(fixture)).sort(), ['Lingo Craft', 'empty', '入门'])
      assert.equal(
        await readFile(path.join(fixture, '入门', '第 1 课.pdf'), 'utf8'),
        'test fixture, not a real PDF'
      )
      assert.match(result.text, /第 1 课.pdf/)
      assert.match(result.text, /01-01.mp3/)
    } else if (scenario === 'empty') {
      assert.equal(result.snapshot.library, null)
      // Decision 5: the choice stands in place of the list.
      assert.match(result.text, /选择文件夹/)
    } else if (scenario === 'missing') {
      assert.equal(result.snapshot.ok, false)
      assert.match(result.text, /暂时不可用/)
    } else if (scenario === 'no-files') {
      assert.equal(result.snapshot.library.files.length, 0)
      assert.match(result.text, /还没有 PDF 或音频/)
    } else {
      assert.equal(result.snapshot.library, null)
      assert.match(result.text, scenario === 'system-ja' ? /フォルダーを選ぶ/ : /Choose folder/)
    }
    console.log(`PASS desktop ${scenario}: ${path.join(data, 'screenshot.png')}`)
  }
  const locales: unknown[] = JSON.parse(
    await readFile(path.join(groupDirectory, 'library', 'picker-locales.json'), 'utf8')
  )
  if (JSON.stringify(locales.slice(-3)) !== JSON.stringify(['en', 'ja', 'zh-CN']))
    wrong.push(`the window that asks for a folder is not told the language: ${locales.slice(-3)}`)
}

// Installing and updating (0137): each file is a program of its own, which starts Electron with
// a profile and folders of its own. A new file of that name is taken by itself.
async function verifyUpdate(): Promise<void> {
  if (process.platform !== 'win32') {
    console.log('SKIP desktop update: the program is installed on Windows only')
    return
  }
  const files = (await readdir('tests/desktop')).filter(
    (name) => /^update-.+\.ts$/.test(name) && name !== 'update-desktop-fixture.ts'
  )
  assert.ok(files.length, 'no desktop test of the update was found')
  const failed: string[] = []
  for (const name of files) {
    const child = spawn(
      process.execPath,
      ['node_modules/tsx/dist/cli.mjs', path.join('tests/desktop', name)],
      { stdio: 'inherit', windowsHide: true }
    )
    const code = await new Promise<number | null>((resolve, reject) => {
      child.on('error', reject)
      child.on('exit', resolve)
    })
    console.log(`${code === 0 ? 'PASS' : 'FAIL'} desktop update: ${name}`)
    if (code !== 0) failed.push(name)
  }
  assert.deepEqual(failed, [])
}

// Makes a real call to the disk hang (F8): every program that opens `file` for reading waits
// until the lock is given back, because this one is asked by Windows to let go first and does
// not answer (a batch oplock). Listing the directory goes on. Needs no rights.
const HOLD = `param([Parameter(Mandatory = $true)][string]$File, [string]$BreakFile)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Threading;
public static class Hold {
  [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern IntPtr CreateFileW(string n, uint a, uint s, IntPtr p, uint c, uint f, IntPtr t);
  [DllImport("kernel32", SetLastError=true)]
  static extern bool DeviceIoControl(IntPtr h, uint c, IntPtr i, uint il, IntPtr o, uint ol, IntPtr r, ref NativeOverlapped v);
  static NativeOverlapped over;
  static ManualResetEvent signal = new ManualResetEvent(false);
  public static void Take(string file, string breakFile) {
    // Read, shared with all, open existing, asynchronous; then FSCTL_REQUEST_BATCH_OPLOCK.
    IntPtr h = CreateFileW(file, 0x80000000, 7, IntPtr.Zero, 3, 0x40000000, IntPtr.Zero);
    if (h == new IntPtr(-1)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    over.EventHandle = signal.SafeWaitHandle.DangerousGetHandle();
    if (!DeviceIoControl(h, 0x90008, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, ref over) && Marshal.GetLastWin32Error() != 997)
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    if (!String.IsNullOrEmpty(breakFile))
      ThreadPool.RegisterWaitForSingleObject(signal, (state, timedOut) =>
        System.IO.File.WriteAllText(breakFile, "break requested"), null, Timeout.Infinite, true);
  }
}
'@
[Hold]::Take($File, $BreakFile)
[Console]::Out.WriteLine('held')
[Console]::In.ReadLine() | Out-Null
`
async function holdFile(
  script: string,
  file: string,
  breakFile?: string
): Promise<() => Promise<void>> {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-File', file]
  if (breakFile) args.push('-BreakFile', breakFile)
  const holder = spawn('powershell.exe', args, { windowsHide: true, stdio: 'pipe' })
  const ended = new Promise<void>((resolve) => holder.once('close', () => resolve()))
  let said = ''
  holder.stderr.on('data', (chunk) => (said += chunk))
  holder.stdin.on('error', (error) => (said += String(error)))
  let limit: NodeJS.Timeout | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      limit = setTimeout(() => reject(new Error(`Timed out taking an oplock: ${said}`)), 15_000)
      holder.stdout.once('data', () => resolve())
      holder.once('error', reject)
      void ended.then(() => reject(new Error(`The file is not held: ${said}`)))
    })
  } catch (error) {
    if (holder.pid) await endChild(holder)
    await ended
    throw error
  } finally {
    clearTimeout(limit)
  }
  return async () => {
    holder.stdin.end('\n')
    await ended
  }
}

interface FolderReport {
  readonly pid: number
  readonly at: number
  readonly cases: readonly { name: string; error?: string }[]
  readonly facts: Record<string, unknown>
  readonly asked: readonly string[]
  readonly consoleErrors: readonly string[]
}

async function verifyFolderDrive(runtime: string): Promise<void> {
  const pictures = path.resolve(runtime, '..', 'folder-drive-pictures')
  await mkdir(pictures, { recursive: true })
  await verifyFolderWindowsEnd(runtime, pictures)
}

async function verifyFolderWindowsEnd(runtime: string, drivePictures?: string): Promise<void> {
  if (process.platform !== 'win32' && !drivePictures) {
    console.log('SKIP desktop folder Windows end: requires Windows')
    return
  }
  const user = process.platform === 'win32' ? (await import('koffi')).load('user32.dll') : null
  const ownerOf = user?.func(
    'uint32_t __stdcall GetWindowThreadProcessId(uintptr_t window, _Out_ uint32_t *pid)'
  )
  const send = user?.func(
    'intptr_t __stdcall SendMessageTimeoutW(uintptr_t window, uint32_t message, uintptr_t wparam,' +
      ' intptr_t lparam, uint32_t flags, uint32_t timeout, _Out_ uintptr_t *answer)'
  )
  const QUERY = 0x11
  const END = 0x16
  const SHUTDOWN = 0
  const CLOSE_APP = 1
  const CRITICAL = 0x40000000
  const LOGOFF = 0x80000000
  const ABORT_IF_HUNG = 0x2
  const ERROR_ON_EXIT = 0x20
  const timeout = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

  async function withPhase(
    base: string,
    phase: string,
    work: (run: Awaited<ReturnType<typeof start>>) => Promise<void>,
    picks: string[] = []
  ) {
    const run = await start(base, phase, picks)
    try {
      await work(run)
    } finally {
      await run.stop()
    }
  }

  async function start(base: string, phase: string, picks: string[]) {
    const data = path.join(base, 'profile')
    const signals = path.join(base, phase)
    await mkdir(signals)
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LINGO_CRAFT_TEST_DATA: data,
      LINGO_CRAFT_TEST_PACK: path.join(base, 'JMdict_e.gz'),
      LINGO_CRAFT_FOLDER_PHASE: (drivePictures ? 'drive-' : 'windows-end-') + phase,
      LINGO_CRAFT_FOLDER_ROOT: path.join(base, 'library'),
      LINGO_CRAFT_FOLDER_SIGNALS: signals,
      LINGO_CRAFT_FOLDER_PICKS: JSON.stringify(picks),
      ...(drivePictures && {
        LINGO_CRAFT_FOLDER_PICTURES: drivePictures,
        LINGO_CRAFT_FOLDER_MDX: path.join(base, 'fixture.mdx')
      })
    }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    const child = spawn(
      electron as unknown as string,
      [path.join(runtime, 'main/folder.js'), `--user-data-dir=${data}`],
      { env, stdio: 'pipe', windowsHide: true }
    )
    const descendants = new Set<number>()
    let stdout = ''
    let stderr = ''
    let stopped = false
    child.stderr.on('data', (value) => (stderr += value.toString()))
    if (phase === 'session-query-log' || phase === 'no-session-query-log') {
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (value: string) => (stdout += value))
    } else child.stdout.resume()
    child.on('error', (error) => (stderr += String(error)))
    const exited = new Promise<void>((resolve) =>
      child.once('exit', () => {
        stopped = true
        resolve()
      })
    )
    const ended = new Promise<number | null>((resolve) =>
      child.once('close', (code) => {
        stopped = true
        resolve(code)
      })
    )
    const file = (name: string) => path.join(signals, name)
    const saw = (name: string) => existsSync(file(name))
    function alive() {
      assert.ok(
        !stderr.includes('App threw an error during load'),
        `${phase} failed to load: ${stderr}`
      )
      assert.ok(child.pid && !stopped && child.exitCode === null, `${phase} exited: ${stderr}`)
    }
    async function signal<T = unknown>(name: string, ms = 12_000): Promise<T> {
      const deadline = Date.now() + ms
      while (!saw(name)) {
        alive()
        assert.ok(Date.now() < deadline, `${phase}: timed out waiting for ${name}: ${stderr}`)
        await timeout(25)
      }
      return JSON.parse(await readFile(file(name), 'utf8')) as T
    }
    async function tell(name: string, value: unknown = true) {
      await writeFile(file(`${name}.tmp`), JSON.stringify(value))
      await rename(file(`${name}.tmp`), file(name))
    }
    async function rememberDescendants() {
      if (child.pid) for (const pid of await ownBelow(child.pid, data)) descendants.add(pid)
    }
    async function message(message: number, flags: number, accepted = 0): Promise<bigint | null> {
      assert.ok(ownerOf && send, 'native window messages require Windows')
      const handle = BigInt(await signal<string>('hwnd', 60_000))
      alive()
      assert.ok(handle > 0n && handle !== 0xffffn, 'a single test window, never a broadcast')
      const owner = [0]
      assert.ok(ownerOf(handle, owner), 'the window handle is still valid')
      assert.equal(owner[0], child.pid, 'send only to the window of this child process')
      const answer = [0n]
      const lparam = process.arch === 'ia32' ? flags | 0 : flags
      return new Promise((resolve, reject) => {
        // Koffi does the bounded Windows call on a worker, leaving the runner free.
        send.async(
          handle,
          message,
          accepted,
          lparam,
          accepted ? ABORT_IF_HUNG : ABORT_IF_HUNG | ERROR_ON_EXIT,
          3000,
          answer,
          (error: unknown, result: number | bigint) => {
            if (error) reject(error)
            else if (!result && accepted) resolve(null)
            else if (!result)
              reject(
                new Error(`${phase}: SendMessageTimeoutW failed for 0x${message.toString(16)}`)
              )
            else resolve(BigInt(answer[0]))
          }
        )
      })
    }
    async function query(flags = SHUTDOWN) {
      assert.equal(await message(QUERY, flags), 0n, 'Windows must be held while edits are at risk')
    }
    async function exitByItself(ms = 15_000) {
      let limit: NodeJS.Timeout | undefined
      try {
        const code = await Promise.race([
          ended,
          new Promise<never>((_resolve, reject) => {
            limit = setTimeout(
              () => reject(new Error(`${phase} did not exit by itself: ${stderr}`)),
              ms
            )
          })
        ])
        const failed = existsSync(path.join(data, `${env.LINGO_CRAFT_FOLDER_PHASE}.json`))
        assert.ok(
          (code === 0 && (!drivePictures || !failed)) ||
            (code === 1 && saw('window-closed') && !failed),
          `${phase} must finish closing by itself: exit ${code}: ${stderr}`
        )
      } finally {
        clearTimeout(limit)
      }
    }
    async function stop() {
      try {
        if (process.platform === 'win32') await rememberDescendants()
      } finally {
        if (child.pid) await endChild(child)
        const cleanup = await Promise.allSettled([...descendants].map((pid) => endOwn(pid, data)))
        child.stdout.destroy()
        child.stderr.destroy()
        await ended
        for (const result of cleanup) if (result.status === 'rejected') throw result.reason
      }
    }
    async function forcedExit() {
      alive()
      const answer = await message(END, CRITICAL, 1)
      if (answer === null) {
        // A window may disappear in the handler before Windows can deliver a reply.
        assert.ok(
          stopped ||
            (await Promise.race([exited.then(() => true), timeout(1500).then(() => false)])),
          'WM_ENDSESSION was neither answered nor followed by the process exiting'
        )
      } else if (!stopped) await endChild(child)
    }
    async function reasonAtReply(locale: Locale, index = 1) {
      const at = await signal<{ currentReason: string | null; reasonEvents: number }>(
        `query-${index}`
      )
      assert.equal(
        at.currentReason,
        WINDOWS_END_REASON[locale].saving,
        'the reason is registered before the query can return'
      )
    }
    async function question(locale: Locale, index = 1, afterSave = index) {
      const asked = await signal<{
        message: string
        buttons: string[]
        saves: number
        minimized: boolean
        currentReason: string | null
        cancelId?: number
        defaultId?: number
      }>(`question-${index}`)
      assert.ok(
        asked.saves >= afterSave,
        `question ${index} must follow the start of save ${afterSave}`
      )
      closingQuestion(locale, asked.message, asked.buttons)
      assert.equal(asked.cancelId, 0, 'cancelling keeps the text')
      assert.equal(asked.defaultId, 0, 'the default choice keeps the text')
      assert.equal(asked.minimized, false, 'restore the window before presenting the question')
    }
    async function reasonIsCleared() {
      const deadline = Date.now() + 12_000
      for (;;) {
        const events = (await readdir(signals))
          .map((name) => /^reason-(\d+)$/.exec(name))
          .filter((match) => match !== null)
          .map((match) => Number(match[1]))
        assert.ok(events.length, 'reason activity was recorded')
        const last = await signal<{ clear?: true }>(`reason-${Math.max(...events)}`)
        if (last.clear) return
        assert.ok(
          !stopped && Date.now() < deadline,
          'the reason is cleared when closing stops or ends'
        )
        await timeout(25)
      }
    }
    return {
      alive,
      exitByItself,
      forcedExit,
      message,
      output: () => `${stdout}\n${stderr}`,
      query,
      question,
      reasonAtReply,
      reasonIsCleared,
      rememberDescendants,
      saw,
      signal,
      stop,
      tell
    }
  }

  async function check(name: string, work: (base: string) => Promise<void>) {
    const group = drivePictures ? 'drive' : 'Windows end'
    const base = await mkdtemp(
      path.join(os.tmpdir(), drivePictures ? 'lingo-craft-drive-' : 'lingo-craft-windows-end-')
    )
    try {
      await chosen(path.join(base, 'profile'), path.join(base, 'library'))
      await work(base)
      console.log(`PASS desktop ${group}: ${name}`)
    } catch (error) {
      wrong.push(
        `Desktop ${group} ${name}: ${error instanceof Error ? error.stack : String(error)}`
      )
    } finally {
      await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  }

  type Run = Awaited<ReturnType<typeof start>>
  async function oneSaveAndExit(run: Run) {
    await run.signal('save-1')
    await run.tell('release')
    await run.exitByItself()
    assert.equal(run.saw('question-1'), false)
    assert.equal(run.saw('save-2'), false, 'there is one save round')
  }
  async function reopen(base: string, all: boolean) {
    await withPhase(base, all ? 'reopen' : 'reopen-note', async (run) => {
      if (all) {
        for (const record of ['review', 'recording']) {
          const original = JSON.parse(
            await readFile(path.join(base, 'persist', `original-${record}`), 'utf8')
          )
          await run.tell(`expected-${record}`, original)
        }
      }
      await run.signal('reopened', 60_000)
      await run.exitByItself()
    })
  }

  async function keepThenRetry(run: Run, completedSaves: number) {
    await run.tell('choice-1', 0)
    await run.tell('check-kept-1')
    await run.signal('kept-1')
    await run.reasonIsCleared()
    assert.equal(run.saw('question-2'), false, 'one decision is shared by all requests')
    const next = `save-${completedSaves + 1}`
    assert.equal(run.saw(next), false, 'keep editing ends all joined requests')
    await run.tell('allow-save')
    await run.signal('allowed')
    await run.query()
    await run.signal(next)
    await run.exitByItself()
    await run.reasonIsCleared()
    assert.equal(run.saw('question-2'), false)
    assert.equal(run.saw(`save-${completedSaves + 2}`), false)
  }

  async function folderTarget(base: string): Promise<string> {
    const other = path.join(base, 'other-library')
    await chosen(path.join(base, 'other-profile'), other)
    return other
  }

  async function withChoiceReadHeld(
    base: string,
    phase: string,
    work: (run: Run, releaseRead: () => Promise<void>) => Promise<void>
  ) {
    const other = await folderTarget(base)
    const script = path.join(base, 'hold.ps1')
    const breakFile = path.join(base, 'marker-break')
    await writeFile(script, HOLD)
    await withPhase(
      base,
      phase,
      async (run) => {
        await run.signal('hwnd', 60_000)
        let release = await holdFile(
          script,
          path.join(other, 'Lingo Craft', 'vault.json'),
          breakFile
        )
        const releaseRead = async () => {
          const finish = release
          release = async () => {}
          await finish()
        }
        try {
          await run.tell('start-choice')
          await waitForFile(breakFile, 12_000)
          assert.equal(run.saw('save-1'), false, 'the folder change is still before its first save')
          await work(run, releaseRead)
        } finally {
          await releaseRead()
        }
      },
      [other]
    )
    await reopen(base, false)
  }

  async function waitForRenameRetirement(run: Run) {
    const started = performance.now()
    await run.query()
    await run.reasonAtReply('en')
    await run.signal('save-2', 12_000)
    const waited = performance.now() - started
    assert.ok(waited >= 9700 && waited <= 12_000, `expected a ten-second wait, got ${waited} ms`)
    assert.equal(run.saw('relaunch'), false)
  }

  async function criticalQuery(run: Run) {
    const answer = await run.message(QUERY, CRITICAL)
    assert.ok(answer, 'critical must allow Windows to end')
  }

  if (drivePictures) {
    async function ordinaryExit(run: Run, phase: string, ms?: number, discard = false) {
      await run.exitByItself(ms)
      assert.ok(run.saw('window-closed'), phase)
      assert.equal(run.saw('save-2'), false, phase + ' saved twice')
      if (discard) {
        const { kind, message, buttons } = await run.signal<{
          kind: string
          message: string
          buttons: string[]
        }>('drive-dialog-1')
        assert.equal(kind, 'message')
        closingQuestion('en', message, buttons)
        assert.equal(run.saw('drive-dialog-2'), false, 'discard is asked for once')
      } else {
        assert.equal(run.saw('drive-dialog-1'), false, phase + ' unexpectedly opened a dialog')
      }
    }
    await check('8–10. The fresh whole look follows the local save and last pass', async (base) => {
      await withPhase(base, 'save-last-pass', async (run) => {
        const note = await run.signal<string>('old-note', 60_000)
        if (process.platform === 'win32') {
          const script = path.join(base, 'hold.ps1')
          const broken = path.join(base, 'note-break')
          await writeFile(script, HOLD)
          const release = await holdFile(script, note, broken)
          try {
            await run.tell('close')
            await waitForFile(broken, 12_000)
            assert.equal(run.saw('look-1'), false, 'the changed note is still waiting to publish')
          } finally {
            await release()
          }
        } else await run.tell('close')
        assert.deepEqual(await run.signal('look-1', 60_000), { whole: true, saves: 1 })
        assert.deepEqual(await run.signal('at-probe'), { persisted: true, published: true })
        const pending = await run.signal<string>('pending-note')
        assert.equal(path.dirname(path.join(base, 'library', pending)), path.dirname(note))
        assert.equal(await run.signal('pending-note-subset'), pending)
        await run.signal('waiting-checked')
        await ordinaryExit(run, 'save-last-pass')
        assert.ok(run.saw('look-3'), 'a pending subset cleared, then the whole look confirmed')
      })
    })
    for (const event of ['changed', 'lost']) {
      for (const mode of ['held', 'error']) {
        const phase = 'sign-' + event + '-' + mode
        await check(
          '8. Drive sign after ' + event + ' with folder counts ' + mode,
          async (base) => {
            await withPhase(base, phase, async (run) => {
              await run.signal('drive-sign-checked', 90_000)
              await ordinaryExit(run, phase)
            })
          }
        )
      }
    }
    interface DictionaryEvidence {
      renamed?: boolean
      ids: string[]
      files: string[]
      recorded: number
      waiting: number
    }
    for (const partial of [false, true]) {
      const phase = partial ? 'dictionary-partial' : 'dictionary'
      await check(
        '9. Close during a dictionary import, ' +
          (partial ? 'with a file left' : 'on the last file'),
        async (base) => {
          await writeFile(
            path.join(base, 'fixture.mdx'),
            makeDictionary([{ key: '語', body: 'word' }], {}).bytes
          )
          if (partial) await writeFile(path.join(base, 'fixture.css'), 'body { color: black; }')
          await withPhase(base, phase, async (run) => {
            await run.signal('dictionary-rename-entered', 60_000)
            assert.ok(run.saw('dictionary-copy-1'), 'the import began copying its first file')
            try {
              await run.signal('closing-during-import')
              assert.equal(
                run.saw('look-1'),
                false,
                'the unfinished import may still publish a file'
              )
            } finally {
              await run.tell('publish-dictionary')
            }
            if (!partial) {
              const atProbe = await run.signal<DictionaryEvidence>('dictionary-at-probe')
              assert.equal(atProbe.renamed, true)
              assert.equal(atProbe.ids.length, 1, 'the completed dictionary is registered')
              assert.deepEqual(atProbe.files, ['.mdx'])
              assert.equal(
                atProbe.recorded,
                1,
                'the registered record is already in the folder log'
              )
              assert.equal(atProbe.waiting, 0, 'all local folder outputs have been acknowledged')
            }
            await ordinaryExit(run, phase)
            assert.equal(run.saw('dictionary-copy-2'), false, 'closing never starts the next file')
          })
          if (!partial) return
          const db = new DatabaseSync(databaseOf(path.join(base, 'profile')), { readOnly: true })
          let id: string
          try {
            const tasks = db
              .prepare(
                "SELECT input_json FROM tasks WHERE kind='dictionary.import' AND state='running'"
              )
              .all()
            assert.equal(tasks.length, 1, 'there is one durable import to resume')
            id = JSON.parse(String(tasks[0]!.input_json)).id as string
            assert.equal(db.prepare('SELECT id FROM dictionaries').get(), undefined)
          } finally {
            db.close()
          }
          const packageDirectory = path.join(base, 'library', 'Lingo Craft', 'dictionaries', id)
          assert.deepEqual(
            (await readdir(packageDirectory)).map((file) => path.extname(file)),
            ['.mdx']
          )
          await withPhase(base, 'dictionary-resume', async (run) => {
            assert.deepEqual(await run.signal<DictionaryEvidence>('dictionary-resumed', 60_000), {
              ids: [id],
              files: ['.css', '.mdx'],
              recorded: 1,
              waiting: 0
            })
            await ordinaryExit(run, 'dictionary-resume')
          })
          const files = await readdir(packageDirectory)
          assert.deepEqual(files.map((name) => path.extname(name)).sort(), ['.css', '.mdx'])
          const mdx = files.find((name) => name.endsWith('.mdx'))!
          const css = files.find((name) => name.endsWith('.css'))!
          assert.deepEqual(
            await readFile(path.join(packageDirectory, mdx)),
            await readFile(path.join(base, 'fixture.mdx'))
          )
          assert.deepEqual(
            await readFile(path.join(packageDirectory, css)),
            await readFile(path.join(base, 'fixture.css'))
          )
        }
      )
    }

    for (const reply of ['confirmed', 'unconfirmed']) {
      const phase = 'refused-' + reply
      await check('9. An immediate final-pass refusal overrides ' + reply, async (base) => {
        let noteId = ''
        await withPhase(base, phase, async (run) => {
          noteId = await run.signal<string>('refused-note', 60_000)
          await ordinaryExit(run, phase)
          assert.equal(
            run.saw('waiting-1'),
            false,
            'the drive answer cannot open its waiting notice'
          )
          assert.equal(run.saw('drive-result-during-refusal'), false)
          assert.deepEqual(
            JSON.parse(await readFile(path.join(base, phase, 'refused-pass'), 'utf8')),
            { saved: true, waiting: 1 }
          )
        })
        const { library } = JSON.parse(
          await readFile(path.join(base, 'profile', 'folder.json'), 'utf8')
        )
        for (const id of [noteId, library]) assert.match(id, /^[a-f0-9-]{36}$/)
        const root = path.join(base, 'library')
        const directory = path.join(root, 'Lingo Craft', 'notes', noteId)
        assert.equal(await readFile(directory, 'utf8'), 'file blocking the note directory')
        await rm(directory)
        await rename(path.join(root, 'previous-note-directory'), directory)
        await withPhase(base, 'refused-reopen', async (run) => {
          await run.tell('expected-note', noteId)
          assert.deepEqual(await run.signal('refused-recovered', 60_000), {
            saved: true,
            published: true,
            waiting: 0
          })
          await ordinaryExit(run, 'refused-reopen')
        })
      })
    }
    if (process.platform === 'win32') {
      await check(
        '7. The built worker reports marks from the real Windows Cloud Files API',
        async (base) => {
          const root = path.join(base, 'library')
          const data = path.join(base, 'profile')
          const records = path.join(root, 'Lingo Craft', 'learning', 'words')
          const logs = ['2026-11', '2026-12'].map((month) =>
            path.join(records, `${month}.${randomUUID()}.jsonl`)
          )
          const drive = await registerTestDrive(root)
          try {
            await mkdir(records, { recursive: true })
            for (const log of logs) await writeFile(log, '')
            await withPhase(base, 'real-worker', async (run) => {
              await run.signal('real-unconfirmed', 60_000)
              for (const file of [path.join(root, 'Lingo Craft', 'vault.json'), ...logs])
                drive.mark(file)
              await run.tell('files-marked')
              await ordinaryExit(run, 'real-worker')
              assert.ok(run.saw('real-confirmed'))
              assert.equal(run.saw('waiting-1'), false)
            })
          } finally {
            drive.dispose()
          }
        }
      )
      for (const phase of ['last-release', 'last-timeout', 'last-timeout-confirmed']) {
        const released = phase === 'last-release'
        await check(
          '9. Closing waits for the pass, ' +
            (released ? 'then checks the drive' : `then gives up (${phase})`),
          async (base) => {
            const script = path.join(base, 'hold.ps1')
            const breakFile = path.join(base, 'last-pass-break')
            await writeFile(script, HOLD)
            await withPhase(base, phase, async (run) => {
              await run.signal('ready', 60_000)
              let release: (() => Promise<void>) | undefined = await holdFile(
                script,
                path.join(base, 'library', 'Lingo Craft', 'vault.json'),
                breakFile
              )
              try {
                await run.tell('start-pass')
                await waitForFile(breakFile, 12_000)
                await run.tell('close')
                const started = await run.signal<number>('close-started')
                await run.signal('save-1')
                await timeout(Math.max(0, started + 2000 - Date.now()))
                run.alive()
                assert.equal(run.saw('look-1'), false, 'the pass is still blocked')
                if (released) {
                  await release()
                  release = undefined
                  assert.deepEqual(await run.signal('closing-whole-look'), {
                    passEnded: true,
                    saves: 1
                  })
                  await run.signal('waiting-checked')
                  assert.deepEqual(await run.signal('closing-subset-cleared'), [
                    'Lingo Craft/vault.json'
                  ])
                  await run.signal('closing-verification-look')
                  await ordinaryExit(run, phase)
                  assert.equal(run.saw('pass-drive-confirmed'), false)
                } else {
                  await ordinaryExit(run, phase, Math.max(1, started + 9000 - Date.now()))
                  const elapsed = (await run.signal<number>('window-closed')) - started
                  assert.ok(
                    elapsed >= 4750,
                    `closing skipped the five-second pass budget: ${elapsed} ms`
                  )
                  assert.equal(
                    run.saw('waiting-1'),
                    false,
                    'a pending answer cannot count after the timeout'
                  )
                  assert.equal(
                    run.saw('pass-drive-confirmed'),
                    false,
                    'a timed-out pass is unknown'
                  )
                }
              } finally {
                await release?.()
              }
            })
          }
        )
      }
    } else
      console.log(
        'SKIP desktop drive: Cloud Files, oplocks and session-end messages require Windows'
      )

    await check(
      '10. Closing waits for the watcher to begin after everything is saved',
      async (base) => {
        await withPhase(base, 'watch-delayed-close', async (run) => {
          await run.signal('saved-before-watch', 60_000)
          run.alive()
          assert.equal(run.saw('look-1'), false)
          assert.equal(run.saw('waiting-1'), false)
          await run.tell('begin-watch')
          await run.signal('waiting-checked')
          assert.deepEqual(await run.signal('look-1'), { whole: true, saves: 1 })
          await ordinaryExit(run, 'watch-delayed-close')
        })
      }
    )

    for (const mode of [
      'confirmed',
      'unknown',
      'pending-unknown',
      'window',
      'menu',
      'hang-api',
      'hang-window',
      'hang-menu',
      'windows'
    ]) {
      if (mode === 'windows' && process.platform !== 'win32') continue
      await check('10. Close with drive mode ' + mode, async (base) => {
        await withPhase(base, mode, async (run) => {
          assert.deepEqual(await run.signal('look-1', 60_000), { whole: true, saves: 1 })
          let deadline: number | undefined
          if (mode !== 'confirmed' && mode !== 'unknown') {
            const ready = await run.signal<number>('ready-to-skip')
            const start = mode.startsWith('hang')
              ? await run.signal<number>('first-look-started')
              : ready
            deadline = start + 8000
            if (mode === 'windows') {
              await run.query()
              assert.equal(
                await run.signal('windows-reason'),
                driveWords('en', 'Fixture Drive', 1).reason
              )
            }
            await run.tell('skip')
          }
          await ordinaryExit(
            run,
            mode,
            deadline === undefined ? undefined : Math.max(1, deadline - Date.now())
          )
          if (deadline !== undefined)
            assert.ok((await run.signal<number>('window-closed')) < deadline)
          if (mode === 'windows') assert.ok(run.saw('reason-cleared'))
          if (mode.startsWith('hang')) assert.ok(run.saw('aborted-1'))
          if (mode === 'confirmed' || mode === 'unknown' || mode.startsWith('hang'))
            assert.equal(run.saw('waiting-1'), false)
        })
      })
    }
    if (process.platform === 'win32') {
      await check(
        '10. A critical Windows request saves without looking at the drive',
        async (base) => {
          await withPhase(base, 'critical', async (run) => {
            await run.signal('ready-for-critical', 60_000)
            await criticalQuery(run)
            await run.signal('save-1')
            await ordinaryExit(run, 'critical')
            assert.equal(run.saw('look-1'), false)
            assert.equal(run.saw('waiting-1'), false)
          })
        }
      )
    }
    await check('10. The waiting notice after discard omits the saved sentence', async (base) => {
      await withPhase(base, 'discard', async (run) => {
        await run.signal('waiting-checked', 60_000)
        await ordinaryExit(run, 'discard', undefined, true)
      })
    })

    await check(
      '13. Drive answers leave the same files, database marks and removal',
      async (base) => {
        const data = path.join(base, 'profile')
        const folder = path.join(base, 'library')
        let ids: { gone: string; due: string } | undefined
        await withPhase(base, 'seed', async (run) => {
          ids = await run.signal<typeof ids>('due-notes', 60_000)
          await ordinaryExit(run, 'seed')
        })
        assert.ok(ids)
        const texts = path.join(folder, 'Lingo Craft', 'notes')
        const seed = path.join(base, 'seed-copy')
        await cp(data, path.join(seed, 'profile'), { recursive: true })
        await cp(folder, path.join(seed, 'library'), { recursive: true })
        const snapshot = async () => {
          const db = new DatabaseSync(databaseOf(data), { readOnly: true })
          let rows: Record<string, unknown>
          try {
            const tables = db
              .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
              .all()
            rows = Object.fromEntries(
              tables.map(({ name }) => {
                const table = String(name)
                const entries = db
                  .prepare('SELECT * FROM "' + table.replaceAll('"', '""') + '"')
                  .all()
                return [table, entries.map((entry) => JSON.stringify(entry)).sort()]
              })
            )
          } finally {
            db.close()
          }
          const files: [string, string][] = []
          for (const relative of (await readdir(folder, { recursive: true })).sort()) {
            const file = path.join(folder, relative)
            if ((await stat(file)).isFile())
              files.push([relative, (await readFile(file)).toString('base64')])
          }
          return { rows, files }
        }
        const outcomes = []
        for (const confirmed of [true, false]) {
          if (!confirmed) {
            await rm(path.join(base, 'same-script'), { recursive: true })
            await rm(data, { recursive: true })
            await rm(folder, { recursive: true })
            await cp(path.join(seed, 'profile'), data, { recursive: true })
            await cp(path.join(seed, 'library'), folder, { recursive: true })
          }
          await withPhase(base, 'same-script', async (run) => {
            await run.tell('confirmed-reply', confirmed)
            await run.signal('look-1', 60_000)
            await ordinaryExit(run, 'same-script')
            assert.equal(run.saw('waiting-1'), false)
          })
          assert.ok(
            (await readdir(path.join(texts, ids.due))).some((file) => file.endsWith('.json'))
          )
          assert.ok(
            !(
              await readdir(path.join(texts, ids.gone)).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== 'ENOENT') throw error
                return []
              })
            ).some((file) => file.endsWith('.json'))
          )
          outcomes.push(await snapshot())
        }
        assert.deepEqual(outcomes[0], outcomes[1])
      }
    )

    for (const locale of LOCALES) {
      for (const theme of ['light', 'dark']) {
        const phase = 'ui-' + locale + '-' + theme
        await check('14. ' + locale + ' ' + theme + ' sign and notice', async (base) => {
          await withPhase(base, phase, async (run) => {
            await run.signal('waiting-checked', 90_000)
            if (process.platform === 'win32') {
              await run.query()
              const name = theme === 'dark' ? null : 'Fixture Drive'
              assert.equal(await run.signal('windows-reason'), driveWords(locale, name, 1).reason)
              await run.tell('skip')
            }
            await ordinaryExit(run, phase)
            if (process.platform === 'win32') assert.ok(run.saw('reason-cleared'))
            for (const state of ['confirmed', 'unconfirmed', 'waiting']) {
              const file = path.join(drivePictures, `drive-${state}-${locale}-${theme}.png`)
              assert.ok((await stat(file)).size > 0, file)
            }
          })
        })
      }
    }
    user?.unload()
    return
  }

  try {
    await check('1. Holds Windows and a new process reads all three saved items', async (base) => {
      await writeFile(path.join(base, 'JMdict_e.gz'), gzipSync(jmdictXml()))
      await withPhase(base, 'persist', async (run) => {
        await run.query()
        await run.reasonAtReply('zh-CN')
        await oneSaveAndExit(run)
        await run.reasonIsCleared()
      })
      await reopen(base, true)
    })
    await check('2. Two queries and the window close share one save and exit', async (base) => {
      await withPhase(base, 'window-race', async (run) => {
        await run.signal('save-1', 60_000)
        await run.query()
        await run.query(CLOSE_APP)
        await run.reasonAtReply('en', 2)
        await oneSaveAndExit(run)
        await run.reasonIsCleared()
      })
      await reopen(base, false)
    })
    await check(
      '2. The menu quit entry point and Windows share one save and exit',
      async (base) => {
        await withPhase(base, 'menu-race', async (run) => {
          await run.signal('save-1', 60_000)
          await run.query()
          await oneSaveAndExit(run)
          await run.reasonIsCleared()
        })
        await reopen(base, false)
      }
    )
    await check('2. A folder change and Windows end share one save and exit', async (base) => {
      const other = await folderTarget(base)
      const oldDb = databaseOf(path.join(base, 'profile'))
      await withPhase(
        base,
        'folder-race',
        async (run) => {
          await run.signal('save-1', 60_000)
          await run.query()
          await oneSaveAndExit(run)
          assert.equal((await run.signal<{ root: string }>('relaunch')).root, other)
          await run.reasonIsCleared()
        },
        [other]
      )
      const db = new DatabaseSync(oldDb, { readOnly: true })
      try {
        assert.match(
          String(db.prepare('SELECT body_json FROM notes').get()?.body_json),
          /最後の入力/
        )
      } finally {
        db.close()
      }
    })
    await check('2. The window and two Windows queries share one failed decision', async (base) => {
      await withPhase(base, 'window-race-failed', async (run) => {
        await run.signal('save-1', 60_000)
        await run.query()
        await run.query(CLOSE_APP)
        await run.tell('release')
        await run.question('en')
        await keepThenRetry(run, 1)
      })
      await reopen(base, false)
    })
    await check('2. A failed folder change is retired and only closing asks', async (base) => {
      const other = await folderTarget(base)
      await withPhase(
        base,
        'folder-race-failed',
        async (run) => {
          await run.signal('save-1', 60_000)
          await run.query()
          await run.query(CLOSE_APP)
          assert.equal(run.saw('question-1'), false)
          await run.tell('release')
          await run.question('en')
          await run.signal('folder-refused')
          await keepThenRetry(run, 1)
          assert.equal(run.saw('relaunch'), false)
        },
        [other]
      )
      await reopen(base, false)
    })
    await check('2. A folder change hanging before save is retired at once', async (base) => {
      await withChoiceReadHeld(base, 'folder-hangs-before-save', async (run, releaseRead) => {
        const started = performance.now()
        await run.query()
        await run.reasonAtReply('en')
        await run.signal('save-1', 5000)
        assert.ok(performance.now() - started < 8000, 'closing must not wait for the folder look')
        await run.question('en')
        await run.signal('folder-refused')
        await releaseRead()
        await keepThenRetry(run, 1)
        assert.equal(run.saw('relaunch'), false)
      })
    })
    await check(
      '2, 4. Critical saves immediately while the folder choice still hangs',
      async (base) => {
        await withChoiceReadHeld(
          base,
          'critical-folder-hangs-before-save',
          async (run, releaseRead) => {
            const started = performance.now()
            await criticalQuery(run)
            await run.signal('save-1', 5000)
            assert.ok(
              performance.now() - started < 8000,
              'critical cannot wait ten seconds for the folder'
            )
            await run.signal('folder-refused')
            await run.signal('still-editing')
            assert.equal(run.saw('question-1'), false)
            assert.equal(
              run.saw('save-2'),
              false,
              'critical starts one save and does not retry by discarding'
            )
            await releaseRead()
            await run.tell('allow-save')
            await run.signal('allowed')
            await run.query()
            await run.signal('save-2')
            await run.exitByItself()
            assert.equal(run.saw('question-1'), false)
            assert.equal(run.saw('relaunch'), false)
          }
        )
      }
    )
    await check(
      '2. A folder change hanging before choice rename is retired after ten seconds',
      async (base) => {
        const other = await folderTarget(base)
        const file = path.join(base, 'profile', 'folder.json')
        const original = await readFile(file, 'utf8')
        await withPhase(
          base,
          'folder-hangs-writing',
          async (run) => {
            await run.signal('choice-write-entered', 60_000)
            await run.tell('pause-page')
            await run.signal('page-paused')
            await waitForRenameRetirement(run)
            // Make this second page save time out so the program remains open to inspect retirement.
            await run.question('en', 1, 2)
            await run.tell('resume-page')
            await run.signal('folder-refused')
            assert.equal(
              await readFile(file, 'utf8'),
              original,
              'the staged choice cannot publish yet'
            )
            await run.tell('release-choice-write')
            await run.signal('choice-write-returned')
            await run.tell('choice-1', 0)
            await run.tell('check-write-kept')
            await run.signal('write-kept')
            await run.reasonIsCleared()
            await run.query()
            await run.signal('save-3')
            await run.exitByItself()
            assert.equal(run.saw('question-2'), false)
            assert.equal(run.saw('relaunch'), false)
            assert.equal(
              await readFile(file, 'utf8'),
              original,
              'the retired write cannot publish later'
            )
          },
          [other]
        )
        await reopen(base, false)
      }
    )
    await check(
      '3. A page that does not answer times out and can keep editing or discard',
      async (base) => {
        await withPhase(base, 'timeout', async (run) => {
          await run.signal('hwnd', 60_000)
          const started = performance.now()
          await run.query()
          await run.signal('save-1')
          await run.question('en')
          assert.ok(performance.now() - started >= 4800, 'the page gets its five seconds to answer')
          await run.tell('resume-page')
          await run.tell('choice-1', 0)
          await run.tell('check-kept-1')
          await run.signal('kept-1')
          await run.reasonIsCleared()
          await run.query()
          await run.signal('save-2')
          await run.question('en', 2)
          await run.tell('choice-2', 1)
          await run.exitByItself()
          await run.reasonIsCleared()
          assert.equal(run.saw('question-3'), false)
        })
      }
    )
    await check(
      '4. Critical saving starts, does not ask or discard, and lets Windows end',
      async (base) => {
        await withPhase(base, 'critical', async (run) => {
          await run.signal('hwnd', 60_000)
          await run.rememberDescendants()
          await criticalQuery(run)
          await run.signal('save-1')
          await run.tell('release')
          await run.tell('check-edit')
          await run.signal('still-editing')
          run.alive()
          assert.equal(run.saw('question-1'), false)
          assert.equal(run.saw('save-2'), false)
          await run.forcedExit()
        })
      }
    )
    await check(
      '4. Critical can save, exit by itself and be read by a new process',
      async (base) => {
        await withPhase(base, 'critical-succeeds', async (run) => {
          await criticalQuery(run)
          await oneSaveAndExit(run)
        })
        await reopen(base, false)
      }
    )
    await check(
      '4. Critical during an ordinary save leaves its failed decision to the user',
      async (base) => {
        await withPhase(base, 'critical-during-ordinary', async (run) => {
          await run.query()
          await run.signal('save-1')
          await criticalQuery(run)
          await run.reasonAtReply('en', 2)
          await run.tell('release')
          await run.question('en')
          await keepThenRetry(run, 1)
        })
        await reopen(base, false)
      }
    )
    for (const keep of [true, false])
      await check(
        `4. Critical leaves the open question for the user to ${keep ? 'keep editing' : 'discard'}`,
        async (base) => {
          await withPhase(base, 'critical-at-question', async (run) => {
            await run.query()
            await run.signal('save-1')
            await run.tell('release')
            await run.question('en')
            await criticalQuery(run)
            const during = await run.signal<{ currentReason: string | null }>('query-2')
            assert.equal(during.currentReason, WINDOWS_END_REASON.en.notSaved)
            // Let any asynchronous reaction to critical run before inspecting the unanswered question.
            await timeout(300)
            await run.tell('inspect-question')
            await run.signal('question-retained')
            assert.equal(run.saw('save-2'), false)
            assert.equal(run.saw('question-2'), false)
            if (keep) await keepThenRetry(run, 1)
            else {
              await run.tell('choice-1', 1)
              await run.exitByItself()
              await run.reasonIsCleared()
              assert.equal(run.saw('question-2'), false, 'the original answer ends the program')
              assert.equal(run.saw('save-2'), false, 'discard does not start another save')
            }
          })
          if (keep) await reopen(base, false)
        }
      )
    for (const joined of [true, false])
      await check(
        `4. An ordinary request ${joined ? 'joins' : 'follows'} a failed critical save`,
        async (base) => {
          await withPhase(
            base,
            joined ? 'critical-ordinary-joins' : 'critical-ordinary-later',
            async (run) => {
              await criticalQuery(run)
              await run.signal('save-1')
              if (joined) await run.query()
              await run.tell('release')
              if (!joined) {
                await run.tell('check-edit')
                await run.signal('still-editing')
                assert.equal(run.saw('question-1'), false)
                await run.query()
                await run.signal('save-2')
              }
              await run.question('en', 1, joined ? 1 : 2)
              await keepThenRetry(run, joined ? 1 : 2)
            }
          )
          await reopen(base, false)
        }
      )
    await check('5. Cancelling Windows while saving still ends the program', async (base) => {
      await withPhase(base, 'cancel-saving', async (run) => {
        await run.query()
        await run.signal('save-1')
        await run.message(END, SHUTDOWN)
        await oneSaveAndExit(run)
        await run.reasonIsCleared()
      })
      await reopen(base, false)
    })
    for (const locale of LOCALES)
      await check(
        `3, 5, 6. Save refusal, cancellation at the question and reason in ${locale}`,
        async (base) => {
          await withPhase(base, `refusal-${locale}`, async (run) => {
            await run.query(LOGOFF)
            await run.reasonAtReply(locale)
            await run.question(locale)
            await run.message(END, LOGOFF)
            await run.tell('inspect-question')
            await run.signal('question-retained')
            const reason = WINDOWS_END_REASON[locale]
            const seen = await run.signal<{ currentReason: string | null }>('question-1')
            assert.equal(seen.currentReason, reason.notSaved)
            run.alive()
            const keep = locale === 'zh-CN'
            await run.tell('choice-1', keep ? 0 : 1)
            if (keep) {
              await run.tell('check-kept-1')
              await run.signal('kept-1')
              await run.reasonIsCleared()
              await run.tell('allow-save')
              await run.signal('allowed')
              await run.query()
              await run.reasonAtReply(locale, 2)
              await run.signal('save-2')
            }
            await run.exitByItself()
            await run.reasonIsCleared()
            assert.equal(run.saw('question-2'), false)
          })
          if (locale === 'zh-CN') await reopen(base, false)
        }
      )
    await check('6. A refused reason registration still holds Windows and saves', async (base) => {
      await withPhase(base, 'reason-refused', async (run) => {
        await run.query()
        assert.deepEqual(await run.signal('reason-1'), { set: WINDOWS_END_REASON.en.saving })
        await oneSaveAndExit(run)
      })
      await reopen(base, false)
    })
    await check('5. Windows reads shutdown level 0x3FF after the window opens', async (base) => {
      await withPhase(base, 'shutdown-level', async (run) => {
        const level = await run.signal<number>('shutdown-level', 60_000)
        await run.exitByItself()
        assert.equal(level, 0x3ff, `main process shutdown level: 0x${level.toString(16)}`)
      })
    })
    // A native message to the test window exercises Electron's event and the program's output.
    // It cannot exercise a real Windows restart, the order of process termination, or Dropbox.
    for (const request of ['ordinary', 'critical', 'none'] as const)
      await check(
        request === 'none'
          ? '5. No query logs no line'
          : `5. A ${request} Windows query logs one line with its reasons`,
        async (base) => {
          const asked = request !== 'none'
          const reasons = request === 'ordinary' ? ['close-app', 'logoff'] : ['critical']
          await withPhase(
            base,
            asked ? 'session-query-log' : 'no-session-query-log',
            async (run) => {
              if (asked) {
                if (request === 'ordinary') await run.query(LOGOFF + CLOSE_APP)
                else await criticalQuery(run)
                const query = await run.signal<{ reasons: string[] }>('query-1')
                assert.deepEqual(query.reasons.sort(), reasons)
                await oneSaveAndExit(run)
              } else {
                await run.exitByItself(60_000)
                assert.equal(run.saw('query-1'), false)
              }
              const output = run.output()
              const lines = output
                .split(/\r?\n/)
                .filter((line) =>
                  /\b(?:query-session-end|Windows (?:asks?|asked|(?:shutdown|session end) query))\b/i.test(
                    line
                  )
                )
              assert.equal(
                lines.length,
                Number(asked),
                `Windows query lines in process output:\n${output}`
              )
              if (asked)
                for (const reason of reasons) assert.match(lines[0], new RegExp(`\\b${reason}\\b`))
            }
          )
        }
      )
    await check(
      '6. Windows reads the real reason, sees it disappear and then set again',
      async (base) => {
        await withPhase(base, 'reason-native', async (run) => {
          await run.query()
          await run.signal('save-1')
          await run.tell('read-native-1')
          assert.equal(await run.signal('native-reason-1'), WINDOWS_END_REASON.en.saving)
          await run.tell('release')
          await run.question('en')
          await run.tell('choice-1', 0)
          await run.tell('check-kept-1')
          await run.signal('kept-1')
          await run.tell('read-native-2')
          assert.equal(await run.signal('native-reason-2'), null)
          await run.signal('native-next-ready')
          await run.query()
          await run.signal('save-2')
          await run.tell('read-native-3')
          assert.equal(await run.signal('native-reason-3'), WINDOWS_END_REASON.en.saving)
          await run.tell('release-next')
          await run.exitByItself()
          assert.equal(run.saw('question-2'), false)
        })
        await reopen(base, false)
      }
    )
  } finally {
    user?.unload()
  }
}

// What the tests of the folder share: a folder of their own in the temporary folder of the
// system, the start of one phase of tests/desktop/folder-entry.ts and what it has found. Every
// case of every phase is told; the first red one does not hide the rest.
async function folderStage(runtime: string) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-desktop-folder-'))
  const at = (...names: string[]) => path.join(base, ...names)
  const [a, b, shared] = ['computer-a', 'computer-b', '共用'].map((name) => at(name))
  const failed: string[] = []
  let count = 0
  async function check(name: string, run: () => unknown) {
    count++
    try {
      await run()
      console.log(`PASS desktop folder: ${name}`)
    } catch (error) {
      failed.push(name)
      console.log(
        `FAIL desktop folder: ${name}\n${error instanceof Error ? error.stack : String(error)}`
      )
    }
  }

  // A stand-in for the server of the old sync, on this computer. It counts who comes.
  let connections = 0
  const server = createServer((_request, response) => response.end('{}'))
  server.on('connection', () => connections++)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  // What this run has started itself, and the programs that these have started by their number.
  const children = new Set<ChildProcess>()
  const pids = new Set<number>()
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  async function gone(pid: number, ms: number) {
    const deadline = Date.now() + ms
    while (alive(pid) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 50))
    return !alive(pid)
  }
  const asked: string[] = []
  const errors: string[] = []
  // What a phase has found, one check for each of its cases.
  async function told(root: string, phase: string): Promise<FolderReport> {
    const report: FolderReport = JSON.parse(
      await readFile(path.join(root, `${phase}.json`), 'utf8')
    )
    for (const item of report.cases)
      await check(`${phase}: ${item.name}`, () => {
        if (item.error) throw new Error(item.error)
      })
    asked.push(...report.asked)
    errors.push(...report.consoleErrors)
    return report
  }
  // Starts one phase. `ms`: from its report, the last thing before the end, to the end.
  async function run(
    root: string,
    phase: string,
    options: {
      picks?: (string | null)[]
      signals?: string
      folder?: string
      during?: () => Promise<void>
    } = {}
  ): Promise<{ code: number | null; ms: number; passed: boolean }> {
    const signals = options.signals ?? at('signals', phase)
    await mkdir(signals, { recursive: true })
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LINGO_CRAFT_TEST_DATA: root,
      LINGO_CRAFT_TEST_PACK: at('JMdict_e.gz'),
      LINGO_CRAFT_FOLDER_PHASE: phase,
      LINGO_CRAFT_FOLDER_ROOT: options.folder ?? shared,
      LINGO_CRAFT_FOLDER_MDX: at('词典', '测试词典.mdx'),
      LINGO_CRAFT_FOLDER_PICKS: JSON.stringify(options.picks ?? []),
      LINGO_CRAFT_FOLDER_SIGNALS: signals,
      LINGO_CRAFT_FOLDER_SERVER: address
    }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    const child = spawn(electron as unknown as string, [path.join(runtime, 'main/folder.js')], {
      env,
      stdio: 'pipe',
      windowsHide: true
    })
    children.add(child)
    child.once('exit', () => children.delete(child))
    let stderr = ''
    child.stdout.on('data', () => undefined)
    child.stderr.on('data', (chunk) => (stderr += chunk))
    const ended = new Promise<{ code: number | null; end: number }>((resolve) =>
      child.once('exit', (code) => resolve({ code, end: Date.now() }))
    )
    // Only for a program that hangs; the longest phases take two minutes beside other groups.
    const limit = setTimeout(() => child.kill(), phase.startsWith('picture-') ? 90_000 : 360_000)
    const during = options.during?.().catch((error: unknown) => {
      stderr += String(error)
    })
    const { code, end } = await ended
    clearTimeout(limit)
    await during
    const report = await told(root, phase).catch(() => null)
    await check(`${phase}: the program closed by itself`, () => {
      assert.ok(report, `no report, exit ${code}: ${stderr.slice(-2000)}`)
      // 1: it has killed itself, because a call to the disk was still out (decision 8).
      assert.ok(code === 0 || code === 1, `exit ${code}: ${stderr.slice(-2000)}`)
      assert.ok(end - report.at < 15_000, `closed only after ${end - report.at} ms`)
    })
    return {
      code,
      ms: report ? end - report.at : NaN,
      passed: !!report && !report.cases.some((item) => item.error)
    }
  }
  // The program runs and is idle; from then on nothing that opens this file comes back.
  async function whileHeld(phase: string, file: string, picks: string[], another?: string) {
    const signals = at('signals', phase)
    let release: (() => Promise<void>) | undefined
    try {
      const first = await run(a, phase, {
        picks,
        signals,
        during: async () => {
          await waitForFile(path.join(signals, 'ready'), 60_000)
          release = await holdFile(at('hold.ps1'), file)
          // Whole at once: the program looks for it all the time.
          await writeFile(path.join(signals, 'held.tmp'), 'true')
          await rename(path.join(signals, 'held.tmp'), path.join(signals, 'held'))
        }
      })
      if (another && first.passed)
        await check(`${phase}: the program started again by itself, with that folder`, async () => {
          const started = path.join(a, `${phase}-again-started.json`)
          await waitForFile(started, 20_000)
          const { pid } = JSON.parse(await readFile(started, 'utf8'))
          pids.add(pid)
          assert.ok(await gone(pid, 60_000), 'the second program has closed')
          const { facts } = await told(a, `${phase}-again`)
          const marker = path.join(another, 'Lingo Craft', 'vault.json')
          assert.equal(facts.root, another)
          assert.equal(facts.library, JSON.parse(await readFile(marker, 'utf8')).library)
        })
      return first
    } finally {
      await release?.()
    }
  }
  // What the phases install and import.
  async function material() {
    for (const folder of [at('词典'), path.join(shared, '第一课')])
      await mkdir(folder, { recursive: true })
    await writeFile(path.join(shared, '第一课', '课本.pdf'), samplePdf())
    await writeFile(at('JMdict_e.gz'), gzipSync(jmdictXml()))
    await writeFile(
      at('词典', '测试词典.mdx'),
      makeDictionary([{ key: '食べる', body: '<div>吃。</div>' }], { caseSensitive: 'No' }).bytes
    )
    await writeFile(at('hold.ps1'), HOLD)
  }
  // Ends what still runs, takes the folder away and tells what was red.
  async function close(name: string) {
    for (const child of children) await endChild(child)
    // A number may belong to a program of the user by now: only one of this very run is ended.
    for (const pid of pids)
      if (alive(pid))
        console.log(`Left over, ${pid}: ${await endOwn(pid, path.join(runtime, 'main'))}`)
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (failed.length && process.env.LINGO_CRAFT_FOLDER_KEEP) console.log(`Kept: ${base}`)
    else await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    if (failed.length)
      wrong.push(`Desktop ${name}: ${failed.length} of ${count} failed:\n${failed.join('\n')}`)
    else console.log(`PASS desktop ${name}: ${count} checks`)
  }
  return {
    ...{ at, a, b, shared, check, run, told, whileHeld, material, close },
    ...{ asked, errors, address, connections: () => connections, forget: () => (connections = 0) }
  }
}

// One folder (0136), F8: the pages of the folder in the built program, with two profiles and
// one folder.
async function verifyFolder(runtime: string): Promise<void> {
  if (process.platform !== 'win32') {
    console.log('SKIP desktop folder: a call to the disk that hangs is made for Windows only')
    return
  }
  const stage = await folderStage(runtime)
  const { at, a, b, shared, check, run, whileHeld, asked, errors, address } = stage
  const [second, third, fourth, hanging] = ['第二个', '第三个', '第四个', '不回答的'].map((name) =>
    at(name)
  )
  // What is there before the new program runs and is none of its business.
  const old = [
    path.join(a, 'data', 'library.sqlite'),
    path.join(a, 'library.json'),
    path.join(a, 'cloud', 'notes.txt'),
    path.join(b, 'data', 'library.sqlite'),
    path.join(b, 'cloud', 'notes.txt'),
    path.join(shared, '.lingo-craft', 'library.json'),
    path.join(shared, '.lingo-craft', 'backups', 'old-computer', 'library-2026-11-20.sqlite'),
    path.join(shared, '.lingo-craft', 'dictionaries', `${'0a'.repeat(32)}.mdx`),
    path.join(shared, '第一课', '课本.pdf'),
    path.join(shared, '我的笔记.txt')
  ]
  const look = () =>
    Promise.all(
      old.map(async (file) => ({
        file,
        bytes: (await readFile(file)).toString('base64'),
        modified: (await stat(file)).mtimeMs
      }))
    )
  const bodyOf = (title: string, library: string) => {
    const db = new DatabaseSync(path.join(a, 'data', 'libraries', library, 'library.sqlite'), {
      readOnly: true
    })
    try {
      return String(db.prepare('SELECT body_json FROM notes WHERE title = ?').get(title)?.body_json)
    } finally {
      db.close()
    }
  }

  try {
    for (const file of old) await mkdir(path.dirname(file), { recursive: true })
    for (const folder of [second, third, fourth, path.join(hanging, 'Lingo Craft')])
      await mkdir(folder, { recursive: true })
    for (const file of old.filter((name) => name.endsWith('.sqlite'))) {
      const db = new DatabaseSync(file)
      db.exec("CREATE TABLE notes (title TEXT); INSERT INTO notes VALUES ('旧库里的笔记')")
      db.close()
    }
    await writeFile(path.join(a, 'library.json'), JSON.stringify({ root: shared }))
    for (const profile of [a, b])
      await writeFile(
        path.join(profile, 'cloud', 'settings.json'),
        JSON.stringify({
          url: address,
          publishableKey: 'sb_publishable_old',
          email: 'learner@example.com'
        })
      )
    for (const profile of [a, b])
      await writeFile(path.join(profile, 'cloud', 'notes.txt'), '不是旧同步的文件')
    const oldId = '7a1f6f0e-52d3-4c57-9a55-0c7a3f6f1b11'
    await writeFile(
      path.join(shared, '.lingo-craft', 'library.json'),
      JSON.stringify({ libraryId: oldId })
    )
    await writeFile(path.join(shared, '我的笔记.txt'), '用户自己的文件')
    const oldDictionaries = path.join(shared, '.lingo-craft', 'dictionaries')
    await writeFile(path.join(oldDictionaries, `${'0a'.repeat(32)}.mdx`), '以前导入的词典')
    const vault = path.join(hanging, 'Lingo Craft', 'vault.json')
    await writeFile(vault, JSON.stringify({ layout: 2, library: oldId }))
    await stage.material()

    await run(a, 'old')
    await check('a request that is made is seen (counterpart)', () => {
      assert.deepEqual(asked.splice(0), [`${address}/control`, `${address}/control`])
      assert.ok(stage.connections() > 0)
    })
    stage.forget()
    const before = await look()

    await run(a, 'begin', { picks: [null, shared, shared] })
    const choice = await readFile(path.join(a, 'folder.json'), 'utf8')
    const { library } = JSON.parse(choice)
    const marker = path.join(shared, 'Lingo Craft', 'vault.json')
    await check('the choice is written once the user has started a library', async () => {
      assert.equal(JSON.parse(await readFile(marker, 'utf8')).library, library)
      assert.notEqual(library, oldId, 'the old marker names no library of the new program')
    })
    await run(a, 'write')
    await run(b, 'join', { picks: [shared] })
    const signals = at('signals', 'together')
    await Promise.all([run(a, 'together-a', { signals }), run(b, 'together-b', { signals })])
    await run(b, 'unread')
    await run(b, 'read')
    await run(a, 'files')
    await run(a, 'newer')
    await run(a, 'forms', { picks: [second] })
    await run(a, 'picture-dictionaries')
    const profile = at('image-profile')
    const source = at('image-folder')
    const imageLibrary = await chosen(profile, source)
    for (const phase of [
      'picture-notices',
      'picture-restart',
      'picture-again',
      ...['committed', 'note', 'page', 'cancel'].map((way) => 'picture-leave-' + way),
      ...['prepare', 'decode', 'adopt', 'insert', 'read'].map((stage) => 'picture-retry-' + stage),
      'picture-together',
      'picture-blocked',
      'picture-arrival',
      'picture-late',
      'picture-damaged',
      'picture-locked'
    ])
      await run(profile, phase, { folder: source })
    await check('I1: retrying a paste makes one asset per pasted picture', async () => {
      const retries: [string, string][] = []
      for (const stage of ['prepare', 'decode', 'adopt', 'insert', 'read']) {
        const report = JSON.parse(
          await readFile(path.join(profile, 'picture-retry-' + stage + '.json'), 'utf8')
        )
        const revision = report.facts['retry-' + stage]
        assert.match(revision, /^[a-f0-9]{64}$/)
        retries.push([stage, revision])
      }
      const database = new DatabaseSync(databaseOf(profile), { readOnly: true })
      try {
        const assets = database.prepare('SELECT count(*) AS n FROM managed_assets WHERE revision=?')
        for (const [stage, revision] of retries) {
          assert.equal(assets.get(String(revision))?.n, 1, stage)
        }
      } finally {
        database.close()
      }
    })
    const closing = await run(profile, 'picture-close', { folder: source })
    const { facts: expectedImages } = JSON.parse(
      await readFile(path.join(profile, 'picture-close.json'), 'utf8')
    )
    await check('I1 I7: closing waits for the paste and asks nothing about waiting files', () => {
      assert.equal(closing.code, 0)
      assert.ok(closing.passed)
      assert.equal(existsSync(path.join(profile, 'picture-close-questions.json')), false)
      const closed = new DatabaseSync(databaseOf(profile), { readOnly: true })
      try {
        for (const title of ['Closing paste', 'Waiting picture']) {
          const row = closed.prepare('SELECT body_json FROM notes WHERE title=?').get(title)
          const media = JSON.parse(String(row?.body_json)).document.content.filter(
            (node: { type: string }) => node.type === 'managedMedia'
          )
          assert.equal(media.length, 1, title)
          const { revision, assetId } = media[0].attrs.asset
          assert.equal(
            revision,
            title === 'Closing paste' ? expectedImages.closingDigest : expectedImages.waitingDigest
          )
          const local = path.join(
            profile,
            'data',
            'attachments',
            imageLibrary,
            'objects',
            revision + '.' + assetId
          )
          const published = path.join(source, 'Lingo Craft', 'images', revision + '.png')
          if (title === 'Waiting picture')
            assert.ok(existsSync(local), 'the waiting copy is still on this computer')
          const bytes = readFileSync(existsSync(local) ? local : published)
          assert.equal(createHash('sha256').update(bytes).digest('hex'), revision)
        }
      } finally {
        closed.close()
      }
    })

    const thread = await whileHeld('thread-close', marker, [])
    await check('thread-close: it has ended itself, and what was typed is in the database', () => {
      assert.equal(thread.code, 1)
      assert.match(bodyOf('盘不回答时写的', library), /最后一句/)
    })
    const switched = await whileHeld('thread-folder', marker, [third], third)
    await check('thread-folder: it has ended itself, and what was typed is in the database', () => {
      assert.equal(switched.code, 1)
      assert.match(bodyOf('换文件夹前写的', library), /最后一句/)
    })
    // Back to the first folder, as a choice of it writes it.
    await writeFile(path.join(a, 'folder.json'), choice)
    const looking = await whileHeld('look-close', vault, [hanging])
    await check('look-close: it has ended itself, and what was typed is in the database', () => {
      assert.equal(looking.code, 1)
      assert.match(bodyOf('看文件夹时写的', library), /最后一句/)
    })
    await run(a, 'after')
    await whileHeld('look-folder', vault, [hanging, fourth], fourth)
    console.log(
      `Closed with a call to the disk still out, after ms: ${[thread, switched, looking].map((one) => one.ms).join(', ')}`
    )

    await check('the old database, marker and copies are left alone', async () => {
      assert.deepEqual(await look(), before)
      for (const profile of [a, b])
        assert.deepEqual(
          (await readdir(path.join(profile, 'data'))).filter((name) => /^library\./.test(name)),
          ['library.sqlite'],
          'not even opened'
        )
      assert.deepEqual(await readdir(oldDictionaries), [`${'0a'.repeat(32)}.mdx`])
      const copies = path.join(shared, '.lingo-craft', 'backups')
      assert.deepEqual(await readdir(copies), ['old-computer'])
      assert.deepEqual(await readdir(path.join(copies, 'old-computer')), [
        'library-2026-11-20.sqlite'
      ])
    })
    await check(
      'the saved files of the old sync are gone, what lies beside them stays',
      async () => {
        for (const profile of [a, b])
          assert.deepEqual(await readdir(path.join(profile, 'cloud')), ['notes.txt'])
      }
    )
    await check('no server is asked at the start, at the focus and at the end', () => {
      assert.equal(stage.connections(), 0)
      // The browser of the AI sign-in, which the test plays, answers the program itself.
      assert.deepEqual(
        asked.filter((url) => url.startsWith(address) || !/[?&]code=desk-code/.test(url)),
        []
      )
    })
    await check('the pages report no error', () => assert.deepEqual(errors, []))
  } finally {
    await stage.close('folder')
  }
}

// What the review of step 1 found on the pages (F8), with two profiles that have chosen one folder
// before, and one whose first choice waits. The phases are in tests/desktop/folder-pages.ts.
async function verifyFolderPages(
  runtime: string,
  part: (typeof folderPageParts)[number][0]
): Promise<void> {
  const stage = await folderStage(runtime)
  const { at, a, b, shared, check, run, asked, errors, address } = stage
  const waiting = at('computer-c')
  const arriving = at('还在等')
  const picked = [
    at('第二个'),
    at('第三个'),
    at('为复习选的'),
    at('为晚到的选的'),
    at('为录音选的'),
    at('为图片选的'),
    at('放弃的'),
    at('又放弃的'),
    at('改选的'),
    at('只是放弃的'),
    at('也只是放弃的')
  ]
  const [second, third, forReview, forLater, forSpeech, forFile, ...forCancel] = picked
  const [givenUp, givenUpToo, instead, left1, left2] = forCancel
  const rows = (sql: string, ...values: string[]) => {
    const db = new DatabaseSync(databaseOf(a), { readOnly: true })
    try {
      return db.prepare(sql).all(...values)
    } finally {
      db.close()
    }
  }
  let library = ''
  const answers = () => rows('SELECT count(*) AS n FROM review_events')[0].n
  const factsOf = async (phase: string) =>
    JSON.parse(await readFile(path.join(a, `${phase}.json`), 'utf8')).facts
  // V2, V11: each card that was answered, with this rating and this request, exactly once.
  const once = (phase: string, count = 1) =>
    check(`${phase}: this card is in the database with this rating, exactly once`, async () => {
      const { answers: given = [] } = await factsOf(phase)
      assert.equal(given.length, count, 'the answers that were given')
      for (const { word, kind, rating, requestId } of given) {
        const found = rows(
          `SELECT v.id, v.rating FROM review_events v
             JOIN exercises x ON x.id = v.exercise_id
             JOIN language_entries e ON e.id = x.entry_id
           WHERE e.headword = ? AND x.kind = ?`,
          word,
          kind
        )
        assert.deepEqual(
          found.map((row) => row.rating),
          [rating]
        )
        const receipts = rows(
          'SELECT result_json FROM operation_receipts WHERE request_key = ?',
          `review-answer:${library}:${requestId}`
        )
        assert.deepEqual(
          receipts.map((row) => JSON.parse(String(row.result_json)).eventId),
          [found[0].id],
          'and by this request'
        )
      }
    })
  // V11, V22: each recording still has its file, and closing sends nothing after the report.
  const recorded = (phase: string) =>
    check(`${phase}: the recording is saved, and no closing has sent it`, async () => {
      const facts = await factsOf(phase)
      const found = rows('SELECT id, status FROM speaking_attempts ORDER BY created_at')
      assert.equal(found.length, facts.attempts)
      for (const { id } of found)
        assert.ok(recordingBytes(a, shared, library, String(id)) > 16_000, `with its file: ${id}`)
      const file = path.join(a, `${phase}-assessed.json`)
      const sent = existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : 0
      assert.equal(sent, facts.assessed)
    })
  // The program asked nothing after its report: it had nothing left to lose.
  const quiet = (phase: string) =>
    check(`${phase}: the last closing asks nothing`, async () => {
      const { facts } = JSON.parse(await readFile(path.join(a, `${phase}.json`), 'utf8'))
      const all = path.join(a, `${phase}-questions.json`)
      const told = existsSync(all) ? JSON.parse(await readFile(all, 'utf8')) : []
      assert.equal(told.length, facts.questions)
    })
  const both = (name: string) => {
    const signals = at('signals', name)
    return Promise.all([run(a, `${name}-a`, { signals }), run(b, `${name}-b`, { signals })])
  }
  let choice = ''
  const back = () => writeFile(path.join(a, 'folder.json'), choice)
  try {
    await stage.material()
    library = await chosen(a, shared)
    await chosen(b, shared, library)
    for (const folder of [...picked, path.join(arriving, '第一课'), waiting, at('computer-d')])
      await mkdir(folder, { recursive: true })
    await writeFile(path.join(arriving, '第一课', '课本.pdf'), samplePdf())
    await writeFile(
      path.join(waiting, 'folder.json'),
      JSON.stringify({ format: 1, root: arriving, library: null })
    )

    await run(a, 'pages-seed')
    choice = await readFile(path.join(a, 'folder.json'), 'utf8')
    await { texts, conversations, files, 'files-late': filesLate, review, speaking, books }[part]()
    await check('no server of the old sync is asked', () => {
      assert.equal(stage.connections(), 0)
      assert.deepEqual(
        asked.filter((url) => url.startsWith(address)),
        []
      )
    })
    await check('the pages report no error', () => assert.deepEqual(errors, []))
  } finally {
    await stage.close('folder pages')
  }

  async function texts() {
    await both('pages')
    await run(b, 'pages-unread')
    for (const draft of ['pages-gone', 'pages-card', 'pages-style']) await both(draft)
    await run(a, 'pages-style-late')
    await run(a, 'pages-look', { picks: [second, ...Array(4).fill([second, third]).flat()] })
    await run(a, 'pages-examples')
    await run(a, 'pages-again')
  }

  async function conversations() {
    await run(a, 'pages-conversations')
    await run(a, 'pages-conversations-late')
    await run(a, 'pages-conversations-again')
  }

  async function files() {
    const fileSent = await run(a, 'pages-file-unsent')
    if (fileSent.passed) await quiet('pages-file-unsent')
    await run(a, 'pages-file-deletion')
    // Once stopped, once let through: nothing waits any more.
    const fileGone = await run(a, 'pages-file-unsent-change', { picks: [forFile, forFile] })
    if (fileGone.passed) await quiet('pages-file-unsent-change')
    await check('Q4: with no file waiting the change goes through', async () => {
      const now = JSON.parse(await readFile(path.join(a, 'folder.json'), 'utf8'))
      assert.equal(now.root, forFile)
    })
    await back()
  }

  async function filesLate() {
    await run(a, 'pages-late')
    await run(a, 'pages-question-under-way')
    await check('V14: a question that was sent just before the closing is saved', () => {
      const db = new DatabaseSync(path.join(a, 'assistant', 'chats.sqlite'), { readOnly: true })
      try {
        const kept = db.prepare('SELECT items_json FROM chats').all()
        const found = kept.filter(({ items_json }) => String(items_json).includes('V14 的第一个'))
        assert.equal(found.length, 1, 'its conversation')
        assert.ok(String(found[0].items_json).includes('V14 的第二个问题'), 'the question is there')
      } finally {
        db.close()
      }
    })
  }

  async function review() {
    await run(a, 'pages-card-changed')
    const gone = await run(a, 'pages-review-gone')
    await check('C2: an answer that no new try can save is not in the database', () =>
      assert.equal(answers(), 0)
    )
    if (gone.passed) await quiet('pages-review-gone')
    const refused = await run(a, 'pages-review-refused')
    await check('C2: the refused answer and the one under way are in the database, once each', () =>
      assert.equal(answers(), 2)
    )
    await once('pages-review-refused', 2)
    if (refused.passed) await quiet('pages-review-refused')
    const before = Number(answers())
    const late = await run(a, 'pages-review-late')
    await check('C2: the answer refused during the closing is in the database, once', () =>
      assert.equal(answers(), before + 1)
    )
    await once('pages-review-late')
    if (late.passed) await quiet('pages-review-late')
    // These choose another folder. Afterwards back to the first, as a choice of it writes it.
    const heldAnswer = await run(a, 'pages-answer-held', {
      picks: [givenUp, instead, givenUpToo, instead, left1, left2, instead]
    })
    if (heldAnswer.passed)
      await check(
        'R6: the program goes on with the other folder, and those given up have nothing',
        async () => {
          const now = JSON.parse(await readFile(path.join(a, 'folder.json'), 'utf8'))
          const vault = path.join(instead, 'Lingo Craft', 'vault.json')
          assert.equal(now.root, instead)
          assert.equal(now.library, JSON.parse(await readFile(vault, 'utf8')).library)
          for (const folder of [givenUp, givenUpToo, left1, left2])
            assert.deepEqual(await readdir(folder), [])
        }
      )
    await back()
    const left = await run(a, 'pages-review-left', { picks: [forReview] })
    if (left.passed)
      await check('V11: a change that was stopped has not changed the choice', async () =>
        assert.equal(await readFile(path.join(a, 'folder.json'), 'utf8'), choice)
      )
    await back()
    await once('pages-review-left')
    if (left.passed) await quiet('pages-review-left')
    const leftLate = await run(a, 'pages-review-left-late', { picks: [forLater, forLater] })
    // Before anything is written back: the program has done this itself.
    await check('V11: once the answer is saved, the other library is chosen', async () => {
      const now = JSON.parse(await readFile(path.join(a, 'folder.json'), 'utf8'))
      const vault = path.join(forLater, 'Lingo Craft', 'vault.json')
      assert.equal(now.root, forLater)
      assert.equal(now.library, JSON.parse(await readFile(vault, 'utf8')).library)
      assert.notEqual(now.library, library)
    })
    await run(a, 'pages-other', { folder: forLater })
    await back()
    await once('pages-review-left-late')
    if (leftLate.passed) await quiet('pages-review-left-late')
    const lost = await run(a, 'pages-review-lost')
    await once('pages-review-lost', 2)
    if (lost.passed) await quiet('pages-review-lost')
    const answered = answers()
    const newer = await run(a, 'pages-review-newer')
    await check('C2: the answer to a word of a newer program is not in the database', () =>
      assert.equal(answers(), answered)
    )
    if (newer.passed) await quiet('pages-review-newer')
    for (const phase of [
      'pages-review-newer-late',
      'pages-review-gone-late',
      'pages-review-unopened-late'
    ]) {
      const refusedLate = await run(a, phase)
      await check(`${phase}: the answer is not in the database`, () =>
        assert.equal(answers(), answered)
      )
      if (!refusedLate.passed) continue
      await quiet(phase)
      await check(`${phase}: the last closing makes no new try`, async () => {
        const { submits } = await factsOf(phase)
        const made = await readFile(path.join(a, `${phase}-submits.json`), 'utf8')
        assert.equal(Number(made), submits, 'the tries until the process has ended')
      })
    }
  }

  async function speaking() {
    const spoken = await run(a, 'pages-speaking-left', { picks: [forSpeech] })
    await back()
    await recorded('pages-speaking-left')
    if (spoken.passed) await quiet('pages-speaking-left')
    const sourceless = await run(a, 'pages-speaking-source')
    await recorded('pages-speaking-source')
    if (sourceless.passed) await quiet('pages-speaking-source')
    await mkdir(path.join(shared, '第二课'), { recursive: true })
    await writeFile(path.join(shared, '第二课', '读本.pdf'), samplePdf(true))
    const homeless = await run(a, 'pages-speaking-gone')
    await recorded('pages-speaking-gone')
    if (homeless.passed) await quiet('pages-speaking-gone')
    const unanswered = await run(a, 'pages-speaking-unanswered')
    await recorded('pages-speaking-unanswered')
    await quiet('pages-speaking-unanswered')
    await check('X2: the closing goes on at once', () =>
      assert.ok(unanswered.ms < 4000, `only after ${unanswered.ms} ms`)
    )
    const running = await run(a, 'pages-speaking-running')
    await recorded('pages-speaking-running')
    if (running.passed) await quiet('pages-speaking-running')
    for (const phase of ['pages-speaking-limit', 'pages-speaking-limit-held']) {
      const byLimit = await run(a, phase)
      await recorded(phase)
      if (byLimit.passed) await quiet(phase)
    }
    const failing = await run(a, 'pages-speaking-limit-fails')
    await recorded('pages-speaking-limit-fails')
    if (failing.passed) await quiet('pages-speaking-limit-fails')
    for (const phase of ['pages-word-stays', 'pages-word-left']) {
      const word = await run(a, phase)
      if (word.passed) await quiet(phase)
    }
  }

  async function books() {
    await mkdir(path.join(shared, '第三课'), { recursive: true })
    await writeFile(path.join(shared, '第三课', '新书.pdf'), samplePdf(true))
    await both('pages-material')
    await run(a, 'pages-material-other')
    await mkdir(path.join(shared, '第四课'), { recursive: true })
    await writeFile(path.join(shared, '第四课', '读过的书.pdf'), samplePdf(true))
    await run(a, 'pages-reading')
    await run(a, 'pages-reading-start')
    await run(a, 'pages-dictionary-newer')
    await run(a, 'pages-language')
    await run(a, 'pages-language-again')
    await run(waiting, 'pages-waiting', { folder: arriving })
    await run(at('computer-d'), 'pages-first', { picks: [second] })
  }
}

async function verifySpeechSpace(runtime: string, root: string): Promise<void> {
  const library = await chosen(root, path.join(root, 'materials'))
  await mkdir(path.dirname(databaseOf(root)), { recursive: true })
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LINGO_CRAFT_TEST_DATA: root,
    LINGO_CRAFT_TEST_LIBRARY: library
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  await launch(path.join(runtime, 'main/speech-space.js'), env, 120000).exited
  const result = JSON.parse(await readFile(path.join(root, 'audio-space.json'), 'utf8'))
  assert.ok(result.passed)
  const db = new DatabaseSync(databaseOf(root), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM speaking_attempts').get()!.n, 2)
    assert.equal(
      db.prepare('SELECT status FROM speaking_attempts WHERE id=?').get(result.completed)!.status,
      'assessed'
    )
  } finally {
    db.close()
  }
  console.log(`PASS desktop S3 audio space, protection, explicit cleanup and receipts: ${root}`)
}

async function verifySpeechS3(runtime: string, root: string): Promise<void> {
  const data = path.join(root, 'profile'),
    folder = path.join(root, 'materials')
  await mkdir(path.join(folder, '第一课'), { recursive: true })
  await mkdir(data, { recursive: true })
  await writeFile(path.join(folder, '第一课', '课本.pdf'), samplePdf(true))
  await chosen(data, folder)
  const env: NodeJS.ProcessEnv = { ...process.env, LINGO_CRAFT_TEST_DATA: data }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  await launch(path.join(runtime, 'main/speech-s3.js'), env, 180_000).exited
  const result = JSON.parse(await readFile(path.join(data, 'speech-s3.json'), 'utf8'))
  assert.ok(result.passed)
  assert.equal(result.assessmentCalls, 1)
  const db = new DatabaseSync(databaseOf(data), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM speaking_attempts').get()?.n, 1)
    const row = db
      .prepare('SELECT source_json FROM speaking_attempts WHERE id=?')
      .get(result.attemptId)
    assert.equal(JSON.parse(String(row?.source_json)).anchor.page, 3)
  } finally {
    db.close()
  }
  console.log(
    `PASS desktop S3 selected speech, source, lost reply and microphone lifecycle: ${data}`
  )
}

async function verifyNotesN2(runtime: string, root: string): Promise<void> {
  const data = path.join(root, 'profile')
  await chosen(data, path.join(root, 'materials'))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LINGO_CRAFT_TEST_DATA: data,
    LINGO_CRAFT_TEST_DATABASE: databaseOf(data)
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  await launch(path.join(runtime, 'main/notes-n2.js'), env, 150_000).exited
  const result = JSON.parse(await readFile(path.join(data, 'notes-n2.json'), 'utf8'))
  assert.ok(result.passed)
  // Images, decision 7: "The copies with images, daily and by hand, are made no more."
  // Look at the closed library itself. I10 covers recovery of older copies.
  const db = new DatabaseSync(databaseOf(data), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM notes WHERE deleted=0').get()?.n, 2)
    const note = db.prepare('SELECT body_json FROM notes WHERE id=?').get(result.first)
    assert.match(String(note?.body_json), /managedMedia/)
    assert.equal(db.prepare('SELECT count(*) AS n FROM managed_assets').get()?.n, 3)
    assert.ok(Number(db.prepare('SELECT count(*) AS n FROM note_revisions').get()?.n) > 5)
  } finally {
    db.close()
  }
  console.log(
    `PASS desktop N2 search, links, trash, images, failure guards, retained assets: ${data}`
  )
}

async function verifyReview(runtime: string, root: string): Promise<void> {
  const data = path.join(root, 'profile'),
    pack = path.join(root, 'JMdict_e.gz')
  await chosen(data, path.join(root, 'materials'))
  await writeFile(pack, gzipSync(jmdictXml()))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LINGO_CRAFT_TEST_DATA: data,
    LINGO_CRAFT_TEST_PACK: pack
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  await launch(path.join(runtime, 'main/review.js'), env, 150000).exited
  const result = JSON.parse(await readFile(path.join(data, 'review.json'), 'utf8'))
  assert.equal(result.passed, true)
  assert.equal(result.effective, 2)
  assert.equal(result.newWords, 1)
  const db = new DatabaseSync(databaseOf(data), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM review_events').get()?.n, 4)
    assert.equal(db.prepare('SELECT count(*) AS n FROM review_retractions').get()?.n, 2)
    assert.equal(db.prepare('SELECT new_limit FROM review_settings').get()?.new_limit, 1)
  } finally {
    db.close()
  }
  console.log(`PASS desktop R2 review, listening, undo and statistics: ${root}`)
}

// 0086: dictionary page → save word; PDF selection → word with encounter, and an
// excerpt; word list → back to the source with the excerpt highlighted.
async function verifyWords(runtime: string, root: string): Promise<void> {
  const data = path.join(root, 'profile')
  const folder = path.join(root, '网盘', '日语资料')
  await mkdir(path.join(folder, '第一课'), { recursive: true })
  await mkdir(data, { recursive: true })
  await writeFile(path.join(folder, '第一课', '课本.pdf'), samplePdf())
  const library = await chosen(data, folder)
  const pack = path.join(root, 'JMdict_e.gz')
  await writeFile(pack, gzipSync(jmdictXml()))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LINGO_CRAFT_TEST_DATA: data,
    LINGO_CRAFT_TEST_PACK: pack
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  await launch(path.join(runtime, 'main/words.js'), env, 180_000).exited
  const result = JSON.parse(await readFile(path.join(data, 'words.json'), 'utf8'))
  assert.match(result.lookup, /食べる/)
  assert.match(result.lookup, /to eat/)
  assert.match(result.wordNotice, /已把"食べる"加入生词/)
  assert.match(result.excerptNotice, /已保存摘录/)
  assert.match(result.list, /食べる/)
  assert.match(result.list, /遇到 1 次/, 'saved from the dictionary, then met once in the PDF')
  assert.match(result.detail, /to eat/)
  assert.match(result.detail, /课本\.pdf/)
  assert.match(result.detail, /第 3 页（印刷页码 1）/)
  assert.ok(result.highlights >= 1, 'the excerpt is marked on its page')
  assert.match(result.excerpts, /こんにちは/)
  assert.match(result.excerpts, /食べる/)
  // 0087: review.
  assert.match(result.reviewCounts, /待复习 0 个 · 今天还可学新词 1 个 · 今天已答 0 次/)
  assert.equal(result.reviewHeadword, '食べる')
  assert.match(result.reviewAnswer, /たべる/)
  assert.match(result.reviewAnswer, /to eat/)
  assert.match(
    result.reviewContext,
    /食べる/,
    'the sentence where it was met, in the source section'
  )
  assert.match(result.reviewGood, /良好\s*10 分钟/)
  assert.match(result.reviewAfter, /今天的复习完成了/)
  assert.match(result.reviewAfter, /下一次复习/)
  assert.match(result.reviewAfter, /今天已答 1 次/)
  // 0088: read-aloud with a fake Google.
  assert.match(result.speakMissing, /还没有设置语音服务/)
  assert.match(result.speechWrongKey, /密钥被拒绝/)
  assert.equal(result.speechKeyField, '', 'a saved key is never put back into the page')
  assert.match(result.speechTest, /已设置/)
  assert.match(result.speechTest, /连接正常/)
  // The voice page shows no usage counts.
  assert.doesNotMatch(result.speechTest, /次成功|个字符/)
  assert.equal(result.pageHasKey, false)
  assert.equal(result.speakCalls, 1, 'the second play reuses the saved audio')
  assert.match(result.speakSource, /声音来自 Google/)
  assert.match(result.speakAzure, /Azure：还没有设置语音服务/)
  assert.doesNotMatch(result.credentials, /AIzaDesktopTestKey/, 'the key file is encrypted')
  // 0089: speaking practice with Chromium's fake microphone and a fake Azure.
  assert.equal(result.micWithoutRecord, 'NotAllowedError', 'no microphone without pressing Record')
  assert.equal(result.speakingNotice, '', 'no error while recording or assessing')
  assert.match(result.speakingResult, /综合\s*84/)
  assert.match(result.speakingResult, /流利度\s*88/)
  assert.match(result.speakingResult, /る\s*建议重练/)
  assert.equal(result.assessCalls, 1)
  assert.equal(result.micAfter, 'NotAllowedError', 'arming is used up by the recording')
  // 0091/0093: AI services with a fake OpenAI, Gemini and browser.
  assert.match(result.aiBefore, /Continue with ChatGPT/)
  assert.match(result.aiBefore, /ChatGPT API.*Claude API.*Gemini API/s)
  assert.equal(result.aiAccountHasModelControls, false, 'model controls are in the assistant')
  assert.equal(result.aiAccountHasSignOut, true)
  assert.equal(result.aiRegistrationSwitch, true)
  assert.equal(result.aiAccountCancelPreservesCurrent, true)
  assert.match(result.aiChatgpt, /learner@example\.com/)
  assert.match(result.aiChatgpt, /添加账户/)
  assert.doesNotMatch(result.aiChatgpt, /当前账户|本机记录|使用中|查看 ChatGPT 用量/)
  assert.match(result.aiAccountRows, /本机记录 1/)
  assert.match(result.aiAccountRows, /本机记录 2/)
  assert.doesNotMatch(result.aiChatgpt, /上限|次成功/, 'no usage display for the ChatGPT account')
  assert.doesNotMatch(
    result.aiChatgpt,
    /Continue with ChatGPT/,
    'the sign-in label is gone once signed in'
  )
  assert.match(result.aiGeminiCheck, /密钥已通过模型目录验证。/)
  assert.equal(result.aiApiAvailability, true)
  assert.ok(result.aiCalls.includes('https://auth.openai.com/.well-known/jwks.json'))
  assert.doesNotMatch(
    result.aiCredentials,
    /desk-access|desk-refresh|AIzaDesktopTest|AQ\.DesktopTest/,
    'tokens and keys are encrypted'
  )
  assert.deepEqual(
    result.consoleErrors.filter((message: string) => !/Electron Security Warning/.test(message)),
    [],
    'no renderer errors or warnings'
  )
  const db = new DatabaseSync(databaseOf(data), { readOnly: true })
  try {
    const count = (table: string, where = '1') =>
      Number(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).get()?.n)
    assert.equal(
      count('language_entries', "headword = '食べる'"),
      1,
      'one entry for the word, however it was saved'
    )
    assert.equal(
      count('language_entries', "headword = 'テレビ'"),
      1,
      'A2 confirms a new dictionary target'
    )
    assert.equal(count('language_entries'), 2)
    assert.equal(count('entry_saves', 'deleted = 0'), 2)
    assert.equal(count('excerpts'), 3, 'two original excerpts plus L2 point-selected inflection')
    assert.equal(count('encounters'), 2, 'original word encounter plus L2 confirmed point lookup')
    assert.equal(count('excerpts', "text = '食べた'"), 1)
    const anchor = JSON.parse(
      String(
        db.prepare("SELECT anchor_json FROM excerpts WHERE text = '食べる'").get()?.anchor_json
      )
    )
    assert.equal(anchor.kind, 'pdf-text')
    assert.equal(anchor.page, 3)
    assert.equal(anchor.pageLabel, '1')
    assert.ok(anchor.rects.length >= 1)
    assert.equal(count('language_entries', 'dirty = 1'), 2, 'waiting to sync')
    assert.equal(
      count('word_examples'),
      5,
      'two adopted examples plus three for the new target, with no duplicate on retry'
    )
    assert.equal(count('word_examples', 'deleted = 0'), 4)
    assert.equal(count('word_examples', 'deleted = 1'), 1)
    assert.equal(
      count('word_examples', "source = 'ai' AND model = 'gpt-desk-mini' AND dirty = 1"),
      5
    )
    assert.equal(count('word_examples', 'edited = 1'), 1)
    assert.equal(count('operation_receipts', "request_key LIKE 'word-examples:%'"), 2)
    // 0118's change-card check adds its own notes, titled "AP …"; these counts
    // are about the A3 flow, so they leave those out.
    const a3Notes = "id NOT IN (SELECT id FROM notes WHERE title LIKE 'AP %')"
    assert.equal(
      count('notes', `deleted = 0 AND ${a3Notes}`),
      1,
      'A3 retry and discarded proposals never create duplicate notes'
    )
    assert.equal(
      count('note_revisions', `note_${a3Notes}`),
      4,
      'create, final page autosave, title change and confirmed append'
    )
    assert.equal(
      count('note_references', "usage = 'source'"),
      2,
      'both adopted fragments retain PDF source locations'
    )
    assert.equal(
      count(
        'operation_receipts',
        "json_extract(intent, '$.useCase') = 'notes.append' AND outcome = 'committed'"
      ),
      1
    )
    assert.equal(
      count(
        'operation_receipts',
        "json_extract(intent, '$.useCase') = 'notes.append' AND outcome = 'not_committed'"
      ),
      1
    )
    assert.equal(count('exercises'), 1)
    assert.equal(count('review_events', "rating = 3 AND scheduler LIKE 'ts-fsrs v5.4.2%'"), 1)
    const attempts = db.prepare('SELECT id, status, dirty FROM speaking_attempts').all()
    assert.equal(attempts.length, 1)
    const attempt = attempts[0]
    assert.equal(attempt.status, 'assessed')
    assert.equal(attempt.dirty, 1)
    const id = String(attempt.id)
    assert.deepEqual(result.recordings, [`${id}.wav`])
    assert.ok(recordingBytes(data, folder, library, id) > 16_000, `with its file: ${id}`)
  } finally {
    db.close()
  }
  console.log(`PASS desktop words: save, select in PDF, excerpt, back to source: ${root}`)
}

// 0084: install the base language pack from the page (generated JMdict file in
// place of the download), look up, quit and look up again.
async function verifyDictionary(runtime: string, root: string): Promise<void> {
  const data = path.join(root, 'profile')
  await mkdir(data, { recursive: true })
  const source = path.join(root, 'JMdict_e.gz')
  await writeFile(source, gzipSync(jmdictXml()))
  // 0085: a source folder for imported dictionaries, and a dictionary to import.
  const folder = path.join(root, '网盘', '日语资料')
  const downloads = path.join(root, 'Downloads')
  await mkdir(folder, { recursive: true })
  await mkdir(downloads, { recursive: true })
  await chosen(data, folder)
  const mdx = path.join(downloads, '日汉测试.mdx')
  await writeFile(
    mdx,
    makeDictionary(
      [
        {
          key: '食べる',
          body:
            '<div class="jc"><img src="images/dot.png" alt=""><b>たべる</b> 吃；生活。' +
            '<a href="entry://食べ物">→ 食べ物</a>' +
            "<script>parent.document.title = 'hacked'; parent.__hacked = 1</script>" +
            '<img src="x" onerror="parent.__hacked = 1"></div>'
        },
        {
          key: '食べ物',
          body: '<div class="jc">食物。<a href="https://example.com/">外部</a></div>'
        }
      ],
      { caseSensitive: 'No' }
    ).bytes
  )
  const dot = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  )
  await writeFile(
    path.join(downloads, '日汉测试.mdd'),
    makeDictionary([{ key: '\\images\\dot.png', body: dot }], { resource: true }).bytes
  )
  await writeFile(path.join(downloads, 'jc.css'), '.jc { color: rgb(1, 2, 3); }')
  // 0108: a second dictionary in the same folder; it shares jc.css with the first.
  const secondMdx = path.join(downloads, '日汉第二.mdx')
  await writeFile(
    secondMdx,
    makeDictionary([{ key: '食べる', body: '<div class="jc">第二：吃。</div>' }]).bytes
  )
  // 0108: a CSS file the user picks for a custom style.
  // In its own folder, so the MDX import does not offer it as a companion.
  await mkdir(path.join(root, 'styles'), { recursive: true })
  const css = path.join(root, 'styles', 'mine.css')
  await writeFile(css, '/* from-file */ .jc { font-weight: bold }')
  const run = async (phase: string, picked = mdx) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LINGO_CRAFT_TEST_DATA: data,
      LINGO_CRAFT_TEST_PHASE: phase,
      LINGO_CRAFT_TEST_PACK: source,
      LINGO_CRAFT_TEST_MDX: picked,
      LINGO_CRAFT_TEST_CSS: css
    }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    await launch(path.join(runtime, 'main/dictionary.js'), env, 120_000).exited
    return JSON.parse(await readFile(path.join(data, `dictionary-${phase}.json`), 'utf8'))
  }
  const installed = await run('install')
  assert.match(installed.installText, /edrdg\.org/)
  assert.match(installed.installText, /CC BY-SA 4\.0/)
  assert.match(installed.packLine, /JMdict（2026-11-13），5 个条目/)
  assert.deepEqual(installed.eatHeadwords, ['食べる'])
  assert.match(installed.eat, /たべる/)
  assert.match(installed.eat, /Ichidan verb/)
  assert.match(installed.eat, /to eat/)
  assert.match(installed.eat, /ご飯を食べる。/)
  assert.match(installed.eat, /其他写法：喰べる/)
  assert.match(installed.updated, /已是最新版本/)
  assert.equal(installed.fetches, 2, 'install and the update check each downloaded once')
  const reopened = await run('reopen')
  assert.equal(reopened.fetches, 0, 'the installed pack is used without downloading')
  assert.deepEqual(reopened.eatHeadwords, ['食べる'])
  for (const result of [installed, reopened])
    assert.deepEqual(
      result.consoleErrors.filter((message: string) => !/Electron Security Warning/.test(message)),
      [],
      'no renderer errors or warnings'
    )
  const packs = await readdir(path.join(data, 'packs', 'jmdict'))
  assert.equal(packs.filter((name) => name.endsWith('.sqlite')).length, 1)
  assert.ok(!packs.some((name) => /\.(part|building)$/.test(name)), `leftovers: ${packs}`)
  const db = new DatabaseSync(databaseOf(data), { readOnly: true })
  try {
    const tasks = db.prepare('SELECT kind, state FROM tasks ORDER BY created_at').all()
    assert.deepEqual(
      tasks.map((row) => [row.kind, row.state]),
      [
        ['language-pack.install', 'succeeded'],
        ['language-pack.install', 'succeeded']
      ]
    )
  } finally {
    db.close()
  }
  console.log(`PASS desktop dictionary install, lookup and reopen: ${root}`)

  const imported = await run('mdx')
  assert.match(imported.proposal, /日汉测试\.mdx/)
  assert.deepEqual(imported.companions, [
    ['jc.css', true, false],
    ['日汉测试.mdd', true, false]
  ])
  assert.match(imported.notice, /已导入/)
  assert.match(imported.list, /Lingo Craft synthetic fixture/)
  assert.match(imported.frameText, /吃；生活/)
  assert.equal(imported.sandbox, 'allow-same-origin', 'entry frames get no script permission')
  assert.equal(imported.scriptRan, false, 'scripts inside an entry never run')
  assert.ok(imported.frameHeight > 40, `frame fits its content: ${imported.frameHeight}`)
  assert.equal(imported.afterExternal, true, 'an outside link changes nothing')
  // The browser reports that it refused the entry's script: that is the sandbox working.
  const blocked = (message: string) =>
    /Blocked script execution in 'about:srcdoc'.*sandboxed/.test(message)
  assert.ok(imported.consoleErrors.some(blocked), 'the sandbox refused the entry script')
  assert.deepEqual(
    imported.consoleErrors.filter(
      (message: string) =>
        !blocked(message) &&
        !/Electron Security Warning/.test(message) &&
        // The entry's own broken image (src="x") may fail to load.
        !/lingo-asset:\/\/dict\/[^ ]+\/x\b/.test(message)
    ),
    [],
    'no other renderer errors or warnings'
  )
  let stored: Record<string, string>
  let journals: string[]
  const library = new DatabaseSync(databaseOf(data), { readOnly: true })
  try {
    const rows = library.prepare('SELECT id, title, dirty FROM dictionaries').all()
    assert.deepEqual(
      rows.map((row) => [row.title, row.dirty]),
      [['Lingo Craft synthetic fixture', 1]]
    )
    journals = dictionaryJournals(library)
    stored = await dictionariesOf(data, journals)
    const names = Object.keys(stored)
    assert.equal(names.length, 3, `stored files: ${names}`)
    for (const file of names) {
      const [id, name, ...more] = file.split('/')
      assert.equal(id, rows[0].id, `in the folder of the dictionary: ${file}`)
      assert.ok(STORED.test(name) && !more.length, `named by its digest: ${file}`)
    }
  } finally {
    library.close()
  }
  console.log(`PASS desktop dictionary MDX import and isolated entries: ${root}`)

  // 0108: organizing dictionaries from the page.
  const managed = await run('manage', secondMdx)
  const fixture = 'Lingo Craft synthetic fixture'
  assert.deepEqual(managed.orderBefore, [fixture, '第二词典'])
  assert.deepEqual(managed.orderAfterMove, ['第二词典', fixture])
  assert.deepEqual(managed.orderAfterDisable, ['第二词典'])
  assert.match(managed.disabledRow, /不查/)
  assert.match(managed.binText, /回收站（1）/)
  assert.match(managed.binText, /第二词典/)
  assert.match(managed.purgeDialog, /永久删除《第二词典》/)
  assert.match(managed.purgeDialog, /不能恢复/)
  assert.match(managed.purgeNotice, /已永久删除《第二词典》/)
  assert.deepEqual(managed.shelfAfterPurge, [[fixture, 'false']])
  assert.deepEqual(
    managed.consoleErrors.filter(
      (message: string) => !blocked(message) && !/Electron Security Warning/.test(message)
    ),
    [],
    'no renderer errors or warnings while organizing'
  )
  const organized = new DatabaseSync(databaseOf(data), {
    readOnly: true
  })
  try {
    // The files of the second are gone; those of the first stay as they were, with the same CSS.
    const kept = await dictionariesOf(data, [...journals, ...dictionaryJournals(organized)])
    assert.deepEqual(Object.keys(kept), Object.keys(stored), 'files after deletion')
    assert.ok(
      Object.keys(stored).every((file) => kept[file] === stored[file]),
      'byte for byte'
    )
    const rows = organized
      .prepare(
        'SELECT title, enabled, trashed_at, deleted, dirty, format_version FROM dictionaries ORDER BY position'
      )
      .all()
    assert.deepEqual(
      rows.map((row) => [row.title, row.enabled, row.trashed_at, row.deleted, row.dirty]),
      [
        ['第二词典', 1, rows[0].trashed_at, 1, 1],
        [fixture, 0, null, 0, 1]
      ]
    )
    assert.ok(rows.every((row) => row.format_version === 2))
    const tasks = organized
      .prepare("SELECT state FROM tasks WHERE kind = 'dictionary.purge'")
      .all()
      .map((row) => row.state)
    assert.deepEqual(tasks, ['succeeded'])
  } finally {
    organized.close()
  }
  console.log(`PASS desktop dictionary organizing and permanent deletion: ${root}`)

  // 0108: display style, edited in the panel and used in lookups.
  const styled = await run('style')
  assert.match(styled.importedCss, /from-file/)
  assert.equal(styled.previewEscaped, true, 'user CSS cannot add elements to the entry')
  assert.equal(styled.styleScriptRan, false)
  assert.match(styled.saveNotice, /样式已保存/)
  assert.equal(styled.lightFilter, 'none', 'no inversion in the light theme')
  assert.ok(
    styled.darkPixel.every((value: number) => value < 80),
    `entry paints dark in the dark theme: ${styled.darkPixel}`
  )
  assert.deepEqual(styled.requests, [], 'no request leaves the computer')
  // The browser refuses the outside image (page policy) and the planted script.
  const refused = (message: string) =>
    blocked(message) ||
    /image 'https:\/\/example\.invalid\/x\.png' violates the following Content Security Policy/.test(
      message
    )
  assert.deepEqual(
    styled.consoleErrors.filter(
      (message: string) => !refused(message) && !/Electron Security Warning/.test(message)
    ),
    [],
    'no other renderer errors or warnings while styling'
  )
  const withStyle = new DatabaseSync(databaseOf(data), {
    readOnly: true
  })
  try {
    const rows = withStyle
      .prepare('SELECT style_json, dirty, deleted, format_version FROM dictionary_styles')
      .all()
    // Rows of the permanently deleted dictionary would be tombstones; one is live.
    const live = rows.filter((row) => row.deleted === 0)
    assert.equal(live.length, 1)
    const saved = JSON.parse(String(live[0].style_json))
    assert.deepEqual(
      [saved.mode, saved.fontScale, saved.colors, live[0].dirty, live[0].format_version],
      ['custom', 150, 'theme', 1, 1]
    )
    assert.match(saved.css, /rgb\(7, 8, 9\)/)
    const versions = withStyle.prepare('SELECT COUNT(*) AS n FROM dictionary_style_versions').get()
    assert.equal(versions?.n, 1)
  } finally {
    withStyle.close()
  }
  console.log(`PASS desktop dictionary display style: ${root}`)
}

// A real three-page PDF: printed page labels i, ii, 1, and on page 3 a Japanese
// line in a non-embedded CID font, which pdf.js can only read through the
// character maps the app ships (served as lingo-asset://pdfjs/cmaps/).
function samplePdf(withLongSpeech = false): Buffer {
  const objects: string[] = []
  const add = (body: string) => objects.push(body)
  add('<< /Type /Catalog /Pages 2 0 R /PageLabels << /Nums [0 << /S /r >> 2 << /S /D >>] >> >>')
  add('<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>')
  for (let page = 1; page <= 3; page++)
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 6 0 R /F2 7 0 R >> >> /Contents ${9 + page} 0 R >>`
    )
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  add(
    '<< /Type /Font /Subtype /Type0 /BaseFont /KozMinPr6N-Regular /Encoding /UniJIS-UCS2-H /DescendantFonts [8 0 R] >>'
  )
  add(
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KozMinPr6N-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor 9 0 R >>'
  )
  add(
    '<< /Type /FontDescriptor /FontName /KozMinPr6N-Regular /Flags 6 /FontBBox [-437 -340 1147 1317] /ItalicAngle 0 /Ascent 1317 /Descent -349 /CapHeight 742 /StemV 80 >>'
  )
  for (let page = 1; page <= 3; page++) {
    let content = `BT /F1 24 Tf 72 760 Td (Lingo page ${page}) Tj ET`
    // Page 3 also has 食べる (0086: selecting it and saving it as a word).
    if (page === 3)
      content +=
        '\nBT /F2 28 Tf 72 700 Td <30533093306B3061306F> Tj ET' +
        '\nBT /F2 28 Tf 72 640 Td <98DF3079308B> Tj ET' +
        '\nBT /F2 28 Tf 72 580 Td <98DF3079> Tj /F2 26 Tf <305F> Tj ET'
    if (withLongSpeech && page === 3)
      for (let line = 0; line < 8; line++)
        content += `\nBT /F1 8 Tf 72 ${500 - line * 16} Td (Long speech selection ${line} ${'sample '.repeat(9)}) Tj ET`
    add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
  }
  let pdf = '%PDF-1.7\n'
  const offsets: number[] = []
  objects.forEach((body, index) => {
    offsets.push(pdf.length)
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
}

// Two seconds of a quiet 440 Hz tone, 8 kHz mono 16-bit PCM.
function sampleWav(): Buffer {
  const rate = 8000
  const samples = rate * 2
  const buffer = Buffer.alloc(44 + samples * 2)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + samples * 2, 4)
  buffer.write('WAVEfmt ', 8, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(rate, 24)
  buffer.writeUInt32LE(rate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++)
    buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 2000), 44 + i * 2)
  return buffer
}

// 0083: read a PDF and a WAV through the reader, quit, and reopen where we were.
async function verifyReader(runtime: string, root: string): Promise<void> {
  const data = path.join(root, 'profile')
  const folder = path.join(root, '网盘', '日语资料')
  await mkdir(path.join(folder, '第一课'), { recursive: true })
  await mkdir(data, { recursive: true })
  const pdf = samplePdf()
  await writeFile(path.join(folder, '第一课', '课本.pdf'), pdf)
  await writeFile(path.join(folder, '第一课', '会话.wav'), sampleWav())
  await chosen(data, folder)
  const run = async (phase: string) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LINGO_CRAFT_TEST_DATA: data,
      LINGO_CRAFT_TEST_PHASE: phase
    }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    await launch(path.join(runtime, 'main/reader.js'), env, 120_000).exited
    return JSON.parse(await readFile(path.join(data, `reader-${phase}.json`), 'utf8'))
  }
  const read = await run('read')
  assert.match(read.pageTotal, /3/)
  assert.equal(read.headerVisible, true, 'reader header is on screen when it opens')
  assert.match(read.page1, /Lingo page 1/)
  assert.match(read.label1 ?? '', /印刷页码 i/, 'printed page label is shown')
  assert.match(read.page3, /Lingo page 3/)
  assert.match(read.page3, /こんにちは/, 'Japanese text read through the bundled character maps')
  assert.match(read.label3 ?? '', /印刷页码 1/)
  assert.ok(Math.abs(read.duration - 2) < 0.05, `audio duration ${read.duration}`)
  for (const status of read.blocked)
    assert.ok(status === 'refused' || status >= 400, `page reached a blocked address: ${status}`)
  const reopened = await run('reopen')
  assert.equal(reopened.restoredPage, '3', 'PDF reopens at the saved page')
  assert.ok(
    Math.abs(reopened.restoredTime - 1) < 0.05,
    `audio reopens at 1 s: ${reopened.restoredTime}`
  )
  for (const result of [read, reopened])
    assert.deepEqual(
      result.consoleErrors.filter((message: string) => !/Electron Security Warning/.test(message)),
      [],
      'no renderer errors or warnings'
    )
  const db = new DatabaseSync(databaseOf(data), { readOnly: true })
  try {
    const rows = db
      .prepare('SELECT position_json, dirty FROM reading_positions ORDER BY position_json')
      .all()
      .map((row) => [JSON.parse(String(row.position_json)), row.dirty])
    assert.deepEqual(rows, [
      [{ kind: 'audio-time', start: 1 }, 1],
      [{ kind: 'pdf-page', page: 3, pageLabel: '1' }, 1]
    ])
  } finally {
    db.close()
  }
  assert.deepEqual(
    await readFile(path.join(folder, '第一课', '课本.pdf')),
    pdf,
    'the file is not changed'
  )
  console.log(`PASS desktop reader PDF and audio, positions kept across restart: ${root}`)
}

// M5: register on the library page, move a file on disk, confirm the move, import.
async function verifyResources(runtime: string, root: string): Promise<void> {
  const data = path.join(root, 'profile')
  const folder = path.join(root, '网盘', '日语资料')
  const outside = path.join(root, 'Downloads', 'outside.pdf')
  await mkdir(path.join(folder, '第一册'), { recursive: true })
  await mkdir(path.dirname(outside), { recursive: true })
  await mkdir(data, { recursive: true })
  await writeFile(path.join(folder, '第一册', 'a.pdf'), 'pdf a')
  await writeFile(path.join(folder, '第一册', 'b.mp3'), 'audio b')
  await writeFile(outside, 'outside original')
  await chosen(data, folder)
  const run = async (phase: string) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LINGO_CRAFT_TEST_DATA: data,
      LINGO_CRAFT_TEST_PHASE: phase,
      LINGO_CRAFT_TEST_IMPORT: outside
    }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    await launch(path.join(runtime, 'main/resources.js'), env, 90_000).exited
    return JSON.parse(await readFile(path.join(data, `resources-${phase}.json`), 'utf8'))
  }
  const registered = await run('register')
  assert.equal(registered.before, 2)
  assert.match(registered.notice, /已登记 2 个文件/)
  // The user reorganizes the cloud folder while the app is closed.
  await mkdir(path.join(folder, '归档'))
  await rename(path.join(folder, '第一册', 'a.pdf'), path.join(folder, '归档', 'a.pdf'))
  const relocated = await run('relocate')
  assert.match(relocated.missingBefore, /a\.pdf/)
  assert.match(relocated.notice, /导入的资料/)
  assert.equal(relocated.already.elsewhere.registered, 1)
  assert.match(
    relocated.already.notice,
    /已登记 1 个文件/,
    'a file that was registered in the meantime is told as registered'
  )
  const { inside, mixed, unsupported, partly, unregistered, none, all } = relocated.notices
  assert.match(inside, /1 个文件.*原处/)
  assert.doesNotMatch(inside, /复制/, 'what lies in the folder is not told as a copy')
  assert.match(mixed, /1 个文件复制/)
  assert.match(mixed, /1 个文件.*原处/)
  assert.match(mixed, /1 个文件类型不支持/)
  assert.match(unsupported, /1 个文件类型不支持/)
  assert.doesNotMatch(unsupported, /复制|登记/)
  assert.match(partly, /已登记 1 个文件/)
  assert.match(partly, /1 个文件没有登记/, 'what is not registered is told, with its number')
  assert.match(unregistered, /1 个文件没有登记/)
  assert.doesNotMatch(unregistered, /已登记|复制/, 'and counted nowhere else')
  assert.equal(none, null, 'nothing was chosen')
  assert.match(all, /1 个文件没有登记/)
  assert.doesNotMatch(all, /已登记/, 'the button registers nothing in its place')
  for (const told of [partly, unregistered, all])
    assert.match(told, /文件夹的名称.*字符形式不受支持.*重新命名/, 'why, and what to do')
  assert.equal(relocated.left, 1)
  const db = new DatabaseSync(databaseOf(data), { readOnly: true })
  try {
    const paths = db
      .prepare('SELECT relative_path FROM assets WHERE deleted = 0 ORDER BY relative_path')
      .all()
      .map((row) => row.relative_path)
    assert.deepEqual(
      paths,
      [
        '导入的资料/outside (2).pdf',
        '导入的资料/outside.pdf',
        '归档/a.pdf',
        '第一册/b.mp3',
        '第一册/late.pdf',
        '第二册/\u304c.pdf'
      ].sort()
    )
    assert.equal(db.prepare('SELECT count(*) AS n FROM resources').get()?.n, 6)
  } finally {
    db.close()
  }
  assert.equal(await readFile(outside, 'utf8'), 'outside original', 'the original is not moved')
  assert.equal(await readFile(path.join(folder, '归档', 'a.pdf'), 'utf8'), 'pdf a')
  assert.equal(
    await readFile(path.join(folder, '导入的资料', 'outside.pdf'), 'utf8'),
    'outside original'
  )
  console.log(`PASS desktop resources register, move, confirm and import: ${root}`)
}

// M3: write a note in the real app, quit, reopen it; and an unreadable database.
async function verifyNotes(runtime: string, root: string): Promise<void> {
  const entry = path.join(runtime, 'main/notes.js')
  const run = async (data: string, phase: string) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LINGO_CRAFT_TEST_DATA: data,
      LINGO_CRAFT_TEST_PHASE: phase
    }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    await launch(entry, env, 90_000).exited
    return JSON.parse(await readFile(path.join(data, `notes-${phase}.json`), 'utf8'))
  }
  const data = path.join(root, 'profile')
  await chosen(data, path.join(root, 'materials'))
  assert.equal((await run(data, 'write')).listed, 1)
  const files = await readdir(path.dirname(databaseOf(data)))
  assert.ok(!files.includes('library.sqlite-wal'), `clean quit leaves no WAL: ${files}`)
  const reopened = await run(data, 'reopen')
  assert.equal(reopened.listed, 1, 'continued typing updated the same note')
  assert.equal(reopened.title, '第一课 · Notes')
  assert.match(reopened.body, /こんにちは、笔记 😀！？/, 'typing right before quitting is kept')
  assert.equal(reopened.state, 'saved')
  const db = new DatabaseSync(databaseOf(data), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM notes').get()?.n, 1)
    assert.equal(db.prepare('SELECT dirty FROM notes').get()?.dirty, 1)
    assert.ok(Number(db.prepare('SELECT count(*) AS n FROM note_revisions').get()?.n) >= 2)
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM operation_receipts WHERE source = 'ui'").get()?.n,
      db.prepare('SELECT count(*) AS n FROM operation_receipts').get()?.n
    )
  } finally {
    db.close()
  }
  console.log(`PASS desktop notes write, quit and reopen: ${data}`)

  const broken = path.join(root, 'broken')
  await chosen(broken, path.join(root, 'broken-materials'))
  const garbage = databaseOf(broken)
  await mkdir(path.dirname(garbage), { recursive: true })
  await writeFile(garbage, 'not a database '.repeat(64))
  const unavailable = await run(broken, 'unavailable')
  assert.match(unavailable.unavailableText, /笔记暂时无法使用/)
  assert.equal(unavailable.newButton, false)
  assert.equal(await readFile(garbage, 'utf8'), 'not a database '.repeat(64))
  console.log(`PASS desktop notes database unavailable: ${broken}`)
}

// A second launch with the same profile must hand over to the running app and
// exit; the primary then quits normally and closes the database cleanly.
async function verifySingleInstance(runtime: string, data: string): Promise<void> {
  await chosen(data, path.join(data, 'materials'))
  const env = (role: string): NodeJS.ProcessEnv => {
    const value: NodeJS.ProcessEnv = {
      ...process.env,
      LINGO_CRAFT_TEST_DATA: data,
      LINGO_CRAFT_TEST_ROLE: role
    }
    delete value.ELECTRON_RUN_AS_NODE
    delete value.ELECTRON_RENDERER_URL
    return value
  }
  const entry = path.join(runtime, 'main/instance.js')
  const primary = launch(entry, env('primary'))
  await waitForFile(path.join(data, 'primary-ready.json'), 45_000)
  await launch(entry, env('secondary'), 30_000).exited
  await primary.exited
  assert.deepEqual(JSON.parse(await readFile(path.join(data, 'secondary.json'), 'utf8')), {
    claimed: false
  })
  const outcome = JSON.parse(await readFile(path.join(data, 'primary.json'), 'utf8'))
  assert.equal(outcome.claimed, true)
  assert.equal(outcome.signalled, true, 'running app was told about the second launch')
  assert.equal(outcome.hiddenBefore, true, 'window was hidden before the second launch')
  assert.equal(outcome.visible, true, 'running app brought its window forward')
  // Check before opening it here: a reader may create its own side files.
  const files = await readdir(path.dirname(databaseOf(data)))
  assert.ok(!files.includes('library.sqlite-wal'), `clean close leaves no WAL: ${files}`)
  assert.equal(inspectLibrary(data).formatVersion, migrations.length)
  const device = JSON.parse(await readFile(path.join(data, 'device.json'), 'utf8'))
  assert.match(device.deviceId, /^[0-9a-f-]{36}$/)
  console.log(`PASS desktop single-instance and database close: ${data}`)
}
// Node can exit while an unresolved promise is the only work left.
process.exitCode = 1
main().then(
  (exitCode) => {
    process.exitCode = exitCode
  },
  (error) => console.error(error)
)
