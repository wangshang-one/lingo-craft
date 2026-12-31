import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import electron from 'electron'
import { build } from 'vite'

async function main(): Promise<void> {
  const root = path.resolve('.test-output', `requests-${Date.now()}`)
  const runtime = path.join(root, 'runtime')
  const data = path.join(root, 'data')
  await mkdir(data, { recursive: true })
  await copyFile('tests/desktop/requests-worker.cjs', path.join(data, 'requests-worker.cjs'))
  await build({
    configFile: false,
    build: {
      outDir: runtime,
      lib: {
        entry: path.resolve('tests/desktop/requests-entry.ts'),
        formats: ['cjs'],
        fileName: () => 'index.cjs'
      },
      rollupOptions: { external: ['electron', /^node:/] }
    }
  })
  const env: NodeJS.ProcessEnv = { ...process.env, LINGO_CRAFT_REQUEST_TEST_DATA: data }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const result = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(electron as unknown as string, [path.join(runtime, 'index.cjs')], {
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
      reject(new Error(`Request probe timed out: ${output}`))
    }, 45_000)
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
  assert.equal(result.code, 0, result.output)
  const report = JSON.parse(await readFile(path.join(data, 'checks.json'), 'utf8'))
  assert.equal(report.passed, true)
  console.log(`Request persistence probe passed: ${report.checks.length} checks; ${root}`)
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
