import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { scanLibrary } from '../src/main/modules/library'
import { createLibraryService, type LibraryDependencies } from '../src/main/modules/library/service'
import type { LibrarySnapshot } from '../src/shared/contracts/library'

const snapshot = (root: string): LibrarySnapshot => ({
  root,
  name: root,
  files: [],
  warnings: [],
  truncated: false
})
function fixture(overrides: Partial<LibraryDependencies> = {}) {
  let saved: string | null = null
  const dependencies: LibraryDependencies = {
    settings: {
      async readRoot() {
        return saved
      },
      async writeRoot(root) {
        saved = root
      }
    },
    scan: async (root) => snapshot(root),
    whose: async () => 'this',
    pickDirectory: async () => 'chosen',
    ...overrides
  }
  return { service: createLibraryService(dependencies), saved: () => saved }
}

test('fresh state, cancel, selection and restored selection use the same public service', async () => {
  let selected: string | null = null
  const { service, saved } = fixture({ pickDirectory: async () => selected })
  assert.deepEqual(await service.current(), { ok: true, library: null })
  assert.deepEqual(await service.choose(), { ok: true, library: null })
  selected = 'new-library'
  assert.deepEqual(await service.choose(), { ok: true, library: snapshot('new-library') })
  assert.equal(saved(), 'new-library')
  selected = null
  assert.deepEqual(await service.choose(), await service.current())
})

test('initialization scans only once even with concurrent readers', async () => {
  let scans = 0
  const { service } = fixture({
    settings: { readRoot: async () => 'saved', writeRoot: async () => {} },
    scan: async (root) => {
      scans++
      return snapshot(root)
    }
  })
  const results = await Promise.all([service.current(), service.current(), service.current()])
  assert.equal(scans, 1)
  assert.deepEqual(results[0], { ok: true, library: snapshot('saved') })
})

test('unavailable saved library can recover by refresh; cancellation preserves the error', async () => {
  let unavailable = true
  const { service } = fixture({
    settings: { readRoot: async () => 'saved', writeRoot: async () => {} },
    pickDirectory: async () => null,
    scan: async (root) => {
      if (unavailable) throw new Error('missing')
      return snapshot(root)
    }
  })
  const error = await service.current()
  assert.equal(error.ok, false)
  assert.deepEqual(await service.choose(), error)
  unavailable = false
  assert.deepEqual(await service.refresh(), { ok: true, library: snapshot('saved') })
  assert.deepEqual(await service.current(), await service.refresh())
})

// One folder, decision 11: "with every look that a search at the start makes, also whether the folder
// belongs to this library".
test('one folder: the first search has failed, and a later one finds the folder of another library: nothing of it is listed', async () => {
  let unavailable = true
  let ours = false
  const { service } = fixture({
    settings: { readRoot: async () => 'saved', writeRoot: async () => {} },
    whose: async () => (ours ? 'this' : 'other'),
    scan: async (root) => {
      if (unavailable) throw new Error('missing')
      return snapshot(root)
    }
  })
  assert.equal((await service.current()).ok, false)
  unavailable = false
  const other = await service.refresh()
  assert.deepEqual([other.ok, !other.ok && other.code], [false, 'library-other'])
  assert.deepEqual(await service.current(), other)
  ours = true
  assert.deepEqual(await service.refresh(), { ok: true, library: snapshot('saved') })
})

// Decision 11: asked before the search and again after it.
test('one folder: the folder belongs to another library when the search begins, and to this one when it ends: what was found is not listed', async () => {
  let ours = false
  const { service } = fixture({
    settings: { readRoot: async () => 'saved', writeRoot: async () => {} },
    whose: async () => (ours ? 'this' : 'other'),
    scan: async (root) => {
      const found = snapshot(ours ? root : 'other')
      ours = true
      return found
    }
  })
  const first = await service.current()
  assert.deepEqual([first.ok, !first.ok && first.code], [false, 'library-other'])
  ours = true
  assert.deepEqual(await service.refresh(), { ok: true, library: snapshot('saved') })
})

test('one folder: the folder is exchanged for one of another library during the search: what was found is not listed', async () => {
  let ours = true
  const { service } = fixture({
    settings: { readRoot: async () => 'saved', writeRoot: async () => {} },
    whose: async () => (ours ? 'this' : 'other'),
    scan: async (root) => {
      ours = false
      return snapshot(root)
    }
  })
  const first = await service.current()
  assert.deepEqual([first.ok, !first.ok && first.code], [false, 'library-other'])
})

// "can the folder or the marker not be read at one of the two, the search has failed, as with a drive
// that is away"
for (const when of ['before', 'after'] as const)
  test(`one folder: it cannot be read whose folder it is ${when} the search: it has failed, and a later one gives the list`, async () => {
    let drive: 'away' | 'back' = 'away'
    let scanned = false
    const { service } = fixture({
      settings: { readRoot: async () => 'saved', writeRoot: async () => {} },
      whose: async () => (drive === 'away' && scanned === (when === 'after') ? 'unknown' : 'this'),
      scan: async (root) => {
        scanned = true
        return snapshot(drive === 'away' ? 'other' : root)
      }
    })
    const first = await service.current()
    assert.deepEqual([first.ok, !first.ok && first.code], [false, 'library-unavailable'])
    if (when === 'before') assert.equal(scanned, false, 'nothing is looked for')
    scanned = false
    const again = await service.refresh()
    assert.deepEqual([again.ok, !again.ok && again.code], [false, 'read-failed'])
    assert.deepEqual(await service.current(), again)
    assert.deepEqual(await service.known(), again, 'nothing found in between is kept')
    drive = 'back'
    assert.deepEqual(await service.refresh(), { ok: true, library: snapshot('saved') })
  })

// "Nothing in a search is repeated."
test('one folder: a search in a folder that changes without pause ends after one look through it', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'lingo-craft-changing-'))
  try {
    const marker = path.join(folder, 'Lingo Craft', 'vault.json')
    await mkdir(path.dirname(marker))
    const steps: string[] = []
    // Every look at the folder finds another file more and the marker written anew.
    const drive = async (step: string) => {
      steps.push(step)
      await writeFile(path.join(folder, `${steps.length}.mp3`), step)
      await writeFile(marker, JSON.stringify({ layout: 1, library: 'own', at: steps.length }))
    }
    const { service } = fixture({
      settings: { readRoot: async () => folder, writeRoot: async () => {} },
      whose: async () => {
        await drive('whose')
        return JSON.parse(await readFile(marker, 'utf8')).library === 'own' ? 'this' : 'other'
      },
      scan: async (root) => {
        const found = await scanLibrary(root)
        await drive('search')
        return found
      }
    })
    const first = await service.current()
    assert.deepEqual(steps, ['whose', 'search', 'whose'])
    const names = (result: typeof first) =>
      result.ok && result.library?.files.map((file) => file.relativePath)
    assert.deepEqual(names(first), ['1.mp3'], 'what lay there at the look')
    const again = await service.refresh()
    assert.deepEqual(steps.slice(3), ['whose', 'search', 'whose'])
    assert.deepEqual(names(again), ['1.mp3', '2.mp3', '3.mp3', '4.mp3'])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test('failed persistence does not switch library and releases the operation lock', async () => {
  let fail = true
  const { service } = fixture({
    settings: {
      readRoot: async () => 'old',
      writeRoot: async () => {
        if (fail) throw new Error('disk full')
      }
    }
  })
  assert.equal((await service.choose()).ok, false)
  assert.deepEqual(await service.current(), { ok: true, library: snapshot('old') })
  fail = false
  assert.deepEqual(await service.choose(), { ok: true, library: snapshot('chosen') })
})

test('concurrent changes are rejected while a picker is active, without extra work', async () => {
  let finish!: (value: string | null) => void
  let entered!: () => void
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })
  const { service } = fixture({
    pickDirectory: () => {
      entered()
      return new Promise((resolve) => {
        finish = resolve
      })
    }
  })
  const first = service.choose()
  await started
  assert.deepEqual(await service.refresh(), {
    ok: false,
    code: 'busy',
    message: '正在读取资料库，请稍候。'
  })
  finish('picked')
  assert.deepEqual(await first, { ok: true, library: snapshot('picked') })
})

// One folder, decision 11: "a search that is asked for while another one runs is not refused, it comes
// after that one, once for all that asked meanwhile".
function searches(found: (scan: number) => string) {
  let scans = 0
  let opens = () => {}
  const { service } = fixture({
    settings: { readRoot: async () => 'saved', writeRoot: async () => {} },
    // The first scan is the one of the start; the second one takes as long as the test wants.
    scan: async (root) => {
      const scan = ++scans
      const name = found(scan)
      if (scan === 2) await new Promise<void>((resolve) => (opens = resolve))
      if (!name) throw new Error('the drive is gone')
      return { ...snapshot(root), name }
    }
  })
  const turn = () => new Promise((resolve) => setImmediate(resolve))
  return { service, turn, scans: () => scans, opens: () => opens() }
}
test('one folder: searches asked for during a search have one more after it, and get what that one finds', async () => {
  const { service, turn, scans, opens } = searches((scan) => (scan < 3 ? 'before' : 'the file'))
  await service.current()
  const first = service.refresh()
  await turn()
  assert.equal(scans(), 2, 'the case is met: the first search is under way')
  const more = [service.refresh(), service.refresh()]
  await turn()
  assert.equal(scans(), 2, 'they wait for it')
  opens()
  const name = (result: Awaited<typeof first>) => (result.ok ? result.library?.name : result.code)
  assert.equal(name(await first), 'before')
  for (const result of await Promise.all(more)) assert.equal(name(result), 'the file')
  assert.equal(scans(), 3, 'one more, not one for each')
  assert.equal(name(await service.current()), 'the file')
})
test('one folder: a search that fails holds up none that was asked for meanwhile', async () => {
  const { service, turn, opens } = searches((scan) => (scan === 2 ? '' : 'the file'))
  await service.current()
  const first = service.refresh()
  await turn()
  const second = service.refresh()
  await turn()
  opens()
  assert.equal((await first).ok, false)
  const result = await second
  assert.equal(result.ok && result.library?.name, 'the file')
})

test('settings failure is distinguishable from a new install and recoverable by choosing', async () => {
  const { service } = fixture({
    settings: {
      readRoot: async () => {
        throw new Error('invalid JSON')
      },
      writeRoot: async () => {}
    }
  })
  const error = await service.current()
  assert.equal(error.ok, false)
  assert.deepEqual(await service.choose(), { ok: true, library: snapshot('chosen') })
})

// Decision 11: "A search that failed, or that met the marker of another library, leaves the last good
// list to what asks as above; the page says what happened."
for (const [what, whose, code] of [
  ['failed', 'unknown', 'read-failed'],
  ['met the marker of another library', 'other', 'library-other']
] as const)
  test(`one folder: a search that ${what}: the page is told, and the program keeps the last good list`, async () => {
    let now: 'this' | 'other' | 'unknown' = 'this'
    const { service } = fixture({
      settings: { readRoot: async () => 'saved', writeRoot: async () => {} },
      whose: async () => now
    })
    const good = await service.current()
    assert.deepEqual(good, { ok: true, library: snapshot('saved') })
    now = whose
    const told = await service.refresh()
    assert.deepEqual([told.ok, !told.ok && told.code], [false, code])
    assert.deepEqual(await service.current(), told, 'also when the page is opened anew')
    now = 'this'
    assert.deepEqual(await service.known(), good, 'without a new search')
    assert.deepEqual(await service.refresh(), good)
    assert.deepEqual(await service.current(), good)
  })

test('a failed refresh keeps the last good list and a later retry succeeds', async () => {
  let fail = false
  const { service } = fixture({
    scan: async (root) => {
      if (fail) throw new Error('offline')
      return snapshot(root)
    }
  })
  const previous = await service.choose()
  fail = true
  assert.equal((await service.refresh()).ok, false)
  assert.deepEqual(await service.known(), previous)
  fail = false
  assert.deepEqual(await service.refresh(), previous)
})
