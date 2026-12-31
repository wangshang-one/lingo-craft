import { mkdir, writeFile, readFile, copyFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import path from 'node:path'
import assert from 'node:assert/strict'
import { build } from 'vite'

const require = createRequire(import.meta.url)
const root = path.resolve('.test-output', `editor-${Date.now()}`)
const runtime = path.join(root, 'runtime')
const data = path.join(root, 'user-data')
await mkdir(data, { recursive: true })
await build({
  configFile: false,
  base: './',
  build: {
    outDir: runtime,
    emptyOutDir: false,
    lib: {
      entry: path.resolve('tests/desktop/editor-renderer.mjs'),
      formats: ['iife'],
      name: 'EditorProbe',
      fileName: () => 'renderer.js'
    }
  }
})
await copyFile('tests/desktop/editor-entry.cjs', path.join(runtime, 'main.cjs'))
await writeFile(
  path.join(runtime, 'index.html'),
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'unsafe-inline\'"><title>Editor schema probe</title><body><script src="./renderer.js"></script></body></html>'
)
const versions = {}
for (const name of [
  'core',
  'pm',
  'starter-kit',
  'extension-unique-id',
  'markdown',
  'extension-table'
]) {
  const metadata = JSON.parse(await readFile(`node_modules/@tiptap/${name}/package.json`, 'utf8'))
  versions[`@tiptap/${name}`] = { version: metadata.version, license: metadata.license }
}
const env = { ...process.env, LINGO_CRAFT_EDITOR_TEST_DATA: data }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const result = await new Promise((resolve, reject) => {
  const child = spawn(require('electron'), [path.join(runtime, 'main.cjs')], {
    env,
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
    reject(new Error('Editor probe timed out'))
  }, 30000)
  child.once('error', (error) => {
    clearTimeout(timer)
    reject(error)
  })
  child.once('close', (code) => {
    clearTimeout(timer)
    resolve({ code, output })
  })
})
await writeFile(path.join(root, 'process.log'), result.output)
const report = JSON.parse(await readFile(path.join(data, 'checks.json'), 'utf8'))
await writeFile(path.join(root, 'dependencies.json'), JSON.stringify(versions, null, 2))
assert.equal(result.code, 0, JSON.stringify(report))
assert.equal(report.error, undefined, JSON.stringify(report))
assert.ok(report.checks.length > 0)
assert.equal(report.nodeExposed, false)
assert.deepEqual(report.paths, { userData: data, sessionData: data })
console.log(`Editor: ${report.checks.length} checks; Electron ${report.versions.electron}`)
console.log(`Evidence: ${root}`)
