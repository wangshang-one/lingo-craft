import { spawn } from 'node:child_process'
import { lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import path from 'node:path'

export function runChild(program, args, { cwd, env, signal, inherit = false } = {}) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd,
      env,
      signal,
      stdio: ['ignore', inherit ? 'inherit' : 'pipe', inherit ? 'inherit' : 'pipe']
    })
    const output = []
    const errors = []
    let problem
    child.stdout?.on('data', (bytes) => output.push(bytes))
    child.stderr?.on('data', (bytes) => errors.push(bytes))
    child.once('error', (error) => {
      problem = error
    })
    child.once('close', (code, endedBy) => {
      if (problem) reject(problem)
      else if (endedBy) reject(new Error(program + ' was ended by ' + endedBy))
      else
        resolve({ code, stdout: Buffer.concat(output), stderr: Buffer.concat(errors).toString() })
    })
  })
}

async function entryAt(file) {
  try {
    return await lstat(file)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function checkAncestors(folder) {
  let firstExisting
  for (let above = folder; ; above = path.dirname(above)) {
    firstExisting ??= (await entryAt(above)) ? above : undefined
    for (const name of ['.git', 'node_modules']) {
      if (await entryAt(path.join(above, name)))
        throw new Error('Cannot export source under ' + path.join(above, name))
    }
    if (path.dirname(above) === above) return firstExisting
  }
}

export async function exportSource({ repository, commit, under, signal, childSignal = signal }) {
  if (typeof commit !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})(?![\s\S])/.test(commit))
    throw new Error('Export needs the whole hash of a commit')

  async function command(program, args, cwd, env) {
    signal?.throwIfAborted()
    const answer = await runChild(program, args, { cwd, env, signal: childSignal })
    signal?.throwIfAborted()
    if (answer.code !== 0)
      throw new Error(
        program + ' ' + args[0] + ' failed (exit ' + answer.code + '): ' + answer.stderr
      )
    return answer.stdout
  }

  const parent = path.resolve(under)
  const existing = await checkAncestors(parent)
  await checkAncestors(await realpath(existing))

  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))
  )
  const objects = (
    await command(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-path', 'objects'],
      repository,
      environment
    )
  )
    .toString('utf8')
    .trimEnd()
  await mkdir(parent, { recursive: true })
  const root = await realpath(parent)
  await checkAncestors(root)

  const scratch = await mkdtemp(path.join(root, '.export-'))
  let folder
  try {
    // Use the repository's objects with private Git metadata. This excludes attributes from
    // the live repository's info/attributes as well as the system and user attribute files.
    const gitEnvironment = {
      ...environment,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_ATTR_NOSYSTEM: '1'
    }
    const format = commit.length === 64 ? 'sha256' : 'sha1'
    await command(
      'git',
      ['init', '--quiet', '--bare', '--template=', '--object-format=' + format],
      scratch,
      gitEnvironment
    )
    const fromObjects = { ...gitEnvironment, GIT_OBJECT_DIRECTORY: objects }
    const git = (args) =>
      command(
        'git',
        [
          '-c',
          'core.autocrlf=false',
          '-c',
          'core.attributesFile=' + gitEnvironment.GIT_CONFIG_GLOBAL,
          ...args
        ],
        scratch,
        fromObjects
      )
    if ((await git(['cat-file', '-t', commit])).toString().trim() !== 'commit')
      throw new Error('The export hash must name a commit')
    const files = (await git(['ls-tree', '-r', '-t', '--name-only', '-z', commit])).toString()
    if (
      files.split('\0').some((file) => path.posix.basename(file).toLowerCase() === '.gitattributes')
    )
      throw new Error('The exported commit contains .gitattributes')

    folder = await mkdtemp(path.join(root, 'src-'))
    const archive = path.join(scratch, 'source.tar')
    await git(['archive', '--format=tar', '--output', archive, commit])
    await command(
      path.join(process.env.SystemRoot, 'System32', 'tar.exe'),
      ['--options', 'hdrcharset=UTF-8', '-xf', archive, '-C', folder],
      scratch,
      environment
    )
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 })
    return folder
  } catch (error) {
    try {
      if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 3 })
    } finally {
      await rm(scratch, { recursive: true, force: true, maxRetries: 3 })
    }
    throw error
  }
}
