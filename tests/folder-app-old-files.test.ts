import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { lstat, mkdir, opendir, symlink, unlink } from 'node:fs/promises'
import path from 'node:path'
import { printOf, put } from './folder-support'
import { say, treeIn, until, withProgram, type Program } from './folder-app-support'

// One folder (0136), package 1b, F10, for step 3: the saved files of the old sync go at the
// start of the program, exactly these and no others. The page names no function for it; the
// start of the folder is the one start it declares. This file belongs to step 3: until then the
// files stay, and these tests fail.

const GO = [
  'settings.json',
  'session.json',
  'sync.json',
  'images.json',
  'library-switch.json',
  'replaced-libraries.json'
]
const STAY = [
  'cloud/notes.txt',
  'cloud/settings.json.bak',
  'cloud/session.json.0a1b2c3d.tmp',
  'cloud/sync.jsonl',
  'cloud/old/settings.json',
  'cloud/old/session.json',
  'settings.json',
  'sync.json',
  'images.json',
  'ai/settings.json',
  'speech/settings.json',
  'data/replaced/library.sqlite',
  'data/image-backups/settings.json'
]
async function plant(program: Program) {
  for (const file of [...GO.map((name) => `cloud/${name}`), ...STAY])
    await put(path.join(program.userData, file), say({ file }))
}
async function check(program: Program) {
  await until('the files of the old sync are gone', () =>
    GO.every((name) => !existsSync(path.join(program.userData, 'cloud', name)))
  )
  const left = printOf(await treeIn(program.userData, (file) => STAY.includes(file)))
  const wanted = Object.fromEntries(
    STAY.map((file) => [file, printOf(new Map([[file, asFile(file)]]))[file]])
  )
  assert.deepEqual(
    Object.fromEntries(STAY.map((file) => [file, left[file]])),
    wanted,
    'every other file is as it was'
  )
}
const asFile = (file: string) => ({ bytes: Buffer.from(say({ file })), modified: 0 })

test('F10 the six files of the old sync go at the start, with a library in use; all others stay', () =>
  withProgram(async (program) => {
    await program.start()
    await program.choose(await program.folder('A'), 'start')
    await program.note('A', 'bleibt')
    await program.close()
    await plant(program)
    await program.open()
    await check(program)
    assert.deepEqual(await program.texts(), ['bleibt'])
    // Some of them only, and none: nothing is wrong with that.
    await put(path.join(program.userData, 'cloud', 'sync.json'), '{}')
    await program.restart()
    await check(program)
  }))

test('F10 they go also before a library was chosen', () =>
  withProgram(async (program) => {
    await plant(program)
    await program.start()
    await check(program)
    assert.equal(program.app.database(), null)
  }))

test(
  'F10 nothing goes from another folder that cloud leads to',
  { skip: process.platform !== 'win32' && 'a junction is made for Windows' },
  () =>
    withProgram(async (program) => {
      const other = path.join(program.directory, 'anderswo')
      const cloud = path.join(program.userData, 'cloud')
      for (const name of GO) await put(path.join(other, name), say({ name }))
      await mkdir(program.userData, { recursive: true })
      await symlink(other, cloud, 'junction')
      try {
        await program.start()
        // The start does not wait for the deletion. The same steps on a real folder, begun after it
        // and done three times over, end after it also on a slow disk.
        for (let round = 0; round < 3; round++) {
          const twin = path.join(program.directory, `zwilling ${round}`)
          for (const name of GO) await put(path.join(twin, name), say({ name }))
          await lstat(twin)
          for await (const entry of await opendir(twin)) {
            await lstat(twin)
            await unlink(path.join(twin, entry.name))
          }
        }
        for (const name of GO) assert.ok(existsSync(path.join(other, name)), name)
      } finally {
        await unlink(cloud).catch(() => undefined)
      }
    })
)
