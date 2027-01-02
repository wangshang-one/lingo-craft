import assert from 'node:assert/strict'
import { closeSync, existsSync, openSync, readFileSync, renameSync } from 'node:fs'
import { appendFile, open, readFile, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import type { Answer, System } from '../src/main/drive/look'
import { createDiskFiles } from '../src/main/folder'
import { assertFileBytes, put, withWorld, type World } from './folder-support'
import { bytesAt, digestOfBytes, folderPath, libraryAt, marker, unchanged } from './library-support'
import { mp3 } from './read-aloud-fixture'

const windows = { skip: process.platform !== 'win32' }
const full = { full: true } as const
const release = { full: true, release: true } as const
const waiting = (report: Awaited<ReturnType<ReturnType<typeof libraryAt>['pass']>>) =>
  report.former.reduce((total, place) => total + place.waiting, 0)

test(
  'LF1 release: a changed proof keeps the source until a newly compared proof is held',
  windows,
  () =>
    withWorld(async (world) => {
      const { a, old, target, source, first, second } = await journalFixture(world)
      const original = first.raw + '\n'
      const replacement = second.raw + '\n'
      const incoming = path.join(world.directory, 'drive replacement')
      const control = folderPath(old, 'learning/words/control.jsonl')
      await put(target, original)
      await put(incoming, replacement)
      await put(a.part('settings/independent-proof.jsonl'), replacement)
      await put(control, replacement)
      let replaced = false
      let heldOnRetry: boolean | undefined
      const pass = libraryAt(a, [old], {
        drive() {
          // Intake has already read the journal that proves the old source.
          if (!replaced) {
            renameSync(incoming, target)
            replaced = true
          }
          return { name: 'Fixture Drive' }
        },
        ask(file) {
          if (existsSync(source) && readFileSync(file, 'utf8').includes(first.raw))
            heldOnRetry = sharingRefusal(() => probeWrite(file))
          return 'confirmed'
        }
      })
      await pass.pass(full)
      assert.ok(replaced, 'the drive replaced the proof after the pass read the original log')
      await unchanged(target, replacement)
      await unchanged(source, original)
      // A detected directory change may defer all removals until the next full pass.
      for (let count = 0; count < 3; count++) await pass.pass(full)
      assert.equal(await bytesAt(control), null)
      assert.equal(await bytesAt(source), null, 'the newly published proof is eventually confirmed')
      assert.ok((await a.content()).lines.some(({ raw }) => raw === first.raw))
      assert.ok(
        heldOnRetry,
        'the confirmation of the new proof was obtained with its write access denied'
      )
    })
)

async function journalFixture(world: World) {
  const a = await world.computer('A')
  const id = a.saveWord('記録')
  await a.pass(full)
  const written = (await a.content()).lines
  const first = written.find((line) => line.kind === 'language-entry' && line.id === id)
  const second = written.find((line) => line.kind === 'entry-save')
  assert.ok(first && second && first.file === second.file)
  // Use a canonical name of a different computer at the destination; presence does not
  // depend on who writes it, and there is no local append waiting to notify Windows.
  const old = path.join(world.directory, 'former')
  const target = a.part(`learning/words/${world.iso().slice(0, 7)}.${world.newId()}.jsonl`)
  const source = folderPath(old, 'learning/words/old.jsonl')
  await marker(old, a.libraryId, 2)
  await put(target, first.raw + '\n' + second.raw + '\n')
  const otherProof = a.part(first.file)
  await rm(otherProof)
  await put(source, first.raw + '\n')
  return { a, old, target, source, first, second }
}

for (const changed of ['source bytes', 'proof bytes', 'new source', 'newly written proof'] as const)
  test(`LF1 release: ${changed} requires a new waiting report and a fresh order`, windows, () =>
    withWorld(async (world) => {
      const { a, old, source, target, first, second } = await journalFixture(world)
      const stable = folderPath(old, 'learning/words/unchanged.jsonl')
      await put(stable, second.raw + '\n')
      // Give the unchanged source an independent proof when replacing the other proof.
      const stableTarget = a.part('settings/elsewhere.jsonl')
      if (changed === 'proof bytes' || changed === 'newly written proof') {
        await put(stableTarget, second.raw + '\n')
        await put(target, first.raw + '\n')
      }
      const pass = libraryAt(a, [old], null)
      const counted = await pass.pass(full)
      assert.equal(waiting(counted), 2)
      const added = folderPath(old, 'learning/words/newly-arrived.jsonl')
      let guarded = source
      let expected = first.raw + '\n'
      if (changed === 'source bytes') {
        await appendFile(source, second.raw + '\n')
        expected += second.raw + '\n'
      }
      if (changed === 'proof bytes') await appendFile(target, first.raw + '\n')
      if (changed === 'new source') {
        guarded = added
        await put(added, expected)
      }
      if (changed === 'newly written proof') {
        // The source was counted, but the release pass must write a new proof.
        await rm(target)
      }
      const released = await pass.pass(release)
      assert.equal(await bytesAt(stable), null, 'the order has a positive control')
      await unchanged(guarded, expected)
      assert.equal(waiting(released), 1)
      if (changed === 'newly written proof')
        assert.ok((await a.content()).lines.some(({ raw }) => raw === first.raw))
      await pass.pass(full)
      await unchanged(guarded, expected)
      await pass.pass(release)
      assert.equal(await bytesAt(guarded), null)
    })
  )

test('LF1 release: content recopied during the order awaits another order', windows, () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const old = path.join(world.directory, 'former')
    await marker(old, a.libraryId, 2)
    const bytes = mp3(21)
    const name = `read-aloud/${'a'.repeat(64)}.${digestOfBytes(bytes)}.mp3`
    const source = folderPath(old, name)
    const target = a.part(name)
    await put(source, bytes)
    await put(target, bytes)
    const pass = libraryAt(a, [old])
    assert.equal(waiting(await pass.pass(full)), 1)
    await rm(target)
    assert.equal(waiting(await pass.pass(release)), 1)
    await unchanged(target, bytes)
    await unchanged(source, bytes)
    await pass.pass(full)
    await unchanged(source, bytes)
    await pass.pass(release)
    assert.equal(await bytesAt(source), null)
  })
)

test('LF1 release: neither a stale report nor an order survives restart', windows, () =>
  withWorld(async (world) => {
    const { a, old, source, first } = await journalFixture(world)
    assert.equal(waiting(await libraryAt(a, [old]).pass(full)), 1)
    await a.restart()
    const pass = libraryAt(a, [old])
    assert.equal(waiting(await pass.pass(release)), 1)
    await unchanged(source, first.raw + '\n')
    await pass.pass(full)
    await unchanged(source, first.raw + '\n')
    await pass.pass(release)
    assert.equal(await bytesAt(source), null)
  })
)

test(
  'LF1 release: each eligible emptying re-notifies Windows for an unchanged foreign-computer proof log',
  windows,
  () =>
    withWorld(async (world) => {
      const { a, old, target, source, first } = await journalFixture(world)
      await appendFile(target, first.raw + '\n')
      const original = await readFile(target)
      const before = await stat(target, { bigint: true })
      const identity = before.ino
      let answer: Answer = 'unconfirmed'
      const notified: bigint[] = []
      const asked: Answer[] = []
      const drive: System = {
        drive: () => ({ name: 'Fixture Drive' }),
        ask(file) {
          if (file !== target) return 'confirmed'
          asked.push(answer)
          return answer
        }
      }
      const files = createDiskFiles(undefined, async (file, id) => {
        if (file !== target) return
        assert.equal(id, identity)
        await unchanged(target, original)
        notified.push(id)
      })
      const pass = libraryAt(a, [old], drive, files)
      await pass.pass()
      assert.deepEqual(notified, [identity], 'a pass by the timer told Windows again')
      await unchanged(source, first.raw + '\n')
      await pass.pass(full)
      assert.deepEqual(notified, [identity, identity], 'the next pass told Windows again')
      assert.ok(asked.includes('unconfirmed'))
      await unchanged(target, original)
      await unchanged(source, first.raw + '\n')
      answer = 'confirmed'
      await pass.pass(full)
      assert.ok(asked.includes('confirmed'))
      assert.deepEqual(notified, [identity, identity])
      await unchanged(target, original)
      assert.equal((await stat(target, { bigint: true })).mtimeNs, before.mtimeNs)
      assert.equal(await bytesAt(source), null)
    })
)

function probeWrite(file: string) {
  closeSync(openSync(file, 'r+'))
}

function sharingRefusal(operation: () => void) {
  try {
    operation()
    return false
  } catch (error) {
    assert.match(String((error as NodeJS.ErrnoException).code), /^(EBUSY|EACCES|EPERM)$/)
    return true
  }
}

for (const when of ['before the removal check', 'after hashing under the removal handle'] as const)
  test(`LF1 release: a foreign marker arriving ${when} keeps every source`, windows, () =>
    withWorld(async (world) => {
      const { a, old, target, source, first, second } = await journalFixture(world)
      const another = folderPath(old, 'learning/words/another.jsonl')
      const originals = [first.raw + '\n', second.raw + '\n']
      await put(another, originals[1])
      const formerMarker = folderPath(old, 'vault.json')
      const ourMarker = await readFile(formerMarker)
      const foreignMarker = JSON.stringify({ layout: 2, library: world.newId() })
      const incoming = path.join(world.directory, 'incoming marker.json')
      await put(incoming, foreignMarker)
      let arrived = false
      let underHandle = false
      function arrive() {
        renameSync(incoming, formerMarker)
        arrived = true
      }
      // This pass verifies a newly written local journal after the scan and
      // before carry considers any removal.
      if (when === 'before the removal check') a.saveWord('local work still to publish')
      const disk = createDiskFiles((step, file) => {
        if (
          !arrived &&
          when === 'before the removal check' &&
          step === 'verified' &&
          file === a.part(first.file)
        )
          arrive()
      })
      const sources = [source, another]
      const pass = libraryAt(
        a,
        [old],
        {
          drive: () => ({ name: 'Fixture Drive' }),
          ask: () => 'confirmed'
        },
        {
          ...disk,
          take(file, may) {
            return disk.take(file, (bytes) => {
              if (
                !arrived &&
                sources.includes(file) &&
                when === 'after hashing under the removal handle'
              ) {
                underHandle = true
                arrive()
              }
              return may(bytes)
            })
          }
        }
      )
      const report = await pass.pass(full)
      assert.ok(arrived, 'the drive replaced the marker in this pass')
      assert.equal(underHandle, when === 'after hashing under the removal handle')
      assert.equal(
        report.former.find(({ place }) => place === folderPath(old))?.left,
        2,
        'both former sources stay'
      )
      for (const [index, file] of sources.entries()) await unchanged(file, originals[index])
      await unchanged(formerMarker, foreignMarker)
      await unchanged(target, originals.join(''))
      // Both candidates really had sufficient proof to be removed once our marker returns.
      await put(formerMarker, ourMarker)
      await pass.pass(full)
      for (const file of sources) await assertFileBytes(file, null)
    })
  )

test(
  'LF1 release: an order with no named drive holds the proof against writers through removal',
  windows,
  () =>
    withWorld(async (world) => {
      const { a, old, target, source, first, second } = await journalFixture(world)
      const disk = createDiskFiles()
      const refused: boolean[] = []
      const pass = libraryAt(a, [old], null, {
        ...disk,
        take(file, may) {
          if (file !== source) return disk.take(file, may)
          refused.push(sharingRefusal(() => probeWrite(target)))
          return disk.take(file, (bytes) => {
            const decision = may(bytes)
            refused.push(sharingRefusal(() => probeWrite(target)))
            return decision
          })
        }
      })
      probeWrite(target)
      assert.equal(waiting(await pass.pass(full)), 1)
      await unchanged(source, first.raw + '\n')
      assert.deepEqual(refused, [], 'counting alone does not remove the source')
      await pass.pass(release)
      await assertFileBytes(source, null)
      await unchanged(target, first.raw + '\n' + second.raw + '\n')
      assert.deepEqual(
        refused,
        [true, true],
        'the proof denies writing before the source is opened and after the removal decision'
      )
      probeWrite(target)
    })
)

async function proveReleased(file: string, incoming: string) {
  await appendFile(file, 'drive write after the pass\n')
  const renamed = file + '.renamed'
  await rename(file, renamed)
  await rename(renamed, file)
  await put(incoming, 'drive replacement after the pass\n')
  await rename(incoming, file)
  await unchanged(file, 'drive replacement after the pass\n')
}

test(
  'LF1 release: both proof logs are held at confirmation and through source removal',
  windows,
  () =>
    withWorld(async (world) => {
      const { a, old, target, source, first, second } = await journalFixture(world)
      const other = a.part(`learning/words/${world.iso().slice(0, 7)}.${world.newId()}.jsonl`)
      const proofs = [target, other]
      const sourceBytes = first.raw + '\n' + second.raw + '\n'
      const incoming = proofs.map((_, index) => path.join(world.directory, `incoming-${index}`))
      await put(source, sourceBytes)
      await put(target, first.raw + '\n')
      await put(other, second.raw + '\n')
      await put(incoming[0], first.raw + '\n')
      await put(incoming[1], second.raw + '\n')
      const asked = new Set<string>()
      let atLastAnswer: boolean[] | undefined
      const beforeRemoval: { sourcePresent: boolean; denied: boolean[][] }[] = []
      const disk = createDiskFiles()
      const pass = libraryAt(
        a,
        [old],
        {
          drive: () => ({ name: 'Fixture Drive' }),
          ask(file) {
            if (proofs.includes(file)) {
              asked.add(file)
              atLastAnswer = proofs.map((proof) => sharingRefusal(() => probeWrite(proof)))
            }
            return 'confirmed'
          }
        },
        {
          ...disk,
          take(file, may) {
            if (file !== source) return disk.take(file, may)
            return disk.take(file, (bytes) => {
              if (!may(bytes)) return false
              // The deletion handle is open and has its answer, but has not removed the source.
              const sourcePresent = existsSync(source)
              const denied = proofs.map((proof, index) => {
                const write = sharingRefusal(() => probeWrite(proof))
                const renamed = proof + '.renamed'
                const move = sharingRefusal(() => renameSync(proof, renamed))
                if (!move) renameSync(renamed, proof)
                const replace = sharingRefusal(() => renameSync(incoming[index], proof))
                return [write, move, replace]
              })
              beforeRemoval.push({ sourcePresent, denied })
              return true
            })
          }
        }
      )
      await pass.pass(full)
      assert.equal(await bytesAt(source), null, 'the two confirmed proofs allow removal')
      await unchanged(target, first.raw + '\n')
      await unchanged(other, second.raw + '\n')
      for (const [index, proof] of proofs.entries()) await proveReleased(proof, incoming[index])
      assert.deepEqual(
        { asked: [...asked].sort(), atLastAnswer, beforeRemoval },
        {
          asked: proofs.slice().sort(),
          atLastAnswer: [true, true],
          beforeRemoval: [
            {
              sourcePresent: true,
              denied: [
                [true, true, true],
                [true, true, true]
              ]
            }
          ]
        },
        'Windows must deny write, rename, and replacement through the removal decision'
      )
    })
)

for (const answer of ['unconfirmed', 'error'] as const)
  test(
    `LF1 release: proof handles are released after the drive ${answer === 'error' ? 'throws' : 'withholds confirmation'}`,
    windows,
    () =>
      withWorld(async (world) => {
        const { a, old, target, source, first, second } = await journalFixture(world)
        const asked: boolean[] = []
        await libraryAt(a, [old], {
          drive: () => ({ name: 'Fixture Drive' }),
          ask(file) {
            if (file !== target) return 'confirmed'
            asked.push(sharingRefusal(() => probeWrite(file)))
            if (answer === 'error') throw new Error('fixture drive failed to answer')
            return answer
          }
        }).pass(full)
        await unchanged(source, first.raw + '\n')
        await unchanged(target, first.raw + '\n' + second.raw + '\n')
        await proveReleased(target, path.join(world.directory, 'drive replacement'))
        assert.equal(asked.at(-1), true, 'the proof was held when the drive refused or threw')
      })
  )

test('LF1 release: a writer on a proof log prevents removal until the next pass', windows, () =>
  withWorld(async (world) => {
    const { a, old, target, source, first, second } = await journalFixture(world)
    const pass = libraryAt(a, [old], {
      drive: () => ({ name: 'Fixture Drive' }),
      ask: () => 'confirmed'
    })
    const writer = await open(target, 'r+')
    try {
      await pass.pass(full)
      await unchanged(source, first.raw + '\n')
      await unchanged(target, first.raw + '\n' + second.raw + '\n')
    } finally {
      await writer.close()
    }
    await pass.pass(full)
    assert.equal(await bytesAt(source), null, 'the proof can be acquired after the writer closes')
  })
)

test('LF1 release: any confirmed copy of a duplicate log line is enough', windows, () =>
  withWorld(async (world) => {
    const { a, old, target, source, first, second } = await journalFixture(world)
    const earlier = a.part('learning/words/000-first.jsonl')
    const later = a.part('learning/words/999-last.jsonl')
    await rm(target)
    await put(earlier, first.raw + '\n' + second.raw + '\n')
    await put(later, first.raw + '\n')
    const disk = createDiskFiles()
    const asked = new Set<string>()
    let confirmation = false
    const pass = libraryAt(
      a,
      [old],
      {
        drive: () => ({ name: 'Fixture Drive' }),
        ask(file) {
          asked.add(file)
          return file === earlier && confirmation ? 'confirmed' : 'unconfirmed'
        }
      },
      {
        ...disk,
        async list(directory) {
          const files = await disk.list(directory)
          return directory === a.part('learning/words')
            ? (files?.slice().sort((left, right) => left.name.localeCompare(right.name)) ?? null)
            : files
        }
      }
    )
    await pass.pass(full)
    await unchanged(source, first.raw + '\n')
    confirmation = true
    asked.clear()
    await pass.pass(full)
    assert.ok(asked.has(earlier), 'the earlier copy was asked about despite the later duplicate')
    assert.equal(await bytesAt(source), null)
    await unchanged(earlier, first.raw + '\n' + second.raw + '\n')
    await unchanged(later, first.raw + '\n')
  })
)

for (const [kind, raw] of [
  ['empty', ''],
  ['only blank lines', '\n\n']
])
  test('LF1 release: a marked former log with ' + kind + ' stays', windows, () =>
    withWorld(async (world) => {
      const { a, old, source, first } = await journalFixture(world)
      const log = folderPath(old, 'learning/words/no-lines.jsonl')
      await put(log, raw)
      await libraryAt(a, [old], {
        drive: () => ({ name: 'Fixture Drive' }),
        ask: () => 'confirmed'
      }).pass(full)
      assert.equal(await bytesAt(source), null, 'the nonempty confirmed log was removed')
      assert.equal((await bytesAt(log))?.toString(), raw, 'a log without a line must stay')
      assert.ok((await a.content()).lines.some(({ raw }) => raw === first.raw))
    })
  )
