import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { inventory, putFiles } from './update-fixture'

// The export of the source of a release (docs/architecture/release.md, "Packing and a release", 2),
// with the real git and the real tar.exe of Windows, in a repository of the test: what is built
// comes from the named commit, whatever HEAD, the index and the working tree hold meanwhile.
//
// A git that ends midway and a tar.exe that fails are both shown. Not tested: an archive that is cut
// off although git has ended well. Nothing in the interface lets a test come between the two.

const script = pathToFileURL(path.resolve('scripts/release/source.mjs')).href

type ExportSource = (what: { repository: string; commit: string; under: string }) => Promise<string>
type Files = Record<string, string | Buffer>

// A hook of Git that runs the tests names its own repository in these.
for (const name of Object.keys(process.env)) if (/^GIT_/i.test(name)) delete process.env[name]

const always: Files = {
  '.gitignore': 'ignored/\nnode_modules/\n*.log\n',
  'package.json': '{"name":"small"}\n',
  'lines/unix.txt': 'one\ntwo\n',
  'lines/windows.txt': 'one\r\ntwo\r\n',
  'lines/both.txt': 'one\r\ntwo\nthree',
  'a folder with spaces/a file with spaces.txt': 'spaces',
  '桜の庭/Übung é.txt': '桜\n',
  'empty.txt': '',
  'bytes.bin': Buffer.from(Array.from({ length: 256 }, (_, at) => at))
}
const earlierFiles: Files = {
  ...always,
  'changed.txt': 'of the earlier commit\n',
  'only in the earlier.txt': 'earlier\n'
}
const laterFiles: Files = {
  ...always,
  'changed.txt': 'of the later commit\n',
  'only in the later.txt': 'later\n'
}

// The repository of the test. No setting, template or hook of the user takes part in making it.
async function makeRepository(root: string) {
  const repository = path.join(root, 'repository')
  const settings = path.join(root, 'no settings')
  await mkdir(repository)
  await writeFile(settings, '')
  async function git(args: string[], more: NodeJS.ProcessEnv = {}): Promise<string> {
    const own = ['user.name=Test', 'user.email=test@example.invalid', 'core.autocrlf=false']
    const { stdout } = await promisify(execFile)(
      'git',
      [...own.flatMap((one) => ['-c', one]), ...args],
      {
        cwd: repository,
        windowsHide: true,
        timeout: 60_000,
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: settings,
          ...more
        }
      }
    )
    return stdout.trim()
  }
  async function commitAll(message: string) {
    await git(['add', '--all'])
    await git(['commit', '--quiet', '--message', message])
    return git(['rev-parse', 'HEAD'])
  }

  await git(['init', '--quiet', '--template=', '--initial-branch=main'])
  await git(['config', 'gc.auto', '0'])
  await putFiles(repository, earlierFiles)
  const earlier = await commitAll('earlier')
  await rm(path.join(repository, 'only in the earlier.txt'))
  await putFiles(repository, laterFiles)
  const later = await commitAll('later')

  // The earlier commit and one file more, made in an index of its own: neither the working tree nor
  // the index nor a branch has a part in it.
  let asides = 0
  async function commitWith(name: string, contents: string) {
    const aside = path.join(root, 'aside ' + ++asides)
    const index = { GIT_INDEX_FILE: aside + '.index' }
    await writeFile(aside, contents)
    const blob = await git(['hash-object', '-w', '--no-filters', aside])
    await git(['read-tree', earlier], index)
    await git(['update-index', '--add', '--cacheinfo', `100644,${blob},${name}`], index)
    const tree = await git(['write-tree'], index)
    const commit = await git(['commit-tree', tree, '-p', earlier, '-m', 'one file more'])
    return { commit, blob }
  }

  // What git archive writes when nothing but these settings speaks to it.
  async function plainArchive(commit: string, settingsOfTest = settings): Promise<Buffer> {
    const { stdout } = await promisify(execFile)('git', ['archive', '--format=tar', commit], {
      cwd: repository,
      windowsHide: true,
      timeout: 60_000,
      encoding: 'buffer',
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: settingsOfTest }
    })
    return stdout
  }

  // The index has something else than both commits, and the working tree something else again.
  await putFiles(repository, { 'changed.txt': 'of the index\n', 'staged.txt': 'of the index\n' })
  await git(['add', '--all'])
  await putFiles(repository, {
    'changed.txt': 'of the working tree\n',
    'new.txt': 'of the working tree\n',
    'ignored/secret.txt': 'ignored',
    'run.log': 'ignored',
    'node_modules/some/index.js': 'ignored',
    // Would leave every file out of an archive that looked at the working tree.
    '.gitattributes': '* export-ignore\n'
  })
  await rm(path.join(repository, 'lines/unix.txt'))
  // The setting that Git for Windows is usually installed with: it would change the line ends.
  await git(['config', 'core.autocrlf', 'true'])
  const state = async () => ({
    files: await inventory(repository), // with .git: HEAD, index, branches and worktrees
    worktrees: await git(['worktree', 'list', '--porcelain'])
  })
  return { repository, earlier, later, git, commitWith, plainArchive, state }
}

const namesIn = async (folder: string) => (existsSync(folder) ? readdir(folder) : [])

// Where these are above the temp folder, every export stops, and rightly.
function nothingAbove(folder: string) {
  for (let above = path.dirname(folder); ; above = path.dirname(above)) {
    for (const name of ['.git', 'node_modules'])
      assert.ok(!existsSync(path.join(above, name)), `this test needs no ${name} in ${above}`)
    if (above === path.dirname(above)) return
  }
}

const skip = process.platform !== 'win32' && 'the export uses tar.exe of Windows'

test('the export of the source, with the real git and tar.exe', { skip }, async (t) => {
  const exportSource: ExportSource = (await import(script)).exportSource
  assert.equal(typeof exportSource, 'function')
  // The real path: the temp folder can be named in its short form.
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'lingo-craft-release-source-')))
  let places = 0
  const newPlace = () => path.join(root, 'place ' + ++places)

  // It rejects, and in `under` is what was there before.
  async function stops(what: Parameters<ExportSource>[0], says = /./) {
    const before = await namesIn(what.under)
    await assert.rejects(exportSource(what), (error: Error) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, says)
      return true
    })
    assert.deepEqual(await namesIn(what.under), before, 'it leaves nothing')
  }

  try {
    nothingAbove(root)
    const { repository, earlier, later, git, commitWith, plainArchive, state } =
      await makeRepository(root)

    for (const [name, commit, files] of [
      ['an earlier commit than HEAD', earlier, earlierFiles],
      ['the commit of HEAD', later, laterFiles]
    ] as const) {
      await t.test(`${name}: exactly its files, byte for byte, and no .git`, async () => {
        const under = newPlace()
        await putFiles(under, { 'of another run/package.json': '{}' })
        const expected = newPlace()
        await putFiles(expected, files)
        const before = await state()

        const folder = await exportSource({ repository, commit, under })
        assert.deepEqual(await inventory(folder), await inventory(expected))
        assert.deepEqual(await state(), before, 'the repository is as it was')

        assert.equal(path.dirname(folder), under, 'directly in the folder that was named')
        const short = path.basename(folder)
        assert.ok(short.length <= 12, 'a short name: ' + short)
        assert.deepEqual(
          (await readdir(under)).sort(),
          ['of another run', short].sort(),
          'nothing else is left there, the archive neither'
        )
      })
    }

    await t.test('two exports have two folders, in one that is not there before', async () => {
      const under = path.join(newPlace(), 'made', 'by the export')
      const first = await exportSource({ repository, commit: earlier, under })
      const second = await exportSource({ repository, commit: later, under })
      assert.notEqual(first, second)
      assert.deepEqual(
        (await readdir(under)).sort(),
        [path.basename(first), path.basename(second)].sort()
      )
      const expected = newPlace()
      await putFiles(expected, earlierFiles)
      assert.deepEqual(await inventory(first), await inventory(expected), 'the first stays whole')
    })

    const modules: [string, (at: string) => Promise<unknown>][] = [
      ['a folder', (at) => putFiles(at, { 'some/index.js': 'module.exports = 1' })],
      ['an empty folder', (at) => mkdir(at, { recursive: true })],
      [
        'a link',
        async (at) => {
          const target = newPlace()
          await putFiles(target, { 'some/index.js': 'module.exports = 1' })
          await mkdir(path.dirname(at), { recursive: true })
          await symlink(target, at, 'junction')
        }
      ]
    ]
    for (const [kind, make] of modules) {
      for (const [where, below] of [
        ['in the folder that was named', ''],
        ['in the one above it', 'one'],
        ['far above it', 'one/two/three']
      ]) {
        await t.test(`node_modules, ${kind} ${where}: it stops`, async () => {
          const place = newPlace()
          await make(path.join(place, 'node_modules'))
          const under = path.join(place, below)
          await stops({ repository, commit: earlier, under }, /node_modules/)
        })
      }
    }

    for (const [kind, make] of [
      ['a folder', (at: string) => mkdir(at, { recursive: true })],
      ['a file', (at: string) => putFiles(path.dirname(at), { '.git': 'gitdir: elsewhere\n' })]
    ] as [string, (at: string) => Promise<unknown>][]) {
      for (const [where, below] of [
        ['in the folder that was named', ''],
        ['far above it', 'one/two/three']
      ]) {
        await t.test(`.git, ${kind} ${where}: it stops`, async () => {
          const place = newPlace()
          await make(path.join(place, '.git'))
          const under = path.join(place, below)
          await stops({ repository, commit: earlier, under }, /\.git\b|repository/i)
        })
      }
    }

    await t.test('a folder in the very repository: it stops', () =>
      stops(
        { repository, commit: earlier, under: path.join(repository, 'release', 'source') },
        /\.git\b|repository|node_modules/i
      )
    )

    // The names that Git would take and that can mean another commit a moment later.
    for (const commit of [
      'HEAD',
      'main',
      'refs/heads/main',
      earlier.slice(0, 12),
      earlier + '~0',
      ' ' + earlier,
      '',
      undefined
    ]) {
      const shown = JSON.stringify(commit)?.replaceAll(earlier, '<hash>')
      await t.test(`${shown} in place of a whole hash: it stops`, async () => {
        const under = newPlace()
        await putFiles(under, { 'of another run/package.json': '{}' })
        await stops({ repository, commit: commit as string, under })
      })
    }

    // Even one that changes nothing here: what it does to an archive is not looked at. (Git writes a
    // name beyond ASCII in quotation marks when nothing else is said.)
    for (const name of ['.gitattributes', 'lines/deep/.gitattributes', '桜の庭/.gitattributes']) {
      await t.test(`the commit has ${name}: it stops and names it`, async () => {
        const { commit } = await commitWith(name, '*.nothing text\n')
        const under = newPlace()
        await putFiles(under, { 'of another run/package.json': '{}' })
        await stops({ repository, commit, under }, /\.gitattributes/)
      })
    }

    // The first is no commit. Of the second, tar.exe cannot make a file whose name is too long for
    // Windows; of the third, git does not find the contents of a file. Both files come behind most
    // of the others, so that a part of the archive or of the folder is there already.
    const cannot: [string, () => Promise<string>][] = [
      ['a commit that is not there', async () => '0123456789abcdef0123456789abcdef01234567'],
      [
        'a commit that tar.exe cannot unpack to its end',
        async () => (await commitWith('z'.repeat(300) + '.txt', 'a long name\n')).commit
      ],
      [
        'a commit of which one file is no longer in the repository',
        async () => {
          const { commit, blob } = await commitWith('zz late.txt', 'contents that go\n')
          await rm(path.join(repository, '.git/objects', blob.slice(0, 2), blob.slice(2)))
          await assert.rejects(git(['cat-file', '-e', blob]), 'the contents are gone')
          return commit
        }
      ]
    ]
    for (const [name, make] of cannot) {
      await t.test(name + ': it stops, and the folder of another run stays', async () => {
        const commit = await make()
        const under = newPlace()
        await putFiles(under, { 'of another run/package.json': '{}' })
        await stops({ repository, commit, under })
        assert.deepEqual(await readdir(path.join(under, 'of another run')), ['package.json'])
      })
    }

    // Git is told otherwise on this computer, in one place at a time; so the setting that the
    // repository had until here goes first. That a plain `git archive` obeys is shown each time.
    await git(['config', '--unset', 'core.autocrlf'])
    const untold = await plainArchive(earlier)
    const ofRepository = path.join(repository, '.git/info/attributes')
    const attributes = path.join(root, 'attributes of the test')
    const settings = path.join(root, 'settings of the test')
    const inSettings = `attributesFile = "${attributes.replaceAll('\\', '/')}"`
    const told: [string, Files][] = [
      ['core.autocrlf in the settings of the user', { [settings]: '[core]\nautocrlf = true\n' }]
    ]
    for (const line of ['* export-ignore\n', '* text eol=crlf\n']) {
      told.push(
        [`${line.trim()} in .git/info/attributes`, { [ofRepository]: line, [settings]: '' }],
        [
          `${line.trim()} in core.attributesFile of the user`,
          { [attributes]: line, [settings]: `[core]\n${inSettings}\n` }
        ]
      )
    }
    for (const [name, files] of told) {
      await t.test(name + ': the folder holds the bytes of the commit all the same', async () => {
        const under = newPlace()
        const expected = newPlace()
        await putFiles(expected, earlierFiles)
        try {
          for (const [file, contents] of Object.entries(files)) {
            await mkdir(path.dirname(file), { recursive: true })
            await writeFile(file, contents)
          }
          assert.ok(!(await plainArchive(earlier, settings)).equals(untold), 'plain git obeys')
          const before = await state()
          process.env.GIT_CONFIG_GLOBAL = settings
          const folder = await exportSource({ repository, commit: earlier, under })
          assert.deepEqual(await inventory(folder), await inventory(expected))
          assert.deepEqual(await state(), before, 'the repository is as it was')
        } finally {
          delete process.env.GIT_CONFIG_GLOBAL
          for (const file of Object.keys(files)) await rm(file, { force: true })
        }
      })
    }
  } finally {
    // A link goes without its target.
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
})
