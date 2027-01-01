import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { lineText, placeOf, put, readPart } from './folder-support'
import { sharedFolder } from './shared-folder'
import { openEngine } from '../src/main/database/connection'
import { migrations } from '../src/main/database/migrations'
import { createResourceStore } from '../src/main/database/resources'
import { createResourceOperations } from '../src/main/use-cases/resources'
import { createSpeakingStore } from '../src/main/database/speaking'
import { createSpeakingOperations, parseSpeakingSource } from '../src/main/use-cases/speaking'
import { wav } from './folder-app-wav'
import { createHash } from 'node:crypto'

async function fixture(work: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lingo-s3-'))
  try {
    await work(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
const makeOps = (engine: Awaited<ReturnType<typeof openEngine>>) =>
  createSpeakingOperations({
    store: createSpeakingStore(engine),
    newId: randomUUID,
    now: () => new Date()
  })

test('S3 freezes a validated PDF source, rejects changed request intent, and syncs origin without audio', () =>
  fixture(async (root) => {
    const a = await openEngine({
      file: path.join(root, 'a.sqlite'),
      backupDirectory: path.join(root, 'backup-a'),
      deviceId: randomUUID()
    })
    const b = await openEngine({
      file: path.join(root, 'b.sqlite'),
      backupDirectory: path.join(root, 'backup-b'),
      deviceId: randomUUID(),
      newLibraryId: a.status.libraryId
    })
    try {
      const resources = createResourceOperations({
        store: createResourceStore(a),
        newId: randomUUID,
        now: () => new Date()
      })
      const registration = resources.register(a.status.deviceId, [
        { relativePath: 'made.pdf', name: 'made.pdf', kind: 'pdf', size: 1234 }
      ])
      assert.equal(registration.kind, 'registered')
      if (registration.kind !== 'registered') throw new Error('fixture')
      const origin = {
        resourceId: registration.registered[0].resourceId,
        assetId: registration.registered[0].assetId,
        assetSize: 1234,
        name: '自制资料.pdf',
        anchor: {
          kind: 'pdf-text' as const,
          page: 3,
          pageLabel: '1',
          text: '日本語の文。',
          rects: [[0.1, 0.2, 0.4, 0.1] as const]
        }
      }
      const ops = makeOps(a),
        id = randomUUID(),
        input = {
          id,
          text: origin.anchor.text,
          language: 'ja-JP',
          durationMs: 1200,
          digest: createHash('sha256').update(wav()).digest('hex'),
          source: origin
        }
      assert.equal(
        ops.begin(a.status.deviceId, { ...input, source: { ...origin, assetId: randomUUID() } })
          .kind,
        'rejected'
      )
      assert.equal(ops.begin(a.status.deviceId, input).kind, 'created')
      assert.equal(ops.begin(a.status.deviceId, input).kind, 'exists')
      assert.equal(ops.begin(a.status.deviceId, { ...input, text: '別の文。' }).kind, 'rejected')
      assert.equal(
        ops.begin(a.status.deviceId, { ...input, source: { ...origin, name: 'another name' } })
          .kind,
        'rejected'
      )
      assert.equal(ops.begin(a.status.deviceId, { ...input, durationMs: 1500 }).kind, 'rejected')
      const { pass } = sharedFolder(root)
      await pass(a)
      await pass(b)
      assert.deepEqual(makeOps(b).get(id)?.source, origin)
      assert.equal(makeOps(b).get(id)?.status, 'pending')
      assert.ok(!(await readdir(root)).includes('recordings'))
      assert.equal(
        parseSpeakingSource({ ...origin, anchor: { ...origin.anchor, text: 'x'.repeat(501) } }),
        null
      )
    } finally {
      a.close()
      b.close()
    }
  }))
test('S3 upgrades an existing format-14 library, preserving old unsourced attempts and refusing old writers', () =>
  fixture(async (root) => {
    const file = path.join(root, 'library.sqlite'),
      backupDirectory = path.join(root, 'backups'),
      deviceId = randomUUID(),
      id = randomUUID(),
      stamp = new Date().toISOString()
    const old = await openEngine({
      file,
      backupDirectory,
      deviceId,
      migrations: migrations.slice(0, 14)
    })
    try {
      old.transaction((db) =>
        db
          .prepare(
            "INSERT INTO speaking_attempts (id,target_text,language,status,result_json,error,duration_ms,recording,engine,created_at,change_id,dirty,deleted,device_id,updated_at,format_version) VALUES (?,?,'ja-JP','pending',NULL,NULL,1000,?,'',?,?,1,0,?,?,1)"
          )
          .run(id, '古い文。', id + '.wav', stamp, randomUUID(), deviceId, stamp)
      )
    } finally {
      old.close()
    }
    const current = await openEngine({ file, backupDirectory, deviceId })
    try {
      assert.ok(current.status.formatVersion >= 15)
      const row = makeOps(current).get(id)
      assert.ok(row)
      assert.equal(row.source, undefined)
      assert.equal(row.text, '古い文。')
      const drive = sharedFolder(root)
      await drive.pass(current)
      const legacy = (await readPart(drive.root)).lines.find(
        (line) => line.kind === 'speaking-attempt'
      )
      assert.ok(legacy)
      assert.equal(legacy.id, id)
      const data = { ...legacy.data }
      delete data.source
      const change = randomUUID()
      const older = lineText({
        ...legacy,
        data,
        format: 1,
        change,
        time: new Date(Date.parse(legacy.time) + 1).toISOString()
      })
      await put(
        path.join(
          drive.root,
          placeOf(current.status.libraryId, 'learning/speaking/foreign-old.jsonl')
        ),
        older + '\n'
      )
      const report = await drive.pass(current)
      assert.deepEqual(report.skipped, [])
      assert.ok(report.other)
      const received = makeOps(current).get(id)
      assert.ok(received)
      assert.equal(received.source, undefined)
      assert.equal(received.text, row.text)
      assert.equal(
        current.transaction(
          (db) =>
            db.prepare('SELECT change_id FROM speaking_attempts WHERE id=?').get(id)?.change_id
        ),
        change
      )
    } finally {
      current.close()
    }
    assert.ok((await readdir(backupDirectory)).some((n) => n.includes('before-format-15')))
    await assert.rejects(
      openEngine({ file, backupDirectory, deviceId, migrations: migrations.slice(0, 14) }),
      /newer|Format/
    )
  }))
