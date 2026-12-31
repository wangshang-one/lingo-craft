import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import path from 'node:path'
import { test } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import recording from './github-api-answers.json'
import publicRelease from './github-release-view.json'

// The order of a release (docs/architecture/release.md, "Packing and a release"): nothing becomes
// public that was not tried, does not come from the held commit, is another draft than the one that
// was compared, or is not found by the installed programs. The parts are those of a small world in
// memory; the bytes and their hashes are real, and a draft looks as GitHub gave one.

const moduleOf = (name: string) => pathToFileURL(path.resolve('scripts/release', name)).href
const flow = moduleOf('flow.mjs')

type Part =
  | 'here'
  | 'github'
  | 'source'
  | 'check'
  | 'pack'
  | 'trial'
  | 'read'
  | 'draft'
  | 'view'
  | 'fetch'
  | 'open'
type Kind = 'setup' | 'package' | 'list'
type Files = Record<Kind, string>
type View = typeof recording.answers.view.out

interface Here {
  branch: string | undefined
  head: string | undefined
  clean: boolean | undefined
  packageVersion: string | undefined
}
interface Hub {
  main: string | undefined
  newest: string | null | undefined
  tag: string | null | undefined // of this version; null when there is none
}
interface Passed extends Files {
  version: string
}
interface List {
  version: string
  size: number
  sha512: string
}
interface Made {
  tag: string
  commit: string
  files: Files
  notes: string
}
interface Draft {
  tag: string
  commit: string
  assets: Map<string, Buffer>
}
interface Call {
  part: Part
  argument: unknown
  beside: Part[] // what had begun before it and was still under way
}
interface Moment {
  part: Part
  index: number // among all calls, from 0
}
interface World {
  version: string | undefined
  publish: boolean | undefined
  here: Here
  hub: Hub | undefined
  source: string // the exported folder, of another name each time
  disk: Map<string, Buffer>
  drafts: Map<number, Draft>
  calls: Call[]
  underWay: Map<number, Part>
  since: number | null // how many calls had begun when the thing of the test happened
  given: number | undefined // the number that the release was told
  exported?(folder: string): unknown // what source gives
  list?(list: List): unknown // latest.json as it is packed; a text is written as it is
  passed?(passed: Passed): unknown // what the trial gives
  uploaded?(assets: Map<string, Buffer>): void // what lies in the draft of this run
  numbered?(number: number): unknown // what draft gives
  view?(view: View): unknown
  fetched?(name: string, bytes: Buffer): Buffer
  holds?(moment: Moment): Promise<void> | undefined // the part ends only after it
  begins?(moment: Moment): void // directly before the part does its work
  ends?(moment: Moment): void // directly after it; may throw
}

const version = '0.2.0'
const tag = 'v' + version
const commit = '3b89263417c2f0d5a6e9b8c7d4f1e2a390b5c6d7'
const otherCommit = 'c41f07d2a95e6b38f0d1c2e3a4b596878695a4b3'
const kinds: Kind[] = ['setup', 'package', 'list']
const setupBytes: Buffer = Buffer.from('the setup of the release; '.repeat(300))
const packageBytes: Buffer = Buffer.from('the package of the release; '.repeat(700))

// Three drafts of one tag: one of an earlier run, the one of this run, one that turns up late.
const example = recording.answers.view.out
const ownNumber = example.id
const earlierNumber = ownNumber - 1000
const lateNumber = ownNumber + 1000

const saysTag = /\btag\b/i
const saysMain = /\bmain\b/i
const saysNewest = /newest|latest|higher|lower/i

const hash = (kind: string, bytes: Buffer) => createHash(kind).update(bytes).digest('hex')
const sha512 = (bytes: Buffer) => hash('sha512', bytes)

function changed(bytes: Buffer): Buffer {
  const copy = Buffer.from(bytes)
  copy[copy.length - 1] ^= 1
  return copy
}

const folderOf = (of: string | undefined) => path.join(path.sep, 'release', String(of))
const namesOf = (of: string | undefined): Files => ({
  setup: `Lingo-Craft-Setup-${of}.exe`,
  package: `Lingo-Craft-${of}.zip`,
  list: 'latest.json'
})
function pathsOf(of: string | undefined): Files {
  const at = (name: string) => path.join(folderOf(of), 'in', 'release', name)
  const names = namesOf(of)
  return { setup: at(names.setup), package: at(names.package), list: at(names.list) }
}

const goodHere: Here = { branch: 'main', head: commit, clean: true, packageVersion: version }
const goodHub: Hub = { main: commit, newest: '0.1.0', tag: null }

// Everything is in order, but for what the test changes.
function begin(changes: Partial<World> = {}): World {
  return {
    version,
    publish: true,
    here: goodHere,
    hub: goodHub,
    source: path.join(path.sep, 'lc-release', randomBytes(3).toString('hex')),
    disk: new Map(),
    drafts: new Map(),
    calls: [],
    underWay: new Map(),
    since: null,
    given: undefined,
    ...changes
  }
}

// The recorded draft with another number, tag, commit and other files.
function viewOf(number: number, draft: Draft): View {
  const [file] = example.assets
  const own: View = JSON.parse(
    JSON.stringify(example).replaceAll(String(example.id), String(number))
  )
  return {
    ...own,
    tag_name: draft.tag,
    name: draft.tag,
    target_commitish: draft.commit,
    assets: [...draft.assets].map(([name, bytes], index) => ({
      ...file,
      id: file.id + index,
      url: file.url.replace(String(file.id), String(file.id + index)),
      name,
      size: bytes.length,
      digest: 'sha256:' + hash('sha256', bytes)
    }))
  }
}

function partsOf(world: World) {
  // Each part ends later than it begins, so that calls that are made together count as together.
  async function call<T>(part: Part, argument: unknown, outcome: () => T): Promise<T> {
    const beside = [...world.underWay.values()]
    const index = world.calls.push({ part, argument, beside }) - 1
    const moment = { part, index }
    world.underWay.set(index, part)
    try {
      await turn()
      await world.holds?.(moment)
      world.begins?.(moment)
      const result = outcome()
      world.ends?.(moment)
      return result
    } finally {
      world.underWay.delete(index)
    }
  }
  function onDisk(file: string): Buffer {
    const bytes = world.disk.get(file)
    if (!bytes) throw new Error('ENOENT: no such file, ' + file)
    return bytes
  }
  function draftOf(number: number): Draft {
    const draft = world.drafts.get(number)
    if (!draft) throw new Error(recording.answers['view-deleted'].err)
    return draft
  }

  return {
    here: () => call('here', undefined, () => ({ ...world.here })),
    github: () => call('github', undefined, () => world.hub && { ...world.hub }),
    source: (of: string) =>
      call('source', of, () => (world.exported ? world.exported(world.source) : world.source)),
    check: (source: string) => call('check', source, () => undefined),
    pack: (source: string, of: string) =>
      call('pack', { source, version: of }, () => {
        const files = pathsOf(of)
        const list: List = {
          version: of,
          size: packageBytes.length,
          sha512: sha512(packageBytes)
        }
        const written = world.list ? world.list(list) : list
        world.disk.set(files.setup, setupBytes)
        world.disk.set(files.package, packageBytes)
        world.disk.set(
          files.list,
          Buffer.from(typeof written === 'string' ? written : JSON.stringify(written))
        )
        return { folder: folderOf(of), files }
      }),
    trial: (source: string, folder: string) =>
      call('trial', { source, folder }, () => {
        if (folder !== folderOf(world.version)) throw new Error('nothing was packed in ' + folder)
        const files = pathsOf(world.version)
        const passed: Passed = {
          version: String(world.version),
          setup: sha512(onDisk(files.setup)),
          package: sha512(onDisk(files.package)),
          list: sha512(onDisk(files.list))
        }
        return world.passed ? world.passed(passed) : passed
      }),
    read: (file: string) => call('read', file, () => onDisk(file)),
    draft: async (made: Made) => {
      const answer = await call('draft', made, () => {
        const assets = new Map<string, Buffer>()
        for (const file of Object.values(made.files)) assets.set(path.basename(file), onDisk(file))
        world.uploaded?.(assets)
        world.drafts.set(ownNumber, { tag: made.tag, commit: made.commit, assets })
        return world.numbered ? world.numbered(ownNumber) : ownNumber
      })
      if (Number.isSafeInteger(answer)) world.given = answer as number
      return answer
    },
    view: (number: number) =>
      call('view', number, () => {
        const view = viewOf(number, draftOf(number))
        return world.view ? world.view(view) : view
      }),
    fetch: (number: number, name: string) =>
      call('fetch', { number, name }, () => {
        const bytes = draftOf(number).assets.get(name)
        if (!bytes) throw new Error('the release has no file ' + name)
        return world.fetched ? world.fetched(name, bytes) : bytes
      }),
    open: (number: number) => call('open', number, () => void draftOf(number))
  }
}

const partsIn = (calls: Call[]) => calls.map(({ part }) => part)
const beforeDraft: Part[] = ['source', 'check', 'pack', 'trial']
const steps: Part[] = [...beforeDraft, 'draft', 'open']
const stepsIn = (calls: Call[]) => partsIn(calls).filter((part) => steps.includes(part))
const argumentsOf = (world: World, part: Part) =>
  world.calls.filter((call) => call.part === part).map(({ argument }) => argument)

// The module is loaded before anything is expected of it: that it is not there, or does not load,
// never counts as a release that was stopped.
async function prepared(world: World) {
  const { release } = await import(flow)
  assert.equal(typeof release, 'function')
  return (): Promise<{ folder: string; public: boolean }> =>
    release(partsOf(world), { version: world.version, publish: world.publish })
}

const run = async (world: World) => (await prepared(world))()

async function failure(world: World): Promise<string> {
  const release = await prepared(world)
  let answer: unknown
  let error: unknown
  try {
    answer = await release()
  } catch (reason) {
    error = reason
  }
  assert.ok(error instanceof Error, 'it was not stopped and gave ' + JSON.stringify(answer))
  return error.message
}

// GitHub gives no draft by its tag (recorded: by-tag, 404), so the number is what finds it.
function tellsOfDraft(world: World, message: string) {
  assert.match(message, /draft/i, 'it says that a draft can be there')
  assert.ok(message.includes(tag), 'it names the tag of the draft: ' + message)
  if (world.given !== undefined)
    assert.ok(message.includes(String(world.given)), 'it names the number: ' + message)
  assert.match(message, /\b(delete|remove)/i, 'it says how the draft is removed')
  assert.doesNotMatch(message, /\b(cannot|can't|must not|do not) (be )?(delete|remove)d?\b/i)
}

// When open itself has failed, nobody knows whether the release is public. This is said, and no
// sentence without a condition takes it for a draft or tells to remove it.
function tellsOfPublic(message: string) {
  assert.ok(message.includes(tag), 'it names the tag of the release: ' + message)
  assert.match(message, /github/i, 'it says where to look')
  const clauses = message.split(/[;:.](?=\s|$)|\n/)
  assert.ok(
    clauses.some((one) => /\b(can|could|may|might)\b(?! not\b).*\bpubli(c|shed)\b/i.test(one)),
    'it says that the release can be public already: ' + message
  )
  for (const clause of clauses.filter((one) => !/\b(if|when|whether|unless)\b/i.test(one))) {
    assert.doesNotMatch(clause, /\b(is|only|still) (still |only )?a draft\b/i)
    assert.doesNotMatch(clause, /\b(delete|remove)\b/i)
    assert.doesNotMatch(clause, /\b(nothing|never|is not|was not)\b.*\bpublic\b/i)
  }
}

// Stopped before anything was public, with the cause; a draft that is left is told.
async function stopped(world: World, says: RegExp) {
  const message = await failure(world)
  const parts = partsIn(world.calls)
  assert.ok(!parts.includes('open'), 'nothing was made public')
  assert.match(message, says)
  if (parts.includes('draft')) tellsOfDraft(world, message)
}

async function stoppedInDraft(world: World) {
  await stopped(world, /./)
  assert.deepEqual(stepsIn(world.calls), [...beforeDraft, 'draft'])
}

// The answer to the last question is the last thing before the publishing, and at neither of the
// two is anything else still under way.
function endsAlone(world: World) {
  const last = world.calls.slice(-2)
  assert.deepEqual(partsIn(last), ['github', 'open'])
  assert.deepEqual(
    last.map(({ beside }) => beside),
    [[], []]
  )
}

for (const [of, newest] of [
  [version, '0.1.0'],
  ['0.1.0', null],
  ['0.10.0', '0.9.0'],
  ['1.0.0', '0.99.99']
] as const) {
  test(`version ${of} after ${newest ?? 'no release'} is exported, checked, packed, tried, drafted, compared and then public`, async () => {
    const world = begin({
      version: of,
      here: { ...goodHere, packageVersion: of },
      hub: { ...goodHub, newest }
    })
    const answer = await run(world)
    assert.equal(answer.public, true)
    assert.equal(answer.folder, folderOf(of))

    const parts = partsIn(world.calls)
    assert.equal(parts[0], 'here')
    assert.equal(argumentsOf(world, 'here').length, 1, 'the working tree is looked at once')
    assert.deepEqual(stepsIn(world.calls), steps, 'each step once, in this order')
    endsAlone(world)

    const { source } = world
    const folder = folderOf(of)
    assert.deepEqual(argumentsOf(world, 'source'), [commit], 'the held commit is exported')
    assert.deepEqual(argumentsOf(world, 'check'), [source])
    assert.deepEqual(argumentsOf(world, 'pack'), [{ source, version: of }])
    assert.deepEqual(argumentsOf(world, 'trial'), [{ source, folder }])

    const { notes } = await import(moduleOf('notes.mjs'))
    const [made] = argumentsOf(world, 'draft') as Made[]
    assert.equal(made.tag, 'v' + of)
    assert.equal(made.commit, commit)
    assert.deepEqual(made.files, pathsOf(of))
    assert.equal(made.notes, notes(of), 'the notes are those whose block was run in its test')

    assert.deepEqual(argumentsOf(world, 'open'), [ownNumber])
    assert.ok(parts.includes('view'), 'the draft was looked at')
    assert.ok(argumentsOf(world, 'view').every((number) => number === ownNumber))
    const fetched = argumentsOf(world, 'fetch') as { number: number; name: string }[]
    assert.ok(fetched.every(({ number }) => number === ownNumber))
    assert.deepEqual(
      [...new Set(fetched.map(({ name }) => name))].sort(),
      Object.values(namesOf(of)).sort(),
      'all three files were fetched again'
    )
  })
}

for (const publish of [false, undefined]) {
  test(`with publish ${publish} it ends after the trial, without a draft`, async () => {
    const world = begin({ publish })
    const answer = await run(world)
    assert.equal(answer.public, false)
    assert.equal(answer.folder, folderOf(version))
    assert.deepEqual(stepsIn(world.calls), beforeDraft)
    const parts = partsIn(world.calls)
    assert.ok(!parts.includes('view') && !parts.includes('fetch'), 'GitHub is asked for no draft')
  })
}

async function stoppedAtStart(world: World, says: RegExp) {
  await stopped(world, says)
  assert.deepEqual(
    partsIn(world.calls).filter((part) => part !== 'here' && part !== 'github'),
    [],
    'nothing was begun'
  )
}

const wrongHere: [string, Partial<Here>, RegExp][] = [
  ['another branch', { branch: 'work' }, /branch|main/i],
  ['a tree that is not clean', { clean: false }, /clean|chang|commit/i],
  ['no word whether the tree is clean', { clean: undefined }, /clean|chang|commit/i],
  ['a commit that is not the public main', { head: otherCommit }, /main|push|public/i],
  ['a package.json of another version', { packageVersion: '0.1.9' }, /package\.json|version/i]
]
for (const [name, here, says] of wrongHere) {
  test('at the start: ' + name + ' stops it before the first step', () =>
    stoppedAtStart(begin({ here: { ...goodHere, ...here } }), says)
  )
}
for (const none of ['', undefined]) {
  test(`at the start: ${JSON.stringify(none)} as the commit here and on the public main stops it`, () =>
    stoppedAtStart(
      begin({ here: { ...goodHere, head: none }, hub: { ...goodHub, main: none } }),
      /commit|main/i
    ))
}

const wrongHub: [string, Hub | undefined, RegExp][] = [
  ['another commit on the public main', { ...goodHub, main: otherCommit }, saysMain],
  ['no word about the public main', { ...goodHub, main: undefined }, saysMain],
  ['a higher release', { ...goodHub, newest: '0.3.0' }, saysNewest],
  ['a release of this version', { ...goodHub, newest: version }, saysNewest],
  ['a newest release that is no version', { ...goodHub, newest: 'nightly' }, saysNewest],
  ['no word about the newest release', { ...goodHub, newest: undefined }, saysNewest],
  ['the tag at another commit', { ...goodHub, tag: otherCommit }, saysTag],
  ['the tag at the very commit of the release', { ...goodHub, tag: commit }, saysTag],
  ['no word about the tag', { ...goodHub, tag: undefined }, saysTag],
  ['no answer at all', undefined, /./]
]
for (const [name, hub, says] of wrongHub) {
  test('at the start: ' + name + ' stops it before the first step', () =>
    stoppedAtStart(begin({ hub }), says)
  )
}

test('at the start: versions are compared as numbers, 0.9.0 is lower than 0.10.0', () =>
  stoppedAtStart(
    begin({
      version: '0.9.0',
      here: { ...goodHere, packageVersion: '0.9.0' },
      hub: { ...goodHub, newest: '0.10.0' }
    }),
    saysNewest
  ))

// package.json names the same each time, so that nothing but its form stops it.
for (const none of [
  undefined,
  '',
  'v0.2.0',
  '0.2',
  '0.2.0.1',
  '0.2.0-beta.1',
  '0.02.0', // the updater takes no such version
  '0.2.1234567890', // nor one with a part of more than nine digits
  '..\\0.2.0',
  '0.2.0\n'
]) {
  for (const newest of ['0.1.0', null]) {
    test(`at the start: ${JSON.stringify(none)} is no version, after ${newest ?? 'no release'}`, () =>
      stoppedAtStart(
        begin({
          version: none,
          here: { ...goodHere, packageVersion: none },
          hub: { ...goodHub, newest }
        }),
        /version/i
      ))
  }
}

test('what changes in the working tree after the start plays no part', async () => {
  const world: World = begin({
    ends({ part }) {
      if (part !== 'here') return
      world.here = { branch: 'work', head: otherCommit, clean: false, packageVersion: '0.2.1' }
    }
  })
  assert.equal((await run(world)).public, true)
  assert.deepEqual(argumentsOf(world, 'source'), [commit])
  const [made] = argumentsOf(world, 'draft') as Made[]
  assert.equal(made.commit, commit)
})

for (const nowhere of [undefined, null, '']) {
  test(`the export gives ${JSON.stringify(nowhere)} as its folder: nothing is checked or packed in its place`, async () => {
    const world = begin({ exported: () => nowhere })
    await stopped(world, /source|export/i)
    assert.deepEqual(stepsIn(world.calls), ['source'])
  })
}

// What GitHub said at the start is no longer so when a part ends: the next step does not begin.
const changes = wrongHub
for (const part of beforeDraft) {
  for (const [name, hub, says] of changes) {
    test(`until the end of ${part} there is ${name}: no later step begins`, async () => {
      const world: World = begin({
        ends(moment) {
          if (moment.part !== part) return
          world.hub = hub
          world.since = world.calls.length
        }
      })
      await stopped(world, says)
      assert.ok(world.since !== null, part + ' was called')
      assert.deepEqual(stepsIn(world.calls.slice(world.since)), [])
    })
  }
}

// Until nothing but this call is under way and nothing new begins any more.
async function othersEnded(world: World, own: number) {
  let calm = 0
  let begun = world.calls.length
  while (calm < 25) {
    await turn()
    const others = [...world.underWay.keys()].some((index) => index !== own)
    calm = others || world.calls.length !== begun ? 0 : calm + 1
    begun = world.calls.length
  }
}

// Whichever call from the draft on is the slowest, the last fetch or any other: GitHub is asked once
// more after its end, and the publishing begins after that answer.
test('the slowest call ends last: the last question comes after it, and the publishing after that', async (t) => {
  const good = begin()
  assert.equal((await run(good)).public, true)
  const parts = partsIn(good.calls)
  const last = parts.lastIndexOf('github')
  assert.ok(parts.filter((part) => part === 'fetch').length >= kinds.length)
  for (let index = parts.indexOf('draft'); index < last; index++) {
    const slowest = `call ${index + 1}, ${parts[index]}`
    const slow = (world: () => World) => (moment: Moment) =>
      moment.index === index ? othersEnded(world(), index) : undefined
    await t.test(slowest + ': public when nothing has changed', async () => {
      const world: World = begin({ holds: slow(() => world) })
      assert.equal((await run(world)).public, true)
      endsAlone(world)
    })
    for (const [name, hub, says] of changes) {
      await t.test(`${slowest}: at its end there is ${name}`, async () => {
        const world: World = begin({
          holds: slow(() => world),
          ends(moment) {
            if (moment.index !== index) return
            world.hub = hub
            world.since = world.calls.length
          }
        })
        await stopped(world, says)
        assert.ok(world.since !== null, 'the call was made')
      })
    }
  }
})

test('whichever call throws, its message is told and nothing after it is called', async (t) => {
  const good = begin()
  assert.equal((await run(good)).public, true)
  const parts = partsIn(good.calls)
  assert.deepEqual(
    new Set(parts),
    new Set<Part>([...steps, 'here', 'github', 'read', 'view', 'fetch'])
  )
  for (const [index, part] of parts.entries()) {
    await t.test(`call ${index + 1}, ${part}`, async () => {
      const cause = `the cause in call ${index + 1}`
      const world: World = begin({
        ends(moment) {
          if (moment.index !== index) return
          world.since = world.calls.length
          throw new Error(cause)
        }
      })
      const message = await failure(world)
      assert.ok(message.includes(cause), message)
      assert.ok(world.since !== null, 'the call was made')
      assert.deepEqual(partsIn(world.calls.slice(world.since)), [], 'nothing is tried again')
      if (part === 'open') tellsOfPublic(message)
      else {
        assert.ok(!partsIn(world.calls).includes('open'), 'nothing was made public')
        if (parts.slice(0, index + 1).includes('draft')) tellsOfDraft(world, message)
      }
    })
  }
})

// The draft is there all the same. That making it rejects is a case of the test above.
for (const [name, numbered] of [
  ['nothing', () => undefined],
  ['null', () => null],
  ['NaN', () => NaN],
  ['its tag', () => tag],
  ['the whole answer', (number: number) => ({ id: number })]
] as [string, (number: number) => unknown][]) {
  test(`making the draft gives ${name} in place of its number: it is not looked for`, async () => {
    const world = begin({ numbered })
    await stoppedInDraft(world)
    const parts = partsIn(world.calls)
    assert.ok(!parts.includes('view') && !parts.includes('fetch'))
  })
}

const goodAssets = (): Map<string, Buffer> => {
  const names = namesOf(version)
  const list: List = { version, size: packageBytes.length, sha512: sha512(packageBytes) }
  return new Map([
    [names.setup, setupBytes],
    [names.package, packageBytes],
    [names.list, Buffer.from(JSON.stringify(list))]
  ])
}
const badAssets = () => new Map([...goodAssets()].map(([name, bytes]) => [name, changed(bytes)]))

// One draft of an earlier run is there from the start, one more turns up while this run makes its own.
function withOthers(assets: () => Map<string, Buffer>, more: Partial<World> = {}): World {
  const other = (): Draft => ({ tag, commit, assets: assets() })
  const world: World = begin({
    drafts: new Map([[earlierNumber, other()]]),
    ends({ part }) {
      if (part === 'draft') world.drafts.set(lateNumber, other())
    },
    ...more
  })
  return world
}

function touchesOwnAlone(world: World) {
  assert.deepEqual([...world.drafts.keys()].sort(), [earlierNumber, ownNumber, lateNumber].sort())
  const asked = [
    ...argumentsOf(world, 'view'),
    ...(argumentsOf(world, 'fetch') as { number: number }[]).map(({ number }) => number),
    ...argumentsOf(world, 'open')
  ]
  assert.ok(asked.length > 0)
  assert.deepEqual([...new Set(asked)], [ownNumber])
}

test('two other drafts have the tag and other files: the one of this run alone is compared and made public', async () => {
  const world = withOthers(badAssets)
  assert.equal((await run(world)).public, true)
  assert.deepEqual(argumentsOf(world, 'open'), [ownNumber])
  touchesOwnAlone(world)
})

test('two other drafts have the tag and the right files, the one of this run has not: none is made public', async () => {
  const world = withOthers(goodAssets, {
    uploaded(assets) {
      for (const [name, bytes] of assets) assets.set(name, changed(bytes))
    }
  })
  await stoppedInDraft(world)
  touchesOwnAlone(world)
})

const notPassed: [string, (passed: Passed) => unknown][] = [
  ['no passed.json', () => null],
  ['nothing at all', () => undefined],
  ['a text', (passed) => JSON.stringify(passed)],
  ['true', () => true],
  ['a list of one', (passed) => [passed]],
  ['an empty object', () => ({})],
  ['another version', (passed) => ({ ...passed, version: '0.0.1' })],
  ['no version', (passed) => ({ ...passed, version: undefined })],
  ['a version of another kind', (passed) => ({ ...passed, version: [passed.version] })],
  [
    'the hashes of setup and package exchanged',
    (passed) => ({ ...passed, setup: passed.package, package: passed.setup })
  ]
]
const rightBytes: Record<Kind, (world: World) => Buffer> = {
  setup: () => setupBytes,
  package: () => packageBytes,
  list: (world) => world.disk.get(pathsOf(version).list)!
}
for (const kind of kinds) {
  notPassed.push(
    [`another hash of ${kind}`, (passed) => ({ ...passed, [kind]: sha512(Buffer.from('other')) })],
    [`no hash of ${kind}`, (passed) => ({ ...passed, [kind]: undefined })],
    [`null as the hash of ${kind}`, (passed) => ({ ...passed, [kind]: null })],
    [`the hash of ${kind} in a list`, (passed) => ({ ...passed, [kind]: [passed[kind]] })]
  )
}
for (const publish of [true, false]) {
  const what = publish ? 'no draft' : 'no success without publish either'
  for (const [name, passed] of notPassed) {
    test(`the trial gives ${name}: ${what}`, async () => {
      const world = begin({ publish, passed })
      await stopped(world, /trial|tried|passed/i)
      assert.deepEqual(stepsIn(world.calls), beforeDraft)
    })
  }
  for (const kind of kinds) {
    test(`the trial gives the SHA-256 of ${kind}: ${what}`, async () => {
      const world: World = begin({
        publish,
        passed: (passed) => ({ ...passed, [kind]: hash('sha256', rightBytes[kind](world)) })
      })
      await stopped(world, /trial|tried|passed/i)
      assert.deepEqual(stepsIn(world.calls), beforeDraft)
    })
    test(`${kind} changes after the trial: ${what}`, async () => {
      const world: World = begin({
        publish,
        ends({ part }) {
          if (part !== 'trial') return
          world.disk.set(pathsOf(version)[kind], changed(rightBytes[kind](world)))
        }
      })
      await stopped(world, /trial|tried|passed|chang/i)
      assert.deepEqual(stepsIn(world.calls), beforeDraft)
    })
  }
}

// The disk and the draft are alike then, and both are not what the trial has passed.
for (const kind of kinds) {
  test(`${kind} changes on the disk directly before it is uploaded: the draft stays one`, () => {
    const world: World = begin({
      begins({ part }) {
        if (part !== 'draft') return
        world.disk.set(pathsOf(version)[kind], changed(rightBytes[kind](world)))
      }
    })
    return stoppedInDraft(world)
  })
}

const names = namesOf(version)
const wrongBytes: [string, (bytes: Buffer) => Buffer][] = [
  ['with one bit changed', changed],
  ['cut off', (bytes) => bytes.subarray(0, bytes.length - 1)],
  ['empty', () => Buffer.alloc(0)]
]
for (const kind of kinds) {
  for (const [how, wrong] of wrongBytes) {
    // The answer about the draft still names the right size and digest: only the bytes tell.
    test(`${kind} comes back from the draft ${how}: the draft stays one`, () =>
      stoppedInDraft(
        begin({ fetched: (name, bytes) => (name === names[kind] ? wrong(bytes) : bytes) })
      ))
  }
}

test('setup and package lie in the draft under the name of the other: the draft stays one', () =>
  stoppedInDraft(
    begin({
      uploaded(assets) {
        assets.set(names.setup, packageBytes)
        assets.set(names.package, setupBytes)
      }
    })
  ))

for (const kind of kinds) {
  test(`${kind} is missing in the draft: the draft stays one`, () =>
    stoppedInDraft(begin({ uploaded: (assets) => void assets.delete(names[kind]) })))

  // Every file can be fetched under its name here: only what the draft says of itself tells.
  test(`the draft does not name ${kind} among its files: it stays one`, () =>
    stoppedInDraft(
      begin({
        view: (view) => ({
          ...view,
          assets: view.assets.filter(({ name }) => name !== names[kind])
        })
      })
    ))

  test(`the draft names ${kind} otherwise: it stays one`, () =>
    stoppedInDraft(
      begin({
        view: (view) => ({
          ...view,
          assets: view.assets.map((file) =>
            file.name === names[kind] ? { ...file, name: 'other-' + file.name } : file
          )
        })
      })
    ))
}

test('one file more lies in the draft, the setup of the trial: the draft stays one', () =>
  stoppedInDraft(
    begin({
      uploaded: (assets) => void assets.set('Lingo-Craft-Setup-0.0.1.exe', Buffer.from('lower'))
    })
  ))

const wrongViews: [string, (view: View) => unknown][] = [
  ['has another number', (view) => ({ ...view, id: earlierNumber })],
  ['names no number', (view) => ({ ...view, id: undefined })],
  ['names another tag', (view) => ({ ...view, tag_name: 'v0.1.9' })],
  ['names no tag', (view) => ({ ...view, tag_name: undefined })],
  ['names another commit', (view) => ({ ...view, target_commitish: otherCommit })],
  // As the recorded public release has it: a branch can move until the tag is made.
  [
    'names a branch in place of the commit',
    (view) => ({ ...view, target_commitish: publicRelease.view.targetCommitish })
  ],
  ['names no commit', (view) => ({ ...view, target_commitish: undefined })],
  ['is a draft no longer', (view) => ({ ...view, draft: false })],
  ['does not say whether it is one', (view) => ({ ...view, draft: undefined })],
  ['says null of whether it is one', (view) => ({ ...view, draft: null })],
  // The installed programs find no preliminary release.
  ['is a preliminary release', (view) => ({ ...view, prerelease: true })],
  ['does not say whether it is preliminary', (view) => ({ ...view, prerelease: undefined })],
  ['says null of whether it is preliminary', (view) => ({ ...view, prerelease: null })],
  ['does not say which files it has', (view) => ({ ...view, assets: undefined })],
  ['gives no answer', () => null]
]
for (const [name, view] of wrongViews) {
  test('the draft ' + name + ': it is not made public', () => stoppedInDraft(begin({ view })))
}

// The list is so from the packing on and the trial has passed it: its hash is right everywhere, and
// only what it says is wrong. It may be stopped before there is a draft, too.
const wrongLists: [string, (list: List) => unknown][] = [
  ['another version', (list) => ({ ...list, version: '0.1.0' })],
  ['the tag as its version', (list) => ({ ...list, version: tag })],
  ['no version', (list) => ({ ...list, version: undefined })],
  ['another size', (list) => ({ ...list, size: list.size + 1 })],
  ['its size as a text', (list) => ({ ...list, size: String(list.size) })],
  ['no size', (list) => ({ ...list, size: undefined })],
  ['the SHA-512 of the setup', (list) => ({ ...list, sha512: sha512(setupBytes) })],
  ['its SHA-512 in capitals', (list) => ({ ...list, sha512: list.sha512.toUpperCase() })],
  ['no SHA-512', (list) => ({ ...list, sha512: undefined })],
  ['null alone', () => null],
  ['no JSON', () => '<html>']
]
for (const [name, list] of wrongLists) {
  test('latest.json has ' + name + ': it is not made public', () =>
    stopped(begin({ list }), /latest\.json|list/i)
  )
}
