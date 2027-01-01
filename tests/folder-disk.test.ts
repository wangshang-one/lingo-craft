import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, truncateSync, writeFileSync } from 'node:fs'
import { chmod, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  createDiskFiles,
  inspectVault,
  startVault,
  type DiskStep,
  type FolderFiles
} from '../src/main/folder'
import {
  bodyOf,
  folderHoldsAll,
  isMovePublication,
  isNoteFile,
  isOwnTemporary,
  isRecords,
  isTemporary,
  lineText,
  PART,
  printOf,
  ProgramEnded,
  put,
  readPart,
  rebuilt,
  sumIsRight,
  treeOf,
  vanishing,
  withDiskFaults,
  withWorld,
  type Computer
} from './folder-support'

// One folder (0136), package 1a: the way to the disk (T1), the marker of the folder
// and "Write notes and words back" (T10).

const bytes = (text: string) => new TextEncoder().encode(text)
const text = async (file: string) => readFile(file, 'utf8')
const refusedFile = () =>
  Object.assign(new Error('EBUSY: the file cannot be opened (test)'), { code: 'EBUSY' })

const anything = () => true

// The names of this folder cannot be read; what lies in it can still be opened by its name.
// The real refusal of the system, taken back afterwards.
async function unlistable(folder: string, run: () => Promise<void>) {
  const windows = process.platform === 'win32'
  const change = async (closed: boolean) =>
    windows
      ? execFileSync(
          'icacls',
          [folder, ...(closed ? ['/deny', '*S-1-1-0:(RD)'] : ['/remove:d', '*S-1-1-0'])],
          { stdio: 'ignore', windowsHide: true }
        )
      : await chmod(folder, closed ? 0o300 : 0o700)
  await change(true)
  try {
    await assert.rejects(readdir(folder), 'the case is met')
    await run()
  } finally {
    await change(false)
  }
}

for (const links of [true, false])
  test(`T1 disk: a file that must be new is written, flushed, only then gets its name, and is flushed and looked at again${links ? '' : ', on a drive without links'}`, () =>
    withWorld(async ({ directory }) => {
      const target = path.join(directory, 'notes', 'n1', 'one.json')
      const seen: { step: string; there: boolean }[] = []
      const files = createDiskFiles((step) =>
        seen.push({ step: isMovePublication(step) ? 'moved' : step, there: existsSync(target) })
      )
      await withDiskFaults({ noLinks: !links }, async (flushed) => {
        await files.writeNew(target, bytes('全文 1'))
        assert.deepEqual(
          seen,
          [
            { step: 'temporary-written', there: false },
            { step: 'flushed', there: false },
            { step: links ? 'renamed' : 'moved', there: true },
            { step: 'destination-flushed', there: true },
            { step: 'verified', there: true }
          ],
          'the name appears when the content is on the disk; what lies there is flushed too'
        )
        assert.equal(flushed.length, 2, 'the ignored name and the file itself')
        assert.ok(isOwnTemporary(flushed[0]), `.~<name>.<random UUID>.tmp: ${flushed[0]}`)
        assert.ok(path.basename(flushed[0]).startsWith('.~one.json.'), flushed[0])
        assert.ok(flushed[1].endsWith('/notes/n1/one.json'), flushed[1])
      })
      assert.equal(await text(target), '全文 1')
      assert.deepEqual(await readdir(path.dirname(target)), ['one.json'], 'nothing else is left')
    }))

test('T1 disk: an addition returns after its flush and a look at what lies there', () =>
  withWorld(async ({ directory }) => {
    const seen: DiskStep[] = []
    const files = createDiskFiles((step) => seen.push(step))
    const list = path.join(directory, 'records', 'c1', '2026-12.jsonl')
    for (const [line, whole] of [
      ['one\n', 'one\n'],
      ['two\n', 'one\ntwo\n']
    ]) {
      seen.length = 0
      assert.equal(await files.append(list, bytes(line), anything), whole.length, 'the length')
      assert.deepEqual(seen, ['appended', 'append-flushed', 'verified'])
      assert.equal(await text(list), whole)
    }
  }))

test('T1 disk: the end at each step of writing leaves the whole file or none under the name', () =>
  withWorld(async ({ directory }) => {
    for (const links of [true, false])
      await withDiskFaults({ noLinks: !links }, async () => {
        const named = [links ? 'renamed' : 'moved', 'destination-flushed', 'verified'] as const
        for (const last of ['temporary-written', 'flushed', ...named] as const) {
          const what = `${last}${links ? '' : ', no links'}`
          const target = path.join(directory, what, 'one.json')
          let reached = 0
          const stopping = createDiskFiles((step) => {
            if ((isMovePublication(step) ? 'moved' : step) !== last) return
            reached++
            throw new ProgramEnded()
          })
          await assert.rejects(stopping.writeNew(target, bytes('whole')), ProgramEnded, what)
          assert.equal(reached, 1, what)
          const names = await readdir(path.dirname(target))
          if (last === 'temporary-written' || last === 'flushed') {
            assert.equal(names.length, 1, `${what}: cleans up nothing, like the end of the program`)
            assert.ok(isOwnTemporary(names[0]), `${what}: ${names[0]} is the ignored name`)
            assert.ok(names[0].startsWith('.~one.json.'), `${what}: .~<name>.<UUID>.tmp`)
          } else {
            assert.equal(await text(target), 'whole', what)
            assert.deepEqual(
              names.filter((name) => name !== 'one.json' && !isOwnTemporary(name)),
              [],
              what
            )
          }
          // Only the ignored name lies there: nothing stands in the way. The whole file: it is
          // there, and nothing takes its place.
          const again = createDiskFiles().writeNew(target, bytes('whole'))
          if (last === 'temporary-written' || last === 'flushed') await again
          else await assert.rejects(again, what)
          assert.equal(await text(target), 'whole', what)
        }
      })
    const list = path.join(directory, 'list.jsonl')
    await put(list, 'one\n')
    for (const last of ['appended', 'append-flushed', 'verified'] as const) {
      const stopping = createDiskFiles((step) => {
        if (step === last) throw new ProgramEnded()
      })
      await assert.rejects(stopping.append(list, bytes(`${last}\n`), anything), ProgramEnded)
      assert.ok((await text(list)).startsWith('one\n'), 'what was there stays')
      await createDiskFiles().append(list, bytes(`${last}\n`), anything)
      assert.equal(
        (await text(list)).split('\n').filter((line) => line === last).length,
        1,
        `${last}: written again it stands there once`
      )
    }
  }))

// --- replace: every note file ----------------------------------------------------

const decoded = (value: Uint8Array | null) => value && new TextDecoder().decode(value)

for (const before of [null, 'the older text'])
  test(`T1 disk: a text takes the place of ${before ? 'an older one' : 'nothing'}: written, flushed, asked, renamed, flushed and looked at again`, () =>
    withWorld(async ({ directory }) => {
      const target = path.join(directory, 'notes', 'n1', 'one.json')
      if (before) await put(target, before)
      const seen: [string, string | null][] = []
      const there = () => (existsSync(target) ? readFileSync(target, 'utf8') : null)
      const files = createDiskFiles((step) => seen.push([step, there()]))
      // Also on a drive that knows no links.
      await withDiskFaults({ noLinks: true }, async (flushed) => {
        const done = await files.replace(target, bytes('the newer text'), (actual) => {
          seen.push([`asked about ${decoded(actual)}`, there()])
          return true
        })
        assert.equal(done, true)
        assert.deepEqual(
          seen,
          [
            ['temporary-written', before],
            ['flushed', before],
            [`asked about ${before}`, before],
            ['renamed', 'the newer text'],
            ['destination-flushed', 'the newer text'],
            ['verified', 'the newer text']
          ],
          'the older text lies there until the newer one has the name; nothing is copied'
        )
        assert.equal(flushed.length, 2, 'the ignored name and the file itself')
        assert.ok(isOwnTemporary(flushed[0]), `.~<name>.<random UUID>.tmp: ${flushed[0]}`)
        assert.ok(path.basename(flushed[0]).startsWith('.~one.json.'), flushed[0])
        assert.ok(flushed[1].endsWith('/notes/n1/one.json'), flushed[1])
      })
      assert.deepEqual(await readdir(path.dirname(target)), ['one.json'], 'nothing else is left')
    }))

test('T3 disk: what may not be replaced stays as it is, its time too', () =>
  withWorld(async ({ directory }) => {
    const target = path.join(directory, 'one.json')
    const at = new Date('2026-05-05T05:05:05.000Z')
    for (const there of ['the other text', 'cut', '']) {
      await put(target, there, at)
      const asked: (string | null)[] = []
      const done = await createDiskFiles().replace(target, bytes('the own text'), (actual) => {
        asked.push(decoded(actual))
        return false
      })
      assert.equal(done, false)
      assert.deepEqual(asked, [there])
      assert.equal(await text(target), there)
      assert.equal((await stat(target)).mtimeMs, at.getTime())
    }
    // Refused though nothing is there: nothing comes.
    const free = path.join(directory, 'free.json')
    assert.equal(await createDiskFiles().replace(free, bytes('x'), () => false), false)
    assert.ok(!existsSync(free))
  }))

test('T3 disk: the question is about the bytes that lie there when the new ones are flushed', () =>
  withWorld(async ({ directory }) => {
    const states: [string | null, string | null][] = [
      ['looked at', 'came later'],
      [null, 'came later'],
      ['looked at', null]
    ]
    for (const [place, [before, after]] of states.entries()) {
      const target = path.join(directory, `${place}.json`)
      if (before !== null) await put(target, before)
      const files = createDiskFiles((step) => {
        if (step !== 'flushed') return
        if (after === null) renameSync(target, `${target}-away`)
        else writeFileSync(target, after)
      })
      const asked: (string | null)[] = []
      const done = await files.replace(target, bytes('new'), (actual) => {
        asked.push(decoded(actual))
        return decoded(actual) === before
      })
      assert.deepEqual([asked, done], [[after], false])
      assert.equal(await text(target).catch(() => null), after)
    }
  }))

test('T1 disk: a text that lies there already is flushed and looked at all the same', () =>
  withWorld(async ({ directory }) => {
    const target = path.join(directory, 'one.json')
    await put(target, 'the text')
    const seen: DiskStep[] = []
    await withDiskFaults({}, async (flushed) => {
      const files = createDiskFiles((step) => seen.push(step))
      assert.equal(await files.replace(target, bytes('the text'), anything), true)
      assert.deepEqual(
        seen.filter((step) => step === 'destination-flushed' || step === 'verified'),
        ['destination-flushed', 'verified']
      )
      assert.ok(flushed.some((file) => file.endsWith('/one.json')))
    })
    await withDiskFaults({ flushFails: (file) => file.endsWith('/one.json') }, () =>
      assert.rejects(
        createDiskFiles().replace(target, bytes('the text'), anything),
        'without the flush it is no success'
      )
    )
    assert.equal(await text(target), 'the text')
  }))

test('T1 L6 disk: the end at each step of a replacement leaves the old or the new text whole', () =>
  withWorld(async ({ directory }) => {
    const steps = ['temporary-written', 'flushed', 'renamed', 'destination-flushed', 'verified']
    for (const before of [null, 'the older text'])
      for (const last of steps) {
        const what = `${before ?? 'nothing'}, ${last}`
        const target = path.join(directory, what, 'one.json')
        await mkdir(path.dirname(target))
        if (before) await put(target, before)
        let reached = 0
        const stopping = createDiskFiles((step) => {
          if (step !== last) return
          reached++
          throw new ProgramEnded()
        })
        await assert.rejects(stopping.replace(target, bytes('newer'), anything), ProgramEnded)
        assert.equal(reached, 1, what)
        const named = steps.indexOf(last) >= 2
        assert.equal(await text(target).catch(() => null), named ? 'newer' : before, what)
        const left = (await readdir(path.dirname(target))).filter((name) => name !== 'one.json')
        assert.ok(left.every(isOwnTemporary), what)
        assert.equal(left.length, named ? 0 : 1, `${what}: like the end of the program`)
        assert.equal(await createDiskFiles().replace(target, bytes('newer'), anything), true)
        assert.equal(await text(target), 'newer', `${what}: nothing stands in the way`)
      }
  }))

test('T1 disk: the new bytes cannot be flushed: the name is not touched', () =>
  withWorld(async ({ directory }) => {
    for (const before of [null, 'the older text']) {
      const target = path.join(directory, `${before}.json`)
      if (before) await put(target, before)
      let asked = 0
      await withDiskFaults({ flushFails: isTemporary }, () =>
        assert.rejects(
          createDiskFiles().replace(target, bytes('newer'), () => ++asked > 0),
          /EIO/
        )
      )
      assert.equal(await text(target).catch(() => null), before)
      assert.equal(asked, 0, 'the question comes after the flush')
    }
  }))

test(
  'T1 L6 disk: Windows refuses the renaming: the older text stays, and no copy is tried',
  { skip: process.platform !== 'win32' },
  () =>
    withWorld(async ({ directory }) => {
      const target = path.join(directory, 'one.json')
      await put(target, 'the older text')
      const seen: DiskStep[] = []
      const files = createDiskFiles((step) => seen.push(step))
      const reader = await open(target, 'r')
      try {
        await assert.rejects(files.replace(target, bytes('newer'), anything), { code: 'EPERM' })
        assert.equal(await text(target), 'the older text')
        assert.ok(!seen.some((step) => isMovePublication(step) || step === 'renamed'), seen.join())
      } finally {
        await reader.close()
      }
      assert.equal(await files.replace(target, bytes('newer'), anything), true)
      assert.equal(await text(target), 'newer')
    })
)

for (const links of [true, false])
  test(`T10 disk: a file that must be new is refused by any arrival, an identical one too${links ? '' : ', on a drive without links'}`, () =>
    withWorld(async ({ directory }) => {
      await withDiskFaults({ noLinks: !links }, async () => {
        for (const there of ['mine', 'other', 'mi', '']) {
          const target = path.join(directory, `before-${there}.json`)
          await put(target, there)
          await assert.rejects(createDiskFiles().writeNew(target, bytes('mine')), there)
          assert.equal(await text(target), there)
          // It comes at the last moment: the own bytes are flushed, the name is not taken yet.
          const late = path.join(directory, `late-${there}.json`)
          const files = createDiskFiles((step) => {
            if (step === 'flushed') writeFileSync(late, there)
          })
          await assert.rejects(files.writeNew(late, bytes('mine')), there)
          assert.equal(await text(late), there)
        }
        const free = path.join(directory, 'free.json')
        await createDiskFiles().writeNew(free, bytes('mine'))
        assert.equal(await text(free), 'mine')
      })
    }))

test('T1 disk: an addition looks at the open file, adds only the missing lines and spoils none', () =>
  withWorld(async ({ directory }) => {
    const seen: DiskStep[] = []
    const files = createDiskFiles((step) => seen.push(step))
    const cases: [string, string, string, string][] = [
      ['nothing is missing', 'one\ntwo\n', 'two\none\n', 'one\ntwo\n'],
      ['one of two is missing', 'one\nthree\n', 'one\ntwo\n', 'one\nthree\ntwo\n'],
      ['a broken tail', 'one\ntw', 'two\n', 'one\ntw\ntwo\n'],
      ['a line that only begins like it', 'one\ntwo more\n', 'two\n', 'one\ntwo more\ntwo\n']
    ]
    for (const [what, before, added, after] of cases) {
      const list = path.join(directory, `${what}.jsonl`)
      await put(list, before)
      seen.length = 0
      const looked: string[] = []
      const length = await files.append(list, bytes(added), (actual) => {
        looked.push(new TextDecoder().decode(actual))
        return true
      })
      assert.deepEqual(looked, [before], `${what}: the bytes of the open file, once`)
      assert.equal(await text(list), after, what)
      assert.equal(length, after.length, `${what}: the observed length`)
      assert.deepEqual(seen.slice(-2), ['append-flushed', 'verified'], `${what}: flushed anyway`)
      // Not wanted any more: nothing is added.
      await files.append(list, bytes('late\n'), () => false).catch(() => undefined)
      assert.equal(await text(list), after, `${what}: cancelled`)
    }
  }))

test('T1 disk: what is not whole under its name after the flush is no success', () =>
  withWorld(async ({ directory }) => {
    const away = path.join(directory, 'away')
    const faults: Record<string, (file: string) => void> = {
      'cut short': (file) => truncateSync(file, 5),
      'another file has the name': (file) => {
        renameSync(file, away)
        writeFileSync(file, 'one\n')
      },
      'the name is gone': (file) => renameSync(file, away)
    }
    for (const [what, fault] of Object.entries(faults)) {
      for (const at of ['appended', 'append-flushed'] as const) {
        const list = path.join(directory, `${what} ${at}.jsonl`)
        await put(list, 'one\n')
        const files = createDiskFiles((step, file) => {
          if (step === at) fault(file)
        })
        await assert.rejects(files.append(list, bytes('two\n'), anything), `${what}, ${at}`)
      }
      for (const at of ['renamed', 'destination-flushed'] as const) {
        const target = path.join(directory, `${what} ${at}.json`)
        const files = createDiskFiles((step) => {
          if (step === at) fault(target)
        })
        await assert.rejects(files.writeNew(target, bytes('whole text')), `${what}, ${at}`)
        await put(target, 'the older text')
        await assert.rejects(
          files.replace(target, bytes('whole text'), anything),
          `${what}, ${at}: in the place of another`
        )
      }
    }
  }))

test('T1 disk: looking at a folder: what is there, and what is not', () =>
  withWorld(async ({ directory }) => {
    const files = createDiskFiles()
    assert.equal(await files.list(path.join(directory, 'nothing')), null)
    await mkdir(path.join(directory, 'some', 'inner'), { recursive: true })
    assert.deepEqual(await files.list(path.join(directory, 'some', 'inner')), [])
    const at = new Date('2026-05-05T05:05:05.000Z')
    await put(path.join(directory, 'some', 'file.txt'), '12345', at)
    const found = [...(await files.list(path.join(directory, 'some')))!]
    assert.deepEqual(found.map(({ name, directory }) => [name, directory]).sort(), [
      ['file.txt', false],
      ['inner', true]
    ])
    const file = found.find(({ name }) => name === 'file.txt')!
    assert.deepEqual([file.size, file.modified], [5, at.getTime()])
    assert.equal(
      new TextDecoder().decode(await files.read(path.join(directory, 'some', 'file.txt'))),
      '12345'
    )
    await assert.rejects(files.read(path.join(directory, 'some', 'none.txt')))
  }))

test('T5 disk: a file goes only while it is what was looked at and every line of a log that must stand is there', () =>
  withWorld(async ({ directory }) => {
    const files = createDiskFiles()
    const [old, list, foreign] = ['old.json', 'list.jsonl', 'foreign.jsonl'].map((name) =>
      path.join(directory, name)
    )
    const proof = {
      expected: bytes('old text'),
      required: [
        { file: list, bytes: bytes('two') },
        { file: foreign, bytes: bytes('five') }
      ],
      stillCurrent: anything
    }
    const fresh = async () => {
      await put(old, 'old text')
      await put(list, 'one\ntwo\nthree\n')
      await put(foreign, 'four\nfive\n')
    }
    const faults: Record<string, () => Promise<unknown>> = {
      'the file is another one by now': () => put(old, 'old texT'),
      'the file is longer by now': () => put(old, 'old text and more'),
      'one log is gone': () => rm(list),
      'the other log is gone': () => rm(foreign),
      'the line is gone': () => put(list, 'one\nthree\n'),
      'the line is cut': () => put(list, 'one\ntw'),
      'only a longer line holds it': () => put(list, 'one\nand two\ntwo more\n'),
      'the line of the other log is gone': () => put(foreign, 'four\n')
    }
    for (const [what, fault] of Object.entries(faults)) {
      await fresh()
      await fault()
      const before = await text(old)
      await files.remove(old, proof).catch(() => undefined)
      assert.equal(await text(old).catch(() => 'removed'), before, what)
    }
    await fresh()
    // Asked last: what it may forbid is known only when everything was read again.
    let asked = 0
    await files.remove(old, { ...proof, stillCurrent: () => ++asked < 0 }).catch(() => undefined)
    assert.equal(asked, 1)
    assert.equal(
      await text(old).catch(() => 'removed'),
      'old text',
      'the database knows better by now'
    )
    await files.remove(old, proof)
    assert.deepEqual((await readdir(directory)).sort(), ['foreign.jsonl', 'list.jsonl'])
  }))

test('T8 disk: of the ignored names only one the program wrote goes, when it is old enough', () =>
  withWorld(async ({ directory }) => {
    const files = createDiskFiles()
    const limit = Date.parse('2026-12-20T00:00:00.000Z')
    const [old, young] = [new Date(limit - 60_000), new Date(limit + 60_000)]
    const own = () => `.~one.json.${randomUUID()}.tmp`
    const [goes, stays] = [own(), own()]
    const others = ['.~draft.tmp', '.~one.json.tmp', '.~one.json.1234.tmp', 'one.json', 'x.tmp']
    await put(path.join(directory, goes), 'x', old)
    await put(path.join(directory, stays), 'x', young)
    for (const name of others) await put(path.join(directory, name), 'x', old)
    for (const name of [goes, stays, ...others])
      await files
        .remove(path.join(directory, name), { temporaryBefore: limit })
        .catch(() => undefined)
    assert.deepEqual((await readdir(directory)).sort(), [stays, ...others].sort())
  }))

// --- vault.json -----------------------------------------------------------------

test('T10 the state of a folder is told apart', () =>
  withWorld(async (world) => {
    const files = createDiskFiles()
    const root = path.join(world.directory, 'folder')
    const marker = path.join(root, PART, 'vault.json')
    const state = () => inspectVault(files, root, 'mine')
    assert.deepEqual(await state(), { kind: 'missing' }, 'the folder is not there')
    await put(path.join(root, 'book.pdf'), 'a book')
    assert.deepEqual(await state(), { kind: 'none' }, "the user's own files do not count")
    await mkdir(path.join(root, PART), { recursive: true })
    assert.deepEqual(await state(), { kind: 'none' }, 'an empty part')
    await put(path.join(root, PART, `.~vault.json.${randomUUID()}.tmp`), '{"layo')
    assert.deepEqual(await state(), { kind: 'none' }, 'a left ignored name is no file')
    await put(path.join(root, PART, '.~draft.tmp'), 'mine')
    assert.deepEqual(await state(), { kind: 'arriving' }, 'any other name is an unknown file')
    await rm(path.join(root, PART, '.~draft.tmp'))

    const whole = '{"layout":2,"library":"mine"}'
    for (let length = 0; length < whole.length; length++) {
      await put(marker, whole.slice(0, length))
      assert.deepEqual(await state(), { kind: 'arriving' }, `cut after ${length} bytes`)
      const broken = Buffer.from(whole)
      broken[length] = 0xff
      await put(marker, broken)
      assert.deepEqual(await state(), { kind: 'arriving' }, `byte ${length} is broken`)
    }
    await rm(marker)
    await put(path.join(root, PART, 'images', 'a.png'), 'x')
    assert.deepEqual(await state(), { kind: 'arriving' }, 'files, but no marker')

    await put(marker, whole)
    assert.deepEqual(await state(), { kind: 'ours' })
    await put(marker, '{"layout":2,"library":"another"}')
    assert.deepEqual(await state(), { kind: 'other', libraryId: 'another' })
    for (const library of ['mine', 'another']) {
      await put(marker, JSON.stringify({ layout: 3, library }))
      assert.deepEqual(await state(), { kind: 'newer' }, `the layout comes first: ${library}`)
    }
    await put(marker, whole)
    const locked: FolderFiles = {
      ...files,
      read: async (file) => {
        if (path.basename(file) === 'vault.json') throw refusedFile()
        return files.read(file)
      }
    }
    assert.deepEqual(
      await inspectVault(locked, root, 'mine'),
      { kind: 'unreadable' },
      'there, but it cannot be opened now: not the same as missing'
    )
  }))

for (const [what, prepare] of Object.entries({
  'the part of the program, with its marker': async (root: string, whole: string) => {
    await put(path.join(root, PART, 'vault.json'), whole)
    return path.join(root, PART)
  },
  'the part of the program, without a marker': async (root: string) => {
    await put(path.join(root, PART, 'images', 'a.png'), 'x')
    return path.join(root, PART)
  },
  'the empty part of the program': async (root: string) => {
    await mkdir(path.join(root, PART), { recursive: true })
    return path.join(root, PART)
  },
  'the folder of the user': async (root: string) => {
    await put(path.join(root, 'book.pdf'), 'a book')
    return root
  }
}))
  test(`T10 a folder that cannot be listed is unreadable, and nothing is started, put back or written: ${what}`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      fill(a)
      await a.pass()
      const whole = await text(a.part('vault.json'))
      a.createNote('待つ', '待つ本文')
      await emptied(a.root)
      const closed = await prepare(a.root, whole)
      const before = printOf(await a.tree(), true)
      a.forget()
      await unlistable(closed, async () => {
        assert.deepEqual(await inspectVault(a.files, a.root, a.libraryId), { kind: 'unreadable' })
        assert.equal(await startVault(a.files, a.root, a.libraryId), false)
        assert.equal(await a.folder.putVaultBack(), false)
        for (const full of [false, true]) {
          const report = await a.folder.pass({ full })
          assert.equal(report.state, 'unreadable')
          assert.ok(report.waiting > 0, 'what waits is told')
        }
      })
      assert.deepEqual(a.changed(), [], 'the disk is not asked to change anything')
      assert.deepEqual(printOf(await a.tree(), true), before)
      // It can be listed again.
      if (before[`${PART}/vault.json`] === undefined)
        assert.equal(await a.folder.putVaultBack(), true)
      assert.equal((await a.pass()).waiting, 0)
      await folderHoldsAll(a, 'fresh')
    }))

test('T10 "Start here" writes the marker, only into a part where nothing lies', () =>
  withWorld(async (world) => {
    const files = createDiskFiles()
    const root = path.join(world.directory, 'new')
    assert.equal(await startVault(files, root, 'mine'), false, 'the folder is not there')
    assert.deepEqual(await readdir(world.directory), [], 'and is not made')
    await put(path.join(root, 'book.pdf'), 'a book')
    assert.equal(await startVault(files, root, 'mine'), true)
    assert.equal(await text(path.join(root, PART, 'vault.json')), '{"layout":2,"library":"mine"}')
    const before = printOf(await treeOf(root), true)
    assert.equal(await startVault(files, root, 'another'), false, 'a started folder')
    assert.deepEqual(printOf(await treeOf(root), true), before)

    for (const there of [
      'notes/n/x.json',
      'records/c/2026-12.jsonl',
      'images/a.png',
      'unknown.txt',
      '.~draft.tmp',
      'vault.json'
    ]) {
      const used = path.join(world.directory, `used-${there.replaceAll('/', '-')}`)
      await put(path.join(used, PART, there), '{"cut":')
      const was = printOf(await treeOf(used), true)
      assert.equal(await startVault(files, used, 'mine'), false, `${there} lies there`)
      assert.deepEqual(printOf(await treeOf(used), true), was, `${there}: nothing is written`)
    }

    for (const last of ['temporary-written', 'flushed', 'renamed'] as const) {
      const cut = path.join(world.directory, `cut-${last}`)
      await mkdir(cut)
      const stopping = createDiskFiles((step) => {
        if (step === last) throw new ProgramEnded()
      })
      await startVault(stopping, cut, 'mine').catch(() => undefined)
      const { kind } = await inspectVault(files, cut, 'mine')
      if (last === 'renamed') assert.equal(kind, 'ours')
      else assert.equal(await startVault(files, cut, 'mine'), true, `${last}: it can start again`)
    }
  }))

// --- what is written back ------------------------------------------------------------

async function emptied(root: string) {
  for (const name of await readdir(root)) await rm(path.join(root, name), { recursive: true })
}
function fill(a: Computer) {
  const kept = a.createNote('残る', '残る本文')
  a.editNote(kept, '残る本文 2')
  a.trashNote(a.createNote('ごみ箱', 'ごみ箱の本文'))
  const word = a.saveWord('桜', 1000)
  a.saveExample(word, '桜が咲く。')
  const gone = a.saveExample(word, '消した例文。')
  a.deleteExample(gone)
  a.undo(a.answer(word, 1))
  a.answer(word, 3, { sequence: 2 })
  a.addDictionary('辞書')
  a.purgeDictionary(a.addDictionary('消した辞書'))
  return { gone, word, kept }
}

for (const rest of ['nothing', 'only images'] as const)
  test(`T10 everything emptied (${rest} left): notes and words are written back with the same id`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      const { gone, word, kept } = fill(a)
      const forever = a.createNote('消した', '消した本文')
      await a.pass()
      const old = await a.currentFile(forever)
      a.purgeNote(forever)
      await a.pass()
      const lines = (await a.content()).lines
      await emptied(a.root)
      if (rest === 'only images') await put(a.part('images/x.png'), 'an image')
      // A change that waits while the folder is empty.
      a.saveExample(word, '待っている例文。')
      a.editNote(kept, '待っている本文')
      const shown = a.look()
      const before = printOf(await a.tree(), true)
      const lost = await a.folder.pass()
      assert.equal(lost.state, rest === 'nothing' ? 'none' : 'arriving')
      assert.ok(lost.waiting >= 2, 'what waits is told')
      assert.deepEqual(printOf(await a.tree(), true), before, 'nothing is written by itself')
      assert.deepEqual(a.look(), shown, 'and nothing here is lost')

      assert.equal(await a.folder.putVaultBack(), true)
      const report = await a.pass()
      assert.equal(report.waiting, 0)
      const content = await a.content()
      assert.deepEqual(content.vault, { layout: 2, library: a.libraryId }, 'the same library')
      assert.deepEqual(a.look(), shown)
      await folderHoldsAll(a, 'fresh')
      const again = new Set(content.lines.map((line) => line.raw))
      for (const line of lines)
        if (line.id !== forever && !lines.some((other) => newerThan(other, line)))
          assert.ok(again.has(line.raw), `written again as it was: ${line.kind} ${line.id}`)
      const fresh = await rebuilt(a, 'fresh-2')
      await put(fresh.part(old.file), old.raw)
      await fresh.pass()
      assert.ok(!fresh.texts().includes('消した本文'), 'the deletion was written back too')
      assert.ok(!fresh.wordExamples(word).includes('消した例文。'))
      assert.equal(
        content.lines.filter((line) => line.id === gone && line.deleted).length,
        1,
        'the deleted example has its line again'
      )
    }))
const newerThan = (
  a: { kind: string; id: string; time: string },
  b: { kind: string; id: string; time: string }
) => a.kind === b.kind && a.id === b.id && a.time > b.time

test('T10 nothing is written back into a folder that is not this library’s', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    fill(a)
    await a.pass()
    const state = async (root: string) => printOf(await treeOf(root), true)

    const strange = path.join(world.directory, 'strange')
    await mkdir(strange)
    assert.equal(
      await a.folderAt(strange).putVaultBack(),
      false,
      'a folder this database never belonged to'
    )
    assert.deepEqual(await readdir(strange), [])

    const marker = a.part('vault.json')
    const mine = await text(marker)
    await put(marker, '{"layout":2,"library":"another"}')
    let before = await state(a.root)
    assert.equal(await a.folder.putVaultBack(), false, 'the folder of another library')
    assert.equal((await a.folder.pass()).state, 'other')
    assert.deepEqual(await state(a.root), before)

    await put(marker, mine)
    a.at = ({ when, what, file }) => {
      if (when === 'before' && what === 'read' && file.endsWith('vault.json')) throw refusedFile()
    }
    before = await state(a.root)
    assert.equal(await a.folder.putVaultBack(), false, 'a marker that cannot be opened')
    assert.equal((await a.folder.pass()).state, 'unreadable')
    a.at = null
    assert.deepEqual(await state(a.root), before)

    const away = `${a.root}-away`
    await rename(a.root, away)
    assert.equal(await a.folder.putVaultBack(), false, 'a folder that is not there')
    assert.equal((await a.folder.pass()).state, 'missing')
    assert.ok(!(await readdir(a.directory)).includes('cloud'), 'and it is not made')
    await rename(away, a.root)
    assert.equal((await a.pass()).waiting, 0)
  }))

const theirs: Record<string, (library: string) => string> = {
  'of another library': () => '{"layout":2,"library":"another"}',
  'of this library': (library) => JSON.stringify({ layout: 2, library }),
  'of a higher layout of this library': (library) => JSON.stringify({ layout: 3, library }),
  'that is damaged': (library) => JSON.stringify({ layout: 2, library }).slice(0, 20)
}
for (const [what, marker] of Object.entries(theirs))
  for (const moment of ['before the writing', 'when only the name is missing'] as const)
    test(`T10 a marker ${what} appears ${moment}: it stays, and nothing is written`, () =>
      withWorld(async (world) => {
        const a = await world.computer('A')
        fill(a)
        await a.pass()
        const mark = marker(a.libraryId)
        const own = a.part('vault.json')
        for (const by of ['putVaultBack', 'startVault'] as const) {
          await emptied(a.root)
          await mkdir(path.join(a.root, PART), { recursive: true })
          let appeared = 0
          // Collected here and looked at after the call: what is thrown inside it is taken for
          // a refusal of the disk.
          const written: unknown[] = []
          a.at = ({ when, what: call, file, given }) => {
            if (when === 'before' && ['append', 'writeNew', 'replace', 'remove'].includes(call))
              written.push([call, file, given?.length])
            const now =
              moment === 'before the writing'
                ? when === 'before' && call === 'writeNew'
                : when === 'step' && call === 'flushed'
            if (now && !appeared++) writeFileSync(own, mark)
          }
          const done =
            by === 'putVaultBack'
              ? await a.folder.putVaultBack()
              : await startVault(a.files, a.root, a.libraryId)
          a.at = null
          assert.equal(appeared, 1, `${by}: the marker did appear`)
          assert.equal(done, false, by)
          assert.deepEqual(
            written,
            [['writeNew', `${PART}/vault.json`, 1]],
            `${by}: the marker is tried once, as a new file, and nothing else is`
          )
          assert.equal(await text(own), mark, by)
          assert.deepEqual(
            Object.keys(printOf(await a.tree())).filter((file) => !isTemporary(file)),
            [`${PART}/vault.json`],
            by
          )
        }
        const wanted = { 'of another library': 'other', 'of this library': 'ours' }[what]
        const { state } = await a.folder.pass()
        assert.equal(state, wanted ?? (what === 'that is damaged' ? 'arriving' : 'newer'))
        if (state === 'ours') await folderHoldsAll(a, 'fresh')
        else assert.equal(await text(own), mark)
      }))

test('T10 a damaged or older marker is never touched: no pass, no start and no writing back', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    fill(a)
    await a.pass()
    const marker = a.part('vault.json')
    const mine = await text(marker)
    a.createNote('待つ', '待つ本文')
    // One byte that is no text, in the id and in a field that nobody reads.
    const inId = Buffer.from(mine)
    inId[mine.indexOf(a.libraryId)] = 0xff
    const inField = Buffer.from(mine.replace('}', ',"more":"x"}'))
    inField[inField.length - 3] = 0xff
    for (const bytes of [mine.slice(0, 20), '', 'x', '{"layout":1}', `${mine}}`, inId, inField]) {
      const damaged = bytes.toString()
      await put(marker, bytes)
      const before = printOf(await a.tree(), true)
      a.forget()
      const report = await a.folder.pass({ full: true })
      assert.equal(report.state, bytes === '{"layout":1}' ? 'older' : 'arriving', damaged)
      assert.ok(report.waiting > 0, 'what waits is told')
      assert.equal(await a.folder.putVaultBack(), false, damaged)
      assert.equal(await startVault(a.files, a.root, a.libraryId), false, damaged)
      assert.deepEqual(a.changed(), [], 'the disk is not asked to change anything')
      assert.deepEqual(printOf(await a.tree(), true), before, damaged)
    }
    // Also when nothing else lies there. The user takes it away; then it can be written.
    await emptied(a.root)
    await put(marker, mine.slice(0, 20))
    assert.equal(await a.folder.putVaultBack(), false)
    assert.equal(await text(marker), mine.slice(0, 20))
    await rm(marker)
    assert.equal(await a.folder.putVaultBack(), true)
    assert.equal(await a.folder.putVaultBack(), false, 'only with a missing marker')
    assert.equal((await a.pass()).waiting, 0)
    await folderHoldsAll(a, 'fresh')
  }))

for (const links of [true, false])
  test(`T10 the end of the program while the marker is put back: it can be done again${links ? '' : ', on a drive without links'}`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      fill(a)
      await a.pass()
      await withDiskFaults({ noLinks: !links }, async () => {
        for (let end = 0; ; end++) {
          await emptied(a.root)
          a.endAt(end)
          const done = await a.folder.putVaultBack().catch(() => null)
          if (!a.ended) {
            assert.equal(done, true)
            break
          }
          await a.restart()
          const { kind } = await inspectVault(a.files, a.root, a.libraryId)
          if (kind !== 'ours') assert.equal(await a.folder.putVaultBack(), true, `ended at ${end}`)
          await a.pass()
          await folderHoldsAll(a, `fresh-${end}`)
        }
      })
    }))

for (const links of [true, false])
  for (const end of ['temporary-written', 'flushed', 'published'] as const)
    test(`T1 T10 the program ends at "${end}" while the first marker is written${links ? '' : ', on a drive without links'}: it lies there whole or not at all, and the next start goes on`, () =>
      withWorld(async (world) => {
        const root = path.join(world.directory, 'new')
        await mkdir(root)
        const library = '00000000-0000-4000-a000-000000000001'
        const marker = path.join(root, PART, 'vault.json')
        const whole = JSON.stringify({ layout: 2, library })
        const reached: string[] = []
        // A copy to the real name would leave half of the marker there.
        const faults = {
          noLinks: !links,
          copyIsCut: (file: string) => file.endsWith('/vault.json')
        }
        await withDiskFaults(faults, async () => {
          const ending = createDiskFiles((step) => {
            reached.push(isMovePublication(step) ? 'moved' : step)
            if (
              step === end ||
              (end === 'published' && (step === 'renamed' || isMovePublication(step)))
            )
              throw new ProgramEnded()
          })
          assert.equal(await startVault(ending, root, library).catch(() => false), false)
          const published = end === 'published'
          assert.equal(
            reached.at(-1),
            published ? (links ? 'renamed' : 'moved') : end,
            'the case is met'
          )
          assert.equal(existsSync(marker), published)
          if (published) assert.equal(await text(marker), whole)
          const files = createDiskFiles()
          const before = await inspectVault(files, root, library)
          assert.deepEqual(before, { kind: published ? 'ours' : 'none' })
          assert.equal(await startVault(files, root, library), !published)
          assert.equal(await text(marker), whole)
          assert.deepEqual(await inspectVault(files, root, library), { kind: 'ours' })
        })
      }))

// The helpers of these tests write foreign files; a mistake there would let a wrong
// format pass on both sides. So one line and one note file are compared with what
// the page prints, and with what a real store writes.
test('the format of the files is the one the page describes', () =>
  withWorld(async (world) => {
    assert.equal(
      lineText({
        library: '00000000-0000-4000-a000-000000000001',
        kind: 'entry-save',
        id: 'i',
        device: 'd',
        change: 'c',
        time: '2026-12-27T14:00:00.000Z',
        data: { entryId: 'e', savedAt: 's' }
      }),
      // Sum made once with `printf '%s' '{…}' | sha256sum`.
      '{"v":1,"library":"00000000-0000-4000-a000-000000000001","kind":"entry-save","id":"i","format":1,"deleted":false,"device":"d","change":"c","time":"2026-12-27T14:00:00.000Z","data":{"entryId":"e","savedAt":"s"},"sum":"a91c4292cf1424fa"}'
    )

    const a = await world.computer('A')
    const word = a.saveWord('桜')
    const example = a.saveExample(word, '桜が咲く。')
    const time = world.iso()
    const note = a.createNote('題', '本文')
    a.editNote(note, '本文 2')
    a.trashNote(note)
    const trashedAt = world.iso()
    await a.pass()
    const content = await a.content()
    assert.deepEqual(content.brokenLines, [])
    const line = content.lines.find(({ id }) => id === example)!
    const [row] = a.sql<{ change_id: string }>(
      'SELECT change_id FROM word_examples WHERE id = ?',
      example
    )
    assert.equal(
      line.raw,
      lineText({
        library: a.libraryId,
        kind: 'word-example',
        id: example,
        device: a.deviceId,
        change: row.change_id,
        time,
        data: {
          entryId: word,
          ja: '桜が咲く。',
          reading: null,
          zh: null,
          source: 'ai',
          model: 'test-model',
          edited: 0,
          createdAt: time
        }
      })
    )
    assert.equal(line.file, `learning/words/2026-12.${a.id}.jsonl`)
    const own = await readFile(a.part(line.file), 'utf8')
    assert.ok(own.endsWith('}\n') && !own.includes('\r'), 'one line each, with a line end')

    const state = content.lines.filter(({ id }) => id === note)
    assert.deepEqual(
      state.map(({ kind, format, deleted, time, data }) => ({ kind, format, deleted, time, data })),
      [{ kind: 'note', format: 1, deleted: false, time: trashedAt, data: { trashed: true } }],
      'the trash state is a record of its own'
    )
    const file = await a.currentFile(note)
    assert.ok(sumIsRight(file.raw))
    assert.deepEqual(
      Object.values(file.counts),
      [2],
      'one line of edits: made and changed once; the trash raises nothing'
    )
    const [key] = Object.keys(file.counts)
    assert.match(key, /^[0-9a-f-]{36}$/)
    assert.equal(file.name, `${key}.json`, 'named by the key of the line it is written on')
    assert.equal(file.from, null)
    const [saved] = a.sql(
      `SELECT revision, title_revision, body_revision, created_at FROM note_revisions
       WHERE note_id = ? AND instr(body_json, '本文 2') > 0 ORDER BY rowid LIMIT 1`,
      note
    )
    assert.deepEqual(
      {
        revision: file.revision,
        title_revision: file.titleRevision,
        body_revision: file.bodyRevision,
        created_at: file.savedAt
      },
      { ...saved },
      'the revision and the time of the save that last changed the text'
    )
    assert.deepEqual([file.v, file.format, file.device], [1, 1, a.deviceId])
    assert.deepEqual([file.title, file.body], ['題', bodyOf('本文 2')])
    const seen = await readPart(a.root)
    assert.deepEqual(seen.vault, { layout: 2, library: a.libraryId })
  }))

test('T10 a file vanishes while the folder is looked at: another file is there, so nothing is started', () =>
  withWorld(async ({ directory }) => {
    const files = createDiskFiles()
    const used = path.join(directory, 'used')
    for (const look of ['inspect', 'start'] as const) {
      await put(path.join(used, PART, 'a.txt'), 'goes')
      await put(path.join(used, PART, 'b.txt'), 'stays')
      let found: unknown
      const went = await vanishing(
        (file) => file.endsWith('a.txt'),
        async () =>
          (found =
            look === 'start'
              ? await startVault(files, used, 'mine')
              : (await inspectVault(files, used, 'mine')).kind)
      )
      assert.equal(went.length, 1, 'the case is met')
      assert.equal(found, look === 'start' ? false : 'arriving', look)
      assert.deepEqual(await readdir(path.join(used, PART)), ['b.txt'], 'no marker')
    }
  }))

test('T1 a text counts as written only after the flush of its file, though it can be read before', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const note = a.createNote('題', '一')
    await a.pass()
    const old = await a.currentFile(note)
    a.editNote(note, '二')
    let failing = true
    const faults = { flushFails: (file: string) => failing && isNoteFile(file) }
    await withDiskFaults(faults, async (flushed) => {
      for (const restart of [false, false, true]) {
        if (restart) await a.restart()
        assert.equal((await a.pass()).waiting, 1, `a restart before: ${restart}`)
        assert.deepEqual(
          (await a.noteFiles(note)).map(({ file, body }) => [file, body]),
          [[old.file, bodyOf('二')]],
          'the case is met: it can be read, in the place of the older one'
        )
      }
      failing = false
      assert.equal((await a.pass()).waiting, 0)
      assert.ok(
        flushed.some((one) => one.endsWith(old.file)),
        'the file itself was flushed'
      )
      assert.equal((await a.noteFiles(note)).length, 1)
    })
    await folderHoldsAll(a, 'fresh')
  }))

for (const restart of [false, true])
  test(`T1 a line that lies there already counts only after a flush that succeeds${restart ? ', also after a restart' : ''}`, () =>
    withWorld(async (world) => {
      const a = await world.computer('A')
      a.saveWord('桜')
      await a.pass()
      const own = a.part(`learning/words/2026-12.${a.id}.jsonl`)
      a.saveWord('梅')
      let failing = true
      await withDiskFaults(
        { flushFails: (file) => failing && isRecords(file) },
        async (flushed) => {
          const { waiting } = await a.pass()
          assert.equal(waiting, 2, 'the entry and its place in the list')
          const visible = await text(own)
          assert.equal(visible.split('\n').length, 5, 'the case is met: both lines can be read')
          if (restart) await a.restart()
          for (let time = 0; time < 2; time++) {
            assert.equal((await a.pass()).waiting, 2, 'they can be read, but nothing was flushed')
            assert.equal(await text(own), visible, 'and they are not written a second time')
          }
          failing = false
          assert.equal((await a.pass()).waiting, 0)
          assert.equal(await text(own), visible, 'only the flush was missing')
          assert.ok(flushed.some(isRecords))
        }
      )
      await folderHoldsAll(a, 'fresh')
    }))

test('T5 only a deletion for good removes a note file, and it names the lines that must stand', () =>
  withWorld(async (world) => {
    const a = await world.computer('A')
    const [edited, deleted] = [a.createNote('題', '一'), a.createNote('題', '消す')]
    await a.pass()
    const last = await a.currentFile(deleted)
    a.editNote(edited, '二')
    a.purgeNote(deleted)
    a.forget()
    await a.pass()
    type Proof = { expected: Uint8Array; required: { file: string; bytes: Uint8Array }[] }
    const removed = a.changed('remove').map(({ file, given }) => {
      const { expected, required } = given![0] as Proof
      return {
        file,
        expected: decoded(expected),
        required: required.map((one) => [
          path.relative(a.part(), one.file).split(path.sep).join('/'),
          decoded(one.bytes)!.trimEnd()
        ])
      }
    })
    const [line] = (await a.content()).lines.filter(({ kind }) => kind === 'note-deletion')
    assert.deepEqual(removed, [
      {
        file: a.place(last.file),
        expected: last.raw,
        required: [[line.file, line.raw]]
      }
    ])
    assert.deepEqual(await a.noteFiles(deleted), [])
  }))
