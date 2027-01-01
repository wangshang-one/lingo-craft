import assert from 'node:assert/strict'
import { app } from 'electron'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { startDesktop } from '../../src/main/bootstrap'
import {
  chooseImportFiles,
  material,
  materialWords,
  mediaOpener,
  message,
  originalMaterial
} from './material-page-contract'
import { click, closeFolderTip, ready, recordClosingQuestions } from './ui'

// Moving an original between phases now leaves the library's published copy intact.
const target = process.env.LINGO_CRAFT_TEST_DATA
const phase = process.env.LINGO_CRAFT_TEST_PHASE
const outside = process.env.LINGO_CRAFT_TEST_IMPORT
if (!target || !outside || !['import', 'reopen'].includes(phase ?? ''))
  throw new Error('Resources smoke requires isolated userData, phase and import file')
app.disableHardwareAcceleration()
app.setPath('userData', target)
recordClosingQuestions(target)
app.getPreferredSystemLanguages = () => ['zh-CN']

app
  .whenReady()
  .then(async () => {
    const files =
      phase === 'import'
        ? ['第一册/a.pdf', '第一册/b.mp3'].map((name) => originalMaterial(target, name))
        : [outside]
    let picks = 0
    let markPickerCancelled!: () => void
    const pickerCancelled = new Promise<void>((resolve) => {
      markPickerCancelled = resolve
    })
    const window = await startDesktop({
      show: false,
      pickFiles: async () => {
        if (++picks === 1) return files
        markPickerCancelled()
        return []
      }
    })
    window.webContents.setBackgroundThrottling(false)
    await closeFolderTip(window)
    const js = (code: string) => window.webContents.executeJavaScript(code)
    const before = (await js('window.library.current()')).library.files.length
    assert.equal(before, phase === 'import' ? 0 : 2)
    if (phase === 'reopen') await mediaOpener(window, 'a.pdf')
    await chooseImportFiles(window)
    const names = phase === 'import' ? ['a.pdf', 'b.mp3'] : ['outside.pdf']
    for (const name of names) await mediaOpener(window, name)
    await ready(
      window,
      `document.querySelector(${JSON.stringify(material.end)})?.textContent.includes(${JSON.stringify(message(materialWords.summary, 'zh-CN', { count: names.length }))})`
    )
    // The state of a file just imported follows its record.
    await ready(
      window,
      `(async () => (await window.library.current()).library.files.every((f) => f.state === 'here'))()`
    )
    const after = await js('window.library.current()')
    assert.equal(after.library.files.length, before + names.length)
    const end = (await js('window.resources.state()')).end
    await click(window, material.close)
    await ready(window, `!document.querySelector(${JSON.stringify(material.end)})`)
    await chooseImportFiles(window) // native picker cancelled by the test host
    await pickerCancelled
    assert.equal(picks, 2)
    await ready(
      window,
      `document.querySelector(${JSON.stringify(material.menu)})?.disabled === false`
    )
    assert.equal((await js('window.resources.state()')).end, null)
    assert.deepEqual(await js('window.library.current()'), after)
    writeFileSync(
      path.join(target, 'resources-' + phase + '.json'),
      JSON.stringify({
        phase,
        before,
        files: after.library.files,
        end
      })
    )
    app.quit()
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
