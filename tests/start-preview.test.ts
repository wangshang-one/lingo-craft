import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

const onWindows = { skip: process.platform !== 'win32' && 'start-preview.cmd requires Windows' }
const missing = 'Dependencies are missing. Run npm.cmd ci in this folder first.'
const fetching = /^(?=.*\belectron\b)(?=.*\b(?:fetch(?:ing|ed)?|download(?:ing|ed)?)\b).*$/gim
const repo = path.resolve(__dirname, '..')
const fixtureRoot = path.join(repo, '.test-output')

type Installer = 'absent' | 'installs' | 'fails' | 'leaves no exe'

async function preview(installer: Installer, installed = false) {
  mkdirSync(fixtureRoot, { recursive: true })
  const directory = mkdtempSync(path.join(fixtureRoot, 'start preview '))
  try {
    const cmd = path.join(directory, 'start-preview.cmd')
    copyFileSync(path.join(repo, 'start-preview.cmd'), cmd)
    const modules = path.join(directory, 'node_modules')
    mkdirSync(modules)
    const electron = path.join(modules, 'electron')
    const exe = path.join(electron, 'dist', 'electron.exe')
    const installTrace = path.join(directory, 'install.trace')
    const launchTrace = path.join(directory, 'launch.trace')
    const launcher = path.join(directory, 'scripts', 'preview-launcher.cjs')
    if (installer !== 'absent') {
      mkdirSync(electron)
      writeFileSync(
        path.join(electron, 'install.js'),
        `const fs = require('node:fs');
const node = require('node:path').basename(process.execPath).toLowerCase();
fs.appendFileSync(${JSON.stringify(installTrace)}, node + '\\n');
${
  installer === 'installs'
    ? `fs.mkdirSync(${JSON.stringify(path.dirname(exe))});
fs.copyFileSync(process.execPath, ${JSON.stringify(exe)});`
    : ''
}
process.exitCode = ${Number(installer === 'fails')};`
      )
    }
    // A real Windows executable at the Electron path can run the fixture script and record its args.
    if (installed) {
      mkdirSync(path.dirname(exe))
      copyFileSync(process.execPath, exe)
    }
    mkdirSync(path.dirname(launcher))
    writeFileSync(
      launcher,
      `const fs = require('node:fs');
const trace = ${JSON.stringify(launchTrace)};
fs.writeFileSync(trace + '.tmp', JSON.stringify({
  executable: process.execPath,
  args: process.argv.slice(1),
  runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null,
  renderer: process.env.ELECTRON_RENDERER_URL ?? null
}));
fs.renameSync(trace + '.tmp', trace);`
    )
    const result = spawnSync(
      'cmd.exe',
      ['/d', '/v:off', '/s', '/c', '""%LINGO_CRAFT_TEST_PREVIEW_CMD%""'],
      {
        // A different working directory exposes paths based on the current directory.
        cwd: fixtureRoot,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          ELECTRON_RENDERER_URL: 'http://127.0.0.1:1',
          LINGO_CRAFT_TEST_PREVIEW_CMD: cmd
        },
        encoding: 'utf8',
        input: '',
        timeout: 15_000,
        windowsHide: true,
        windowsVerbatimArguments: true
      }
    )
    if (result.error) throw result.error
    const output = (result.stdout + result.stderr).trim()
    // START can return before the shim has published its trace. The rename is its final write.
    if (existsSync(exe)) {
      const deadline = Date.now() + 5000
      while (!existsSync(launchTrace) && Date.now() < deadline) await delay(25)
    }
    return {
      status: result.status,
      output,
      installs: existsSync(installTrace)
        ? readFileSync(installTrace, 'utf8').split('\n').filter(Boolean)
        : [],
      launched: existsSync(launchTrace) ? JSON.parse(readFileSync(launchTrace, 'utf8')) : null,
      expectedLaunch: { executable: exe, args: [launcher], runAsNode: null, renderer: null }
    }
  } finally {
    // Windows can keep the executable mapped briefly after the final write.
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

test(
  'start-preview fetches Electron once when npm supplied only its installer, then launches',
  onWindows,
  async () => {
    const run = await preview('installs')
    assert.equal(run.status, 0, `${run.output}\nInstaller calls: ${JSON.stringify(run.installs)}`)
    assert.equal(run.output.match(fetching)?.length, 1, run.output)
    assert.deepEqual(run.installs, ['node.exe'])
    assert.deepEqual(run.launched, run.expectedLaunch)
  }
)

for (const installer of ['fails', 'leaves no exe'] as const)
  test(
    `start-preview reports a fetch failure and exits 1 when the installer ${installer}`,
    onWindows,
    async () => {
      const run = await preview(installer)
      assert.equal(run.status, 1, run.output)
      assert.match(
        run.output,
        /(?=.*\belectron\b)(?=.*\b(?:failed|could not|cannot|unable)\b)(?=.*\b(?:fetch(?:ed|ing)?|download(?:ed|ing)?)\b)/i
      )
      assert.match(run.output, /(?=.*\bcheck\b)(?=.*\b(?:network|internet)\b)/i)
      assert.equal(run.output.includes(missing), false)
      assert.deepEqual(run.installs, ['node.exe'])
      assert.equal(run.launched, null)
    }
  )

test(
  'start-preview asks for npm ci and exits 1 when the Electron package is absent',
  onWindows,
  async () => {
    const run = await preview('absent')
    assert.equal(run.status, 1, run.output)
    assert.ok(run.output.includes(missing), run.output)
    assert.deepEqual(run.installs, [])
    assert.equal(run.launched, null)
  }
)

test('start-preview launches the existing executable without fetching', onWindows, async () => {
  const run = await preview('installs', true)
  assert.equal(run.status, 0, run.output)
  assert.doesNotMatch(run.output, fetching)
  assert.deepEqual(run.installs, [])
  assert.deepEqual(run.launched, run.expectedLaunch)
})
