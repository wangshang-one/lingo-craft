// Run against the built renderer and worker. Only the main entry is a test bundle.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import electron from 'electron'
import { build } from 'vite'
import { mp3 } from '../read-aloud-fixture'
import { plantMaterialPage } from './material-page-fixture'

export async function verifyFolderLibrary() {
  await mkdir('.test-output', { recursive: true })
  const base = await mkdtemp(path.resolve('.test-output/lf1-desktop-'))
  const at = (...parts: string[]) => path.join(base, ...parts)
  const runtime = at('runtime')
  const entry = at('runtime', 'main', 'folder.js')
  let pagePictures: string | undefined
  async function put(file: string, bytes: Uint8Array | string) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, bytes)
  }
  async function plant(profile: string, folder: string) {
    const library = randomUUID()
    await put(
      path.join(profile, 'folder.json'),
      JSON.stringify({ format: 2, root: folder, library, former: [] })
    )
    return library
  }
  async function phase(
    profile: string,
    folder: string,
    name: string,
    picks: string[],
    parent?: number
  ) {
    const signals = path.join(profile, 'signals')
    await mkdir(signals, { recursive: true })
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LINGO_CRAFT_TEST_DATA: profile,
      LINGO_CRAFT_FOLDER_ROOT: folder,
      LINGO_CRAFT_FOLDER_SIGNALS: signals,
      LINGO_CRAFT_FOLDER_PICKS: JSON.stringify(picks),
      LINGO_CRAFT_FOLDER_PHASE: name,
      ...(name.startsWith('lf2-') && pagePictures
        ? { LINGO_CRAFT_FOLDER_PICTURES: pagePictures }
        : {})
    }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    const child = spawn(
      electron as unknown as string,
      [entry, '--user-data-dir=' + profile, ...(parent ? ['--folder-parent=' + parent] : [])],
      {
        env,
        stdio: 'inherit',
        windowsHide: true
      }
    )
    const timer = setTimeout(() => child.kill(), 180_000)
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject)
        child.once('close', resolve)
      })
      const report = JSON.parse(
        await readFile(path.join(profile, name + (parent ? '-again' : '') + '.json'), 'utf8')
      ) as {
        cases: { name: string; error?: string }[]
        consoleErrors: string[]
        asked: string[]
      }
      for (const item of report.cases) {
        console.log((item.error ? 'FAIL ' : 'PASS ') + item.name)
        if (item.error) console.error(item.error)
      }
      assert.equal(code, 0)
      assert.equal(
        report.cases.length,
        ({ 'lf1-former': 2, 'lf2-material': 5, 'lf2-reader-edition': 1 } as Record<string, number>)[
          name
        ] ?? 1
      )
      assert.ok(report.cases.every(({ error }) => !error))
      assert.deepEqual(report.consoleErrors, [])
      assert.deepEqual(report.asked, [])
      return child.pid!
    } finally {
      clearTimeout(timer)
    }
  }

  try {
    for (const part of ['main', 'preload', 'renderer'])
      await cp(path.resolve('out', part), path.join(runtime, part), { recursive: true })
    await build({
      configFile: false,
      build: {
        outDir: path.join(runtime, 'main'),
        emptyOutDir: false,
        lib: {
          entry: path.resolve('tests/desktop/folder-entry.ts'),
          formats: ['cjs'],
          fileName: () => 'folder.js'
        },
        rollupOptions: {
          external: [
            'electron',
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
    const profile = at('missing-profile')
    const missing = at('找不到的资料库')
    const other = at('另一个资料库')
    await plant(profile, missing)
    await put(
      path.join(other, 'Lingo Craft', 'vault.json'),
      JSON.stringify({ layout: 2, library: randomUUID() })
    )
    const previous = await phase(profile, missing, 'lf1-missing', [other, other])
    assert.equal(
      JSON.parse(await readFile(path.join(profile, 'signals', 'relaunch'), 'utf8')),
      true
    )
    await phase(profile, missing, 'lf1-missing', [], previous)
    const formerProfile = at('former-profile')
    const root = at('selected-library')
    const former = at('former-library')
    const older = at('older-library')
    const library = randomUUID()
    await put(
      path.join(formerProfile, 'folder.json'),
      JSON.stringify({ format: 2, root, library, former: [{ root: former, library }] })
    )
    for (const folder of [root, former])
      await put(
        path.join(folder, 'Lingo Craft', 'vault.json'),
        JSON.stringify({ layout: 2, library })
      )
    await put(
      path.join(older, 'Lingo Craft', 'vault.json'),
      JSON.stringify({ layout: 1, library: randomUUID() })
    )
    const bytes = mp3(1)
    const digest = createHash('sha256').update(bytes).digest('hex')
    await put(
      path.join(former, 'Lingo Craft', 'read-aloud', `${'a'.repeat(64)}.${digest}.mp3`),
      bytes
    )
    await phase(formerProfile, root, 'lf1-former', [older])
    pagePictures = await mkdtemp(path.resolve('.test-output/lf2-material-pictures-'))
    console.log('2b desktop pictures: ' + pagePictures)
    const materialProfile = at('material-profile')
    const folder = at('material-library')
    await plantMaterialPage(materialProfile, folder)
    await phase(materialProfile, folder, 'lf2-material', [])
    const readerProfile = at('reader-edition-profile')
    const readerFolder = at('reader-edition-library')
    await plantMaterialPage(readerProfile, readerFolder)
    await phase(readerProfile, readerFolder, 'lf2-reader-edition', [])
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
