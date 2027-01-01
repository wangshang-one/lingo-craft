import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  access,
  accessSync,
  createReadStream,
  exists,
  existsSync,
  realpath,
  realpathSync
} from 'node:fs'
import {
  access as accessFile,
  copyFile,
  mkdir,
  open,
  readdir,
  realpath as realPathOf,
  rename,
  rm,
  stat
} from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { createDiskFiles, inspectVault } from '../src/main/folder'
import type { Offer } from '../src/shared/contracts/folder'
import { Program, withTemp, within } from './folder-app-support'
import { put } from './folder-support'
import { folderPath, marker } from './library-support'
import { assertUnchanged, inventory, runTaggedLibrary } from './library-older-support'
import { samePath, watchPathAccess, withinPath } from './path-access-probe'

const kindAndReason = (offer: Offer | null) =>
  offer &&
  (offer.kind === 'refused' ? { kind: offer.kind, state: offer.state } : { kind: offer.kind })

for (const variant of [
  'same marker',
  'foreign marker',
  'inside',
  'markerless format-1 choice'
] as const) {
  test('An older library: ' + variant + ' does not open or change any old database', () =>
    withTemp(async (directory) => {
      const program = new Program(directory)
      const oldRoot = path.join(directory, 'old')
      const oldLibrary = randomUUID()
      const libraries = path.join(program.userData, 'data', 'libraries')
      const oldDatabase = path.join(libraries, oldLibrary, 'library.sqlite')
      const unrelated = path.join(libraries, randomUUID(), 'library.sqlite')
      for (const database of [oldDatabase, unrelated]) {
        await put(database, '')
        const sqlite = new DatabaseSync(database)
        try {
          sqlite.exec(
            "CREATE TABLE old_content (value TEXT); INSERT INTO old_content VALUES ('untouched');"
          )
        } finally {
          sqlite.close()
        }
      }
      await put(folderPath(oldRoot, oldLibrary, 'notes', 'original.json'), 'unique old contents')
      const inside = folderPath(oldRoot, oldLibrary, 'notes')
      const markerId = variant === 'foreign marker' ? randomUUID() : oldLibrary
      if (variant !== 'markerless format-1 choice') await marker(oldRoot, markerId, 1)
      // Even where a new binding exists, an older marker cannot start a database.
      const bound = variant === 'inside' ? null : oldLibrary
      if (bound)
        await put(
          program.recordFile,
          JSON.stringify({
            format: variant === 'markerless format-1 choice' ? 1 : 2,
            root: oldRoot,
            library: bound,
            former: []
          })
        )
      const trees = await Promise.all([inventory(oldRoot), inventory(libraries)])
      const mainAccess: string[] = []
      const contentReads: string[] = []
      const oldPart = folderPath(oldRoot)
      const isOldContent = (file: string) =>
        withinPath(file, oldPart) &&
        !samePath(file, oldPart) &&
        !samePath(file, path.join(oldPart, 'vault.json'))
      const stopWatching = watchPathAccess((operation, file) => {
        if (withinPath(file, libraries)) mainAccess.push(operation + ' ' + file)
        const pickedDirectory =
          variant === 'inside' &&
          samePath(file, inside) &&
          /^(?:l?stat|access|exists|realpath)(?:Sync)?(?:\.native| \(promisified\))?$/.test(
            operation
          )
        if (isOldContent(file) && !pickedDirectory) contentReads.push(operation + ' ' + file)
      })
      try {
        const app = await program.start()
        const start = await app.status()
        const client = app.database()
        const selection =
          variant === 'markerless format-1 choice'
            ? null
            : await program.look(variant === 'inside' ? inside : oldRoot)
        await program.close()
        // Includes read-only opens in the main process and the actual file
        // handed to every SQLite worker, including unsuccessful open attempts.
        const events = program.board.events()
        const workerOpens = events.filter(
          ({ when, what }) => when === 'opened' && what === 'thread'
        )
        assert.deepEqual(
          [...mainAccess, ...workerOpens.filter(({ file }) => withinPath(file, libraries))],
          [],
          'the old database directory was neither looked at nor opened'
        )
        assert.deepEqual(workerOpens, [], 'no database was started for a refused library or choice')
        const workerReads = events.filter(
          ({ when, what, file }) =>
            when === 'before' && ['read', 'names', 'list'].includes(what) && isOldContent(file)
        )
        assert.deepEqual([...contentReads, ...workerReads], [], 'only the older marker may be read')
        stopWatching()
        await assertUnchanged(oldRoot, trees[0])
        await assertUnchanged(libraries, trees[1])
        assert.equal(client, null)
        if (variant === 'markerless format-1 choice') {
          assert.equal(start.root, null, 'the old choice counts as none')
          assert.equal(start.library, null)
        } else {
          assert.equal((await inspectVault(createDiskFiles(), oldRoot, oldLibrary)).kind, 'older')
          assert.deepEqual(
            selection && { kind: selection.kind, state: 'state' in selection && selection.state },
            {
              kind: 'refused',
              state: 'older'
            }
          )
        }
      } finally {
        stopWatching()
        await program.clean()
      }
    })
  )
}

test('B1: the folder picker ignores a real v0.1.1 binding and starts a fresh vault', (t) =>
  withTemp(async (directory) => {
    const program = new Program(directory)
    const oldRoot = await program.folder('old root')
    const fresh = await program.folder('fresh root')
    const savedRoot = await program.folder('moved old tree')
    const oldLibrary = randomUUID()
    const data = path.join(program.userData, 'data')
    const libraries = path.join(data, 'libraries')
    const attachments = path.join(data, 'attachments', oldLibrary)
    const speech = path.join(data, 'speech', oldLibrary)
    const database = path.join(libraries, oldLibrary, 'library.sqlite')
    await mkdir(path.dirname(database), { recursive: true })
    const made = await runTaggedLibrary(
      t,
      directory,
      `
      const assert = require('node:assert/strict')
      const path = require('node:path')
      const { copyFile } = require('node:fs/promises')
      const [tagged, root, library, database] = process.argv.slice(1)
      const { withWorld } = require(path.join(tagged, 'tests/folder-support.ts'))
      const { readFolderBinding } = require(path.join(tagged, 'src/main/database/index.ts'))
      withWorld(async world => {
        const peer = await world.computer('old', { root, library })
        peer.createNote('original', 'unique note from the old program')
        peer.saveWord('旧')
        assert.equal((await peer.pass()).state, 'ours')
        peer.close()
        await copyFile(peer.databaseFile, database)
        assert.equal(readFolderBinding(database, library), root, 'the old program recognizes this binding')
      }).catch(error => { console.error(error); process.exitCode = 1 })
    `,
      oldRoot,
      oldLibrary,
      database
    )
    if (!made) return
    await put(path.join(attachments, 'objects', 'old-picture'), 'old attachment')
    await put(path.join(speech, 'recordings', 'old-voice.wav'), 'old recording')
    await rm(folderPath(oldRoot, 'vault.json'))
    const originalNames = (await readdir(oldRoot)).sort()
    const protectedPaths = [libraries, attachments, speech]
    const protectedBefore = await Promise.all(protectedPaths.map(inventory))
    const treeBefore = await inventory(folderPath(oldRoot))
    const accessed: string[] = []
    const offers: ReturnType<typeof kindAndReason>[] = []
    program.auditPaths(...protectedPaths)
    const stopWatching = watchPathAccess((operation, file) => {
      if (protectedPaths.some((root) => withinPath(file, root)))
        accessed.push(operation + ' ' + path.relative(data, file))
    })
    try {
      const app = await program.start()
      const first = await program.look(oldRoot)
      assert.ok(first, 'the first look returns an offer or a refusal')
      offers.push(kindAndReason(first))
      assert.equal(
        await app.choose(first, 'start'),
        'refused',
        'the nonempty markerless library cannot be started'
      )
      assert.equal(
        await app.choose({ kind: 'start-or-wait', path: oldRoot }, 'start'),
        'refused',
        'a stale start offer must recheck the folder before creating anything'
      )
      assert.equal(await program.record(), null, 'the refusal records no choice')
      assert.equal(app.database(), null, 'the refusal opens no database')
      assert.deepEqual(await program.libraries(), [], 'the refusal creates no vault database')
      assert.deepEqual(
        program.board.events().filter(({ when, what }) => when === 'opened' && what === 'thread'),
        [],
        'no worker starts for the refused choice'
      )
      assert.equal(
        existsSync(folderPath(oldRoot, 'vault.json')),
        false,
        'the refusal writes no marker'
      )
      await assertUnchanged(folderPath(oldRoot), treeBefore)
      await rename(folderPath(oldRoot), folderPath(savedRoot))
      offers.push(kindAndReason(await program.look(oldRoot)))
      offers.push(kindAndReason(await program.look(fresh)))
      await program.choose(fresh, 'start')
      const current = program.db.status
      assert.equal(await within('The program closes', program.app.close(), 60_000), 'closed')
      stopWatching()
      await program.stopped()
      const worker = program.board.events()
      const workerAccess = worker.filter(
        ({ what, when, file }) =>
          (what === 'filesystem' || (what === 'thread' && when === 'opened')) &&
          protectedPaths.some((root) => withinPath(file, root))
      )
      assert.deepEqual(
        {
          offers,
          mainAccess: [...new Set(accessed)],
          workerAccess,
          database: path.relative(data, current.file).split(path.sep).join('/')
        },
        {
          offers: [
            { kind: 'refused', state: 'arriving' },
            { kind: 'start-or-wait' },
            { kind: 'start-or-wait' }
          ],
          mainAccess: [],
          workerAccess: [],
          database: 'vaults/' + current.libraryId + '/library.sqlite'
        },
        'the markerless nonempty library must be refused as arriving; the old database must never be looked at, and the new one belongs in vaults'
      )
      for (const [index, root] of protectedPaths.entries())
        await assertUnchanged(root, protectedBefore[index])
      await assertUnchanged(folderPath(savedRoot), treeBefore)
      assert.deepEqual(
        (await readdir(oldRoot)).sort(),
        originalNames.filter((name) => name !== path.basename(folderPath(oldRoot))),
        'only the moved Lingo Craft directory is gone from the old root'
      )
      assert.notEqual(current.libraryId, oldLibrary)
    } finally {
      stopWatching()
      await program.clean()
    }
  }))

test('the old-directory probe sees indirect filesystem reads, path checks and copies', () =>
  withTemp(async (directory) => {
    const source = path.join(directory, 'fixture')
    await put(source, 'probe bytes')
    const operations = new Set<string>()
    const stopWatching = watchPathAccess((operation, file) => {
      if (samePath(file, source)) operations.add(operation)
    })
    try {
      await (await open(source, 'r')).close()
      await stat(source)
      await copyFile(source, path.join(directory, 'copy'))
      for await (const _ of createReadStream(source)) {
        // Consume the real stream before restoring the probes.
      }
      for (const operation of ['open', 'stat', 'copyFile', 'createReadStream'])
        assert.ok(operations.has(operation), operation)
      const forms = [
        ['access promise', 'access', () => accessFile(source)],
        ['access callback', 'access', () => promisify(access)(source)],
        ['access sync', 'accessSync', () => accessSync(source)],
        [
          'exists callback',
          'exists',
          () => new Promise<boolean>((resolve) => exists(source, resolve))
        ],
        ['exists promisified', 'exists (promisified)', () => promisify(exists)(source)],
        ['exists sync', 'existsSync', () => existsSync(source)],
        ['realpath promise', 'realpath', () => realPathOf(source)],
        ['realpath callback', 'realpath', () => promisify(realpath)(source)],
        ['realpath sync', 'realpathSync', () => realpathSync(source)],
        ['realpath native callback', 'realpath.native', () => promisify(realpath.native)(source)],
        ['realpath native sync', 'realpathSync.native', () => realpathSync.native(source)]
      ] as const
      for (const [form, operation, run] of forms) {
        operations.clear()
        await run()
        assert.ok(operations.has(operation), form)
      }
    } finally {
      stopWatching()
    }
  }))
