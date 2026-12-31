import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { sharedFolder } from './shared-folder'
import { openEngine } from '../src/main/database/connection'
import { migrations } from '../src/main/database/migrations'
import { createWordsStore } from '../src/main/database/words'
import { createWordOperations } from '../src/main/use-cases/words'
import { stableId } from '../src/main/database/worker'
import { parseExampleSave } from '../src/main/modules/words'
import type { ExampleSaveRequest } from '../src/shared/contracts/words'

const entry = {
  language: 'ja' as const,
  headword: '食べる',
  reading: 'たべる',
  source: { kind: 'jmdict' as const, sourceId: 1358280, packDigest: 'a'.repeat(64) }
}
const request = (): ExampleSaveRequest => ({
  requestId: randomUUID(),
  target: { kind: 'dictionary', entry },
  addToWords: true,
  model: 'gpt-test',
  examples: [
    {
      ja: '毎朝パンを食べます。',
      reading: 'まいあさぱんをたべます。',
      zh: '每天早上吃面包。',
      edited: false
    },
    { ja: '一緒に食べませんか。', reading: null, zh: null, edited: true }
  ]
})
async function temporary(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingo-examples-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
async function computer(directory: string, name = 'a', libraryId?: string) {
  const engine = await openEngine({
    file: path.join(directory, name, 'library.sqlite'),
    deviceId: randomUUID(),
    backupDirectory: path.join(directory, name, 'backups'),
    newLibraryId: libraryId
  })
  const words = createWordOperations({
    store: createWordsStore(engine),
    newId: randomUUID,
    now: () => new Date(),
    stableId
  })
  return {
    engine,
    words,
    caller: { libraryId: engine.status.libraryId, deviceId: engine.status.deviceId }
  }
}
test('example input rejects empty selections, invalid targets and malformed provenance', () => {
  assert.ok(parseExampleSave(request()))
  for (const override of [
    { examples: [] },
    { examples: [{ ja: '', reading: null, zh: null, edited: false }] },
    { model: '' },
    { target: { kind: 'dictionary', entry: { ...entry, source: null } } },
    { addToWords: 'yes' }
  ])
    assert.equal(parseExampleSave({ ...request(), ...override }), null)
})
test('inspection never writes; confirmation atomically creates the stable entry, optional word and examples', () =>
  temporary(async (directory) => {
    const { engine, words, caller } = await computer(directory)
    try {
      const action = request()
      const target = words.exampleTarget(caller, action.target)
      assert.ok(target.ok)
      assert.equal(target.saved, false)
      assert.deepEqual(
        words.saveExamples(caller, {
          ...action,
          target: { kind: 'entry', entryId: 'missing-entry' }
        }),
        { ok: false, code: 'not_found' }
      )
      engine.transaction((db) =>
        assert.equal(db.prepare('SELECT count(*) AS n FROM language_entries').get()!.n, 0)
      )
      const result = words.saveExamples(caller, action)
      assert.ok(result.ok)
      assert.equal(result.entryId, target.entryId)
      assert.equal(result.savedCount, 2)
      assert.equal(words.list().length, 1)
      const detail = words.detail(result.entryId)!
      assert.equal(detail.examples.length, 2)
      assert.equal(detail.examples.find((item) => item.edited)?.reading, null)
      assert.equal(detail.examples[0].source, 'ai')
      assert.equal(detail.examples[0].model, 'gpt-test')
      for (const id of result.exampleIds) assert.match(id, /^[a-f0-9-]{36}$/)
    } finally {
      engine.close()
    }
  }))
test('lost-reply retry returns the receipt; changed payload is refused and deleted examples never resurrect', () =>
  temporary(async (directory) => {
    const { engine, words, caller } = await computer(directory)
    try {
      const action = request()
      const result = words.saveExamples(caller, action)
      assert.ok(result.ok)
      assert.deepEqual(words.saveExamples(caller, action), result)
      assert.deepEqual(words.saveExamples(caller, { ...action, model: 'other' }), {
        ok: false,
        code: 'request_conflict'
      })
      assert.equal(words.deleteExample(caller, result.exampleIds[0]).ok, true)
      assert.deepEqual(words.saveExamples(caller, action), result)
      assert.equal(words.detail(result.entryId)!.examples.length, 1)
      const other = words.saveExamples(caller, { ...action, requestId: randomUUID() })
      assert.ok(other.ok)
      assert.equal(other.savedCount, 1)
      assert.equal(other.duplicateCount, 1)
      const partial = words.saveExamples(caller, {
        ...request(),
        requestId: randomUUID(),
        addToWords: false,
        target: {
          kind: 'dictionary',
          entry: {
            ...entry,
            headword: '飲む',
            reading: 'のむ',
            source: { ...entry.source, sourceId: 999 }
          }
        }
      })
      assert.ok(partial.ok)
      assert.equal(words.detail(partial.entryId)!.saved, false)
    } finally {
      engine.close()
    }
  }))
test('failure partway through saving rolls back entry, word, examples and receipt; same request can retry', () =>
  temporary(async (directory) => {
    const { engine, words, caller } = await computer(directory)
    try {
      const action = request()
      engine.transaction((db) =>
        db.exec(
          `CREATE TRIGGER fail_example BEFORE INSERT ON word_examples WHEN NEW.ja = '一緒に食べませんか。' BEGIN SELECT RAISE(ABORT, 'injected'); END`
        )
      )
      assert.throws(() => words.saveExamples(caller, action), /injected/)
      engine.transaction((db) => {
        for (const table of [
          'language_entries',
          'entry_saves',
          'word_examples',
          'operation_receipts'
        ])
          assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n, 0)
        db.exec('DROP TRIGGER fail_example')
      })
      assert.equal(words.saveExamples(caller, action).ok, true)
    } finally {
      engine.close()
    }
  }))
test('format 10 upgrades to the current format with a backup; the old format writer refuses the upgraded file', () =>
  temporary(async (directory) => {
    const file = path.join(directory, 'library.sqlite')
    const backupDirectory = path.join(directory, 'backups')
    const old = await openEngine({
      file,
      backupDirectory,
      deviceId: 'old',
      migrations: migrations.slice(0, 10)
    })
    const oldWords = createWordOperations({
      store: createWordsStore(old),
      newId: randomUUID,
      now: () => new Date(),
      stableId
    })
    const saved = oldWords.save(
      { libraryId: old.status.libraryId, deviceId: old.status.deviceId },
      { requestId: randomUUID(), entry }
    )
    assert.ok(saved.kind === 'saved')
    const libraryId = old.status.libraryId
    old.close()
    const current = await openEngine({ file, backupDirectory, deviceId: 'current' })
    assert.equal(current.status.formatVersion, migrations.length)
    assert.equal(current.status.libraryId, libraryId)
    const currentWords = createWordOperations({
      store: createWordsStore(current),
      newId: randomUUID,
      now: () => new Date(),
      stableId
    })
    assert.equal(currentWords.detail(saved.entryId)!.saved, true)
    assert.deepEqual(currentWords.detail(saved.entryId)!.examples, [])
    current.close()
    const backups = await readdir(backupDirectory)
    assert.equal(backups.length, 1)
    const copy = new DatabaseSync(path.join(backupDirectory, backups[0]), { readOnly: true })
    assert.equal(copy.prepare('PRAGMA user_version').get()!.user_version, 10)
    copy.close()
    const before = await readFile(file)
    await assert.rejects(
      openEngine({ file, backupDirectory, deviceId: 'old', migrations: migrations.slice(0, 10) }),
      (error: { code?: string }) => error.code === 'newer_format'
    )
    assert.deepEqual(await readFile(file), before)
  }))
test('examples, optional fields, provenance and deletion synchronize to another computer without sharing receipts', () =>
  temporary(async (directory) => {
    const a = await computer(directory, 'a')
    const b = await computer(directory, 'b', a.engine.status.libraryId)
    try {
      const { pass } = sharedFolder(directory)
      const saved = a.words.saveExamples(a.caller, request())
      assert.ok(saved.ok)
      await pass(a.engine)
      await pass(b.engine)
      const local = a.words.detail(saved.entryId)
      const imported = b.words.detail(saved.entryId)
      assert.ok(local && imported)
      assert.equal(local.examples.length, 2)
      assert.deepEqual(imported.examples, local.examples)
      b.words.deleteExample(b.caller, saved.exampleIds[0])
      await pass(b.engine)
      await pass(a.engine)
      assert.equal(a.words.detail(saved.entryId)!.examples.length, 1)
      b.engine.transaction((db) =>
        assert.equal(db.prepare('SELECT count(*) AS n FROM operation_receipts').get()!.n, 0)
      )
    } finally {
      a.engine.close()
      b.engine.close()
    }
  }))
