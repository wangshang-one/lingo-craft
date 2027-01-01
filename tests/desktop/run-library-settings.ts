import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import electron from 'electron'
import { put, withWorld } from '../folder-support'
import { plantMaterialPage } from './material-page-fixture'

export async function verifyLibrarySettings(runtime: string, directory: string) {
  const profile = path.join(directory, 'profile')
  const root = path.join(directory, 'library')
  await plantMaterialPage(profile, root)
  const binding = JSON.parse(await readFile(path.join(profile, 'folder.json'), 'utf8')) as {
    library: string
  }
  await withWorld(async (world) => {
    const peer = await world.computer('peer', { root, library: binding.library })
    peer.saveWord('桜')
    await peer.pass({ full: true })
  })
  await put(
    path.join(profile, 'speech', 'settings.json'),
    JSON.stringify({ voices: { google: { 'ja-JP': 'ja-JP-Chirp3-HD-Orus' } } })
  )
  const empty = path.join(directory, 'empty-profile')
  const missing = path.join(directory, 'missing-profile')
  const offline = path.join(directory, 'offline-profile')
  await put(path.join(empty, 'test-profile'), '')
  await put(
    path.join(missing, 'folder.json'),
    JSON.stringify({
      format: 2,
      library: null,
      root: path.join(directory, 'missing-library'),
      former: []
    })
  )
  await put(
    path.join(offline, 'folder.json'),
    JSON.stringify({
      format: 2,
      library: randomUUID(),
      root: path.join(directory, 'offline-library'),
      former: []
    })
  )
  const failures: string[] = []
  for (const [target, phase] of [
    [profile, 'choose'],
    [profile, 'restart'],
    [empty, 'empty'],
    [missing, 'missing'],
    [offline, 'offline']
  ]) {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LINGO_CRAFT_TEST_DATA: target,
      LINGO_CRAFT_SETTINGS_PHASE: phase
    }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    const child = spawn(
      electron as unknown as string,
      [path.join(runtime, 'main', 'library-settings.js'), '--user-data-dir=' + target],
      { env, stdio: 'inherit', windowsHide: true }
    )
    const timer = setTimeout(() => child.kill(), 240_000)
    let code: number | null
    try {
      code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject)
        child.once('close', resolve)
      })
    } finally {
      clearTimeout(timer)
    }
    try {
      const cases = JSON.parse(await readFile(path.join(target, `${phase}.json`), 'utf8')) as {
        name: string
        error?: string
      }[]
      assert.equal(code, 0)
      assert.ok(cases.length, `${phase} reported no cases`)
      for (const item of cases) {
        console.log(`${item.error ? 'FAIL' : 'PASS'} settings ${item.name}`)
        if (item.error) failures.push(`${item.name}\n${item.error}`)
      }
    } catch (error) {
      failures.push(`${phase} (exit ${code}): ${String(error)}`)
    }
  }
  assert.deepEqual(failures, [])
}
