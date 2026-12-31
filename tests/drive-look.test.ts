import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import { test, type TestContext } from 'node:test'
import { look, placeOf, type System } from '../src/main/drive/look'

const library = randomUUID()
const base = 'Lingo Craft/' + library
const marker = 'Lingo Craft/vault.json'
const log = base + '/records/' + randomUUID() + '/2026-12.jsonl'
const note = base + '/notes/' + randomUUID() + '/' + randomUUID() + '.json'

function answerOnly(result: ReturnType<typeof look>) {
  return result && result !== 'again' ? { name: result.name, files: result.files } : result
}

function fixture(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'lingo-drive-look-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const at = (name: string) => path.join(root, name)
  function put(name: string, bytes = 'fixture content') {
    mkdirSync(path.dirname(at(name)), { recursive: true })
    writeFileSync(at(name), bytes)
  }
  put(marker, JSON.stringify({ layout: 1, library }))
  put(log)
  put(note)
  const system: System = { drive: () => ({ name: 'Fixture Drive' }), ask: () => 'confirmed' }
  return { root, at, put, system }
}

test('7: a mark confirms, absence does not, disappearance restarts and refusal is unknown', (t) => {
  const { root, at, system } = fixture(t)
  for (const answer of ['confirmed', 'unconfirmed', 'gone', 'unknown'] as const) {
    system.ask = (file: string) => (file === at(note) ? answer : 'confirmed')
    const expected = {
      confirmed: { name: 'Fixture Drive', files: [] },
      unconfirmed: { name: 'Fixture Drive', files: [note] },
      gone: 'again',
      unknown: null
    }
    assert.deepEqual(answerOnly(look(system, root, library)), expected[answer], answer)
  }
  system.drive = () => null
  system.ask = () => assert.fail('must not ask about a file outside a recognized drive')
  assert.equal(look(system, root, library), null)
})

test('7: an incomplete listing cannot give confirmation', (t) => {
  const { at, system } = fixture(t)
  // ENOTDIR is reproducible without changing ACLs or depending on the user's rights.
  writeFileSync(at('not-a-directory'), 'a file instead of the root directory')
  assert.equal(look(system, at('not-a-directory'), library), null)
})

test('8: a marker and program directory without the current library give unknown', (t) => {
  const { root, at, system } = fixture(t)
  renameSync(at(base), at('Lingo Craft/' + randomUUID()))
  const asked: string[] = []
  system.ask = (file) => {
    asked.push(file)
    return 'confirmed'
  }
  assert.equal(look(system, root, library), null)
  assert.deepEqual(asked, [at(marker)], 'only the intact marker belongs to this look')
})

test('8: a file vanishes after an earlier question; a replacement of an already asked path needs a whole retry', (t) => {
  const { root, at, put, system } = fixture(t)
  let passed: string | undefined
  let removed: string | undefined
  system.ask = (file: string) => {
    if (!passed) {
      passed = file
      return 'confirmed'
    }
    removed = file
    rmSync(file)
    writeFileSync(passed, 'replacement')
    return 'gone'
  }
  assert.equal(look(system, root, library), 'again')
  assert.ok(passed && removed)
  put(path.relative(root, removed))
  const replaced = path.relative(root, passed).split(path.sep).join('/')
  system.ask = (file: string) => (file === passed ? 'unconfirmed' : 'confirmed')
  assert.deepEqual(answerOnly(look(system, root, library)), {
    name: 'Fixture Drive',
    files: [replaced]
  })
  assert.equal(readFileSync(at(replaced), 'utf8'), 'replacement')
})

test('8: disappearance of a known path beneath a moved directory invalidates a subset', (t) => {
  const { root, at, system } = fixture(t)
  system.drive = () => {
    renameSync(at(base), at('retired-library'))
    return { name: 'Fixture Drive' }
  }
  system.ask = (file: string) => {
    assert.equal(file, at(note))
    return 'gone'
  }
  assert.equal(look(system, root, library, [note]), 'again')
})

test('8: placeOf follows the program directory rather than the unchanged chosen folder', (t) => {
  const { root, at } = fixture(t)
  assert.equal(typeof placeOf, 'function', 'needs the placeOf interface')
  const place = placeOf(root)
  assert.ok(place)
  assert.equal(placeOf(root), place)
  renameSync(at('Lingo Craft'), at('previous'))
  assert.throws(() => placeOf(root))
  mkdirSync(at('Lingo Craft'))
  assert.notEqual(placeOf(root), place)
})

for (const only of [undefined, [marker]]) {
  const mode = only ? 'subset' : 'whole look'

  test('8: exchanging the directory during a ' + mode + ' voids even answered files', (t) => {
    const { root, at, put, system } = fixture(t)
    let exchanged = false
    system.ask = (file) => {
      if (file === at(marker)) {
        renameSync(at('Lingo Craft'), at('previous'))
        put(marker)
        put(log)
        put(note)
        exchanged = true
      }
      return 'confirmed'
    }
    const answer = look(system, root, library, only)
    assert.ok(exchanged)
    assert.equal(answer, 'again')
  })

  test('8: a ' + mode + ' cannot answer for a part missing before it starts', (t) => {
    const { root, at, put, system } = fixture(t)
    renameSync(at('Lingo Craft'), at('previous'))
    let asked = 0
    system.ask = () => {
      asked++
      // A replacement can appear as the first file is asked about. It
      // cannot make this look valid when the initial identity was missing.
      put(marker)
      return 'confirmed'
    }
    const result = look(system, root, library, only)
    // A missing directory gives unknown unless the look already observed its name.
    assert.ok(result === null || result === 'again')
    assert.equal(asked, 0, 'do not ask for files in a directory that could not be identified')
  })

  test('8: a ' + mode + ' retries when the part disappears after the last file', (t) => {
    const { root, at, system } = fixture(t)
    const asked: string[] = []
    system.ask = (file) => {
      readFileSync(file)
      asked.push(file)
      if (asked.length === (only ? 1 : 3)) renameSync(at('Lingo Craft'), at('retired-part'))
      return 'confirmed'
    }
    const result = look(system, root, library, only)
    assert.deepEqual(asked.sort(), (only ?? [marker, log, note]).map(at).sort())
    assert.equal(result, 'again', 'the second identity query found the part already gone')
  })

  test('8: a ' + mode + ' identifies the same directory before and after all file paths', (t) => {
    const { root, at, system } = fixture(t)
    const part = at('Lingo Craft')
    const events: string[] = []
    const stat = t.mock.method(
      fs,
      'statSync',
      new Proxy(fs.statSync, {
        apply(target, receiver, args) {
          if (args[0] === part) events.push('identity')
          return Reflect.apply(target, receiver, args)
        }
      })
    )
    const read = t.mock.method(
      fs,
      'readdirSync',
      new Proxy(fs.readdirSync, {
        apply(target, receiver, args) {
          events.push('list')
          return Reflect.apply(target, receiver, args)
        }
      })
    )
    system.ask = () => {
      events.push('ask')
      return 'unconfirmed'
    }
    syncBuiltinESMExports()
    const result = (() => {
      try {
        return look(system, root, library, only)
      } finally {
        stat.mock.restore()
        read.mock.restore()
        syncBuiltinESMExports()
      }
    })()
    assert.equal(events[0], 'identity', 'identity precedes the first listing or file question')
    assert.equal(events.at(-1), 'identity', 'identity follows the last file path use')
    assert.equal(events.filter((event) => event === 'identity').length, 2)
    assert.equal(events.filter((event) => event === 'ask').length, only ? 1 : 3)
    assert.equal(events.includes('list'), !only)
    assert.ok(result && result !== 'again')
    assert.equal(result.place, placeOf(root))
    assert.ok(result.place)
  })
}

test('11: each finished path written by the program and no unrelated or unfinished path is asked', (t) => {
  const { root, put, system } = fixture(t)
  const digest = 'ab'.repeat(32)
  const recording = randomUUID()
  const change = randomUUID()
  // folder/index.ts (record and note), database/recordings.ts (WAV), folder/audio.ts
  // (TTS), folder/images.ts (images), and dictionaries/service.ts + dictionary/package.ts.
  const finished = [
    marker,
    log,
    note,
    base + '/recordings/' + recording + '.wav',
    base + '/recordings/' + recording + '.' + change + '.wav',
    base + '/recordings/kept/' + recording + '.' + change + '.wav',
    base + '/speech/' + digest + '.' + digest + '.mp3',
    ...['png', 'jpg', 'webp'].map((ext) => base + '/images/' + digest + '.' + ext),
    ...['mdx', 'mdd', 'css'].map((ext) => base + '/dictionaries/dictionary-1/' + digest + '.' + ext)
  ]
  const unfinishedOrOther = [
    base + '/notes/' + randomUUID() + '/.~text.json.' + randomUUID() + '.tmp',
    base + '/dictionaries/dictionary-1/.' + randomUUID() + '.part',
    base + '/images/personal.png',
    base + '/dictionaries/dictionary-1/source.mdx',
    base + '/records/' + randomUUID() + '/README.txt',
    'Lingo Craft/' + randomUUID() + '/images/' + digest + '.png',
    'personal/notes.json'
  ]
  for (const file of [...finished.slice(3), ...unfinishedOrOther]) put(file)
  const asked: string[] = []
  system.ask = (file: string) => {
    assert.ok(path.isAbsolute(file))
    asked.push(path.relative(root, file).split(path.sep).join('/'))
    return 'unconfirmed'
  }
  const result = look(system, root, library)
  assert.ok(result && result !== 'again')
  assert.equal(result.name, 'Fixture Drive')
  assert.deepEqual(asked.sort(), [...finished].sort())
  assert.deepEqual([...result.files].sort(), [...finished].sort())
})

test('11: the look asks and counts records, notes and recordings with uppercase UUIDs', (t) => {
  const { root, put, system } = fixture(t)
  const id = 'ABCDEF01-2345-4678-9ABC-DEF012345678'
  const other = 'FEDCBA10-5432-4768-9CBA-FED012345678'
  const names = [
    base + '/notes/' + id + '/' + other + '.json',
    base + '/records/' + id + '/2026-11.jsonl',
    base + '/recordings/' + id + '.' + other + '.wav',
    base + '/recordings/kept/' + id + '.' + other + '.wav'
  ]
  for (const name of names) put(name)
  const asked: string[] = []
  system.ask = (file) => {
    const name = path.relative(root, file).split(path.sep).join('/')
    if (!names.includes(name)) return 'confirmed'
    asked.push(name)
    return 'unconfirmed'
  }
  const result = look(system, root, library)
  assert.deepEqual(asked.sort(), [...names].sort())
  assert.ok(result && result !== 'again')
  assert.deepEqual([...result.files].sort(), [...names].sort())
})

test('12: a whole look asks 5,000 files once, a retry asks only its paths, and neither writes', (t) => {
  const { root, at, put, system } = fixture(t)
  const names = [marker, log, note]
  for (let index = names.length; index < 5000; index++) {
    const name = base + '/images/' + index.toString(16).padStart(64, '0') + '.png'
    put(name)
    names.push(name)
  }
  const bytes = names.map((name) => readFileSync(at(name)))
  // An old access time makes an accidental content read observable where atime is enabled.
  for (const name of [marker, log, note]) utimesSync(at(name), 1_000_000, 1_000_000)
  const metadata = () =>
    names.map((name) => {
      const { mode, size, atimeNs, mtimeNs, ctimeNs, birthtimeNs } = statSync(at(name), {
        bigint: true
      })
      return { mode, size, atimeNs, mtimeNs, ctimeNs, birthtimeNs }
    })
  const before = metadata()
  const pending = [note, names.at(-1)!]
  const asked: string[] = []
  system.drive = () => ({ name: null })
  system.ask = (file: string) => {
    const relative = path.relative(root, file).split(path.sep).join('/')
    asked.push(relative)
    return pending.includes(relative) ? 'unconfirmed' : 'confirmed'
  }
  const result = look(system, root, library)
  assert.ok(result && result !== 'again')
  assert.equal(result.name, null)
  assert.deepEqual([...result.files].sort(), [...pending].sort())
  assert.deepEqual(asked.splice(0).sort(), [...names].sort())
  assert.deepEqual(answerOnly(look(system, root, library, [note])), {
    name: null,
    files: [note]
  })
  assert.deepEqual(asked, [note])
  assert.deepEqual(metadata(), before)
  assert.deepEqual(
    names.map((name) => readFileSync(at(name))),
    bytes
  )
})

for (const action of ['appear', 'append', 'replace'] as const) {
  test('8: a whole look sees an ' + action + ' that finished before it began', (t) => {
    const { root, at, put, system } = fixture(t)
    const newNote = base + '/notes/' + randomUUID() + '/' + randomUUID() + '.json'
    const changed = action === 'appear' ? newNote : log
    if (action === 'appear') put(newNote)
    if (action === 'append') appendFileSync(at(log), ' appended')
    if (action === 'replace') {
      put('replacement')
      renameSync(at('replacement'), at(log))
    }
    system.ask = (file: string) => (file === at(changed) ? 'unconfirmed' : 'confirmed')
    assert.deepEqual(answerOnly(look(system, root, library)), {
      name: 'Fixture Drive',
      files: [changed]
    })
  })
}
