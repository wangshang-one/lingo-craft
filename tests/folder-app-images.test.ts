import assert from 'node:assert/strict'
import { test } from 'node:test'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile, stat, utimes } from 'node:fs/promises'
import { hash } from '../src/main/attachments/files'
import { commandsOf, imagesOf, PNG } from './folder-app-images'
import {
  until,
  ownOf,
  withLibrary,
  withTemp,
  query,
  namesIn,
  type Program
} from './folder-app-support'
import { createDiskFiles, type DiskStep } from '../src/main/folder/disk'
import { readPart, put, treeOf } from './folder-support'
import {
  die,
  paste,
  waitingFile,
  published,
  whole,
  shown,
  objectDir,
  savePicture,
  locked,
  png
} from './image-fixtures'
import { localSteps, driveSteps } from './image-process'

async function imageJournal(program: Program, library: string) {
  const [{ computer }] = await query<{ computer: string }>(
    program.databaseOf(library),
    'SELECT computer FROM folder_state'
  )
  return `index/${program.clock.now().toISOString().slice(0, 7)}.${computer}.jsonl`
}

async function imageFiles(directory: string, journal: string) {
  const names = await namesIn(directory)
  assert.deepEqual(
    names.filter((name) => name.startsWith('index/')),
    [journal]
  )
  return names.filter((name) => name !== journal)
}

for (const step of localSteps)
  test('I1 kill after ' + step, () =>
    withLibrary(async (p, root, library) => {
      const file = p.databaseOf(library)
      await p.close()
      await die(p, step)
      const assets = await query<{ id: string; revision: string }>(
        file,
        'SELECT id, revision FROM managed_assets'
      )
      const notes = await query<{ body_json: string }>(file, 'SELECT body_json FROM notes')
      assert.equal(assets.length, Number(localSteps.indexOf(step) >= localSteps.indexOf('record')))
      assert.equal(notes.length, Number(step === 'note'))
      const objects = objectDir(p, library)
      if (['local bytes', 'local flush'].includes(step))
        assert.deepEqual(
          (await namesIn(objects)).filter((name) => name.startsWith(hash(PNG))),
          [],
          'no final name before the flush and rename'
        )
      if (localSteps.indexOf(step) >= localSteps.indexOf('local rename')) {
        const [name] = (await namesIn(objects)).filter((file) => file.startsWith(hash(PNG)))
        assert.ok(name)
        await whole(path.join(objects, name), PNG)
        if (assets.length) {
          assert.equal(name, hash(PNG) + '.' + assets[0].id)
          assert.equal(assets[0].revision, hash(PNG))
          if (notes.length) assert.ok(notes[0].body_json.includes(assets[0].id))
        }
      }
      await p.open()
      await p.sent()
      const fileOnDrive = ownOf(root, library, 'images/' + hash(PNG) + '.png')
      if (assets.length) {
        await whole(fileOnDrive, PNG)
        if (step === 'note')
          assert.equal(
            (await readPart(root)).notes.filter((n) => n.body.includes(assets[0].id)).length,
            1
          )
      } else assert.equal(existsSync(fileOnDrive), false)
    })
  )

for (const step of driveSteps)
  test('I2 kill at ' + step, () =>
    withLibrary(async (p, root) => {
      const picture = await paste(p)
      const local = waitingFile(p, picture)
      const file = published(root, picture)
      // Close with the drive away: only the next start may send the object.
      const away = root + '.away'
      await rename(root, away)
      await p.close()
      await rename(away, root)
      await whole(local, PNG)
      await die(p, step)
      if (step === 'temporary-written') {
        const directory = path.dirname(file)
        const journal = await imageJournal(p, picture.reference.libraryId)
        const names = await imageFiles(directory, journal)
        assert.equal(names.length, 1)
        const temp = path.join(directory, names[0])
        await whole(temp, PNG)
        const stale = new Date(p.clock.now().getTime() - 26 * 3600000)
        await utimes(temp, stale, stale)
      }
      if (step !== 'removed') await whole(local, PNG)
      else assert.ok(!existsSync(local))
      if (driveSteps.indexOf(step) >= driveSteps.indexOf('renamed')) await whole(file, PNG)
      else assert.ok(!existsSync(file))
      if (step === 'removed') {
        await rm(file)
        await p.open()
        assert.equal(
          (await p.app.status()).gone?.count,
          1,
          'seen before removal, even across death'
        )
        await put(file, PNG)
      } else await p.open()
      await p.sent()
      assert.ok(!existsSync(local))
      await whole(file, PNG)
      if (step === 'temporary-written') {
        await p.pass('full')
        assert.deepEqual(
          await namesIn(path.dirname(file)),
          [path.basename(file), await imageJournal(p, picture.reference.libraryId)].sort()
        )
      }
      await shown(p, picture)
    })
  )

for (const step of ['before local flush', 'before local rename'])
  test('I1 refuse ' + step + ', then retry the paste', () =>
    withLibrary(async (p, root, lib) => {
      await p.close()
      await die(p, 'refuse ' + step)
      assert.deepEqual(await query(p.databaseOf(lib), 'SELECT id FROM managed_assets'), [])
      await p.open()
      assert.deepEqual(
        (await readPart(root)).lines.filter((l) => l.kind === 'managed-asset'),
        []
      )
      const next = await paste(p)
      await whole(waitingFile(p, next), PNG)
      await p.sent()
      await whole(published(root, next), PNG)
    })
  )

for (const existing of [false, true])
  for (const [step, action] of [
    ['flushed', 'refuse'],
    ['destination-flushed', 'refuse'],
    ['destination-flushed', 'damage']
  ] as const)
    if (!existing || step === 'destination-flushed')
      test(
        'I2 ' +
          (existing ? 'existing whole ' : 'new ') +
          step +
          ' ' +
          action +
          ' leaves a whole waiting copy even when visible',
        () =>
          withLibrary(async (p, root) => {
            p.imageStep(step, action)
            await p.restart()
            const picture = await paste(p)
            const local = waitingFile(p, picture)
            const file = published(root, picture)
            if (existing) await put(file, PNG)
            const before = (await p.app.status()).checkedAt
            const hits = p.events('thread', step, 'stands')
            const status = await p.pass()
            assert.ok(p.events('thread', step, 'stands') > hits, step)
            await whole(local, PNG)
            if (step === 'destination-flushed') {
              if (action === 'damage') assert.notEqual(hash(await readFile(file)), hash(PNG))
              else await whole(file, PNG)
            }
            assert.equal(status.waiting, 1)
            assert.deepEqual(status.skipped, [{ file, reason: 'refused' }])
            assert.ok(status.checkedAt && status.checkedAt !== before)
            p.imageStep('off', 'refuse')
            await p.pass()
            await whole(file, PNG)
            assert.ok(!existsSync(local))
          })
      )

for (const shape of ['whole', 'cut', 'wrong', 'locked', 'directory']) {
  test(
    'I2 I3 existing ' + shape,
    { skip: shape === 'locked' && process.platform !== 'win32' },
    () =>
      withLibrary(async (p, root) => {
        const picture = await paste(p)
        const local = waitingFile(p, picture)
        const file = published(root, picture)
        const wrong = Buffer.alloc(PNG.length, 31)
        await whole(local, PNG)
        if (shape === 'directory') await mkdir(file, { recursive: true })
        else
          await put(file, shape === 'cut' ? PNG.subarray(0, 17) : shape === 'wrong' ? wrong : PNG)
        const refused = async () => {
          const previous = (await p.app.status()).checkedAt
          const result = await p.pass()
          assert.ok(result.checkedAt && result.checkedAt !== previous)
          assert.equal(result.waiting, 1)
          assert.deepEqual(result.skipped, [{ file, reason: 'refused' }])
          await whole(local, PNG)
        }
        if (shape === 'locked') {
          await locked(file, async () => {
            for (let attempt = 0; attempt < 8; attempt++) {
              await refused()
              assert.deepEqual(
                await namesIn(path.dirname(file)),
                [path.basename(file), await imageJournal(p, picture.reference.libraryId)].sort()
              )
            }
            await shown(p, picture)
          })
          await whole(file, PNG)
        }
        if (shape === 'directory') {
          await refused()
          assert.ok((await stat(file)).isDirectory())
          await rm(file, { recursive: true })
        }
        const original = shape === 'whole' ? await stat(file, { bigint: true }) : null
        assert.equal((await p.pass()).waiting, 0)
        await whole(file, PNG)
        if (original) assert.equal((await stat(file, { bigint: true })).ino, original.ino)
        assert.ok(!existsSync(local))
        await p.pass()
        await whole(file, PNG)
      })
  )
}

test(
  'I7 a locked target and refused cleanup together bound the temporary files',
  { skip: process.platform !== 'win32' },
  () =>
    withLibrary(async (p, root) => {
      p.imageStep('cleanup only', 'refuse')
      await p.restart()
      const pic = await paste(p)
      const file = published(root, pic)
      const directory = path.dirname(file)
      const journal = await imageJournal(p, pic.reference.libraryId)
      const temps = async () =>
        (await imageFiles(directory, journal)).filter((name) => name !== path.basename(file))
      await put(file, PNG.subarray(0, 17))
      const before = p.events('thread', 'temporary removal', 'stands')
      let leftover: string | undefined
      let identity: bigint | undefined
      await locked(file, async () => {
        for (let attempt = 0; attempt < 8; attempt++) {
          assert.equal((await p.pass()).waiting, 1)
          await whole(waitingFile(p, pic), PNG)
          const current = await temps()
          assert.ok(current.length <= 1, JSON.stringify(current))
          if (current.length) {
            leftover ??= current[0]
            assert.deepEqual(current, [leftover])
            const info = await stat(path.join(directory, current[0]), { bigint: true })
            identity ??= info.ino
            assert.equal(info.ino, identity)
          } else assert.equal(leftover, undefined, 'a refused removal lost its temporary')
        }
      })
      // A lock detected before temporary creation needs no cleanup.
      if (leftover) {
        assert.ok(
          p.events('thread', 'temporary removal', 'stands') > before,
          'the locked target must trigger cleanup of the temporary'
        )
        const left = [leftover]
        assert.equal((await p.pass()).waiting, 1)
        assert.deepEqual(await temps(), left)
      }
      p.imageStep('off', 'refuse')
      await p.sent()
      await whole(file, PNG)
      assert.deepEqual(await temps(), [])
      assert.ok(!existsSync(waitingFile(p, pic)))
    })
)

test('I7 failed cleanup never adds another temporary image and retry delivers it', () =>
  withLibrary(async (p, root) => {
    p.imageStep('temporary removal', 'refuse')
    await p.restart()
    const pic = await paste(p)
    const file = published(root, pic)
    // Refuse a flush after creation and refuse the cleanup as well.
    const writes = p.events('thread', 'flushed', 'stands')
    const directory = path.dirname(file)
    const journal = await imageJournal(p, pic.reference.libraryId)
    const others = async () =>
      (await imageFiles(directory, journal)).filter((n) => n !== path.basename(file))
    for (let i = 0; i < 8; i++) {
      const result = await p.pass()
      assert.equal(result.waiting, 1)
      await whole(waitingFile(p, pic), PNG)
      assert.ok((await others()).length <= 1)
    }
    assert.ok(p.events('thread', 'temporary removal', 'stands'))
    assert.equal(p.events('thread', 'flushed', 'stands') - writes, 1)
    const [remaining] = await others()
    assert.ok(remaining)
    const original = await stat(path.join(directory, remaining), { bigint: true })

    p.imageStep('cleanup only', 'refuse')
    assert.equal((await p.pass()).waiting, 1)
    assert.deepEqual(await others(), [remaining])
    assert.equal((await stat(path.join(directory, remaining), { bigint: true })).ino, original.ino)
    assert.equal(p.events('thread', 'flushed', 'stands') - writes, 1)
    assert.ok(!existsSync(file))
    p.imageStep('off', 'refuse')
    await p.sent()
    await whole(file, PNG)
    assert.deepEqual(await others(), [])
    assert.ok(!existsSync(waitingFile(p, pic)))
  }))

test('I7 only stale plain image temporaries left by another process go', () =>
  withLibrary(async (p, root, lib) => {
    const directory = ownOf(root, lib, 'images')
    const temp = () => path.join(directory, '.~' + hash(PNG) + '.png.' + randomUUID() + '.tmp')
    const old = temp()
    const fresh = temp()
    const unknown = temp() + '.user'
    const folder = temp()
    const now = p.clock.now()
    const earlier = new Date(now.getTime() - 26 * 3600000)
    for (const file of [old, fresh, unknown]) {
      await put(file, PNG)
      const time = file === fresh ? now : earlier
      await utimes(file, time, time)
    }
    await mkdir(folder)
    await utimes(folder, earlier, earlier)
    await p.pass('full')
    assert.ok(!existsSync(old))
    await whole(fresh, PNG)
    await whole(unknown, PNG)
    assert.ok((await stat(folder)).isDirectory())
  }))
test('I5 equal pictures, also with a second request still in preview', () =>
  withLibrary(async (p, root) => {
    const a = await paste(p)
    const b = await paste(p, PNG, false)
    assert.notEqual(a.asset.assetId, b.asset.assetId)
    await p.pass()
    const file = published(root, a)
    await whole(file, PNG)
    assert.ok(!existsSync(waitingFile(p, a)))
    await whole(waitingFile(p, b), PNG)
    await shown(p, b)
    await rm(file)
    const answer = await imagesOf(p).service.api.adopt(b.requestId)
    assert.ok(answer.ok)
    await shown(p, answer)
    await p.sent()
    await whole(file, PNG)
    assert.ok(!existsSync(waitingFile(p, b)))
  }))

test('I5 the drive takes the image back just before the first removal', () =>
  withLibrary(async (p, root) => {
    const gate = new Int32Array(new SharedArrayBuffer(4))
    p.imageStep('before removal', 'pause', gate.buffer)
    await p.restart()
    const first = await paste(p)
    const file = published(root, first)
    const before = p.messages.length
    const pass = p.pass()
    try {
      await until(
        'about to remove the first copy',
        () => Atomics.load(gate, 0) === 1 || p.messages.length > before,
        3000
      )
      assert.equal(Atomics.load(gate, 0), 1)
      await whole(file, PNG)
      await rm(file)
    } finally {
      Atomics.store(gate, 0, 2)
      Atomics.notify(gate, 0)
      await pass
    }
    assert.equal(Atomics.load(gate, 0), 3)
    assert.ok(!existsSync(waitingFile(p, first)))
    assert.equal((await p.pass()).gone?.count, 1)
  }))

test('I6 first pass takes old objects, including history, but leaves damage, wrong kind and orphans', () =>
  withLibrary(async (p, root, lib) => {
    const beforeOld = (await p.app.status()).checkedAt
    const old = await paste(p)
    const history = await paste(p, png(2))
    const id = await savePicture(p, history)
    await p.edit(id, 'only text now')
    const broken = await paste(p, png(3))
    const wrong = await paste(p, png(4))
    const orphan = await paste(p, png(5), false)
    const legacy = (digest: string) => path.join(objectDir(p, lib), digest)
    for (const pic of [old, history, broken, wrong, orphan]) {
      const name = legacy(pic.asset.revision)
      if (existsSync(waitingFile(p, pic))) await rename(waitingFile(p, pic), name)
      else assert.equal(hash(await readFile(name)), pic.asset.revision)
    }
    await writeFile(legacy(broken.asset.revision), png(6))
    await p.db.call('attachments.register', {
      ...wrong.asset,
      assetId: randomUUID(),
      revision: hash(png(7)),
      mime: 'image/jpeg'
    })
    await put(legacy(hash(png(7))), png(7))
    const away = root + '.away'
    await rename(root, away)
    await p.close()
    await rename(away, root)
    p.clock.tick(2000)
    await p.open()
    for (const [pic, bytes] of [
      [old, PNG],
      [history, png(2)],
      [wrong, png(4)]
    ] as const) {
      await whole(published(root, pic), bytes)
      assert.ok(!existsSync(legacy(pic.asset.revision)))
    }
    await whole(legacy(orphan.asset.revision), png(5))
    assert.ok(!existsSync(published(root, orphan)))
    const status = await p.app.status()
    assert.equal(status.waiting, 2)
    for (const digest of [broken.asset.revision, hash(png(7))]) {
      assert.ok(
        status.skipped.some((item) => item.file === legacy(digest) && item.reason === 'damaged')
      )
      assert.ok(!existsSync(ownOf(root, lib, 'images/' + digest + '.png')))
    }
    assert.ok(status.checkedAt && status.checkedAt !== beforeOld)
    await whole(legacy(broken.asset.revision), png(6))
    await whole(legacy(hash(png(7))), png(7))
  }))

test('I11 refused, cancelled and prepared only stay private, a chosen file gives only its name', () =>
  withLibrary(async (p, root, lib) => {
    const chosen = path.join(p.directory, 'private-pictures', '旅.png')
    await put(chosen, PNG)
    const { service } = imagesOf(p, { pickImage: async () => chosen })
    const picked = randomUUID()
    assert.ok((await service.api.prepare(picked)).ok)
    const answer = await service.api.adopt(picked)
    assert.ok(answer.ok)
    const cancel = await paste(p, png(1), false)
    await service.api.cancel(cancel.requestId)
    assert.equal((await service.api.adopt(cancel.requestId)).ok, false)
    const refused = await paste(p, png(2), false)
    await writeFile(waitingFile(p, refused), 'broken')
    assert.equal((await service.api.adopt(refused.requestId)).ok, false)
    const preview = await paste(p, png(3), false)
    await p.restart()
    await p.sent()
    await whole(waitingFile(p, preview), png(3))
    const lines = (await readPart(root)).lines.filter((line) => line.kind === 'managed-asset')
    assert.deepEqual(
      lines.map((l) => l.id),
      [answer.asset.assetId]
    )
    assert.ok(lines[0].raw.includes('旅.png'))
    assert.deepEqual(
      await namesIn(ownOf(root, lib, 'images')),
      [hash(PNG) + '.png', await imageJournal(p, lib)].sort()
    )
    for (const { bytes } of (await treeOf(root)).values()) {
      const text = bytes.toString().replaceAll('\\\\', '/').replaceAll('\\', '/')
      assert.ok(!text.toLowerCase().includes(p.directory.replaceAll('\\', '/').toLowerCase()))
    }
  }))

test('I1 the file loses its last byte between preview and registration: no record can escape', () =>
  withLibrary(async (p, root) => {
    const pending = await paste(p, PNG, false)
    await shown(p, pending)
    const local = waitingFile(p, pending)
    await writeFile(local, PNG.subarray(0, -1))
    const service = imagesOf(p).service
    const response = await service.api.adopt(pending.requestId)
    assert.ok(!response.ok)
    assert.deepEqual(await p.db.call('attachments.list', null), [])
    await p.pass()
    assert.ok(!(await readPart(root)).lines.some((item) => item.id === pending.asset.assetId))
    assert.ok(!existsSync(published(root, pending)))
  }))

test('I1 I11 SQLite refuses registration, then the same paste succeeds', () =>
  withLibrary(async (p, root) => {
    const { service } = imagesOf(p)
    const id = randomUUID()
    const prepared = await service.api.prepare(id, PNG)
    assert.ok(prepared.ok)
    const db = new DatabaseSync(p.db.status.file)
    try {
      db.exec(
        "CREATE TRIGGER refuse_image BEFORE INSERT ON managed_assets BEGIN SELECT RAISE(ABORT,'test refusal'); END"
      )
      assert.equal((await service.api.adopt(id)).ok, false)
      await p.pass()
      assert.equal(db.prepare('SELECT count(*) AS n FROM managed_assets').get()!.n, 0)
      assert.equal(
        (await readPart(root)).lines.some((row) => row.id === prepared.asset.assetId),
        false
      )
      assert.equal(existsSync(published(root, prepared)), false)
      await shown(p, prepared)
      db.exec('DROP TRIGGER refuse_image')
      const accepted = await service.api.adopt(id)
      assert.ok(accepted.ok)
      await savePicture(p, accepted)
      await p.sent()
      await whole(published(root, accepted), PNG)
    } finally {
      db.close()
    }
  }))

test('I3 serve refuses an altered object on this computer', () =>
  withLibrary(async (p, root) => {
    const pic = await paste(p)
    await shown(p, pic)
    await writeFile(waitingFile(p, pic), Buffer.alloc(PNG.length, 5))
    await shown(p, pic, 422)
    assert.ok(!existsSync(published(root, pic)))
  }))

for (const naming of ['asset-specific', 'legacy']) {
  for (const shape of ['damaged', 'cut', 'locked']) {
    for (const folderHasImage of [true, false]) {
      test(
        'I14 ' +
          naming +
          ' ' +
          shape +
          ' object, folder image ' +
          (folderHasImage ? 'whole' : 'absent'),
        { skip: shape === 'locked' && process.platform !== 'win32' },
        () =>
          withLibrary(async (p, root) => {
            const pic = await paste(p)
            const target = published(root, pic)
            const local = waitingFile(p, pic)
            const object = naming === 'legacy' ? path.join(objectDir(p), pic.asset.revision) : local
            if (object !== local) await rename(local, object)
            if (shape === 'damaged') await writeFile(object, Buffer.alloc(PNG.length, 5))
            if (shape === 'cut') await writeFile(object, PNG.subarray(0, -1))
            if (folderHasImage) await put(target, PNG)
            assert.equal(existsSync(target), folderHasImage)
            // Ask through the registered reference without a pass that could repair either copy.
            const check = async () => {
              const response = await imagesOf(p).service.serve(new Request(pic.url))
              assert.equal(response.status, folderHasImage ? 200 : shape === 'locked' ? 503 : 422)
              if (folderHasImage) assert.deepEqual(Buffer.from(await response.arrayBuffer()), PNG)
            }
            if (shape === 'locked') await locked(object, check)
            else await check()
          })
      )
    }
  }
}

test('I14 preview serves only the file belonging to this preparation', () =>
  withLibrary(async (p, root) => {
    const preview = await paste(p, PNG, false)
    const local = waitingFile(p, preview)
    const legacy = path.join(objectDir(p), preview.asset.revision)
    const other = await paste(p, PNG, false)
    await put(legacy, PNG)
    await put(published(root, preview), PNG)
    await shown(p, preview)
    await writeFile(local, PNG.subarray(0, -1))
    await shown(p, preview, 422)
    await rm(local)
    await shown(p, preview, 404)
    await shown(p, other)
  }))

for (const [arrival, abandoned] of [
  ['whole', false],
  ['other bytes', false],
  ['other bytes', true]
] as const) {
  test(
    'I15 replace with ' + arrival + ' arriving at flushed' + (abandoned ? ', then abandoned' : ''),
    () =>
      withTemp(async (directory) => {
        const file = path.join(directory, hash(PNG) + '.png')
        const arrivalBytes = arrival === 'whole' ? PNG : Buffer.alloc(PNG.length, 17)
        const steps: DiskStep[] = []
        let active = true
        const files = createDiskFiles((step, target) => {
          assert.equal(target, file)
          steps.push(step)
          if (step === 'flushed') {
            writeFileSync(file, arrivalBytes, { flag: 'wx' })
            if (abandoned) active = false
          }
        })
        const result = await files.replace(
          file,
          PNG,
          Object.assign(() => active, { imageComputer: randomUUID() })
        )
        if (abandoned) {
          assert.equal(result, false)
          assert.deepEqual(steps, ['temporary-written', 'flushed'])
          assert.deepEqual(await readFile(file), arrivalBytes)
        } else {
          assert.equal(result, true, 'a readable arrival must be replaced in the same pass')
          assert.deepEqual(steps, [
            'temporary-written',
            'flushed',
            'renamed',
            'destination-flushed',
            'verified'
          ])
          assert.deepEqual(await readFile(file), PNG)
          assert.deepEqual(await namesIn(directory), [path.basename(file)])
        }
      })
  )
}

for (const arrival of ['directory', 'locked']) {
  test(
    'I15 a ' + arrival + ' arrives at flushed and the picture waits',
    { skip: arrival === 'locked' && process.platform !== 'win32' },
    () =>
      withLibrary(async (p, root) => {
        const gate = new Int32Array(new SharedArrayBuffer(4))
        p.imageStep('flushed', 'pause', gate.buffer)
        await p.restart()
        const pic = await paste(p)
        const file = published(root, pic)
        const bytes = Buffer.alloc(PNG.length, 17)
        const before = p.messages.length
        const pass = p.pass()
        const release = () => {
          Atomics.store(gate, 0, 2)
          Atomics.notify(gate, 0)
        }
        try {
          await until(
            'the staged image is flushed or the pass ended',
            () => Atomics.load(gate, 0) === 1 || p.messages.length > before
          )
          assert.equal(Atomics.load(gate, 0), 1)
          if (arrival === 'directory') await mkdir(file)
          else await writeFile(file, bytes, { flag: 'wx' })
          const refused = async () => {
            release()
            const status = await pass
            assert.equal(status.waiting, 1)
            assert.deepEqual(status.skipped, [{ file, reason: 'refused' }])
            await whole(waitingFile(p, pic), PNG)
            assert.deepEqual(
              (await readdir(path.dirname(file))).sort(),
              [path.basename(file), 'index'].sort()
            )
            assert.deepEqual(await namesIn(path.join(path.dirname(file), 'index')), [
              path.basename(await imageJournal(p, pic.reference.libraryId))
            ])
          }
          if (arrival === 'directory') {
            await refused()
            assert.ok((await stat(file)).isDirectory())
            await rm(file, { recursive: true })
          } else {
            await locked(file, refused)
            assert.deepEqual(await readFile(file), bytes)
          }
        } finally {
          release()
          await pass
        }
        p.imageStep('off', 'refuse')
        assert.equal((await p.pass()).waiting, 0)
        await whole(file, PNG)
        assert.ok(!existsSync(waitingFile(p, pic)))
      })
  )
}

for (const fault of ['kill', 'refuse flush']) {
  test('I15 ' + fault + ' after renaming over a whole arrival preserves the waiting copy', () =>
    withLibrary(async (p, root) => {
      if (fault === 'refuse flush') {
        p.imageStep('before destination flush', 'refuse', undefined, PNG)
        await p.restart()
      }
      const pic = await paste(p)
      const local = waitingFile(p, pic)
      const file = published(root, pic)
      assert.ok(!existsSync(file))
      if (fault === 'kill') {
        const away = root + '.away'
        await rename(root, away)
        try {
          await p.close()
        } finally {
          await rename(away, root)
        }
        await die(p, 'renamed', PNG, PNG)
      } else {
        const step = 'before destination flush'
        const before = p.events('thread', step, 'stands')
        const status = await p.pass()
        assert.equal(
          p.events('thread', step, 'stands'),
          before + 1,
          'the flush after renaming was never reached'
        )
        assert.equal(status.waiting, 1)
        assert.deepEqual(status.skipped, [{ file, reason: 'refused' }])
        p.imageStep('off', 'refuse')
      }
      await whole(local, PNG)
      await whole(file, PNG)
      assert.deepEqual(
        await namesIn(path.dirname(file)),
        [path.basename(file), await imageJournal(p, pic.reference.libraryId)].sort()
      )
      if (fault === 'kill') await p.open()
      else assert.equal((await p.pass()).waiting, 0)
      await whole(file, PNG)
      assert.ok(!existsSync(local))
      assert.deepEqual(
        await namesIn(path.dirname(file)),
        [path.basename(file), await imageJournal(p, pic.reference.libraryId)].sort()
      )
    })
  )
}

const imageFormats = [
  {
    mime: 'image/jpeg',
    ext: 'jpg',
    fixture:
      '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAaEAACAwEBAAAAAAAAAAAAAAABAgADBAUR/8QAFQEBAQAAAAAAAAAAAAAAAAAABAb/xAAbEQACAQUAAAAAAAAAAAAAAAAAAQIEMTNxsf/aAAwDAQACEQMRAD8ArgwY352VmyUMzVISTWCSfBERIiV2Pqc09vp//9k='
  },
  {
    mime: 'image/webp',
    ext: 'webp',
    fixture:
      'UklGRkoAAABXRUJQVlA4ID4AAAAwAgCdASoCAAIAAUAmJaACdLoB+AADIPG/gAD+TyT11wb6H4HmUJ+cBgxf/mwNUWb6Af/aWfqWfqWf4qAAAA=='
  }
]

for (const { mime, ext, fixture } of imageFormats)
  test('I15 ' + mime + ' is published with .' + ext, () =>
    withLibrary(async (p, root, library) => {
      const bytes = Buffer.from(fixture, 'base64')
      const pic = await paste(p, bytes)
      assert.equal(pic.asset.mime, mime)
      assert.equal((await p.pass()).waiting, 0)
      const directory = ownOf(root, library, 'images')
      const name = hash(bytes) + '.' + ext
      assert.deepEqual(
        await namesIn(directory),
        [name, await imageJournal(p, pic.reference.libraryId)].sort()
      )
      assert.deepEqual(await readFile(path.join(directory, name)), bytes)
      assert.ok(!existsSync(waitingFile(p, pic)))
    })
  )

for (const fault of ['no JSON', 'another request', 'bad asset id', 'unknown state'])
  test('I15 a log with ' + fault + ' refuses without changing objects', () =>
    withLibrary(async (p) => {
      const bytes = png(1)
      const existing = await paste(p, bytes, false)
      const { service, root } = imagesOf(p)
      const imports = path.join(root, 'imports')
      const logFile = path.join(imports, existing.requestId + '.json')
      const log = JSON.parse(await readFile(logFile, 'utf8'))
      if (fault === 'another request') log.requestId = randomUUID()
      if (fault === 'bad asset id') {
        log.assetId = '../outside-objects'
        log.asset.assetId = log.assetId
      }
      if (fault === 'unknown state') log.state = 'unknown'
      await writeFile(logFile, fault === 'no JSON' ? '{' : JSON.stringify(log))
      const objectsBefore = await treeOf(objectDir(p))
      const importsBefore = await treeOf(imports)
      assert.equal(objectsBefore.size, 1)
      // Try adoption first so it sees the malformed log even if preparation overwrites it.
      for (const [operation, run] of [
        ['adopt', () => service.api.adopt(existing.requestId)],
        ['prepare', () => service.api.prepare(existing.requestId, bytes)]
      ] as const) {
        assert.equal((await run()).ok, false, `${operation} must refuse a log with ${fault}`)
        assert.deepEqual(await treeOf(objectDir(p)), objectsBefore)
        assert.deepEqual(await treeOf(imports), importsBefore)
        assert.deepEqual(await p.db.call('attachments.list', null), [])
      }
    })
  )

for (const loss of ['reply', 'ready log'])
  test('I15 registration with lost ' + loss + ' retries after publication as the same record', () =>
    withLibrary(async (p, folder) => {
      const prepared = await paste(p, PNG, false)
      const { root } = imagesOf(p)
      const log = path.join(root, 'imports', prepared.requestId + '.json')
      const pending = await readFile(log)
      const { client } = commandsOf(p.db, async (command) => {
        if (command !== 'attachments.register') return
        if (loss === 'reply') throw Error('lost registration reply')
        // Refuse the completion write after SQLite committed. The last durable
        // version of the import log is still the prepared one.
        await rm(log)
        await mkdir(log)
      })
      const { service } = imagesOf(p, { database: Promise.resolve(client) })
      assert.equal((await service.api.adopt(prepared.requestId)).ok, false)
      if (loss === 'ready log') {
        assert.ok((await stat(log)).isDirectory())
        await rm(log, { recursive: true })
        await writeFile(log, pending, { flag: 'wx' })
      }
      assert.deepEqual(await p.db.call('attachments.list', null), [prepared.asset])
      assert.equal((await p.pass()).waiting, 0)
      await whole(published(folder, prepared), PNG)
      assert.ok(!existsSync(waitingFile(p, prepared)))
      const retry = imagesOf(p).service
      const again = await retry.api.prepare(prepared.requestId, PNG)
      assert.ok(again.ok)
      assert.deepEqual(again.reference, prepared.reference)
      const adopted = await retry.api.adopt(prepared.requestId)
      assert.ok(adopted.ok)
      assert.deepEqual(adopted.asset, prepared.asset)
      assert.deepEqual(adopted.reference, prepared.reference)
      assert.deepEqual(await p.db.call('attachments.list', null), [prepared.asset])
      assert.deepEqual(await namesIn(objectDir(p)), [])
      await shown(p, adopted)
    })
  )
