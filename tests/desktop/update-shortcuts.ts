import assert from 'node:assert/strict'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import type { Shell, ShortcutDetails } from 'electron'
import { executable, holdWindowsPath, inTemp, running } from '../update-fixture'
import { launchDesktop, stageDesktop, trialApp } from './update-desktop-fixture'

const shortcutName = 'Lingo Craft.lnk'
const completionMark = 'all shortcut checks completed'
type Operation = 'make' | 'remove'
type SetShortcuts = (
  what: Operation,
  parts: { starter: string; folders: readonly string[] }
) => void

function inventory(directory: string): Map<string, Buffer | 'directory'> {
  const entries = new Map<string, Buffer | 'directory'>()
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      entries.set(entry.name, 'directory')
      for (const [name, bytes] of inventory(file)) entries.set(entry.name + '/' + name, bytes)
    } else {
      assert.ok(entry.isFile(), 'unexpected entry: ' + file)
      entries.set(entry.name, readFileSync(file))
    }
  }
  return entries
}

function targetOf(shell: Shell, file: string, starter: string): ShortcutDetails {
  const details = shell.readShortcutLink(file)
  // The temporary folder can have a short name, of which Windows records the long one.
  const real = (at: string) => realpathSync.native(at).toLowerCase()
  assert.equal(real(details.target), real(starter), file)
  return details
}

function writeLink(shell: Shell, file: string, target: string) {
  assert.ok(shell.writeShortcutLink(file, { target }), 'the Windows shell made ' + file)
}

function fixture(home: string, name: string, shell: Shell) {
  const root = path.join(home, name)
  const desktop = path.join(root, 'Desktop')
  const programs = path.join(root, 'Start Menu', 'Programs')
  const folders = [desktop, programs]
  const program = path.join(root, 'Installed program')
  const starter = path.join(program, executable)
  const version = path.join(program, 'app-' + running)
  const programFile = path.join(version, executable)
  const otherTarget = path.join(root, 'Other program.exe')
  mkdirSync(version, { recursive: true })
  for (const file of [starter, programFile, otherTarget, path.join(program, 'Update.exe')])
    writeFileSync(file, 'fixture file, never executed')
  for (const folder of folders) {
    mkdirSync(folder, { recursive: true })
    writeFileSync(path.join(folder, 'notes.txt'), 'unrelated file')
    writeLink(shell, path.join(folder, 'Lingo Craft Preview.lnk'), otherTarget)
  }
  return {
    root,
    folders,
    desktop,
    programs,
    starter,
    version,
    programFile,
    otherTarget,
    links: folders.map((folder) => path.join(folder, shortcutName))
  }
}

function withoutShortcuts(root: string, folders: string[]) {
  const entries = inventory(root)
  for (const folder of folders)
    entries.delete(path.relative(root, folder).split(path.sep).join('/') + '/' + shortcutName)
  return entries
}

function lifetime(home: string, shell: Shell, setShortcuts: SetShortcuts) {
  const trial = fixture(home, 'lifetime', shell)
  const before = inventory(trial.root)
  setShortcuts('make', trial)
  const initial = trial.links.map((link) => targetOf(shell, link, trial.starter))
  assert.deepEqual(withoutShortcuts(trial.root, trial.folders), before)
  setShortcuts('make', trial)
  assert.deepEqual(
    trial.links.map((link) => targetOf(shell, link, trial.starter)),
    initial
  )
  unlinkSync(trial.links[0])
  setShortcuts('make', trial)
  assert.deepEqual(
    trial.links.map((link) => targetOf(shell, link, trial.starter)),
    initial
  )
  assert.deepEqual(withoutShortcuts(trial.root, trial.folders), before)
  setShortcuts('remove', trial)
  assert.deepEqual(inventory(trial.root), before)
  console.log('6 make, repeat, repair and remove both starter shortcuts; neighbours stay')

  setShortcuts('make', trial)
  for (const link of trial.links) targetOf(shell, link, trial.starter)
  const retired = path.join(trial.root, 'retired version')
  renameSync(trial.version, retired)
  assert.equal(existsSync(trial.version), false)
  const afterRetirement = withoutShortcuts(trial.root, trial.folders)
  setShortcuts('remove', trial)
  assert.deepEqual(inventory(trial.root), afterRetirement)
  console.log('6 uninstall removes both shortcuts after the version folder is gone')
}

function collisions(home: string, shell: Shell, setShortcuts: SetShortcuts) {
  for (const occupant of [
    'non-shortcut file',
    'directory',
    'foreign shortcut',
    'version shortcut'
  ]) {
    const trial = fixture(home, occupant, shell)
    const [occupied, free] = trial.links
    switch (occupant) {
      case 'non-shortcut file':
        writeFileSync(occupied, 'this is not a Windows shortcut')
        assert.throws(() => shell.readShortcutLink(occupied))
        break
      case 'directory':
        mkdirSync(occupied)
        writeFileSync(path.join(occupied, 'keep.txt'), 'personal data in the folder')
        break
      case 'foreign shortcut':
        writeLink(shell, occupied, trial.otherTarget)
        targetOf(shell, occupied, trial.otherTarget)
        break
      case 'version shortcut':
        writeLink(shell, occupied, trial.programFile)
        targetOf(shell, occupied, trial.programFile)
        break
    }
    const before = inventory(trial.root)
    setShortcuts('make', trial)
    targetOf(shell, free, trial.starter)
    assert.deepEqual(withoutShortcuts(trial.root, [trial.programs]), before)
    setShortcuts('remove', trial)
    assert.deepEqual(inventory(trial.root), before)
    console.log('6 ' + occupant + ' stays byte for byte while the other folder is handled')
  }
}

function caseInsensitiveOwner(home: string, shell: Shell, setShortcuts: SetShortcuts) {
  const trial = fixture(home, 'case-insensitive ownership', shell)
  const before = inventory(trial.root)
  for (const link of trial.links) writeLink(shell, link, trial.starter)
  const recorded = targetOf(shell, trial.links[0], trial.starter).target
  const filename = path.basename(recorded)
  const spelling =
    filename === filename.toUpperCase() ? filename.toLowerCase() : filename.toUpperCase()
  const starter = path.join(path.dirname(recorded), spelling)
  assert.notEqual(starter, recorded)
  assert.equal(starter.toLowerCase(), recorded.toLowerCase())
  setShortcuts('make', { starter, folders: trial.folders })
  for (const link of trial.links) targetOf(shell, link, starter)

  // Seed the original spelling again so removal independently has to match an alternate case.
  for (const link of trial.links) {
    writeLink(shell, link, trial.starter)
    assert.notEqual(targetOf(shell, link, starter).target, starter)
  }
  setShortcuts('remove', { starter, folders: trial.folders })
  assert.deepEqual(inventory(trial.root), before)
  console.log('6 Windows target casing permits both refresh and removal')
}

// The same starter by another path: a short name of Windows, or a junction as here.
function sameRealPlace(home: string, shell: Shell, setShortcuts: SetShortcuts) {
  const trial = fixture(home, 'one real place', shell)
  const before = inventory(trial.root)
  const alias = path.join(home, 'another way')
  symlinkSync(trial.root, alias, 'junction')
  const otherWay = path.join(alias, path.relative(trial.root, trial.starter))
  for (const link of trial.links) {
    writeLink(shell, link, otherWay)
    assert.notEqual(shell.readShortcutLink(link).target.toLowerCase(), trial.starter.toLowerCase())
  }
  setShortcuts('remove', trial)
  assert.deepEqual(inventory(trial.root), before)
  console.log('6 a shortcut to the starter by another path is recognized as ours')
}

function failure(home: string, shell: Shell, setShortcuts: SetShortcuts) {
  const trial = fixture(home, 'one failed folder', shell)
  const blocker = path.join(trial.root, 'occupied parent')
  writeFileSync(blocker, 'a file that cannot contain a Programs directory')
  const before = inventory(trial.root)
  const folders = [path.join(blocker, 'Programs'), trial.desktop]
  assert.throws(() => setShortcuts('make', { starter: trial.starter, folders }))
  targetOf(shell, trial.links[0], trial.starter)
  assert.deepEqual(withoutShortcuts(trial.root, [trial.desktop]), before)
  console.log('6 the second folder is handled before the first folder’s failure is thrown')
}

function ownedShortcutFailures(home: string, shell: Shell, setShortcuts: SetShortcuts) {
  for (const operation of ['make', 'remove'] as const) {
    const trial = fixture(home, 'locked shortcut - ' + operation, shell)
    const [locked, other] = trial.links
    writeLink(shell, locked, trial.starter)
    if (operation === 'remove') writeLink(shell, other, trial.starter)
    const before = withoutShortcuts(trial.root, [trial.programs])
    // Hold a read handle and share reads only. Both write and delete opens must fail.
    const genericRead = 0x80000000
    const shareRead = 1
    const release = holdWindowsPath(locked, genericRead, shareRead)
    try {
      targetOf(shell, locked, trial.starter)
      if (operation === 'make') {
        assert.throws(
          () => closeSync(openSync(locked, 'r+')),
          { code: /^(EBUSY|EPERM|EACCES)$/ },
          'Windows refuses write access to the existing owned shortcut'
        )
      } else {
        assert.throws(
          () => unlinkSync(locked),
          { code: /^(EBUSY|EPERM|EACCES)$/ },
          'Windows refuses to delete the existing owned shortcut'
        )
      }
      assert.deepEqual(withoutShortcuts(trial.root, [trial.programs]), before)
      assert.throws(() => setShortcuts(operation, trial))
      if (operation === 'make') targetOf(shell, other, trial.starter)
      else assert.equal(existsSync(other), false, 'the second owned shortcut was deleted')
      assert.deepEqual(withoutShortcuts(trial.root, [trial.programs]), before)
    } finally {
      release()
    }
    console.log(
      '6 ' + operation + ' handles the second folder and reports the locked first shortcut'
    )
  }
}

async function inElectron() {
  const settings = JSON.parse(process.env.LINGO_CRAFT_UPDATE_TEST!)
  const app = trialApp(settings)
  const { shell } = require('electron') as typeof import('electron')
  const desktop = path.join(settings.home, 'Preview desktop')
  const programs = path.join(settings.roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
  for (const folder of [desktop, programs]) mkdirSync(folder, { recursive: true })
  app.setPath('desktop', desktop)
  assert.equal(app.getPath('desktop'), desktop)
  assert.equal(app.getPath('appData'), settings.roaming)

  // Restrict the Electron Shell calls to the disposable tree.
  const inside = (file: string) => {
    const relative = path.relative(settings.home, file)
    assert.ok(
      relative && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..',
      'the shell may access only the temporary shortcut fixture'
    )
    assert.equal(app.isReady(), false, 'the shell works before Electron ready')
  }
  const read = shell.readShortcutLink.bind(shell)
  let reads = 0
  shell.readShortcutLink = (file) => {
    inside(file)
    reads++
    return read(file)
  }
  const write = shell.writeShortcutLink.bind(shell)
  let writes = 0
  shell.writeShortcutLink = (
    file,
    operation: 'create' | 'update' | 'replace' | ShortcutDetails,
    options?: ShortcutDetails
  ) => {
    inside(file)
    const details = typeof operation === 'string' ? options! : operation
    if (details.target) inside(details.target)
    writes++
    return typeof operation === 'string' ? write(file, operation, details) : write(file, details)
  }

  assert.equal(app.isReady(), false)
  // Load synchronously after the paths and native shell guard are set, before the ready event.
  const { setShortcuts, shortcuts } = require(
    settings.implementation
  ) as typeof import('../../src/main/update/shortcuts')
  lifetime(settings.home, shell, setShortcuts)
  collisions(settings.home, shell, setShortcuts)
  caseInsensitiveOwner(settings.home, shell, setShortcuts)
  sameRealPlace(settings.home, shell, setShortcuts)
  failure(settings.home, shell, setShortcuts)
  ownedShortcutFailures(settings.home, shell, setShortcuts)

  const electronDirectory = path.dirname(process.execPath)
  assert.ok(!/^app-\d+\.\d+\.\d+$/i.test(path.basename(electronDirectory)))
  writeFileSync(path.join(desktop, 'notes.txt'), 'a preview desktop neighbour')
  writeLink(
    shell,
    path.join(programs, shortcutName),
    path.join(settings.home, 'lifetime', 'Installed program', executable)
  )
  const beforeDesktop = inventory(desktop)
  const beforeRoaming = inventory(settings.roaming)
  const previewReads = reads
  const previewWrites = writes
  await shortcuts('make')
  assert.deepEqual(inventory(desktop), beforeDesktop)
  assert.deepEqual(inventory(settings.roaming), beforeRoaming)
  await shortcuts('remove')
  assert.deepEqual(inventory(desktop), beforeDesktop)
  assert.deepEqual(inventory(settings.roaming), beforeRoaming)
  assert.equal(reads, previewReads)
  assert.equal(writes, previewWrites)
  console.log('6 the running Electron preview leaves its isolated desktop and appData untouched')
  writeFileSync(settings.completed, completionMark, { flag: 'wx' })
  app.exit(0)
}

// npm exec -- tsx tests/desktop/update-shortcuts.ts
async function runner() {
  await inTemp(async (temporary) => {
    const root = realpathSync.native(temporary)
    const implementation = await stageDesktop(root, '../../src/main/update/shortcuts.ts', false)
    const entry = await stageDesktop(root, 'update-shortcuts.ts', false, true)
    const completed = path.join(root, 'completed.txt')
    const child = await launchDesktop(path.join(root, 'electron'), entry, {
      implementation,
      completed
    })
    try {
      await child.finish('the shortcut checks did not end')
      assert.ok(existsSync(completed), 'Electron ended before completing the shortcut checks')
      assert.equal(readFileSync(completed, 'utf8'), completionMark)
      process.stdout.write(child.output())
    } finally {
      await child.dispose()
    }
  })
}

void (process.versions.electron ? inElectron() : runner()).catch(async (error: unknown) => {
  console.error(error)
  if (process.versions.electron) (await import('electron')).app.exit(1)
  else process.exitCode = 1
})
