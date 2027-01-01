import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { assertTreeBytes, treeOf } from './folder-support'

export async function inventory(root: string) {
  const names = (await readdir(root, { recursive: true })).sort()
  return {
    names,
    rootTime: (await stat(root, { bigint: true })).mtimeNs,
    times: await Promise.all(
      names.map(async (name) => (await stat(path.join(root, name), { bigint: true })).mtimeNs)
    ),
    files: await treeOf(root)
  }
}

export async function assertUnchanged(
  root: string,
  expected: Awaited<ReturnType<typeof inventory>>
) {
  const after = await inventory(root)
  assert.deepEqual(after.names, expected.names)
  assert.equal(after.rootTime, expected.rootTime)
  assert.deepEqual(after.times, expected.times)
  assertTreeBytes(after.files, expected.files)
}

export async function runTaggedLibrary(
  t: TestContext,
  directory: string,
  script: string,
  ...args: string[]
): Promise<boolean> {
  const project = path.resolve(__dirname, '..')
  try {
    execFileSync('git', ['rev-parse', '--verify', 'v0.1.1^{commit}'], {
      cwd: project,
      stdio: 'pipe'
    })
  } catch {
    t.skip('the local v0.1.1 Git object is needed')
    return false
  }
  const tagged = path.join(directory, 'tagged-source')
  const archive = tagged + '.tar'
  await mkdir(tagged)
  execFileSync(
    'git',
    [
      'archive',
      '--format=tar',
      `--output=${archive}`,
      'v0.1.1',
      'src',
      'tests/folder-support.ts',
      'tests/folder-app-wav.ts'
    ],
    { cwd: project, timeout: 30_000, windowsHide: true }
  )
  execFileSync('tar', ['-xf', archive, '-C', tagged], { timeout: 30_000, windowsHide: true })
  const result = spawnSync(
    process.execPath,
    ['--require', require.resolve('tsx/cjs'), '-e', script, tagged, ...args],
    {
      cwd: project,
      env: { ...process.env, NODE_PATH: path.join(project, 'node_modules') },
      encoding: 'utf8',
      timeout: 30_000,
      windowsHide: true
    }
  )
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  return true
}
