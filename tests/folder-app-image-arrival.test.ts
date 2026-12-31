import { createDiskFiles } from '../src/main/folder'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { restoreCopy, hash } from '../src/main/attachments/files'
import { PNG } from './folder-app-images'
import { until, watch, withLibrary, mark, ownOf, Program } from './folder-app-support'
import { put, readPart } from './folder-support'
import { shown, paste, savePicture, published, whole, locked, png } from './image-fixtures'

const orders = ['NRI', 'NIR', 'RNI', 'RIN', 'INR', 'IRN']
for (const order of orders)
  test('I8 on the other computer ' + order + ' then one withdrawal at a time', () =>
    withLibrary(async (a, root, library) => {
      const pic = await paste(a)
      const id = await savePicture(a, pic)
      await a.sent()
      const sent = await readPart(root)
      const record = sent.lines.find((row) => row.id === pic.asset.assetId)
      const note = sent.notes.find((row) => row.id === id)
      assert.ok(record && note)
      const sentBytes = await readFile(published(root, pic))
      assert.equal(sentBytes.length, PNG.length)
      assert.equal(hash(sentBytes), hash(PNG))
      const b = await Program.make(a.directory, 'B-profile')
      const drive = await b.folder('B')
      await mark(drive, library)
      const file = published(drive, pic)
      const files = {
        N: ownOf(drive, library, note.file),
        R: ownOf(drive, library, record.file),
        I: file
      }
      const come = { N: note.raw, R: record.raw + '\n', I: sentBytes }
      try {
        await b.start()
        await b.choose(drive)
        const before = new Set<string>()
        for (const step of order.split('') as (keyof typeof files)[]) {
          await put(files[step], come[step])
          before.add(step)
          await b.pass()
          const have = before.has('R') && before.has('I')
          if (before.has('N')) {
            const body = (await b.details(id)).note.bodyJson
            assert.ok(body.includes('caption') && body.includes(pic.asset.assetId))
          }
          assert.equal(
            !!(await b.db.call('attachments.get', { id: pic.asset.assetId })),
            before.has('R')
          )
          await shown(b, pic, have ? 200 : 404)
        }
        for (const step of order.split('') as (keyof typeof files)[]) {
          await rm(files[step])
          before.delete(step)
          await b.pass('full')
          assert.ok((await b.details(id)).note.bodyJson.includes(pic.asset.assetId))
          assert.ok(await b.db.call('attachments.get', { id: pic.asset.assetId }))
          await shown(b, pic, before.has('I') ? 200 : 404)
          if (before.has('I')) await whole(file, PNG)
          else assert.equal((await b.app.status()).gone?.count, 1)
        }
        await b.close()
        await b.finish()
      } finally {
        await b.clean()
      }
    })
  )

test('I8 refuse corrupt data, a foreign folder and a real exclusive lock', () =>
  withLibrary(async (p, root, lib) => {
    const pic = await paste(p)
    await p.sent()
    const file = published(root, pic)
    await whole(file, PNG)
    await shown(p, pic)
    await writeFile(file, Buffer.alloc(PNG.length, 7))
    await shown(p, pic, 422)
    await whole(file, Buffer.alloc(PNG.length, 7))
    await writeFile(file, PNG)
    if (process.platform === 'win32') await locked(file, () => shown(p, pic, 503))
    await mark(root, randomUUID())
    await shown(p, pic, 503)
    await mark(root, lib)
    await shown(p, pic)
    await rm(file)
    await shown(p, pic, 404)
  }))

test('I9 no images directory, unknown images and names seen before records', () =>
  withLibrary(async (p, root, lib) => {
    const first = ownOf(root, lib, 'images/' + hash(PNG) + '.png')
    const never = await paste(p)
    await rm(
      path.join(
        p.userData,
        'data',
        'attachments',
        lib,
        'objects',
        never.asset.revision + '.' + never.asset.assetId
      )
    )
    await p.pass()
    await shown(p, never, 404)
    assert.equal((await p.app.status()).gone, null)
    await put(first, PNG)
    await put(path.join(path.dirname(first), 'user.png'), 'kept')
    await mkdir(path.join(path.dirname(first), hash(png(5)) + '.png'))
    await p.pass()
    await rm(path.dirname(first), { recursive: true })
    const notice = (await p.pass()).gone
    assert.ok(notice)
    assert.equal(notice.count, 1)
    assert.ok(Number.isSafeInteger(notice.upTo))
    await p.restart()
    assert.deepEqual((await p.app.status()).gone, notice)
    assert.deepEqual((await p.db.call('folder.counts', null)).gone, notice)
    await p.app.noted(notice.upTo)
    assert.equal((await p.app.status()).gone, null)
    await p.restart()
    assert.equal((await p.app.status()).gone, null)
    await put(first, PNG)
    assert.equal((await p.pass()).gone, null)
    await rm(first)
    const again = (await p.pass()).gone
    assert.ok(again)
    assert.equal(again.count, 1)
    assert.ok(again.upTo > notice.upTo)
  }))

test('I9 incomplete enumeration, foreign marker, and a second finding while the first is shown', () =>
  withLibrary(async (p, root, lib) => {
    const one = await paste(p)
    const two = await paste(p, png(2))
    await p.sent()
    const file = published(root, one)
    await whole(file, PNG)
    await rm(file)
    // A drive can fail after yielding names. Node cannot reliably force a late enumeration
    // error, so the worker reads the real names then refuses the answer.
    const allow = p.order(['names'], '/images$', { code: 'EIO' }, 'after')
    const failedBefore = p.events('names', '/images$', 'failed')
    const broken = await p.pass()
    allow()
    assert.equal(broken.gone, null)
    assert.ok(p.events('names', '/images$', 'failed') > failedBefore)
    await mark(root, randomUUID())
    assert.equal((await p.pass()).gone, null)
    await mark(root, lib)
    const first = (await p.pass()).gone
    assert.ok(first)
    assert.equal(first.count, 1)
    await rm(published(root, two))
    const both = (await p.pass()).gone
    assert.ok(both)
    assert.equal(both.count, 2)
    assert.ok(both.upTo > first.upTo)
    await p.app.noted(first.upTo)
    assert.deepEqual((await p.app.status()).gone, { count: 1, recordings: 0, upTo: both.upTo })
    await put(published(root, two), png(2))
    assert.equal((await p.pass()).gone, null)
    await rm(published(root, two))
    assert.equal((await p.pass()).gone?.count, 1)
  }))

test('I9 only names are inspected, even before a record comes', () =>
  withLibrary(async (p, root, lib) => {
    const file = ownOf(root, lib, 'images/' + hash(PNG) + '.png')
    await put(file, PNG)
    const beforeNames = p.events('names', '/images$', 'after')
    const previous = p.events('read', '/images/')
    assert.equal((await p.pass('full')).gone, null)
    assert.equal(p.events('read', '/images/'), previous)
    assert.ok(p.events('names', '/images$', 'after') > beforeNames)
    await rm(file)
    assert.equal((await p.pass()).gone?.count, 1)
  }))

for (const value of [0, 1.5, -1, '1'])
  test('I15 noted refuses ' + JSON.stringify(value), () =>
    withLibrary(async (p, root) => {
      const pic = await paste(p)
      await p.sent()
      await rm(published(root, pic))
      const notice = (await p.pass()).gone
      assert.ok(notice)
      // Feed the runtime boundary the value a typed caller cannot send.
      await assert.rejects(p.app.noted(value as number), { code: 'invalid_request' })
      assert.deepEqual((await p.app.status()).gone, notice)
      await p.app.noted(notice.upTo)
      assert.equal((await p.app.status()).gone, null)
    })
  )

test('I9 I10 the daily database put back has no old findings and preserves the note', () =>
  withLibrary(async (p, root, lib) => {
    const pic = await paste(p)
    const id = await savePicture(p, pic)
    await p.sent()
    const file = published(root, pic)
    await whole(file, PNG)
    await rm(file)
    assert.equal((await p.pass()).gone?.count, 1)
    const { file: source } = await p.db.call('backup', {
      directory: path.join(p.directory, 'backups'),
      keep: 1
    })
    // A restored profile must actually be empty.
    const next = new Program(p.directory, path.join(p.directory, 'empty'))
    assert.equal(await restoreCopy(source, next.userData), lib)
    try {
      await next.start()
      await next.choose(root)
      assert.equal((await next.app.status()).gone, null)
      assert.ok((await next.details(id)).note.bodyJson.includes(pic.asset.assetId))
      await shown(next, pic, 404)
      await next.close()
    } finally {
      await next.clean()
    }
  }))

test('I9 a complete list whose marker changed while it was coming proves no loss', () =>
  withLibrary(async (p, root, lib) => {
    const pic = await paste(p)
    await p.sent()
    const file = published(root, pic)
    await whole(file, PNG)
    await rm(file)
    const rule = '/images$'
    const count = p.events('names', rule, 'after')
    const release = p.order(['names'], rule, 'hold', 'after')
    const pass = p.pass()
    const over = watch(pass)
    try {
      await until(
        'the names or the end of the pass',
        () => p.events('names', rule, 'after') > count || over.done
      )
      assert.ok(p.events('names', rule, 'after') > count)
      await mark(root, randomUUID())
    } finally {
      release()
    }
    assert.equal((await pass).gone, null)
    await mark(root, lib)
    assert.equal((await p.pass()).gone?.count, 1)
  }))

test('I9 names of ordinary files only, a missing directory and a real file kept closed', () =>
  withLibrary(async (p, root, lib) => {
    const { names } = createDiskFiles()
    const folder = ownOf(root, lib, 'images')
    assert.equal(await names(folder), null)
    const first = path.join(folder, 'first')
    await put(first, PNG)
    await mkdir(path.join(folder, 'second'))
    const list = async () => {
      const got = await names(folder)
      assert.ok(got)
      assert.deepEqual(
        [...got].sort((a, b) => a.name.localeCompare(b.name)),
        [
          { name: 'first', file: true },
          { name: 'second', file: false }
        ]
      )
    }
    if (process.platform === 'win32') await locked(first, list)
    else await list()
    await rm(folder, { recursive: true })
    await put(folder, 'a file')
    await assert.rejects(names(folder))
  }))
