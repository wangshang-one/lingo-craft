import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, mkdir, writeFile, readdir, access } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import os from 'node:os'
import { oldCopy } from './old-image-copy'
import { sharedFolder } from './shared-folder'
import { imageInfo } from '../src/main/modules/resources'
import { prepareFile, restoreCopy, hash, fileHash } from '../src/main/attachments/files'
import { openEngine } from '../src/main/database/connection'
import { attachmentOperations } from '../src/main/database/attachments'
import { createNoteOperations, defaultNoteBudgets } from '../src/main/use-cases/note-operations'
import { createNoteStore } from '../src/main/database/notes'
import { migrations } from '../src/main/database/migrations'
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
)
async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lingo-n2-images-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
test('N2 image headers reject oversized, animated, truncated and unsupported input', () => {
  assert.deepEqual(imageInfo(PNG), { mime: 'image/png', width: 1, height: 1 })
  for (const b of [
    new Uint8Array(10 * 1024 * 1024 + 1),
    Buffer.from('<svg/>'),
    PNG.subarray(0, 35)
  ])
    assert.throws(() => imageInfo(b))
  const big = Buffer.from(PNG)
  big.writeUInt32BE(20001, 16)
  big.writeUInt32BE(20001, 20)
  assert.throws(() => imageInfo(big), /too_large/)
  const animated = Buffer.from(PNG)
  animated.write('acTL', 37)
  assert.throws(() => imageInfo(animated))
})
test('N2 immutable image publication, fixed references, a legacy copy and empty-profile restoration', () =>
  fixture(async (directory) => {
    const engine = await openEngine({
      file: path.join(directory, 'data', 'library.sqlite'),
      backupDirectory: path.join(directory, 'sql-backups'),
      deviceId: randomUUID()
    })
    const root = path.join(directory, 'data', 'attachments', engine.status.libraryId),
      assets = attachmentOperations(engine)
    try {
      const first = await prepareFile({
        root,
        requestId: randomUUID(),
        assetId: randomUUID(),
        bytes: PNG
      })
      const second = await prepareFile({
        root,
        requestId: randomUUID(),
        assetId: randomUUID(),
        bytes: PNG
      })
      assert.deepEqual(
        (await readdir(path.join(root, 'objects'))).sort(),
        [first, second].map((a) => a.revision + '.' + a.assetId).sort()
      )
      assets.register(first)
      assert.deepEqual(assets.register({ ...first }), first)
      assets.register(second)
      assert.throws(() => assets.register({ ...first, name: 'changed' }), /conflict/)
      const notes = createNoteOperations({
        store: createNoteStore(engine),
        newId: randomUUID,
        now: () => new Date(),
        requestBudget: defaultNoteBudgets.request,
        bodyBudget: defaultNoteBudgets.body
      })
      const body = JSON.stringify({
        schemaVersion: 1,
        document: {
          type: 'doc',
          content: [
            {
              type: 'managedMedia',
              attrs: {
                blockId: randomUUID(),
                mediaKind: 'image',
                asset: {
                  libraryId: engine.status.libraryId,
                  assetId: first.assetId,
                  revision: first.revision
                },
                alt: 'kept image',
                title: '',
                width: 1
              }
            }
          ]
        }
      })
      const saved = notes.submit(
        { source: 'ui', libraryId: engine.status.libraryId, deviceId: engine.status.deviceId },
        {
          contractVersion: 1,
          libraryId: engine.status.libraryId,
          requestId: randomUUID(),
          useCase: 'notes.create',
          useCaseVersion: 1,
          input: {
            contractVersion: 1,
            libraryId: engine.status.libraryId,
            title: 'image note',
            bodyJson: body
          }
        }
      )
      assert.equal(saved.kind, 'committed')
      const partial = path.join(directory, 'first.partial'),
        target = path.join(directory, 'first')
      await mkdir(partial)
      const snapshot = await engine.backup(partial, 1)
      const manifest = await oldCopy(
        snapshot,
        target,
        engine.status.libraryId,
        engine.status.deviceId,
        [first, second]
      )
      await writeFile(path.join(target, 'objects', first.revision), PNG)
      const destination = path.join(directory, 'restored')
      assert.equal(await restoreCopy(target, destination), engine.status.libraryId)
      const file = path.join(
        destination,
        'data',
        'vaults',
        engine.status.libraryId,
        'library.sqlite'
      )
      assert.ok(existsSync(file), 'the complete copy is published under data/vaults')
      const restored = await openEngine({
        file,
        backupDirectory: path.join(destination, 'backups'),
        deviceId: randomUUID()
      })
      try {
        assert.equal(attachmentOperations(restored).list().length, 2)
        assert.equal(
          restored.transaction((db) => db.prepare('SELECT count(*) AS n FROM notes').get()?.n),
          1
        )
      } finally {
        restored.close()
      }
      await assert.rejects(restoreCopy(target, destination), /empty/)
      const future = new DatabaseSync(path.join(target, 'library.sqlite'))
      future.exec('PRAGMA user_version = 999')
      future.close()
      manifest.databaseDigest = await fileHash(path.join(target, 'library.sqlite'))
      const futureManifest = JSON.stringify(manifest)
      await writeFile(path.join(target, 'manifest.json'), futureManifest)
      await writeFile(
        path.join(target, 'complete.json'),
        JSON.stringify({ format: 1, manifestDigest: hash(futureManifest) })
      )
      await assert.rejects(
        restoreCopy(target, path.join(directory, 'future-restore')),
        /Invalid database snapshot/
      )
      await assert.rejects(access(path.join(directory, 'future-restore')), /ENOENT/)
      assert.equal(
        await fileHash(path.join(root, 'objects', first.revision + '.' + first.assetId)),
        hash(PNG)
      )
    } finally {
      engine.close()
    }
  }))
test('N2 image metadata synchronizes while missing bytes preserve fixed note references', () =>
  fixture(async (directory) => {
    const a = await openEngine({
      file: path.join(directory, 'a.sqlite'),
      backupDirectory: path.join(directory, 'backupA'),
      deviceId: randomUUID()
    })
    const b = await openEngine({
      file: path.join(directory, 'b.sqlite'),
      backupDirectory: path.join(directory, 'backupB'),
      deviceId: randomUUID(),
      newLibraryId: a.status.libraryId
    })
    const { pass } = sharedFolder(directory)
    try {
      const image = await prepareFile({
        root: path.join(directory, 'objectsA'),
        requestId: randomUUID(),
        assetId: randomUUID(),
        bytes: PNG
      })
      attachmentOperations(a).register(image)
      const operations = (engine: typeof a) =>
        createNoteOperations({
          store: createNoteStore(engine),
          newId: randomUUID,
          now: () => new Date(),
          requestBudget: defaultNoteBudgets.request,
          bodyBudget: defaultNoteBudgets.body
        })
      const body = JSON.stringify({
        schemaVersion: 1,
        document: {
          type: 'doc',
          content: [
            {
              type: 'managedMedia',
              attrs: {
                blockId: randomUUID(),
                mediaKind: 'image',
                asset: {
                  libraryId: a.status.libraryId,
                  assetId: image.assetId,
                  revision: image.revision
                },
                alt: '原图',
                title: ''
              }
            }
          ]
        }
      })
      const created = operations(a).submit(
        { source: 'ui', libraryId: a.status.libraryId, deviceId: a.status.deviceId },
        {
          contractVersion: 1,
          libraryId: a.status.libraryId,
          requestId: randomUUID(),
          useCase: 'notes.create',
          useCaseVersion: 1,
          input: {
            contractVersion: 1,
            libraryId: a.status.libraryId,
            title: '图片',
            bodyJson: body
          }
        }
      )
      assert.equal(created.kind, 'committed')
      if (created.kind !== 'committed') throw new Error('fixture note')
      const sent = await pass(a)
      assert.deepEqual([sent.notes, sent.other], [[], false])
      const received = await pass(b)
      assert.deepEqual(
        [received.notes, received.other, received.copies],
        [[created.noteId], true, []]
      )
      const repeated = await pass(b)
      assert.deepEqual([repeated.notes, repeated.other, repeated.copies], [[], false, []])
      assert.equal(attachmentOperations(b).get(image.assetId)?.revision, image.revision)
      const read = operations(b).read(created.noteId)
      assert.ok(read.kind === 'found' && read.note.bodyJson.includes(image.revision))
      if (read.kind !== 'found') throw new Error('missing note')
      const edit = operations(b).submit(
        { source: 'ui', libraryId: b.status.libraryId, deviceId: b.status.deviceId },
        {
          contractVersion: 1,
          libraryId: b.status.libraryId,
          requestId: randomUUID(),
          useCase: 'notes.update',
          useCaseVersion: 1,
          input: {
            contractVersion: 1,
            libraryId: b.status.libraryId,
            noteId: created.noteId,
            changes: { title: { expectedRevision: read.note.titleRevision, value: '缺图仍可编辑' } }
          }
        }
      )
      assert.equal(edit.kind, 'committed')
      await pass(b)
      const response = await pass(a)
      assert.deepEqual([response.notes, response.other], [[created.noteId], false])
      const back = operations(a).read(created.noteId)
      assert.ok(
        back.kind === 'found' &&
          back.note.title === '缺图仍可编辑' &&
          back.note.bodyJson.includes(image.revision)
      )
      assert.equal(
        (await readdir(directory)).includes('objectsB'),
        false,
        'record synchronization does not pretend to transfer bytes'
      )
    } finally {
      a.close()
      b.close()
    }
  }))

test('N2 format 12 upgrades to 14 with a backup, rebuilding old-note search and refusing old writers', () =>
  fixture(async (root) => {
    const file = path.join(root, 'library.sqlite'),
      backupDirectory = path.join(root, 'backups'),
      deviceId = randomUUID()
    const old = await openEngine({
      file,
      backupDirectory,
      deviceId,
      migrations: migrations.slice(0, 12)
    })
    try {
      const id = randomUUID(),
        revision = randomUUID(),
        at = new Date().toISOString()
      const bodyJson = JSON.stringify({
        schemaVersion: 1,
        document: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              attrs: { blockId: randomUUID() },
              content: [{ type: 'text', text: '既存の本文' }]
            }
          ]
        }
      })
      old.transaction((db) =>
        db
          .prepare(
            'INSERT INTO notes (id,revision,title_revision,body_revision,title,body_json,created_at,format_version,device_id,change_id,updated_at,deleted,dirty) VALUES (?,?,?,?,?,?,?,1,?,?,?,0,1)'
          )
          .run(id, revision, revision, revision, 'before N2', bodyJson, at, deviceId, revision, at)
      )
    } finally {
      old.close()
    }
    const current = await openEngine({
      file,
      backupDirectory,
      deviceId,
      migrations: migrations.slice(0, 14)
    })
    try {
      assert.equal(current.status.formatVersion, 14)
      assert.equal(
        current.transaction(
          (db) => db.prepare('SELECT plain_text FROM note_search').get()?.plain_text
        ),
        '既存の本文'
      )
      assert.equal(attachmentOperations(current).list().length, 0)
    } finally {
      current.close()
    }
    assert.ok((await readdir(backupDirectory)).some((n) => n.endsWith('.sqlite')))
    await assert.rejects(
      openEngine({ file, backupDirectory, deviceId, migrations: migrations.slice(0, 12) }),
      /newer|version|format/i
    )
  }))
