import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, symlink } from 'node:fs/promises'
import path from 'node:path'
import electron from 'electron'
import { childRun, until } from '../update-fixture'
import { endOwn, ownBelow } from './own-processes'
import { runProgram } from './program'

export const project = path.resolve(__dirname, '../..')

// As in scripts/smoke.ts, place the bundled test entry beside the built workers.
export async function stageDesktop(
  root: string,
  entry: string,
  withDesktop: boolean,
  withPackages = withDesktop
) {
  const { build } = await import('vite')
  const runtime = path.join(root, 'runtime')
  if (withDesktop) {
    for (const directory of ['main', 'preload', 'renderer']) {
      await cp(path.join(project, 'out', directory), path.join(runtime, directory), {
        recursive: true
      })
    }
  }
  if (withPackages) {
    // Electron reads no NODE_PATH. inTemp takes links away first.
    await symlink(
      path.join(project, 'node_modules'),
      path.join(runtime, 'node_modules'),
      'junction'
    )
  }
  const name = path.basename(entry, '.ts') + '.cjs'
  await build({
    configFile: false,
    build: {
      outDir: path.join(runtime, 'main'),
      emptyOutDir: false,
      lib: {
        entry: path.join(project, 'tests', 'desktop', entry),
        formats: ['cjs'],
        fileName: () => name
      },
      rollupOptions: {
        // Keep bootstrap's privileged scheme registration in the entry's initial evaluation.
        output: { inlineDynamicImports: true },
        external: [
          'electron',
          'vite',
          'sax',
          'js-mdict',
          'ts-fsrs',
          'kuromoji',
          'koffi',
          /^@anthropic-ai\/sdk/,
          /^node:/
        ]
      }
    }
  })
  return path.join(runtime, 'main', name)
}

export async function launchDesktop(
  home: string,
  entry: string,
  settings: Record<string, unknown>
) {
  const profile = path.join(home, 'profile')
  const roaming = path.join(home, 'Roaming')
  const local = path.join(home, 'Local')
  for (const directory of [profile, roaming, local]) await mkdir(directory, { recursive: true })
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    APPDATA: roaming,
    LOCALAPPDATA: local,
    USERPROFILE: home,
    LINGO_CRAFT_UPDATE_TEST: JSON.stringify({ ...settings, profile, home, roaming, local })
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const child = spawn(electron as unknown as string, [entry, '--user-data-dir=' + profile], {
    cwd: home,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const run = childRun(child)
  return {
    ...run,
    async finish(label: string, limit = 45_000) {
      await until(label, () => !run.alive(), limit).catch((error: Error) => {
        throw new Error(error.message + '\n' + run.output(), { cause: error })
      })
      await run.success()
    },
    async dispose() {
      let children: number[] = []
      try {
        if (run.alive() && child.pid) children = await ownBelow(child.pid, home)
      } finally {
        await run.kill()
        await Promise.all(children.map((pid) => endOwn(pid, home)))
      }
    }
  }
}

// The same file runs in Node and, started by it, in Electron. A normal end of Electron is 0
// whatever process.exitCode says, also before the last check, so the runner has to look for what
// the trial leaves after that.
export function runTrial(inElectron: () => Promise<void>, runner: () => Promise<void>): void {
  if (!process.versions.electron) return runProgram(runner)
  void inElectron().catch((error: unknown) => {
    console.error(error)
    const { app } = require('electron') as typeof import('electron')
    app.exit(1)
  })
}

export function trialApp(settings: { profile: string; roaming: string; home: string }) {
  const { app } = require('electron') as typeof import('electron')
  assert.deepEqual(
    process.argv.filter((arg) => arg.startsWith('--user-data-dir=')),
    ['--user-data-dir=' + settings.profile]
  )
  app.disableHardwareAcceleration()
  app.setPath('appData', settings.roaming)
  app.setPath('home', settings.home)
  app.setPath('userData', settings.profile)
  app.setPath('sessionData', settings.profile)
  return app
}
