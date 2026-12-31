import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, symlink } from 'node:fs/promises'
import path from 'node:path'
import { executable, installedIn, inTemp, inventory, running } from '../update-fixture'
import { launchDesktop, stageDesktop, trialApp } from './update-desktop-fixture'

const filename = 'report.md'
const content = '# User report\n\nKeep this reply.\n'
const cases = [
  'program root',
  'version subfolder',
  'junction into program',
  'missing reserved folder',
  'beside program'
] as const

// To Electron's own fs an archive (app.asar) is a folder; here it is the file that it is.
async function filesOf(root: string) {
  process.noAsar = true
  try {
    return await inventory(root)
  } finally {
    process.noAsar = false
  }
}

async function inElectron() {
  const settings = JSON.parse(process.env.LINGO_CRAFT_UPDATE_TEST!)
  const app = trialApp(settings)
  const { dialog } = await import('electron')
  const { claimSingleInstance, startDesktop } = await import('../../src/main/bootstrap')
  assert.ok(claimSingleInstance())
  Object.defineProperty(process, 'execPath', {
    value: path.join(settings.program, 'app-' + running, executable)
  })
  await app.whenReady()
  const window = await startDesktop({ show: false, update: null })
  window.webContents.setBackgroundThrottling(false)
  let selected: string | null = null
  const messages: string[] = []
  dialog.showSaveDialog = async () =>
    selected ? { canceled: false, filePath: selected } : { canceled: true, filePath: '' }
  dialog.showMessageBox = (async (...args: unknown[]) => {
    const options = args.at(-1) as { message: string; detail?: string }
    messages.push([options.message, options.detail].filter(Boolean).join(' '))
    return { response: 0, checkboxChecked: false }
  }) as typeof dialog.showMessageBox
  const save = () =>
    window.webContents.executeJavaScript(
      `window.ai.saveReplyFile(${JSON.stringify(filename)}, ${JSON.stringify(content)})`
    )
  const cancel = await save()
  assert.equal(cancel, 'cancelled')
  assert.deepEqual(messages, [])
  const outcomes: string[] = []
  for (const scenario of settings.cases as (typeof cases)[number][]) {
    try {
      const folder = path.join(settings.program, 'app-' + running, 'Study')
      const alias = path.join(settings.fixtures, 'library alias')
      const neighbour = settings.program + '-neighbour'
      const reserved = path.join(settings.local, 'LingoCraftProgram')
      const target = {
        'program root': settings.program,
        'version subfolder': folder,
        'junction into program': alias,
        'missing reserved folder': reserved,
        'beside program': neighbour
      }[scenario]
      const beside = scenario === 'beside program'
      if (scenario === 'missing reserved folder') assert.equal(existsSync(reserved), false)
      const before = await filesOf(settings.fixtures)
      const count: number = messages.length
      selected = path.join(target, filename)
      const answer = await save()
      if (beside) {
        assert.equal(answer, 'saved')
        assert.equal(await readFile(selected, 'utf8'), content)
        assert.equal(messages.length, count)
      } else {
        assert.equal(answer, cancel, 'a path in the program must return the same result as cancel')
        assert.equal(existsSync(selected), false)
        assert.equal(existsSync(reserved), false)
        assert.deepEqual(await filesOf(settings.fixtures), before)
        assert.equal(messages.length, count + 1, 'the refusal is explained')
        assert.match(messages[count], /program|install|程序|安装|プログラム|インストール/i)
      }
      outcomes.push(scenario + ': ok')
    } catch (error) {
      outcomes.push(scenario + ': ' + String(error))
    }
  }
  writeFileSync(settings.report, JSON.stringify(outcomes))
  window.close()
}

// Build first, then npm exec -- tsx tests/desktop/update-save-reply.ts
// A positional case name allows running the cases that need no junction on their own.
async function runner() {
  const requested = process.argv[2]
  assert.ok(
    !requested || cases.some((scenario) => scenario === requested),
    'unknown reply-save case'
  )
  const selected = requested ? [requested] : cases
  await inTemp(async (root) => {
    const fixtures = path.join(root, 'files')
    const program = await installedIn(fixtures)
    const subfolder = path.join(program, 'app-' + running, 'Study')
    await mkdir(subfolder)
    await mkdir(program + '-neighbour')
    if (selected.includes('junction into program'))
      await symlink(subfolder, path.join(fixtures, 'library alias'), 'junction')
    const report = path.join(root, 'saves.json')
    const entry = await stageDesktop(root, 'update-save-reply.ts', true)
    const child = await launchDesktop(path.join(root, 'electron'), entry, {
      program,
      fixtures,
      cases: selected,
      report
    })
    try {
      await child.finish('the assistant reply-save test did not end')
      assert.deepEqual(
        JSON.parse(await readFile(report, 'utf8')),
        selected.map((scenario) => scenario + ': ok')
      )
      console.log(
        'U4 assistant reply saves reject destinations inside the program and allow a neighbour'
      )
    } finally {
      await child.dispose()
    }
  })
}

void (process.versions.electron ? inElectron() : runner()).catch(async (error: unknown) => {
  console.error(error)
  if (process.versions.electron) (await import('electron')).app.exit(1)
  else process.exitCode = 1
})
