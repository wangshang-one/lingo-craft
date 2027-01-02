import { lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { release } from './release/flow.mjs'
import { github, run } from './release/github.mjs'
import { exportSource, runChild } from './release/source.mjs'

async function entryAt(file) {
  try {
    return await lstat(file)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function main(version, publish) {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA || !process.env.SystemRoot)
    throw new Error('Releasing needs Windows, LOCALAPPDATA and SystemRoot')

  const repository = await realpath(fileURLToPath(new URL('../', import.meta.url)))
  const releaseRoot = path.join(repository, 'release')
  if (/^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})(?![\s\S])/.test(version)) {
    const folder = path.join(releaseRoot, version)
    if (await entryAt(folder))
      throw new Error(`Move this existing release folder aside first: ${folder}`)
  }
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(?:GIT_|NODE_PATH$)/i.test(name))
  )
  const npmCli = path.join(
    path.dirname(process.execPath),
    'node_modules',
    'npm',
    'bin',
    'npm-cli.js'
  )
  const stopped = new AbortController()
  const children = new AbortController()
  let hub
  let repositoryName

  function cancel(signal) {
    if (stopped.signal.aborted) return
    stopped.abort(new Error('Release interrupted by ' + signal))
    // Windows delivers Ctrl+C and Ctrl+Break to the entire attached console. Leave its
    // PowerShell process time to stop its own Sandbox in finally and wait for it to close.
    if (signal !== 'SIGINT' && signal !== 'SIGBREAK') children.abort(stopped.signal.reason)
  }
  const interrupt = () => cancel('SIGINT')
  const terminate = () => cancel('SIGTERM')
  const breakConsole = () => cancel('SIGBREAK')
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', terminate)
  process.on('SIGBREAK', breakConsole)

  async function command(program, args, cwd, { inherit = false, env = environment } = {}) {
    stopped.signal.throwIfAborted()
    const result = await runChild(program, args, { cwd, inherit, env, signal: children.signal })
    stopped.signal.throwIfAborted()
    if (result.code !== 0)
      throw new Error(
        `${path.basename(program)} ${args.join(' ')} failed (exit ${result.code}). ${result.stderr.trim()}`
      )
    return result.stdout
  }

  const git = (args) => command('git', ['--no-optional-locks', ...args], repository)
  const npm = (source, args) =>
    command(process.execPath, [npmCli, ...args], source, {
      inherit: true,
      env: {
        ...environment,
        npm_config_cache: path.join(source, '.test-output', 'release-cache', 'npm'),
        ELECTRON_CACHE: path.join(source, '.test-output', 'release-cache', 'electron'),
        npm_config_update_notifier: 'false'
      }
    })
  const parts = {
    async here() {
      console.log('Checking the working tree and package.json')
      const status = (
        await git([
          'status',
          '--porcelain=v2',
          '--branch',
          '--untracked-files=all',
          '--ignore-submodules=none'
        ])
      ).toString('utf8')
      const lines = status.trimEnd().split(/\r?\n/)
      const head = lines.find((line) => line.startsWith('# branch.oid '))?.slice(13)
      const branch = lines.find((line) => line.startsWith('# branch.head '))?.slice(14)
      const clean = lines.every((line) => line.startsWith('# '))
      const manifest =
        head && head !== '(initial)'
          ? JSON.parse((await git(['show', head + ':package.json'])).toString('utf8'))
          : {}
      const address = /^https:\/\/github\.com\/([a-z0-9_.-]+\/[a-z0-9_.-]+)(?![\s\S])/i.exec(
        manifest.repository
      )
      if (address) {
        repositoryName = address[1]
        hub = github({
          repository: address[1],
          async run(args, options) {
            stopped.signal.throwIfAborted()
            const answer = await run(args, { ...options, signal: children.signal })
            stopped.signal.throwIfAborted()
            return answer
          }
        })
      }
      return { branch, head, clean, packageVersion: manifest.version }
    },
    github() {
      console.log('Checking public main, the latest release and the tag on GitHub')
      if (!hub) throw new Error('package.json must name the HTTPS GitHub repository')
      return hub.state(version)
    },
    async source(commit) {
      console.log('Exporting the held commit')
      const source = await exportSource({
        repository,
        commit,
        under: path.join(process.env.LOCALAPPDATA, 'lc-release'),
        signal: stopped.signal,
        childSignal: children.signal
      })
      console.log('Installing locked dependencies in ' + source)
      await npm(source, ['ci'])
      return source
    },
    async check(source) {
      console.log('Running npm run check in the exported source')
      await npm(source, ['run', 'check'])
      console.log('Running the full desktop suite in the exported source')
      await npm(source, ['run', 'test:desktop'])
    },
    async pack(source, version) {
      const folder = path.join(releaseRoot, version)
      await mkdir(releaseRoot, { recursive: true })
      if (!(await lstat(releaseRoot)).isDirectory())
        throw new Error('The release output root must be a directory: ' + releaseRoot)
      await mkdir(folder)
      console.log('Packing the tested source into ' + folder)
      await command(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          "import { pack } from './scripts/release/pack.mjs'; await pack({ version: process.argv[1], folder: process.argv[2] })",
          '--',
          version,
          folder
        ],
        source,
        { inherit: true }
      )
      const place = path.join(folder, 'in', 'release')
      return {
        folder,
        files: {
          setup: path.join(place, `Lingo-Craft-Setup-${version}.exe`),
          package: path.join(place, `Lingo-Craft-${version}.zip`),
          list: path.join(place, 'latest.json')
        }
      }
    },
    async trial(source, folder) {
      const out = path.join(folder, 'out')
      if (await entryAt(out)) throw new Error('The trial output already exists: ' + out)
      console.log('Fetching the setup of the newest public release')
      const { newest } = await hub.state(version)
      if (newest === null) throw new Error('GitHub has no public release to update from')
      const fetched = await run(
        [
          'release',
          'download',
          'v' + newest,
          '--repo',
          repositoryName,
          '--pattern',
          `Lingo-Craft-Setup-${newest}.exe`,
          '--dir',
          path.join(folder, 'in', 'previous')
        ],
        { signal: children.signal }
      )
      stopped.signal.throwIfAborted()
      if (fetched.code !== 0)
        throw new Error(`The setup of v${newest} was not fetched: ${fetched.stderr.trim()}`)
      console.log('Trying installation and both updates in Windows Sandbox')
      await command(
        'pwsh.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-File',
          path.join(source, 'scripts', 'trial', 'host.ps1'),
          '-Folder',
          folder
        ],
        source,
        { inherit: true }
      )
      if (!(await entryAt(out))?.isDirectory()) return null
      const passed = path.join(out, 'passed.json')
      if (!(await entryAt(passed))?.isFile()) return null
      return JSON.parse(await readFile(passed, 'utf8'))
    },
    read: readFile,
    draft(made) {
      console.log('Checking for an existing release, then creating and uploading to a GitHub draft')
      return hub.draft(made)
    },
    view(number) {
      console.log('Checking GitHub draft #' + number)
      return hub.view(number)
    },
    fetch(number, name) {
      console.log(`Downloading ${name} from GitHub draft #${number} for comparison`)
      return hub.fetch(number, name)
    },
    open(number) {
      console.log('Publishing GitHub draft #' + number)
      return hub.open(number)
    }
  }

  try {
    return await release(parts, { version, publish })
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', terminate)
    process.off('SIGBREAK', breakConsole)
  }
}

const args = process.argv.slice(2)
if (
  !args[0] ||
  args[0].startsWith('-') ||
  args.length > 2 ||
  (args.length === 2 && args[1] !== '--publish')
) {
  console.error('Usage: node scripts/release.mjs <version> [--publish]')
  process.exitCode = 2
} else {
  const [version, flag] = args
  try {
    const result = await main(version, flag === '--publish')
    if (result.public) console.log(`Published v${version}. Release files: ${result.folder}`)
    else {
      console.log('Trial passed. Release files: ' + result.folder)
      console.log(
        `Move that folder aside before running node scripts/release.mjs ${version} --publish. That command makes and tries everything anew.`
      )
    }
  } catch (error) {
    console.error(error.message ?? error)
    process.exitCode = 1
  }
}
