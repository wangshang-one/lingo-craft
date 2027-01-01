import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import {
  appendFile,
  copyFile,
  cp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import electron from 'electron'
import { answers, connect, poll, targets } from './preview-client'

const electronExecutable = electron as unknown as string
const shortcutName = 'Lingo Craft Preview.lnk'
// The name before; the installed program has it now (0137).
const oldShortcutName = 'Lingo Craft.lnk'

function replaceOnce(source: string, before: string, after: string): string {
  assert.equal(source.split(before).length, 2, `Test injection must match exactly once: ${before}`)
  return source.replace(before, after)
}

async function run(): Promise<void> {
  if (process.platform !== 'win32')
    throw new Error('Preview lifecycle suite currently targets Windows')
  const repo = process.cwd()
  const root = path.join(repo, '.test-output', `preview-${Date.now()}`)
  const project = path.join(root, 'project 中文 & launch')
  await mkdir(project, { recursive: true })
  for (const name of ['src', 'config', 'package.json', 'tsconfig.json', 'electron.vite.config.ts'])
    await cp(path.join(repo, name), path.join(project, name), { recursive: true })
  await mkdir(path.join(project, 'scripts'))
  const launcher = await readFile('scripts/preview-launcher.cjs', 'utf8')
  // The test copy's "desktop" shortcut goes to a test folder, never the real desktop.
  const desktop = path.join(root, 'desktop')
  await mkdir(desktop)
  // Capture dialogs only in the test copy, so failure cases never block on UI.
  await writeFile(
    path.join(project, 'scripts/preview-launcher.cjs'),
    replaceOnce(
      replaceOnce(
        replaceOnce(
          launcher,
          "keepShortcut(app.getPath('desktop'))",
          `keepShortcut(${JSON.stringify(desktop)})`
        ),
        'dialog.showErrorBox(title, message)',
        "appendFileSync(path.join(root, '.launcher-notifications'), message + '\\n', 'utf8')"
      ),
      'logPath = path.join(logDirectory, name)',
      "logPath = path.join(logDirectory, name); appendFileSync(path.join(root, '.launcher-' + process.env.LINGO_CRAFT_TEST_ATTEMPT), name + '\\n', 'utf8')"
    )
  )
  // Preflight checks an actual installed CLI; dependencies still resolve through
  // the repository's ancestor node_modules without symlinks or a second install.
  await cp('node_modules/electron-vite', path.join(project, 'node_modules/electron-vite'), {
    recursive: true
  })

  async function freePort(): Promise<number> {
    const server = createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const port = address.port
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    )
    return port
  }
  const port = await freePort()
  const debugPort = await freePort()
  const origin = `http://localhost:${port}`
  const userData = path.join(project, '.user-data')
  const fixture = path.join(root, 'fixture')
  await mkdir(userData)
  await mkdir(fixture)
  await writeFile(path.join(fixture, 'preview.pdf'), '%PDF-1.4\npreview fixture\n')
  await writeFile(path.join(fixture, 'preview.mp3'), '')
  // One folder (0136): the chosen folder says which library it is, and this computer keeps the choice.
  const library = randomUUID()
  await mkdir(path.join(fixture, 'Lingo Craft'))
  await writeFile(
    path.join(fixture, 'Lingo Craft', 'vault.json'),
    JSON.stringify({ layout: 2, library })
  )
  await writeFile(
    path.join(userData, 'folder.json'),
    JSON.stringify({ format: 2, root: fixture, library, former: [] })
  )
  // Instrument only this disposable source copy, including hidden windows and userData.
  const entry = path.join(project, 'src/main/index.ts')
  await writeFile(
    entry,
    replaceOnce(
      replaceOnce(
        replaceOnce(
          replaceOnce(
            await readFile(entry, 'utf8'),
            'argv: process.argv,',
            "argv: ['--user-data-dir=' + path.resolve('.user-data')],"
          ),
          "appData: app.getPath('appData'),",
          "appData: path.resolve('.user-data'),"
        ),
        "import { app } from 'electron'",
        "import { app } from 'electron'\nimport { appendFileSync } from 'node:fs'\napp.disableHardwareAcceleration()\napp.on('browser-window-created', (_event, window) => { let recorded = false; const record = () => { if (!recorded) { recorded = true; appendFileSync(path.resolve('.close-intents'), 'closed\\n') } }; window.once('close', record); window.once('closed', record) })"
      ),
      '.then(() => startDesktop())',
      '.then(async () => { const window = await startDesktop({ show: process.env.LINGO_CRAFT_TEST_VISIBLE === "1" }); window.webContents.setBackgroundThrottling(false); window.webContents.on("console-message", event => { if (event.message === "__lingo-craft_preview_close__") window.close() }) })'
    )
  )
  const isolatedEntry = await readFile(entry, 'utf8')
  assert.doesNotMatch(isolatedEntry, /app.getPath\('appData'\)/)
  assert.match(isolatedEntry, /app.setPath\('sessionData', userData\)/)
  const config = path.join(project, 'config/vite/dev-preview.ts')
  const originalConfig = await readFile(config, 'utf8')
  assert.match(originalConfig, /host: 'localhost', port: 5173, strictPort: true/)
  await writeFile(config, originalConfig.replace('port: 5173', `port: ${port}`))

  const env = { ...process.env }
  for (const key of [
    'ELECTRON_RUN_AS_NODE',
    'ELECTRON_RENDERER_URL',
    'ELECTRON_CLI_ARGS',
    'REMOTE_DEBUGGING_PORT'
  ])
    delete env[key]
  env.REMOTE_DEBUGGING_PORT = String(debugPort)
  env.LINGO_CRAFT_TEST_VISIBLE = '0'
  // The hidden entry must clear these inherited values just like the old .cmd.
  env.ELECTRON_RUN_AS_NODE = '1'
  env.ELECTRON_RENDERER_URL = 'http://invalid-preview.invalid/'
  interface PreviewSession {
    child: ReturnType<typeof spawn>
    label: string
    exit: Promise<{ code: number | null; signal: string | null }>
    readonly exited: boolean
    readonly output: string
  }
  const sessions: PreviewSession[] = []
  function start(
    label: string,
    overrides: NodeJS.ProcessEnv = {},
    launcherArgs: string[] = []
  ): PreviewSession {
    // Same as start-preview.cmd / the desktop shortcut: the project's electron.exe
    // runs the launcher script (no Windows Script Host).
    const child = spawn(
      electronExecutable,
      [path.join(project, 'scripts/preview-launcher.cjs'), ...launcherArgs],
      {
        cwd: project,
        env: { ...env, LINGO_CRAFT_TEST_ATTEMPT: label, ...overrides },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    let output = ''
    let exited = false
    const exit = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (code, signal) => {
        exited = true
        resolve({ code, signal })
      })
    })
    child.stdout.on('data', (chunk) => {
      output += chunk
    })
    child.stderr.on('data', (chunk) => {
      output += chunk
    })
    const session = {
      child,
      label,
      exit,
      get exited() {
        return exited
      },
      get output() {
        try {
          const file = readFileSync(path.join(project, `.launcher-${label}`), 'utf8').trim()
          return (
            output + readFileSync(path.join(project, '.test-output/preview-logs', file), 'utf8')
          )
        } catch {
          return output
        }
      }
    }
    sessions.push(session)
    return session
  }
  type Client = Awaited<ReturnType<typeof connect>>
  let client: Client | undefined
  async function page(previousId?: string) {
    client?.close()
    client = undefined
    const target = await poll(async () => {
      const candidate = (await targets(debugPort)).find(
        (item) => item.type === 'page' && item.url === `${origin}/` && item.id !== previousId
      )
      if (!candidate) return undefined
      const connection = await connect(candidate)
      try {
        if (
          !(await connection.evaluate(
            '!!document.querySelector(".toolbar input") && !!window.library'
          ))
        ) {
          connection.close()
          return undefined
        }
        client = connection
        assert.equal(client.errors.length, 0, 'No errors in the new development window')
        return candidate
      } catch (error) {
        connection.close()
        throw error
      }
    }, 'isolated Electron page')
    assert.ok(target)
    return target
  }
  async function stopped(session: ReturnType<typeof start>) {
    await poll(() => session.exited, 'watch host stopped', 10_000)
    assert.deepEqual(await session.exit, { code: 0, signal: null })
    await poll(async () => {
      try {
        await answers(origin)
        return false
      } catch {
        return true
      }
    }, 'Vite server stopped')
    await poll(async () => {
      try {
        await targets(debugPort)
        return false
      } catch {
        return true
      }
    }, 'Electron stopped')
    const before = session.output
    await appendFile(path.join(project, 'src/main/bootstrap.ts'), '\n// Save after user close.\n')
    await delay(750)
    assert.equal(session.output, before, 'Saving after close must not reopen a preview')
  }
  const checks: string[] = []
  async function auditWindows(
    session: PreviewSession
  ): Promise<{ name: string; visibleWindow: boolean }[]> {
    const audit = await new Promise<string>((resolve, reject) =>
      execFile(
        path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          path.join(repo, 'tests/desktop/preview-windows.ps1'),
          '-RootProcessId',
          String(session.child.pid)
        ],
        { windowsHide: true },
        (error, stdout, stderr) =>
          error ? reject(new Error(stderr, { cause: error })) : resolve(stdout)
      )
    )
    await writeFile(path.join(root, `${session.label}-processes.json`), audit)
    return JSON.parse(audit)
  }
  async function killSession(session: PreviewSession): Promise<void> {
    if (session.exited || !session.child.pid) return
    // Terminate only this test-owned process tree, including Electron children.
    await new Promise<void>((resolve) =>
      execFile(
        'taskkill.exe',
        ['/PID', String(session.child.pid), '/T', '/F'],
        { windowsHide: true },
        () => resolve()
      )
    )
  }
  // Only Electron writes shortcuts: a small program of the test, with a profile of its own.
  async function writeShortcuts(
    files: string[],
    details: { target: string; args: string; cwd?: string; description?: string }
  ) {
    const script = path.join(root, 'write-shortcuts.cjs')
    await writeFile(
      script,
      `const { app, shell } = require('electron')
const { files, ...details } = JSON.parse(process.env.LINGO_CRAFT_TEST_SHORTCUTS)
let written = false
try {
  written = files.every((file) => shell.writeShortcutLink(file, details))
} catch (error) { console.error(error) }
app.exit(written ? 0 : 1)
`
    )
    const own = { ...process.env }
    delete own.ELECTRON_RUN_AS_NODE
    own.LINGO_CRAFT_TEST_SHORTCUTS = JSON.stringify({ files, ...details })
    await new Promise<void>((resolve, reject) =>
      execFile(
        electronExecutable,
        [script, '--user-data-dir=' + path.join(root, 'shortcut-profile')],
        { env: own, windowsHide: true, timeout: 30_000 },
        (error, _stdout, stderr) =>
          error ? reject(new Error(stderr, { cause: error })) : resolve()
      )
    )
  }
  async function refreshShortcuts(label: string, code = 0) {
    const refresh = start(label, { PATH: path.join(root, 'no-tools') }, ['--shortcuts-only'])
    await poll(() => refresh.exited, label + ' exits')
    assert.equal((await refresh.exit).code, code, refresh.output)
    return refresh.output
  }
  const folders = [project, desktop]
  const launcherFile = path.join(project, 'scripts/preview-launcher.cjs')
  const description = 'Lingo Craft 开发预览'
  const ours = {
    target: electronExecutable,
    args: '"' + launcherFile + '"',
    cwd: project,
    description
  }
  const otherProgram = path.join(root, 'Other program.exe')
  async function verifyNewName() {
    const files = folders.map((folder) => path.join(folder, shortcutName))
    const contents = () => Promise.all(files.map((file) => readFile(file)))
    // Without the letter of the drive, which is written in either case.
    const leadsHere = Buffer.from(launcherFile.slice(1), 'utf16le')
    // Neither the program nor the launcher of a source tree that was moved is there any more.
    const moved = path.join(root, 'gone', 'moved source tree')
    const layout = {
      target: path.join(moved, path.relative(project, electronExecutable)),
      args: '"' + path.join(moved, 'scripts/preview-launcher.cjs') + '"',
      cwd: moved
    }
    await writeShortcuts(files, { ...layout, description })
    for (const link of await contents()) assert.equal(link.includes(leadsHere), false)
    await refreshShortcuts('shortcuts-of-a-moved-source-tree')
    for (const link of await contents()) assert.ok(link.includes(leadsHere))

    async function stays(label: string) {
      const output = await refreshShortcuts('foreign-' + label, 1)
      for (const folder of folders)
        assert.ok(output.includes('Shortcut not set: ' + folder), label + ': ' + output)
    }
    const foreign: [string, () => Promise<unknown>][] = [
      ['link', () => writeShortcuts(files, { target: otherProgram, args: '' })],
      [
        'other-program-with-this-launcher',
        () => writeShortcuts(files, { ...ours, target: otherProgram })
      ],
      [
        'link-to-another-script',
        () =>
          writeShortcuts(files, {
            ...ours,
            args: '"' + path.join(project, 'scripts/other-preview-launcher.cjs') + '"'
          })
      ],
      [
        'link-to-a-longer-name',
        () => writeShortcuts(files, { ...ours, args: '"' + launcherFile + ' other-program.cjs"' })
      ],
      ['link-of-another-project-laid-out-alike', () => writeShortcuts(files, layout)],
      [
        'link-with-an-option-before-another-script',
        () =>
          writeShortcuts(files, {
            ...ours,
            args: '--log-file=' + launcherFile.replaceAll(' ', '') + ' C:\\Other\\main.js'
          })
      ],
      ['file', () => Promise.all(files.map((file) => writeFile(file, 'not a shortcut')))]
    ]
    for (const [label, make] of foreign) {
      await make()
      const before = await contents()
      await stays(label)
      assert.deepEqual(await contents(), before, label)
    }
    for (const file of files) {
      await rm(file)
      await mkdir(file)
      await writeFile(path.join(file, 'kept.txt'), 'kept')
    }
    await stays('folder')
    for (const file of files) {
      assert.deepEqual(await readdir(file), ['kept.txt'])
      assert.equal(await readFile(path.join(file, 'kept.txt'), 'utf8'), 'kept')
      await rm(file, { recursive: true })
    }
    await refreshShortcuts('missing-in-both-folders')
    for (const link of await contents()) assert.ok(link.includes(leadsHere))
  }
  async function verifyOldName() {
    for (const folder of folders)
      await copyFile(path.join(folder, shortcutName), path.join(folder, oldShortcutName))
    await refreshShortcuts('old-shortcuts-of-this-launcher')
    for (const folder of folders) {
      assert.equal(existsSync(path.join(folder, oldShortcutName)), false, 'ours goes in ' + folder)
      assert.ok(existsSync(path.join(folder, shortcutName)))
    }
    const files = folders.map((folder) => path.join(folder, oldShortcutName))
    const foreign: [string, () => Promise<unknown>][] = [
      ['another-target', () => writeShortcuts(files, { ...ours, target: otherProgram })],
      ['no-arguments', () => writeShortcuts(files, { ...ours, args: '' })],
      [
        'other-arguments',
        () => writeShortcuts(files, { ...ours, args: ours.args + ' --shortcuts-only' })
      ],
      ['no-shortcut', () => Promise.all(files.map((file) => writeFile(file, 'not a shortcut')))]
    ]
    for (const [label, make] of foreign) {
      await make()
      const before = await Promise.all(files.map((file) => readFile(file)))
      await refreshShortcuts('old-shortcuts-' + label)
      assert.deepEqual(await Promise.all(files.map((file) => readFile(file))), before, label)
    }
  }
  const watchdog = setTimeout(() => {
    for (const session of sessions) void killSession(session)
  }, 240_000)
  try {
    const first = start('initial')
    let target = await page()
    // 2026-11-16: shortcuts in the project folder and on the desktop start the
    // launcher directly (no console window).
    for (const folder of [project, desktop]) {
      assert.ok(existsSync(path.join(folder, shortcutName)), `shortcut in ${folder}`)
      assert.ok(first.output.includes('Shortcut ready: ' + path.join(folder, shortcutName)))
      assert.equal(existsSync(path.join(folder, oldShortcutName)), false)
    }
    checks.push('shortcuts-in-project-and-on-desktop')
    const desktopShortcut = path.join(desktop, shortcutName)
    const projectShortcut = path.join(project, shortcutName)
    const untouched = await readFile(projectShortcut)
    await rename(desktopShortcut, desktopShortcut + '.before-refresh')
    const refresh = start('shortcuts-only', { PATH: path.join(root, 'no-tools') }, [
      '--shortcuts-only'
    ])
    await poll(() => refresh.exited, 'shortcut refresh exits')
    assert.equal((await refresh.exit).code, 0, refresh.output)
    assert.ok(existsSync(desktopShortcut))
    assert.deepEqual(await readFile(projectShortcut), untouched)
    await writeFile(otherProgram, 'never executed')
    await verifyNewName()
    assert.equal((await targets(debugPort)).filter((item) => item.type === 'page').length, 1)
    assert.equal(await client!.evaluate('!!document.querySelector(".library-page")'), true)
    checks.push('shortcut-refresh-renews-only-missing-links-and-links-to-a-launcher')
    await verifyOldName()
    checks.push('old-shortcut-goes-only-when-it-leads-to-this-launcher')
    const processes = await auditWindows(first)
    assert.ok(processes.some((item) => item.name === 'node.exe'))
    assert.ok(processes.some((item) => item.name === 'electron.exe'))
    assert.equal(
      processes.some((item) => item.visibleWindow),
      false
    )
    checks.push('electron-launcher-has-no-visible-console-in-owned-process-tree')
    assert.deepEqual(
      await client!.evaluate(
        '(async () => { const { root, library } = await window.folder.status(); return [root, library] })()'
      ),
      [fixture, library],
      'Preview reads only its isolated library fixture'
    )
    assert.deepEqual(
      await client!.evaluate('window.library.current()'),
      { ok: true, library: { files: [] } },
      'originals beside the isolated library are present only after import'
    )
    checks.push('preview-uses-isolated-user-and-session-data')
    assert.equal(client!.errors.length, 0, 'No startup renderer/CSP errors')
    const policy = await client!.evaluate<string>(
      'document.querySelector(\'meta[http-equiv="Content-Security-Policy"]\').content'
    )
    assert.match(policy, /script-src 'self' 'nonce-[A-Za-z0-9+/=]+'/)
    assert.doesNotMatch(
      policy.split(';').find((part) => part.includes('script-src'))!,
      /unsafe-inline|unsafe-eval/
    )
    assert.equal(await client!.evaluate('typeof window.$RefreshReg$'), 'function')
    assert.equal(await client!.evaluate(`Array.from(document.scripts).every(s => !!s.nonce)`), true)
    assert.equal(await client!.evaluate('typeof window.require'), 'undefined')
    checks.push('nonce-authorized-refresh-preamble-without-startup-CSP-errors')
    // Negative check: nonce authorization must not allow arbitrary inline scripts.
    await client!.evaluate(
      `(() => { const s = document.createElement('script'); s.textContent = 'window.__unauthorizedInline = true'; document.head.append(s); return true })()`
    )
    assert.equal(await client!.evaluate('window.__unauthorizedInline === undefined'), true)
    checks.push('unauthorized-inline-script-still-blocked')

    await client!.evaluate(`(() => {
    window.__previewDocument = document.documentElement;
    window.__previewInput = document.querySelector('.toolbar input');
    const input = window.__previewInput;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'preview');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-filter="pdf"]').click();
    return true;
  })()`)
    async function retained() {
      assert.equal(
        await client!.evaluate(`window.__previewDocument === document.documentElement &&
      window.__previewInput === document.querySelector('.toolbar input') &&
      document.querySelector('.toolbar input').value === 'preview' &&
      document.querySelector('[data-filter="pdf"]').getAttribute('aria-checked') === 'true'`),
        true
      )
    }
    const css = path.join(project, 'src/renderer/src/style.css')
    await appendFile(css, '\n:root { --preview-test-revision: saved; }\n')
    await poll(
      () =>
        client!.evaluate(
          'getComputedStyle(document.documentElement).getPropertyValue("--preview-test-revision").trim() === "saved"'
        ),
      'CSS HMR'
    )
    await retained()
    checks.push('CSS-update-retains-DOM-query-and-filter')
    const component = path.join(project, 'src/renderer/src/features/library/LibraryPage.tsx')
    const original = await readFile(component, 'utf8')
    const revision = original
      .replace('className="library-page"', 'className="library-page" data-preview-revision="1"')
      .replace("title={t('library')}", "title={'Preview: ' + t('library')}")
    assert.notEqual(revision, original, 'The refresh probe must change the current page')
    assert.match(revision, /title=\{'Preview: '/)
    await writeFile(component, revision)
    await poll(
      () =>
        client!.evaluate(
          'document.querySelector("[data-preview-revision] h1")?.textContent.startsWith("Preview: ")'
        ),
      'React Fast Refresh'
    )
    await retained()
    checks.push('React-text-update-retains-DOM-query-and-filter')
    await writeFile(component, `${revision}\nconst syntaxError = ;\n`)
    await poll(
      () => client!.evaluate('!!document.querySelector("vite-error-overlay")'),
      'syntax error overlay'
    )
    await writeFile(component, revision.replace('revision="1"', 'revision="2"'))
    await poll(
      () =>
        client!.evaluate(
          `!document.querySelector('vite-error-overlay') && document.querySelector('[data-preview-revision="2"]') !== null`
        ),
      'repair recovers'
    )
    await retained()
    checks.push('renderer-syntax-error-repair-recovers-with-state')

    const beforeReload = await client!.evaluate<number>('performance.timeOrigin')
    await appendFile(path.join(project, 'src/preload/index.ts'), '\n// Preload rebuild probe.\n')
    await poll(
      () =>
        client!.evaluate(
          `performance.timeOrigin !== ${beforeReload} && !!window.library && !!document.querySelector('.toolbar input')`
        ),
      'preload reload'
    )
    checks.push('preload-save-reloads-page-and-preserves-bridge')
    assert.equal(
      client!.errors.filter((message) => message.includes('Content Security Policy')).length,
      1,
      'Only the intentional inline-script rejection is expected'
    )
    assert.ok(
      client!.errors.every(
        (message) =>
          message.includes('Content Security Policy') || message.includes('status of 500')
      ),
      'No other renderer errors'
    )
    assert.match(first.output, /reloading electron renderer/)
    await client!.evaluate(`location.assign(${JSON.stringify(`${origin}/blocked-navigation`)})`)
    await delay(150)
    assert.equal(await client!.evaluate('location.href'), `${origin}/`)
    checks.push('development-navigation-to-other-URLs-still-blocked')
    client!.close()
    const main = path.join(project, 'src/main/bootstrap.ts')
    await appendFile(main, '\n// Main rebuild 1.\n')
    await delay(120)
    await appendFile(main, '\n// Main rebuild 2.\n')
    target = await page(target.id)
    await delay(750)
    // Reconnect to the final window if successive saves caused two builds.
    target = await page()
    assert.match(first.output, /restarting electron app/)
    checks.push('consecutive-main-saves-restart-active-preview')

    const duplicate = start('duplicate')
    await poll(() => duplicate.exited, 'duplicate exits')
    assert.notEqual((await duplicate.exit).code, 0)
    assert.match(duplicate.output, /already in use|EADDRINUSE/)
    assert.equal((await targets(debugPort)).filter((item) => item.type === 'page').length, 1)
    assert.equal(await client!.evaluate('!!document.querySelector(".library-page")'), true)
    checks.push('duplicate-start-fails-without-replacing-active-window-or-port')
    client!.closeWindow()
    await stopped(first)
    checks.push('manual-close-stops-watch-and-save-does-not-reopen')

    // A non-Electron owner must also be left untouched on startup failure.
    const blocker = createServer()
    await new Promise<void>((resolve) => blocker.listen(port, 'localhost', resolve))
    try {
      const occupied = start('occupied-port')
      await poll(() => occupied.exited, 'occupied port exits')
      assert.notEqual((await occupied.exit).code, 0)
      assert.match(occupied.output, /already in use|EADDRINUSE/)
      assert.equal(blocker.listening, true)
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()))
    }
    checks.push('occupied-port-failure-preserves-unrelated-owner')

    for (const milliseconds of [0, 40, 150]) {
      const session = start(`close-during-rebuild-${milliseconds}`)
      await page()
      await appendFile(main, `\n// Close/rebuild overlap ${milliseconds}.\n`)
      await delay(milliseconds)
      // Confirm that a real close event reached Electron. The old CDP target
      // can already be gone at 40ms; retry only a request that never arrived.
      const intentFile = path.join(project, '.close-intents')
      const before = (await readFile(intentFile, 'utf8').catch(() => '')).length
      await poll(async () => {
        try {
          client!.closeWindow()
        } catch {
          await page()
          client!.closeWindow()
        }
        await delay(100)
        if ((await readFile(intentFile, 'utf8').catch(() => '')).length > before) return true
        if (!session.exited) await page()
        return false
      }, 'user close reached Electron')
      await stopped(session)
    }
    checks.push('close-during-rebuild-at-0-40-150ms-stops-session')
    const reopened = start('manual-reopen', { LINGO_CRAFT_TEST_VISIBLE: '1' })
    await page()
    const visible = await auditWindows(reopened)
    assert.equal(
      visible.some((item) => item.visibleWindow && item.name !== 'electron.exe'),
      false
    )
    assert.equal(
      visible.some((item) => item.visibleWindow && item.name === 'electron.exe'),
      true
    )
    assert.equal(
      await client!.evaluate(`!!document.querySelector('[data-preview-revision="2"]')`),
      true
    )
    client!.closeWindow(false)
    await stopped(reopened)
    checks.push('manual-reopen-after-stop-and-failure-loads-latest-source-and-renderer-close-stops')
    checks.push('hidden-launcher-still-opens-visible-Electron-main-window')
    const installedCli = path.join(project, 'node_modules/electron-vite')
    await rename(installedCli, `${installedCli}-disabled`)
    const missingDependencies = start('missing-dependencies')
    await poll(() => missingDependencies.exited, 'missing dependency failure')
    assert.notEqual((await missingDependencies.exit).code, 0)
    assert.match(missingDependencies.output, /Dependencies are missing/)
    await rename(`${installedCli}-disabled`, installedCli)
    const missingTools = start('missing-tools', { PATH: path.join(root, 'no-tools') })
    await poll(() => missingTools.exited, 'missing tools failure')
    assert.notEqual((await missingTools.exit).code, 0)
    assert.match(missingTools.output, /Node.js is missing/)
    const notifications = await readFile(path.join(project, '.launcher-notifications'), 'utf8')
    assert.match(notifications, /Development process exit code: 1/)
    assert.ok(notifications.includes('preview-logs'))
    assert.match(notifications, /Dependencies are missing/)
    assert.match(notifications, /Node.js is missing/)
    checks.push('hidden-launcher-captures-failure-notifications-and-per-attempt-logs')
    await writeFile(
      path.join(root, 'checks.json'),
      JSON.stringify(
        {
          passed: true,
          platform: process.platform,
          origin,
          checks,
          limitations: [
            'macOS not tested',
            'Fast Refresh may remount mixed-export or changed-hook boundaries'
          ]
        },
        null,
        2
      )
    )
    console.log(`Preview workflow passed: ${path.relative(repo, root)}`)
  } catch (error) {
    if (client) {
      await writeFile(
        path.join(root, 'failure.json'),
        JSON.stringify(
          {
            checks,
            errors: client.errors,
            page: await client
              .evaluate(
                `({ timeOrigin: performance.timeOrigin, bridge: !!window.library, input: !!document.querySelector('.toolbar input'), text: document.body.innerText.slice(0, 1000) })`
              )
              .catch(String)
          },
          null,
          2
        )
      )
    }
    throw error
  } finally {
    clearTimeout(watchdog)
    client?.close()
    for (const session of sessions) {
      await killSession(session)
      await writeFile(path.join(root, `${session.label}.log`), session.output)
    }
  }
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
