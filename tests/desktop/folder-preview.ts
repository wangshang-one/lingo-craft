import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { cp, mkdir, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import electron from 'electron'
import { endChild, endOwn, ownBelow } from './own-processes'
import { LOCALES, START_BY_HAND, saidIn, type Locale } from './patterns'
import { connect, poll, targets } from './preview-client'

// One folder (0136), decision 14, F8: the preview gets its pages back when the program starts
// again. The launcher, the development server and the program are the real ones, in a copy of
// the project; the copy differs only in what a second preview beside the user's needs (ports,
// profile, output folder, no window, no shortcut on the desktop) and in the answers to the
// windows of the system. How the launcher and the program name the request file is not looked at.

type Client = Awaited<ReturnType<typeof connect>>
interface Event {
  readonly pid: number
  readonly kind: 'started' | 'said' | 'not-loaded' | 'holds' | 'kills'
  readonly text?: string
}
interface Preview {
  readonly home: string
  readonly port: number
  readonly debug: number
  readonly locale: Locale
  readonly folder: (name: string) => string
  client?: Client
  process?: ChildProcess
  code?: number | null
}

function replaceOnce(source: string, before: string, after: string): string {
  assert.equal(source.split(before).length, 2, `Test injection must match exactly once: ${before}`)
  return source.replace(before, () => after)
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return address.port
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// What the program of the copy does more than the real one: it tells the test what happens and
// takes the answers of the user from a file.
const HEAD = `import { app, dialog } from 'electron'
import { appendFileSync, open, read, readFileSync } from 'node:fs'
const testHome = process.env.LINGO_CRAFT_TEST_HOME!
const tell = (kind: string, text?: string) =>
  appendFileSync(path.join(testHome, 'events.jsonl'), JSON.stringify({ pid: process.pid, kind, text }) + '\\n')
app.disableHardwareAcceleration()
app.getPreferredSystemLanguages = () => [process.env.LINGO_CRAFT_TEST_LANGUAGE!]
const kill = process.kill.bind(process)
process.kill = (pid, signal) => {
  if (pid === process.pid && signal === 'SIGKILL') tell('kills')
  return kill(pid, signal)
}
const showMessageBox = async (...args: any[]) => {
  tell('said', JSON.stringify(args.at(-1)))
  return { response: args.at(-1).defaultId ?? 0, checkboxChecked: false }
}
dialog.showMessageBox = showMessageBox as typeof dialog.showMessageBox
dialog.showMessageBoxSync = ((...args: any[]) => {
  tell('said', JSON.stringify(args.at(-1)))
  return args.at(-1).defaultId ?? 0
}) as typeof dialog.showMessageBoxSync
dialog.showErrorBox = (title, content) => tell('said', title + ' ' + content)
app.on('browser-window-created', (_event, window) => {
  window.webContents.on('did-fail-load', (_failed, _code, text, url) => tell('not-loaded', text + ' ' + url))
  window.webContents.on('console-message', (event) => {
    if (event.message.startsWith('__said__')) tell('said', event.message.slice(8))
    if (event.message === '__close__') window.close()
    // A call to the disk that does not come back, as with a cloud drive that hangs (decision 8).
    if (event.message.startsWith('__hold__'))
      open(event.message.slice(8), 'r', (error, handle) => {
        if (error) return tell('said', String(error))
        read(handle, Buffer.alloc(1), 0, 1, null, () => undefined)
        tell('holds')
      })
  })
})`

export async function verifyPreview(wrong: string[]): Promise<void> {
  if (process.platform !== 'win32') return console.log('SKIP desktop folder preview: Windows only')
  const repo = process.cwd()
  // By its long name: the watcher of the server fails with a short one (8.3).
  const base = path.join(
    realpathSync.native(os.tmpdir()),
    `lingo-craft-desktop-preview-${randomUUID()}`
  )
  await mkdir(base)
  const project = path.join(base, 'project')
  const dependencies = path.join(base, 'node_modules')
  const notified = path.join(base, 'launcher-notifications.txt')
  const previews: Preview[] = []
  const started: ChildProcess[] = []
  const failed: string[] = []
  let count = 0
  async function check(name: string, run: () => Promise<void>) {
    count++
    try {
      await run()
      console.log(`PASS desktop folder preview: ${name}`)
    } catch (error) {
      failed.push(name)
      console.log(
        `FAIL desktop folder preview: ${name}\n${error instanceof Error ? error.stack : String(error)}`
      )
    }
  }

  async function copyOfTheProject() {
    await mkdir(path.join(project, 'scripts'), { recursive: true })
    for (const name of [
      'src',
      'config',
      'package.json',
      'tsconfig.json',
      'electron.vite.config.ts'
    ])
      await cp(path.join(repo, name), path.join(project, name), { recursive: true })
    // Only read. The tool itself is copied, so that the caches of the server stay in the copy.
    await symlink(path.join(repo, 'node_modules'), dependencies, 'junction')
    await cp(
      path.join(repo, 'node_modules/electron-vite'),
      path.join(project, 'node_modules/electron-vite'),
      { recursive: true }
    )
    const desktop = path.join(base, 'desktop')
    await mkdir(desktop)
    const change = async (file: string, changes: [string, string][]) => {
      const source = (await readFile(path.join(repo, file), 'utf8')).replaceAll('\r\n', '\n')
      const text = changes.reduce((whole, [from, to]) => replaceOnce(whole, from, to), source)
      await writeFile(path.join(project, file), text)
    }
    await change('scripts/preview-launcher.cjs', [
      ["keepShortcut(app.getPath('desktop'))", `keepShortcut(${JSON.stringify(desktop)})`],
      [
        'dialog.showErrorBox(title, message)',
        `appendFileSync(${JSON.stringify(notified)}, process.env.LINGO_CRAFT_TEST_HOME + ' ' + message + '\\n', 'utf8')`
      ]
    ])
    await change('config/vite/dev-preview.ts', [
      [
        'port: 5173, strictPort: true',
        // The packages lie behind a link, outside the copy: beside it only they are served.
        `port: Number(process.env.LINGO_CRAFT_TEST_PORT), strictPort: true, fs: { allow: ${JSON.stringify(
          [project, realpathSync.native(path.join(repo, 'node_modules'))]
        )} }`
      ]
    ])
    // Two previews of one project folder: only their built programs lie apart.
    await change('electron.vite.config.ts', [
      [
        'build: {\n        rollupOptions: {',
        "build: {\n        outDir: process.env.LINGO_CRAFT_TEST_HOME + '/out/main',\n        rollupOptions: {"
      ],
      [
        'preload: {},',
        "preload: { build: { outDir: process.env.LINGO_CRAFT_TEST_HOME + '/out/preload' } },"
      ]
    ])
    await change('src/main/index.ts', [
      ["import { app } from 'electron'", HEAD],
      ['void start({', "tell('started')\nvoid start({"],
      ['argv: process.argv,', "argv: ['--user-data-dir=' + path.join(testHome, 'data')],"],
      ["appData: app.getPath('appData'),", "appData: path.join(testHome, 'data'),"],
      [
        '.then(() => startDesktop())',
        ".then(() => startDesktop({ show: false, pickDirectory: async () => readFileSync(path.join(testHome, 'pick.txt'), 'utf8') }))"
      ]
    ])
    assert.doesNotMatch(
      await readFile(path.join(project, 'src/main/index.ts'), 'utf8'),
      /getPath\('appData'\)/
    )
  }

  async function preview(name: string, locale: Locale = 'zh-CN'): Promise<Preview> {
    const home = path.join(base, name)
    await mkdir(path.join(home, 'data'), { recursive: true })
    const made: Preview = {
      home,
      port: await freePort(),
      debug: await freePort(),
      locale,
      folder: (folder) => path.join(home, folder)
    }
    previews.push(made)
    return made
  }
  const events = (of: Preview): Event[] => {
    const file = path.join(of.home, 'events.jsonl')
    if (!existsSync(file)) return []
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  }
  const starts = (of: Preview) => events(of).filter((event) => event.kind === 'started')
  const output = (of: Preview) => readFileSync(path.join(of.home, 'output.txt'), 'utf8')

  // As the shortcut does, or as `npm run dev` in a terminal.
  function start(of: Preview, by: 'launcher' | 'terminal' = 'launcher') {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LINGO_CRAFT_TEST_HOME: of.home,
      LINGO_CRAFT_TEST_LANGUAGE: of.locale,
      LINGO_CRAFT_TEST_PORT: String(of.port),
      REMOTE_DEBUGGING_PORT: String(of.debug),
      ELECTRON_ENTRY: path.join(of.home, 'out/main/index.js')
    }
    for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'ELECTRON_CLI_ARGS'])
      delete env[key]
    const log = openSync(path.join(of.home, 'output.txt'), 'a')
    const child = spawn(
      by === 'launcher' ? (electron as unknown as string) : process.execPath,
      by === 'launcher'
        ? [path.join(project, 'scripts/preview-launcher.cjs')]
        : [path.join(project, 'node_modules/electron-vite/bin/electron-vite.js'), 'dev', '--watch'],
      { cwd: project, env, windowsHide: true, stdio: ['ignore', log, log] }
    )
    closeSync(log)
    started.push(child)
    of.process = child
    of.code = undefined
    child.once('exit', (code) => {
      if (of.process === child) of.code = code
    })
  }
  // Only programs that this test has started: the child while it lives, and the programs that it
  // started, each by its number and by the folder of this run in its command line.
  async function stop(of: Preview) {
    of.client?.close()
    of.client = undefined
    if (of.process && of.code === undefined) {
      // The development server and the program below the launcher have no window to close.
      const below = await ownBelow(of.process.pid!, base)
      await endChild(of.process)
      for (const pid of below) await endOwn(pid, base)
    }
    for (const { pid } of starts(of)) if (alive(pid)) await endOwn(pid, of.home)
    of.process = undefined
  }

  // The window with its pages: they are drawn, and the bridge to the program answers.
  async function pages(of: Preview, after: number, what: string, ms = 60_000) {
    of.client?.close()
    of.client = undefined
    let quietSince = 0
    const deadline = Date.now() + ms
    let last = ''
    while (Date.now() < deadline) {
      if (starts(of).length > after)
        try {
          const target = (await targets(of.debug)).find(
            (item) => item.type === 'page' && item.url.startsWith(`http://localhost:${of.port}/`)
          )
          if (target) {
            const client = await connect(target)
            try {
              const status = await client.evaluate<{ root: string | null } | null>(
                "document.querySelector('[data-settings-folder],[data-folder-choose]') && window.folder ? window.folder.status() : null"
              )
              if (status) {
                of.client = client
                return status
              }
            } catch (error) {
              last = String(error)
            }
            client.close()
          }
        } catch (error) {
          last = String(error)
        }
      // Nobody is left who could still bring them.
      const over = of.code !== undefined && starts(of).every(({ pid }) => !alive(pid))
      quietSince = over ? quietSince || Date.now() : 0
      if (quietSince && Date.now() - quietSince > 12_000) break
      await delay(150)
    }
    const lately = starts(of).slice(after)
    throw new Error(
      `${what}: the preview has no pages. Programs started since: ${lately.length}; the launcher ` +
        `${of.code === undefined ? 'still runs' : `has ended with ${of.code}`}; not loaded: ` +
        `${
          events(of)
            .filter((event) => event.kind === 'not-loaded')
            .map((event) => event.text)
            .slice(-2)
            .join(', ') || 'nothing told'
        }; ${last}`
    )
  }
  // Every case has a preview that runs, also when an earlier one was red.
  async function running(of: Preview) {
    if (of.client && of.code === undefined) {
      const answers = await of.client.evaluate('!!window.folder').catch(() => false)
      if (answers) return
    }
    await stop(of)
    const before = starts(of).length
    start(of)
    try {
      await pages(of, before, 'The first start')
    } catch (error) {
      throw new Error(`${String(error)}\n${output(of).slice(-1500)}`, { cause: error })
    }
  }
  const press = async (of: Preview, selector: string) => {
    const element = `document.querySelector(${JSON.stringify(selector)})`
    await poll(() => of.client!.evaluate(`!!${element} && !${element}.disabled`), selector, 15_000)
    await of.client!.evaluate(`${element}.click()`)
  }
  // The user chooses a folder up to the last click. Everything that is shown from then on is kept.
  async function choice(of: Preview, name: string) {
    const folder = of.folder(name)
    await mkdir(folder, { recursive: true })
    await writeFile(path.join(of.home, 'pick.txt'), folder)
    await delay(500)
    if (await of.client!.evaluate("!!document.querySelector('[data-folder-notice]')"))
      await press(of, '[data-folder-dismiss]')
    if (await of.client!.evaluate("!!document.querySelector('[data-settings-folder]')"))
      await press(of, '[data-settings-folder]')
    await press(of, '[data-folder-choose]')
    await poll(
      () => of.client!.evaluate("!!document.querySelector('[data-folder-start]')"),
      'the question about the folder',
      15_000
    )
    await of.client!.evaluate(
      `(() => { const say = () => console.info('__said__' + document.body.innerText); say(); new MutationObserver(say).observe(document.body, { childList: true, subtree: true, characterData: true }) })()`
    )
    return folder
  }
  const decide = (of: Preview) => press(of, '[data-folder-start]')
  // Chooses the folder and waits until the preview is there again with it.
  async function change(of: Preview, name: string, before?: () => Promise<void>) {
    const folder = await choice(of, name)
    await before?.()
    const already = starts(of).length
    await decide(of)
    return async () => {
      const status = await pages(of, already, `After the choice of ${name}`)
      assert.equal(status.root, folder, 'the folder just chosen')
      assert.equal(starts(of).length, already + 1, 'one program was started, not more')
    }
  }
  async function closes(of: Preview, notifiedBefore: number) {
    const already = starts(of).length
    await of.client!.evaluate("void setTimeout(() => console.info('__close__'), 50)")
    await poll(() => of.code !== undefined, 'the launcher ends with the program', 30_000)
    assert.equal(of.code, 0, output(of).slice(-1500))
    await delay(4000)
    assert.equal(starts(of).length, already, 'a program closed by the user stays closed')
    assert.equal(told().length, notifiedBefore, told().slice(notifiedBefore))
  }
  const told = () => (existsSync(notified) ? readFileSync(notified, 'utf8') : '')

  try {
    await copyOfTheProject()
    const [one, two] = [await preview('one'), await preview('two')]
    await check('W9: the pages are there again after the choice of a folder', async () => {
      await running(one)
      await (
        await change(one, 'first')
      )()
    })
    await check('W9: and again after the next choice, twice in a row', async () => {
      await running(one)
      await (
        await change(one, 'second')
      )()
      await (
        await change(one, 'third')
      )()
    })
    await check('W9: also when the program has to kill itself for a disk that hangs', async () => {
      await running(one)
      const name = `\\\\.\\pipe\\lingo-craft-test-${randomUUID()}`
      const pipe = createServer((socket) => socket.on('error', () => undefined))
      await new Promise<void>((resolve) => pipe.listen(name, resolve))
      try {
        const killed = starts(one).at(-1)!.pid
        const back = await change(one, 'held', async () => {
          await one.client!.evaluate(`console.info(${JSON.stringify(`__hold__${name}`)})`)
          await poll(() => events(one).some((event) => event.kind === 'holds'), 'the held call')
        })
        await back()
        assert.ok(!alive(killed), 'the program that hung is gone')
        assert.ok(
          events(one).some((event) => event.pid === killed && event.kind === 'kills'),
          'it has killed itself: the case is the one meant'
        )
      } finally {
        await new Promise<void>((resolve) => {
          pipe.close(() => resolve())
          pipe.unref()
          setTimeout(resolve, 1000)
        })
      }
    })
    await check('W9: two previews that start again at once each get their own', async () => {
      await running(one)
      await running(two)
      const back = await Promise.all([change(one, 'at-once'), change(two, 'at-once')])
      const results = await Promise.allSettled(back.map((wait) => wait()))
      const reasons = results.flatMap((result) =>
        result.status === 'rejected' ? [String(result.reason)] : []
      )
      assert.equal(reasons.length, 0, reasons.join('\n'))
    })
    await check('W9: one starts again while the other is closed: that stays closed', async () => {
      await running(one)
      await running(two)
      const before = told().length
      const [back] = await Promise.all([change(one, 'beside'), closes(two, before)])
      await back()
    })
    await check('W9: a preview that is closed after a restart does not start again', async () => {
      await running(one)
      await closes(one, told().length)
    })

    // V20: the server hands out the copy and the packages, and no other file of this computer.
    await check(
      'the server of the preview gives no file beside the copy and the packages',
      async () => {
        await running(one)
        const inside = path.join(project, 'package.json')
        const outside = path.join(repo, 'package.json')
        const own = path.join(one.home, 'pick.txt')
        await writeFile(own, 'of the user')
        // As a page asks for a module: any other question gets the start page as its answer.
        const get = (file: string) =>
          fetch(`http://localhost:${one.port}/@fs/${file.replaceAll('\\', '/')}?raw`, {
            headers: { 'sec-fetch-dest': 'script' }
          })
        const served = await get(inside)
        assert.equal(served.status, 200, 'the counterpart')
        assert.match(await served.text(), /lingo-craft/)
        for (const file of [outside, own]) {
          const answer = await get(file)
          assert.equal(answer.status, 403, file)
          assert.doesNotMatch(await answer.text(), /of the user|"dependencies"/)
        }
      }
    )

    // In each language of the program: what it says is read by its meaning.
    for (const locale of LOCALES) {
      const terminal = await preview(`terminal-${locale}`, locale)
      let chosen = ''
      let shown = 0
      await check(`W9: without the launcher the program only ends, ${locale}`, async () => {
        start(terminal, 'terminal')
        await pages(terminal, 0, 'The first start')
        chosen = await choice(terminal, 'by-hand')
        shown = output(terminal).length
        await decide(terminal)
        await poll(() => terminal.code !== undefined, 'the development server has ended', 30_000)
        await delay(4000)
        assert.equal(starts(terminal).length, 1, 'a program without its server was started')
      })
      await check(`W9: and says before that it has to be started by hand, ${locale}`, async () => {
        assert.ok(chosen, 'the choice was made')
        const said = events(terminal)
          .filter((event) => event.kind === 'said')
          .map((event) => event.text ?? '')
        const all = [...new Set(said), output(terminal).slice(shown)].join('\n')
        // A window of the system is told as JSON, with its line ends written out.
        assert.ok(
          saidIn(START_BY_HAND[locale], all.replaceAll('\\n', '\n').replaceAll('"', '\n')),
          `nothing says so. The last that was said: ${all.slice(-400)}`
        )
      })
      if (locale === 'zh-CN')
        await check('W9: started by hand it has the folder', async () => {
          assert.ok(chosen, 'the choice was made')
          await stop(terminal)
          const before = starts(terminal).length
          start(terminal, 'terminal')
          const status = await pages(terminal, before, 'The start by hand')
          assert.equal(status.root, chosen)
        })
      await stop(terminal)
    }
  } finally {
    for (const one of previews) await stop(one)
    // The link first and by itself: nothing behind it is ever touched.
    if (existsSync(dependencies)) await unlink(dependencies)
    await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  }
  if (failed.length)
    wrong.push(`Desktop folder preview: ${failed.length} of ${count} failed:\n${failed.join('\n')}`)
  else console.log(`PASS desktop folder preview: ${count} checks`)
}
