import { createRequire } from 'node:module'
import { mkdir, copyFile, writeFile, readFile, cp, rename, readdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import path from 'node:path'
import assert from 'node:assert/strict'

const require = createRequire(import.meta.url)
const electron = require('electron')
// Uses the already locked electron-builder dependency; installs nothing.
const { createPackage } = await import('@electron/asar')
const root = path.resolve('.test-output', `sqlite-${Date.now()}`)
const source = path.join(root, 'source')
await mkdir(source, { recursive: true })
await copyFile('tests/desktop/sqlite-entry.cjs', path.join(source, 'entry.cjs'))
await writeFile(
  path.join(source, 'package.json'),
  JSON.stringify({ name: 'sqlite-probe', version: '1.0.0', main: 'entry.cjs' })
)
const archive = path.join(root, 'probe.asar')
await createPackage(source, archive)

// Exercise a real executable/resources/app.asar layout without creating an installer
// or touching an existing installation. All runtime and data copies stay under root.
assert.equal(process.platform, 'win32', 'installed-layout probe currently targets Windows')
const installed = path.join(root, '安装布局 with spaces')
await cp(path.dirname(electron), installed, { recursive: true, errorOnExist: true, force: false })
const installedExecutable = path.join(installed, 'lingo-craft-sqlite-probe.exe')
await rename(path.join(installed, 'electron.exe'), installedExecutable)
await copyFile(archive, path.join(installed, 'resources', 'app.asar'))
const launchDirectory = path.join(root, 'unrelated-working-directory')
await mkdir(launchDirectory)
async function fingerprint(directory) {
  const hash = createHash('sha256')
  async function visit(current) {
    const entries = await readdir(current, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))
    for (const entry of entries) {
      const file = path.join(current, entry.name)
      assert.equal(entry.isSymbolicLink(), false)
      hash.update(JSON.stringify([path.relative(directory, file), entry.isDirectory()]))
      if (entry.isDirectory()) await visit(file)
      else
        hash.update(
          createHash('sha256')
            .update(await readFile(file))
            .digest()
        )
    }
  }
  await visit(directory)
  return hash.digest('hex')
}
const installedBefore = await fingerprint(installed)

for (const [scenario, executable, args] of [
  ['unpacked', electron, [source]],
  ['asar', electron, [archive]],
  ['installed-layout', installedExecutable, []]
]) {
  const data = path.join(root, scenario)
  await mkdir(data, { recursive: true })
  const env = { ...process.env, LINGO_CRAFT_SQLITE_TEST_DATA: data }
  delete env.ELECTRON_RUN_AS_NODE
  const result = await new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      env,
      cwd: launchDirectory,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let output = ''
    child.stdout.on('data', (chunk) => {
      output += chunk
    })
    child.stderr.on('data', (chunk) => {
      output += chunk
    })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('SQLite probe timed out'))
    }, 30_000)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, output })
    })
  })
  await writeFile(path.join(data, 'process.log'), result.output)
  const report = JSON.parse(await readFile(path.join(data, 'checks.json'), 'utf8'))
  assert.equal(result.code, 0, JSON.stringify(report))
  assert.equal(report.packagedSource, scenario !== 'unpacked')
  if (scenario === 'installed-layout') {
    assert.equal(report.runtime.packaged, true)
    assert.equal(report.runtime.executable, installedExecutable)
    assert.equal(report.runtime.resources, path.join(installed, 'resources'))
    assert.equal(report.runtime.application, path.join(installed, 'resources', 'app.asar'))
    assert.equal(report.runtime.cwd, launchDirectory)
    assert.equal(report.runtime.userData, data)
    assert.equal(
      await fingerprint(installed),
      installedBefore,
      'runtime must not modify installation'
    )
    await writeFile(
      path.join(root, 'installed-layout.json'),
      JSON.stringify(
        { installationUnchanged: true, fingerprint: installedBefore, ...report.runtime },
        null,
        2
      )
    )
  }
  console.log(
    `${scenario}: ${report.checks.length} checks; Electron ${report.versions.electron}, Node ${report.versions.node}, SQLite ${report.sqlite}`
  )
}
console.log(`Evidence: ${root}`)
