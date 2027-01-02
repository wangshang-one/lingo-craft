import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const desktop = path.resolve('tests/desktop')

// A program of its own, as scripts/smoke.ts and npm start them.
function exitOf(main: string) {
  const helper = pathToFileURL(path.join(desktop, 'program.ts')).href
  const code = `import(${JSON.stringify(helper)}).then(({ runProgram }) => runProgram(${main}))`
  return spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', '-e', code], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000
  })
}

test('a desktop program ends with 0 only after its last check', () => {
  const finished = exitOf('async () => console.log("last check")')
  assert.equal(finished.status, 0, finished.stderr)
  assert.match(finished.stdout, /last check/)

  const failed = exitOf('async () => { throw new Error("a check failed") }')
  assert.equal(failed.status, 1)
  assert.match(failed.stderr, /a check failed/)

  const waiting = exitOf('async () => { console.log("waits"); await new Promise(() => {}) }')
  assert.match(waiting.stdout, /waits/)
  assert.equal(waiting.status, 1, 'a wait for something that never comes is no pass')
})

test('every desktop program that is judged by its exit code ends that way', () => {
  const programs = readdirSync(desktop).filter(
    (name) => /^update-.+\.ts$/.test(name) && name !== 'update-desktop-fixture.ts'
  )
  assert.ok(programs.length > 0)
  for (const name of [...programs, 'preview.ts', 'requests.ts']) {
    const source = readFileSync(path.join(desktop, name), 'utf8')
    assert.ok(/\nrun(Program\(\w+|Trial\(\w+, \w+)\)\r?\n$/.test(source), name)
    assert.ok(!/process\.exitCode/.test(source), name + ' leaves the exit code to them')
  }
})
