import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import electron from 'electron'
import { build } from 'vite'

export async function verifyFolderMove(runtime: string, root: string): Promise<void> {
  const entry = path.join(runtime, 'main', 'folder-move.js')
  await build({
    configFile: false,
    build: {
      outDir: path.dirname(entry),
      emptyOutDir: false,
      lib: {
        entry: path.resolve('tests/desktop/folder-move.ts'),
        formats: ['cjs'],
        fileName: () => path.basename(entry)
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

  const configured = process.env.LINGO_CRAFT_FOLDER_MOVE_PICTURES
  const pictures = configured ? path.resolve(configured) : undefined
  if (pictures) {
    if (process.platform === 'win32') {
      const relative = path.relative('D:\\Dropbox', pictures)
      assert.ok(
        path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep),
        'The folder move pictures must be outside Dropbox'
      )
    }
    await mkdir(pictures, { recursive: true })
  }

  async function plant(name: string) {
    const base = path.join(root, name)
    const profile = path.join(base, 'profile')
    const from = path.join(base, '原来的资料库')
    const to = path.join(base, '新的资料库')
    const library = randomUUID()
    await mkdir(profile, { recursive: true })
    await mkdir(path.join(from, 'Lingo Craft'), { recursive: true })
    await mkdir(to)
    await writeFile(
      path.join(profile, 'folder.json'),
      JSON.stringify({ format: 2, root: from, library, former: [] })
    )
    await writeFile(
      path.join(from, 'Lingo Craft', 'vault.json'),
      JSON.stringify({ layout: 2, library })
    )
    return { profile, from, to, library }
  }

  async function run(phase: string, { profile, from, to }: Awaited<ReturnType<typeof plant>>) {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LINGO_CRAFT_TEST_DATA: profile,
      LINGO_CRAFT_FOLDER_MOVE_PHASE: phase,
      LINGO_CRAFT_FOLDER_MOVE_FROM: from,
      LINGO_CRAFT_FOLDER_MOVE_TO: to,
      LINGO_CRAFT_FOLDER_MOVE_PICTURES: pictures
    }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    const child = spawn(electron as unknown as string, [entry, '--user-data-dir=' + profile], {
      env,
      stdio: 'inherit',
      windowsHide: true
    })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, 180_000)
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject)
        child.once('close', resolve)
      })
      assert.equal(timedOut, false, phase + ' timed out')
      assert.equal(code, 0, phase)
      const report = JSON.parse(await readFile(path.join(profile, phase + '.json'), 'utf8'))
      assert.deepEqual(report.consoleErrors, [], phase)
      await assert.rejects(access(path.join(profile, 'closing-questions.txt')), { code: 'ENOENT' })
      console.log('PASS folder move ' + phase)
      return report as { note?: string }
    } finally {
      clearTimeout(timer)
    }
  }

  async function realMove(resume: '1-4-resume' | '1-4-quick') {
    const fixture = await plant(resume === '1-4-resume' ? 'real' : 'quick')
    const choice = path.join(fixture.profile, 'folder.json')
    const source = path.join(fixture.from, 'Lingo Craft')
    const destination = path.join(fixture.to, 'Lingo Craft')
    const before = await run('1-offer', fixture)
    assert.ok(before.note)
    assert.equal(
      await readFile(path.join(fixture.profile, '1-offer-relaunch'), 'utf8'),
      'requested'
    )
    const pending = await readFile(choice, 'utf8')
    const binding = JSON.parse(pending)
    assert.deepEqual([binding.move?.way, binding.move?.to], ['rename', fixture.to])
    await access(path.join(source, 'notes', before.note))

    if (resume === '1-4-resume') {
      // Close the progress window before the rename, with the recorded move intact.
      await run('3-4-close', fixture)
      assert.equal(await readFile(choice, 'utf8'), pending)
      assert.equal(await readFile(path.join(fixture.profile, '3-4-close-windows'), 'utf8'), '1')
      await assert.rejects(access(path.join(fixture.profile, '3-4-close-relaunch')), {
        code: 'ENOENT'
      })
      await access(path.join(source, 'vault.json'))
      await assert.rejects(access(destination), { code: 'ENOENT' })
    }

    await run(resume, fixture)
    const finished = JSON.parse(await readFile(choice, 'utf8'))
    assert.equal(finished.root, fixture.to)
    assert.equal(finished.library, fixture.library)
    assert.equal(finished.move, undefined)
    await assert.rejects(access(source), { code: 'ENOENT' })
    await access(path.join(destination, 'notes', before.note))
  }

  const failures: unknown[] = []
  const scenarios: (() => Promise<unknown>)[] = [
    async () => run('2-offers', await plant('offers')),
    async () => run('2-questions', await plant('questions')),
    async () => run('2-notices', await plant('notices')),
    async () => run('3-isolation', await plant('isolation')),
    async () => run('5-returned', await plant('returned')),
    async () => run('6-layout', await plant('layout'))
  ]
  // moveNew is backed by the Windows no-replace rename. The IPC presentation tests run elsewhere.
  if (process.platform === 'win32')
    scenarios.unshift(
      () => realMove('1-4-resume'),
      () => realMove('1-4-quick')
    )
  else console.log('SKIP folder move 1, 3 (real restart), 4 (real rename requires Windows)')
  for (const scenario of scenarios) {
    try {
      await scenario()
    } catch (error) {
      failures.push(error)
      console.error(error)
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Folder move desktop checks failed')
}
