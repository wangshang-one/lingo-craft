import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import electron from 'electron'
import { childRun, inTemp, inventory, putFiles, until } from '../update-fixture'
import { endOwn, ownBelow } from './own-processes'
import { runProgram } from './program'

// Run after building: npm exec -- tsx tests/desktop/update-start.ts
// The disposable Electron entry only observes the real app. Startup itself comes from out/.
const probe = `
const { app, shell } = require('electron')
const fs = require('node:fs')
const { writeFileSync } = fs
const { fileURLToPath } = require('node:url')
const { syncBuiltinESMExports } = require('node:module')
const childProcess = require('node:child_process')
const path = require('node:path')
const { built, report, denied, roaming, home, desktop, profile, flag, control } = JSON.parse(process.env.LINGO_CRAFT_START_PROBE)
const switches = process.argv.filter((arg) => arg.startsWith('--user-data-dir='))
if (switches.length !== 1 || switches[0] !== '--user-data-dir=' + profile)
  throw new Error('The trial must use its own user-data-dir')
const electronFolder = path.dirname(process.execPath)
for (const base of [electronFolder, path.dirname(electronFolder)]) {
  if (fs.lstatSync(path.join(base, 'Update.exe'), { throwIfNoEntry: false }))
    throw new Error('The Electron trial must have no adjacent Update.exe')
}
app.disableHardwareAcceleration()
app.setPath('appData', roaming)
app.setPath('home', home)
app.setPath('desktop', desktop)

// Fail closed before loading the built main entry. A caught exception must also fail the trial.
const block = (operation) => {
  writeFileSync(denied, operation)
  throw new Error('Forbidden trial action: ' + operation)
}
const ban = (api, methods, label) => {
  for (const name of methods) {
    if (typeof api[name] === 'function') api[name] = () => block(label + '.' + name)
  }
}
ban(childProcess, ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'], 'child_process')
ban(childProcess.ChildProcess.prototype, ['spawn'], 'ChildProcess')
ban(shell, ['writeShortcutLink', 'openPath', 'openExternal', 'showItemInFolder', 'trashItem', 'moveItemToTrash'], 'shell')
ban(app, ['relaunch', 'setLoginItemSettings', 'setAsDefaultProtocolClient', 'removeAsDefaultProtocolClient'], 'app')
// Setup has no native dependency. Ordinary desktop startup still uses its Windows integration.
if (flag) ban(process, ['dlopen'], 'process')

const writable = (value) => {
  if (typeof value === 'number' || value === undefined) return
  const target = value instanceof URL ? fileURLToPath(value) : String(value)
  const relative = path.relative(home, target)
  if (path.isAbsolute(relative) || relative.split(path.sep)[0] === '..' ||
      ['.lnk', '.url'].includes(path.extname(target).toLowerCase()))
    block('write to ' + target)
}
const guard = (api, name, positions) => {
  const original = api[name]
  if (typeof original !== 'function') return
  api[name] = function (...args) {
    for (const index of positions) writable(args[index])
    return original.apply(this, args)
  }
}
const onePath = ['appendFile', 'chmod', 'chown', 'lchmod', 'lchown', 'lutimes', 'mkdir', 'mkdtemp',
  'mkdtempDisposable', 'rm', 'rmdir', 'truncate', 'unlink', 'utimes', 'writeFile', 'createWriteStream']
const destination = ['copyFile', 'cp']
for (const api of [fs, fs.promises]) {
  ban(api, ['link', 'linkSync', 'symlink', 'symlinkSync'], 'fs')
  for (const suffix of ['', 'Sync']) {
    for (const name of onePath) guard(api, name + suffix, [0])
    guard(api, 'rename' + suffix, [0, 1])
    for (const name of destination) guard(api, name + suffix, [1])
    const name = 'open' + suffix
    const open = api[name]
    if (typeof open !== 'function') continue
    api[name] = function (file, flags, ...args) {
      const mask = fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT |
        fs.constants.O_TRUNC | fs.constants.O_APPEND
      if (typeof flags === 'number' ? flags & mask : typeof flags === 'string' && /[+wa]/.test(flags))
        writable(file)
      return open.call(this, file, flags, ...args)
    }
  }
}
syncBuiltinESMExports()

// How the program ended: an end before its last step stays 'early'.
const seen = { profileWrites: [], locks: [], windows: [], end: 'early' }
const paths = () => ({ userData: app.getPath('userData'), sessionData: app.getPath('sessionData') })
const setPath = app.setPath.bind(app)
app.setPath = (name, folder) => {
  if (name === 'userData' || name === 'sessionData') {
    seen.profileWrites.push({ name, folder })
  }
  writable(folder)
  setPath(name, folder)
}
const claim = app.requestSingleInstanceLock.bind(app)
app.requestSingleInstanceLock = (...args) => {
  const before = paths()
  const claimed = claim(...args)
  seen.locks.push({ ...before, claimed })
  return claimed
}
const save = () => writeFileSync(report, JSON.stringify(seen))
const exit = app.exit.bind(app)
app.exit = (code) => { seen.end = 'exit ' + code; save(); exit(code) }
app.on('will-quit', save)
app.on('browser-window-created', (_event, window) => {
  window.setPosition(-20000, -20000)
  seen.windows.push(paths())
  window.webContents.once('did-finish-load', () => setImmediate(() => {
    seen.end = 'page loaded'
    app.quit()
  }))
})
if (control) app.exit(0)
else require(built)
`

interface Paths {
  userData: string
  sessionData: string
}

interface Observed {
  profileWrites: { name: string; folder: string }[]
  locks: (Paths & { claimed: boolean })[]
  windows: Paths[]
  end: string
}

function entryKinds(files: Map<string, string>) {
  return new Map(
    [...files].map(([name, value]) => [name, value.startsWith('file:') ? 'file' : value])
  )
}

async function trial(built: string, flag?: string) {
  await inTemp(async (home) => {
    const roaming = path.join(home, 'Roaming')
    const local = path.join(home, 'Local')
    const desktop = path.join(home, 'Desktop')
    const profile = path.join(home, 'Trial profile 桜')
    const report = path.join(home, 'observed.json')
    const denied = path.join(home, 'denied.txt')
    const entry = path.join(home, 'run-built.cjs')
    for (const directory of [roaming, local, desktop, profile]) await mkdir(directory)
    await writeFile(entry, probe)
    if (flag)
      await putFiles(profile, {
        'already here/untouched.txt': 'existing trial profile data',
        'cloud/previous/state.txt': 'existing trial cloud data'
      })
    const seeded = await inventory(profile)
    async function runProbe(control: boolean): Promise<Observed> {
      await rm(report, { force: true })
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        APPDATA: roaming,
        LOCALAPPDATA: local,
        USERPROFILE: home,
        LINGO_CRAFT_START_PROBE: JSON.stringify({
          built,
          report,
          denied,
          roaming,
          home,
          desktop,
          profile,
          flag,
          control
        })
      }
      delete env.ELECTRON_RUN_AS_NODE
      delete env.ELECTRON_RENDERER_URL
      delete env.NODE_OPTIONS
      const supported = flag ? ['--squirrel-' + flag, '1.10.0'] : []
      const child = spawn(
        electron as unknown as string,
        [entry, '--user-data-dir=' + profile, ...supported],
        { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
      )
      const run = childRun(child)
      try {
        await until(
          'Electron did not end: ' + (flag ?? 'ordinary start'),
          () => !run.alive(),
          30_000
        )
        await assert.rejects(
          readFile(denied, 'utf8').then((operation) => assert.fail(operation)),
          { code: 'ENOENT' }
        )
        await run.success()
        return JSON.parse(await readFile(report, 'utf8'))
      } finally {
        let children: number[] = []
        try {
          if (run.alive() && child.pid) children = await ownBelow(child.pid, home)
        } finally {
          await run.kill()
          await Promise.all(children.map((pid) => endOwn(pid, home)))
        }
      }
    }
    // Chromium can write to the switch's directory on its own. Establish its complete
    // listing with the same Electron args but an exit before the production entry loads.
    if (flag) await runProbe(true)
    const baseline = await inventory(profile)
    const seen = await runProbe(false)
    const expected = { userData: profile, sessionData: profile }
    if (flag) {
      assert.deepEqual(seen, { profileWrites: [], locks: [], windows: [], end: 'exit 0' }, flag)
      const contents = await inventory(profile)
      assert.deepEqual(
        entryKinds(contents),
        entryKinds(baseline),
        'setup has the same entire profile listing as Electron alone'
      )
      for (const [name, value] of seeded)
        assert.equal(contents.get(name), value, 'existing profile entry ' + name)
      assert.deepEqual(
        await inventory(desktop),
        new Map(),
        'setup calls outside an installed app make no shortcuts'
      )
    } else {
      assert.equal(seen.end, 'page loaded')
      assert.deepEqual(
        seen.locks,
        [{ ...expected, claimed: true }],
        'both paths are set before claiming the lock'
      )
      assert.ok(seen.windows.length > 0, 'the real desktop started')
      for (const window of seen.windows) assert.deepEqual(window, expected)
    }
    assert.deepEqual(
      await inventory(roaming),
      new Map(),
      'the ordinary profile was not created or used'
    )
    assert.deepEqual(
      [...(await inventory(home)).keys()].filter((name) => /\.(lnk|url)$/i.test(name)),
      [],
      'no shortcut was left anywhere in the trial'
    )
    console.log('5 Electron: ' + (flag ?? 'ordinary start') + ' passed')
  })
}

async function main() {
  const built = path.resolve(__dirname, '../../out/main/index.js')
  assert.ok((await stat(built)).isFile(), 'build the production index before this check')
  for (const flag of ['install', 'updated', 'uninstall', 'obsolete']) await trial(built, flag)
  await trial(built)
}

runProgram(main)
