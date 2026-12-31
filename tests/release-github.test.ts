import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import recording from './github-api-answers.json'

// What the release asks GitHub and makes of the answers (docs/architecture/release.md, "Packing and
// a release", 6 to 8). `gh` is replaced by a small GitHub over the answers that were recorded from
// the real one. It takes only the forms of a call that were recorded: a question of another form
// fails the test, because nobody has seen its answer. Written by hand, and said so where they stand,
// are the answers that the real one cannot be made to give here.

const repository = 'wangshang-one/lingo-craft'
const here = `/repos/${repository}/`
const script = pathToFileURL(path.resolve('scripts/release/github.mjs')).href

const recorded = recording.answers
const example = recorded.view.out
const tag = example.tag_name
const commit = example.target_commitish

interface Answer {
  code: number
  stdout: Buffer
  stderr: string
}
// A draft has null in these three, a public release a text.
type OfPublic = 'published_at' | 'tarball_url' | 'zipball_url'
type Release = Omit<typeof example, OfPublic> & Record<OfPublic, string | null>

interface Request {
  method: string
  host: string
  path: string // in the repository
  query: URLSearchParams
  headers: Map<string, string>
  pages: boolean // --paginate --slurp
  sent: Buffer | undefined // the bytes of the file
  body: Record<string, unknown> | undefined // of the file as JSON, or of the fields
}
interface World {
  releases: Release[] // the drafts too, as the owner sees them
  contents: Map<number, Buffer> // by the number of the file
  requests: Request[]
  strange: string[]
  answers?(request: Request, usual: Answer): Answer | undefined // in place of the usual one
}

const answerOf = (code: number, out: unknown, stderr = ''): Answer => ({
  code,
  stdout: Buffer.from(out === '' ? '' : JSON.stringify(out)),
  stderr
})
const asRecorded = (name: keyof typeof recorded): Answer =>
  answerOf(recorded[name].code, recorded[name].out, recorded[name].err)

// The files of the recording. That these are its bytes is shown by the digests that GitHub gave.
const recordedFiles = new Map<string, Buffer>([
  ['Lingo-Craft-Setup-0.0.0.exe', Buffer.from(Array.from({ length: 2048 }, (_, at) => at % 256))],
  ['Lingo-Craft-0.0.0.zip', Buffer.concat([Buffer.from('PK\x05\x06', 'latin1'), Buffer.alloc(18)])],
  ['latest.json', Buffer.from('{"version":"0.0.0"}')]
])
const sha256 = (bytes: Buffer) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')

test('the bytes of the recording are those that GitHub has named', () => {
  assert.equal(example.assets.length, recordedFiles.size)
  for (const { name, digest, size } of example.assets) {
    const bytes = recordedFiles.get(name)
    assert.ok(bytes, name)
    assert.equal(bytes.length, size)
    assert.equal(sha256(bytes), digest)
  }
})

// The recorded draft with another number, and with it other numbers of its files.
function releaseOf(number: number, changes: Partial<Release> = {}): Release {
  const own: Release = JSON.parse(
    JSON.stringify(example).replaceAll(String(example.id), String(number))
  )
  const shift = (number - example.id) * 1000
  return {
    ...own,
    assets: own.assets.map((file) => ({
      ...file,
      id: file.id + shift,
      url: file.url.replace(String(file.id), String(file.id + shift))
    })),
    ...changes
  }
}

function put(world: World, release: Release, change = (bytes: Buffer) => bytes) {
  world.releases.push(release)
  for (const { id, name } of release.assets)
    world.contents.set(id, change(recordedFiles.get(name)!))
}

function parted(text: string, mark: string): [string, string] {
  const at = text.indexOf(mark)
  assert.ok(at > 0, `${mark} parts name and value: ${text}`)
  return [text.slice(0, at), text.slice(at + 1)]
}

// One question as gh takes it.
async function understood(args: string[], input: string | undefined): Promise<Request> {
  assert.ok(Array.isArray(args) && args.every((one) => typeof one === 'string'), 'a list of texts')
  assert.equal(args[0], 'api', 'the arguments are those of gh, the first is api')
  const headers = new Map<string, string>()
  const flags = new Set<string>()
  let method: string | undefined
  let address: string | undefined
  let body: Record<string, unknown> | undefined
  for (let at = 1; at < args.length; at++) {
    const option = args[at]
    const value = () => {
      const given = args[++at]
      assert.ok(given !== undefined, option + ' has a value')
      return given
    }
    if (option === '--method' || option === '-X') method = value().toUpperCase()
    else if (option === '--header' || option === '-H') {
      const [name, text] = parted(value(), ':')
      headers.set(name.toLowerCase(), text.trim())
    } else if (['--raw-field', '-f', '--field', '-F'].includes(option)) {
      const [name, text] = parted(value(), '=')
      // gh makes true, false, null and whole numbers of the texts of -F alone.
      const typed = option === '--field' || option === '-F'
      if (typed) assert.doesNotMatch(text, /^@/, 'no field from a file was recorded')
      const plain = typed && /^(true|false|null|-?\d+)$/.test(text)
      body = { ...body, [name]: plain ? JSON.parse(text) : text }
    } else if (option === '--paginate' || option === '--slurp') flags.add(option)
    else {
      assert.doesNotMatch(option, /^-/, 'this option was not recorded: ' + option)
      assert.equal(address, undefined, 'one address')
      address = option
    }
  }
  assert.ok(address, 'an address')
  assert.ok(flags.size !== 1, '--paginate and --slurp were recorded together')
  const sent = input === undefined ? undefined : await readFile(input)
  assert.ok(!(sent && body), 'a file or fields')
  const url = new URL(address, 'https://api.github.com/')
  assert.equal(url.protocol, 'https:')
  assert.ok(url.pathname.startsWith(here), 'in our repository: ' + address)
  method ??= sent || body ? 'POST' : 'GET'
  if (sent && url.host === 'api.github.com') body = JSON.parse(sent.toString('utf8'))
  return {
    method,
    host: url.host,
    path: url.pathname.slice(here.length),
    query: url.searchParams,
    headers,
    pages: flags.size > 0,
    sent,
    body
  }
}

function listOf({ releases }: World, { pages, query }: Request): Answer {
  const size = Math.min(Number(query.get('per_page') ?? 30), 100)
  const all: Release[][] = []
  for (let at = 0; at === 0 || at < releases.length; at += size)
    all.push(releases.slice(at, at + size))
  return answerOf(0, pages ? all : (all[Number(query.get('page') ?? 1) - 1] ?? []))
}

function usualAnswer(world: World, request: Request): Answer {
  const { method, host, path: asked, query, headers } = request
  const number = /^releases\/(\d+)(?:\/assets)?$/.exec(asked)?.[1]
  const release = world.releases.find(({ id }) => id === Number(number))
  if (host === 'uploads.github.com') {
    assert.equal(method, 'POST')
    assert.equal(asked, `releases/${number}/assets`)
    assert.equal(headers.get('content-type'), 'application/octet-stream', 'as it was recorded')
    assert.ok(request.sent, 'a file is sent')
    if (!release) return asRecorded('view-deleted')
    const file = example.assets.find(({ name }) => name === query.get('name'))
    assert.ok(file, 'the name was recorded: ' + query.get('name'))
    if (release.assets.some(({ name }) => name === file.name)) return asRecorded('upload-twice')
    release.assets.push(file)
    world.contents.set(file.id, request.sent)
    return answerOf(0, file)
  }
  assert.equal(host, 'api.github.com')
  if (method === 'POST' && asked === 'releases') {
    world.releases.unshift({ ...recorded.create.out, assets: [] })
    return asRecorded('create')
  }
  if (method === 'PATCH' && release) {
    // What the first public release has other than its draft had: the state, the time, and the
    // addresses, which name the tag. `make_latest` is asked for and is in no answer.
    const { published_at, updated_at } = recorded.public.out
    const { draft, prerelease } = request.body as { draft: boolean; prerelease: boolean }
    const tagged = (address: string) => address.replace(/untagged-[0-9a-f]+/, release.tag_name)
    Object.assign(release, { draft, prerelease, published_at, updated_at })
    release.html_url = tagged(release.html_url)
    for (const asset of release.assets)
      asset.browser_download_url = tagged(asset.browser_download_url)
    return answerOf(0, release)
  }
  assert.equal(method, 'GET')
  if (asked === 'git/ref/heads/main') return asRecorded('main')
  if (asked.startsWith('git/ref/tags/')) return asRecorded('tag-none')
  if (asked === 'releases') return listOf(world, request)
  if (asked === 'releases/latest') {
    const latest = world.releases.find((one) => !one.draft && !one.prerelease)
    return latest ? answerOf(0, latest) : asRecorded('own-latest')
  }
  if (asked.startsWith('releases/tags/')) return asRecorded('by-tag')
  const file = /^releases\/assets\/(\d+)$/.exec(asked)?.[1]
  if (file) {
    const bytes = world.contents.get(Number(file))
    if (!bytes) return asRecorded('fetch-none')
    if (headers.get('accept') === 'application/octet-stream')
      return { code: 0, stdout: bytes, stderr: '' }
    const files = world.releases.flatMap(({ assets }) => assets)
    return answerOf(
      0,
      files.find(({ id }) => id === Number(file))
    )
  }
  assert.ok(number, 'nothing was recorded for ' + asked)
  return release ? answerOf(0, release) : asRecorded('view-deleted')
}

type GitHub = {
  state(version: string): Promise<{ main: string; newest: string | null; tag: string | null }>
  draft(made: {
    tag: string
    commit: string
    files: Record<'setup' | 'package' | 'list', string>
    notes: string
  }): Promise<number>
  view(number: number): Promise<unknown>
  fetch(number: number, name: string): Promise<Buffer>
  open(number: number): Promise<void>
}

// A question that has no recorded answer is told, whatever became of its failure.
function gitHubTest(
  name: string,
  changes: Partial<World>,
  check: (hub: GitHub, world: World) => Promise<void>
) {
  test(name, async () => {
    const { github } = await import(script)
    assert.equal(typeof github, 'function')
    const world: World = {
      releases: [],
      contents: new Map(),
      requests: [],
      strange: [],
      ...changes
    }
    const run = async (args: string[], { input }: { input?: string } = {}): Promise<Answer> => {
      try {
        const request = await understood(args, input)
        world.requests.push(request)
        const usual = usualAnswer(world, request)
        return world.answers?.(request, usual) ?? usual
      } catch (error) {
        world.strange.push(String(error))
        throw error
      }
    }
    try {
      await check(github({ repository, run }), world)
    } finally {
      assert.deepEqual(world.strange, [], 'each question has the form of a recorded one')
    }
  })
}

const linesOf = (requests: Request[]) => requests.map(({ method, path: at }) => method + ' ' + at)
const writes = (world: World) => linesOf(world.requests).filter((one) => !one.startsWith('GET '))

// No answer that can be used. The first two come from recorded answers, the others are written by
// hand: that GitHub refuses, has a fault or gives nothing cannot be called forth.
const refused = (status: number, message: string) =>
  answerOf(1, { message, status: String(status) }, `gh: ${message} (HTTP ${status})\n`)
const unusable: [string, (usual: Answer) => Answer][] = [
  ['no network', () => asRecorded('no-network')],
  [
    'an answer that is cut off',
    ({ stdout }) => ({
      code: 0,
      stdout: stdout.subarray(0, Math.floor(stdout.length / 2)),
      stderr: ''
    })
  ],
  ['no login', () => refused(401, 'Bad credentials')],
  ['too many questions', () => refused(403, 'API rate limit exceeded')],
  ['a fault of GitHub', () => refused(502, 'Server Error')],
  ['nothing, with exit code 0', () => ({ code: 0, stdout: Buffer.alloc(0), stderr: '' })],
  ['null, with exit code 0', () => answerOf(0, null)]
]

gitHubTest('state: main, no release yet, no tag', {}, async (hub, world) => {
  assert.deepEqual(await hub.state('0.1.0'), {
    main: recorded.main.out.object.sha,
    newest: null,
    tag: null
  })
  const tags = world.requests.filter(({ path: asked }) => asked.includes('tag'))
  assert.deepEqual(linesOf(tags), ['GET git/ref/tags/v0.1.0'], 'exactly this tag is asked for')
  assert.deepEqual(writes(world), [])
})

const asksForTag = ({ path: asked }: Request) => asked.startsWith('git/ref/tags/')

// The recorded tag is one of another repository, asked for by the same call.
gitHubTest(
  'state: a tag that is there is no null',
  { answers: (request) => (asksForTag(request) ? asRecorded('tag-there') : undefined) },
  async (hub, world) => {
    const { tag: found } = await hub.state('45.2.3')
    assert.equal(typeof found, 'string')
    assert.notEqual(found, '')
    assert.ok(linesOf(world.requests).includes('GET git/ref/tags/v45.2.3'))
  }
)

// The recorded answer of releases/latest where there is a release: of another repository of ours,
// asked for by the same call.
const published: Release = recorded['other-latest'].out

gitHubTest(
  'state: the newest release is named by its version, and a draft with a higher one is none',
  { releases: [releaseOf(example.id, { tag_name: 'v9.0.0' }), published] },
  async (hub) => {
    const { newest } = await hub.state('0.30.0')
    assert.equal(newest, published.tag_name.slice(1))
  }
)

gitHubTest(
  'state: a draft alone is no newest release',
  { releases: [releaseOf(example.id)] },
  async (hub) => assert.equal((await hub.state('0.1.0')).newest, null)
)

gitHubTest(
  'state: a newest release whose tag is no version is never taken for none',
  { releases: [{ ...published, tag_name: 'nightly' }] },
  async (hub) => {
    const answer = await hub.state('0.1.0').catch((error: unknown) => error)
    if (!(answer instanceof Error))
      assert.notEqual((answer as { newest: string | null }).newest, null)
  }
)

const questions: [string, (request: Request) => boolean][] = [
  ['main', ({ path: asked }) => asked === 'git/ref/heads/main'],
  ['the tag', asksForTag],
  ['the newest release', ({ path: asked }) => asked.startsWith('releases')]
]
for (const [what, asks] of questions) {
  for (const [name, answer] of unusable) {
    gitHubTest(
      `state: ${name} to the question for ${what}: it rejects and never says that there is none`,
      { answers: (request, usual) => (asks(request) ? answer(usual) : undefined) },
      async (hub, world) => {
        await assert.rejects(hub.state('0.1.0'))
        assert.ok(world.requests.some(asks), 'it was asked')
      }
    )
  }
}

gitHubTest(
  'state: no main (404) is no answer',
  {
    answers: ({ path: asked }) =>
      asked === 'git/ref/heads/main' ? asRecorded('tag-none') : undefined
  },
  async (hub) => {
    await assert.rejects(hub.state('0.1.0'))
  }
)

// The text of the recorded failure names the address, and with it the tag that was asked for.
gitHubTest(
  'state: no network for the tag v0.404.0 is no 404',
  {
    answers: (request) => {
      if (!asksForTag(request)) return undefined
      const { stderr, ...none } = asRecorded('no-network')
      return { ...none, stderr: stderr.replaceAll('v0.1.0', 'v0.404.0') }
    }
  },
  async (hub) => {
    await assert.rejects(hub.state('0.404.0'))
  }
)

const notes = 'Close Lingo Craft first: "桜の庭".\n\n```powershell\n$env:LOCALAPPDATA\n```\n'

// The three files under the names of the recording, and what draft is called with.
async function withFiles(check: (made: Parameters<GitHub['draft']>[0]) => Promise<void>) {
  const folder = await mkdtemp(path.join(tmpdir(), 'lingo-craft-release-github-'))
  try {
    for (const [name, bytes] of recordedFiles) await writeFile(path.join(folder, name), bytes)
    const [setup, zip, list] = [...recordedFiles.keys()].map((name) => path.join(folder, name))
    await check({ tag, commit, files: { setup, package: zip, list }, notes })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

const creation = 'POST releases'
const upload = `POST releases/${example.id}/assets`

// Neighbours of the tag, published ones and a draft: none of them is of this tag.
const neighbours = () => [
  releaseOf(example.id + 2, { tag_name: 'v0.0.0', draft: false }),
  releaseOf(example.id + 3, { tag_name: tag + '-2' })
]

gitHubTest(
  'draft: the list is read, then one draft is made and filled, and its number is given',
  { releases: neighbours() },
  (hub, world) =>
    withFiles(async (made) => {
      assert.equal(await hub.draft(made), example.id)
      assert.deepEqual(writes(world), [creation, upload, upload, upload])

      const lines = linesOf(world.requests)
      assert.ok(lines.includes('GET releases'), 'the list of the releases is read')
      assert.ok(lines.lastIndexOf('GET releases') < lines.indexOf(creation), 'before the draft')

      const { body } = world.requests.find(({ method }) => method === 'POST')!
      assert.ok(body)
      assert.equal(body.tag_name, tag)
      assert.equal(body.target_commitish, commit)
      assert.equal(body.body, notes)
      assert.equal(body.draft, true)
      assert.equal(body.prerelease, false)

      const uploads = world.requests.filter(({ host }) => host === 'uploads.github.com')
      const sent = new Map(uploads.map((one) => [one.query.get('name'), one.sent] as const))
      assert.deepEqual([...sent.keys()].sort(), [...recordedFiles.keys()].sort())
      for (const [name, bytes] of recordedFiles) assert.ok(sent.get(name)?.equals(bytes), name)
    })
)

// The list gives thirty at a time when nothing is said, and never more than a hundred.
const hundred = () =>
  Array.from({ length: 100 }, (_, index) =>
    releaseOf(example.id + 100 + index, { tag_name: 'v0.0.' + (index + 1), draft: false })
  )
for (const [what, draft] of [
  ['a draft', true],
  ['a public release', false]
] as const) {
  for (const [where, before] of [
    ['alone in the list', () => []],
    ['on the last page of the list', hundred]
  ] as [string, () => Release[]][]) {
    gitHubTest(
      `draft: ${what} of the tag is there already, ${where}: nothing is made`,
      { releases: [...before(), releaseOf(example.id + 5, { draft })] },
      (hub, world) =>
        withFiles(async (made) => {
          await assert.rejects(hub.draft(made), (error: Error) => error.message.includes(tag))
          assert.deepEqual(writes(world), [])
        })
    )
  }
}

for (const [name, answer] of unusable) {
  gitHubTest(
    `draft: ${name} to the question for the list: nothing is made`,
    {
      answers: ({ method, path: asked }, usual) =>
        method === 'GET' && asked === 'releases' ? answer(usual) : undefined
    },
    (hub, world) =>
      withFiles(async (made) => {
        await assert.rejects(hub.draft(made))
        assert.deepEqual(writes(world), [])
      })
  )
}

// Written by hand: a list that ends in the middle needs more than a hundred releases. The part that
// came is whole JSON, so that the exit code alone tells.
gitHubTest(
  'draft: the network ends after the first page of the list: nothing is made',
  {
    releases: [...hundred(), releaseOf(example.id + 5)],
    answers(request, usual) {
      if (request.method !== 'GET' || request.path !== 'releases') return undefined
      const none = asRecorded('no-network')
      if (request.pages)
        return { ...none, stdout: Buffer.from(JSON.stringify([JSON.parse(`${usual.stdout}`)[0]])) }
      return Number(request.query.get('page') ?? 1) > 1 ? none : undefined
    }
  },
  (hub, world) =>
    withFiles(async (made) => {
      await assert.rejects(hub.draft(made))
      assert.deepEqual(writes(world), [])
    })
)

// The draft can be there although the answer is lost: the small GitHub has made it.
const noDraft: [string, (usual: Answer) => Answer][] = [
  ...unusable,
  ['no number', () => answerOf(0, { ...recorded.create.out, id: undefined })],
  ['its tag as its number', () => answerOf(0, { ...recorded.create.out, id: tag })]
]
for (const [name, answer] of noDraft) {
  gitHubTest(
    `draft: ${name} as the answer to its making: it is not tried again, and nothing is uploaded`,
    {
      answers: ({ method, path: asked }, usual) =>
        method === 'POST' && asked === 'releases' ? answer(usual) : undefined
    },
    (hub, world) =>
      withFiles(async (made) => {
        await assert.rejects(hub.draft(made))
        assert.deepEqual(writes(world), [creation])
      })
  )
}

for (const [name, answer] of [
  ['no network', 'no-network'],
  ['a file of this name is there (422)', 'upload-twice']
] as const) {
  for (const file of recordedFiles.keys()) {
    gitHubTest(
      `draft: ${name} at the upload of ${file}: it rejects and makes no second draft`,
      {
        answers: ({ host, query }) =>
          host === 'uploads.github.com' && query.get('name') === file
            ? asRecorded(answer)
            : undefined
      },
      (hub, world) =>
        withFiles(async (made) => {
          await assert.rejects(hub.draft(made))
          const others = writes(world).filter((one) => one !== upload)
          assert.deepEqual(others, [creation], 'one draft, and it is not made public')
          const tried = world.requests.filter(({ query }) => query.get('name') === file)
          assert.equal(tried.length, 1, 'the file is not sent a second time')
        })
    )
  }
}

const otherNumber = example.id + 7
const changed = (bytes: Buffer) => Buffer.from(bytes.map((one) => one ^ 1))

// Two drafts of one tag, each with its own bytes under the same names.
function twoDrafts(): Partial<World> {
  const world: World = { releases: [], contents: new Map(), requests: [], strange: [] }
  put(world, releaseOf(otherNumber), changed)
  put(world, releaseOf(example.id))
  return world
}

gitHubTest(
  'view: the release of this number, as GitHub gives it',
  twoDrafts(),
  async (hub, world) => {
    assert.deepEqual(await hub.view(example.id), example)
    assert.deepEqual(await hub.view(otherNumber), releaseOf(otherNumber))
    assert.ok(
      world.requests.every(({ path: asked }) => /^releases\/\d+$/.test(asked)),
      'it goes by the number alone'
    )
  }
)

gitHubTest('view: a draft that is gone rejects', {}, async (hub) => {
  await assert.rejects(hub.view(example.id))
})

gitHubTest(
  'fetch: each file as bytes, whole, from the draft of this number',
  twoDrafts(),
  async (hub, world) => {
    for (const [name, bytes] of recordedFiles) {
      const own = await hub.fetch(example.id, name)
      assert.ok(Buffer.isBuffer(own) && own.equals(bytes), name)
      const other = await hub.fetch(otherNumber, name)
      assert.ok(other.equals(changed(bytes)), name + ' of the other draft')
    }
    assert.ok(!linesOf(world.requests).some((one) => one.includes('tags')), 'never by the tag')
    assert.deepEqual(writes(world), [])
  }
)

gitHubTest('fetch: a name that the draft has not rejects', twoDrafts(), async (hub, world) => {
  await assert.rejects(hub.fetch(example.id, 'Lingo-Craft-0.0.1.zip'))
  assert.ok(!linesOf(world.requests).some((one) => one.includes('releases/assets/')))
})

gitHubTest(
  'fetch: a file that is gone (404) rejects and is never the text of the answer',
  { releases: [releaseOf(example.id)] },
  async (hub) => {
    for (const name of recordedFiles.keys()) await assert.rejects(hub.fetch(example.id, name))
  }
)

// What did come of the file is no file: the exit code tells.
gitHubTest(
  'fetch: the network ends in the middle of a file: it rejects',
  {
    ...twoDrafts(),
    answers: ({ path: asked }, { stdout }) =>
      asked.startsWith('releases/assets/')
        ? { ...asRecorded('no-network'), stdout: stdout.subarray(0, 10) }
        : undefined
  },
  async (hub) => {
    for (const name of recordedFiles.keys()) await assert.rejects(hub.fetch(example.id, name))
  }
)

for (const [name, answer] of unusable) {
  gitHubTest(
    `view and fetch: ${name} to the question for the draft: both reject`,
    {
      ...twoDrafts(),
      answers: ({ path: asked }, usual) =>
        asked === `releases/${example.id}` ? answer(usual) : undefined
    },
    async (hub) => {
      await assert.rejects(hub.view(example.id))
      await assert.rejects(hub.fetch(example.id, 'latest.json'))
    }
  )
}

gitHubTest(
  'open: the draft of this number becomes the newest ordinary release, by one call',
  twoDrafts(),
  async (hub, world) => {
    await hub.open(example.id)
    assert.deepEqual(writes(world), ['PATCH releases/' + example.id])
    const { body } = world.requests.find(({ method }) => method === 'PATCH')!
    assert.deepEqual(body, { draft: false, prerelease: false, make_latest: 'true' })
    assert.equal(world.releases.find(({ id }) => id === otherNumber)?.draft, true)
  }
)

// Whether it is public is not known then, or it is known that it is not.
const notOpened: [string, (usual: Answer) => Answer][] = [
  ...unusable,
  ['the draft as it was', () => asRecorded('view')],
  // An answer that is public in all but this one word.
  [
    'a release that is still a draft',
    (usual) => {
      const release = JSON.parse(usual.stdout.toString('utf8'))
      assert.equal(release.draft, false)
      return { ...usual, stdout: Buffer.from(JSON.stringify({ ...release, draft: true })) }
    }
  ]
]
for (const [name, answer] of notOpened) {
  gitHubTest(
    `open: ${name} as the answer: it rejects and does not try again`,
    {
      ...twoDrafts(),
      answers: ({ method }, usual) => (method === 'PATCH' ? answer(usual) : undefined)
    },
    async (hub, world) => {
      await assert.rejects(hub.open(example.id))
      assert.deepEqual(writes(world), ['PATCH releases/' + example.id])
    }
  )
}

// `run` with a program of the test in place of gh: it writes down what it was given, and answers
// with the bytes, the error text and the exit code that lie beside it. (.NET Framework 4 of Windows
// has the compiler.)
const compiler = path.join(
  process.env.SystemRoot ?? '',
  'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
)
const noCompiler = !existsSync(compiler) && 'the C# compiler of Windows is not here'
const program = `
using System;
using System.IO;
static class Program {
  static string Beside(string name) {
    return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, name);
  }
  static int Main(string[] args) {
    File.WriteAllLines(Beside("args.txt"), args);
    int at = Array.IndexOf(args, "--input");
    if (at >= 0) {
      using (Stream source = args[at + 1] == "-" ? Console.OpenStandardInput() : File.OpenRead(args[at + 1]))
      using (Stream target = File.Create(Beside("input.bin"))) source.CopyTo(target);
    }
    byte[] block = File.ReadAllBytes(Beside("block.bin"));
    int blocks = int.Parse(File.ReadAllText(Beside("blocks.txt")));
    using (Stream output = Console.OpenStandardOutput())
      for (int one = 0; one < blocks; one++) output.Write(block, 0, block.Length);
    byte[] error = File.ReadAllBytes(Beside("error.txt"));
    using (Stream output = Console.OpenStandardError()) output.Write(error, 0, error.Length);
    return int.Parse(File.ReadAllText(Beside("code.txt")));
  }
}
`

type Run = (args: string[], options?: { input?: string }) => Promise<Answer>

test('run: gives and takes everything as it is', { skip: noCompiler }, async (t) => {
  const run: Run = (await import(script)).run
  assert.equal(typeof run, 'function')
  const folder = await mkdtemp(path.join(tmpdir(), 'lingo-craft-release-run-'))
  const usual = process.env.PATH
  const beside = (name: string) => path.join(folder, 'program', name)
  const block = Buffer.from(Array.from({ length: 65_536 }, (_, at) => (at * 7) % 256))
  async function answers(blocks: number, code: number, error: string) {
    await writeFile(beside('block.bin'), block)
    await writeFile(beside('blocks.txt'), String(blocks))
    await writeFile(beside('code.txt'), String(code))
    await writeFile(beside('error.txt'), error)
  }
  try {
    await mkdir(beside('.'), { recursive: true })
    await writeFile(beside('gh.cs'), program)
    await promisify(execFile)(compiler, ['/nologo', '/platform:x64', '/out:gh.exe', 'gh.cs'], {
      cwd: beside('.'),
      windowsHide: true,
      timeout: 60_000
    })
    process.env.PATH = beside('.') + path.delimiter + usual

    const given = async () =>
      (await readFile(beside('args.txt'), 'utf8')).split(/\r?\n/).slice(0, -1)

    await t.test('arguments, output as bytes, error text and exit code', async () => {
      await answers(1, 1, 'gh: Not Found (HTTP 404) 桜\n')
      const args = ['api', '-H', 'Accept: application/octet-stream', 'repos/a/b?name=c d&e="f"']
      const { code, stdout, stderr } = await run(args)
      assert.equal(code, 1, 'it does not reject: the answer tells')
      assert.ok(Buffer.isBuffer(stdout) && stdout.equals(block))
      assert.equal(stderr, 'gh: Not Found (HTTP 404) 桜\n')
      assert.deepEqual(await given(), args)
    })

    await t.test('a file that is sent, from a folder with a space', async () => {
      await answers(1, 0, '')
      const input = path.join(folder, 'a file.bin')
      await writeFile(input, block)
      const args = ['api', '--method', 'POST', 'repos/a/b']
      assert.equal((await run(args, { input })).code, 0)
      assert.ok((await readFile(beside('input.bin'))).equals(block))
      const all = await given()
      const at = all.indexOf('--input')
      assert.deepEqual([...all.slice(0, at), ...all.slice(at + 2)], args)
    })

    // Node ends a program after a megabyte of output when nothing else is said.
    await t.test('an output of 160 MB, as a package can have', async () => {
      const blocks = 2560
      await answers(blocks, 0, '')
      const { code, stdout } = await run(['api', 'repos/a/b'])
      assert.equal(code, 0)
      assert.equal(stdout.length, blocks * block.length)
      const expected = createHash('sha512')
      for (let one = 0; one < blocks; one++) expected.update(block)
      assert.equal(
        createHash('sha512').update(stdout).digest('hex'),
        expected.digest('hex'),
        'the same bytes'
      )
    })

    await t.test('no gh on this computer is no good answer', async () => {
      process.env.PATH = path.join(folder, 'nothing')
      const answer = await run(['api', 'repos/a/b']).catch((error: unknown) => error)
      if (!(answer instanceof Error)) {
        const { code } = answer as Answer
        assert.ok(Number.isInteger(code) && code !== 0, 'its exit code tells')
      }
    })
  } finally {
    process.env.PATH = usual
    await rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
})
