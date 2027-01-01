import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  beginPackage,
  githubRelease,
  hasPartialPackage,
  installedIn,
  inTemp,
  partsFor,
  putFiles,
  serve,
  until,
  updatedFiles,
  zipIn
} from '../update-fixture'
import { launchDesktop, stageDesktop, trialApp } from './update-desktop-fixture'

const title = 'Note while receiving an update'
const body = '最後の入力を保存する'
const databaseOf = (profile: string, library: string) =>
  path.join(profile, 'data', 'libraries', library, 'library.sqlite')

function savedBody(database: string) {
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    return db.prepare('SELECT body_json FROM notes WHERE title = ?').get(title)?.body_json
  } finally {
    db.close()
  }
}

async function inElectron() {
  const settings = JSON.parse(process.env.LINGO_CRAFT_UPDATE_TEST!)
  const app = trialApp(settings)
  const { dialog } = await import('electron')
  const { claimSingleInstance, startDesktop } = await import('../../src/main/bootstrap')
  const { click, closeFolderTip, ready, recordClosingQuestions } = await import('./ui')
  recordClosingQuestions(settings.profile)
  // A close that asks to discard work instead of saving it should fail even if it exits.
  dialog.showErrorBox = (heading, details) => {
    throw new Error(heading + ': ' + details)
  }
  assert.ok(claimSingleInstance())
  await app.whenReady()
  const window = await startDesktop({
    show: false,
    programFolders: [settings.program],
    // A stalled transfer lasts longer than any allowed close, including on a loaded host.
    update: {
      ...partsFor(settings.program, settings.feed),
      silence: 120_000
    }
  })
  window.webContents.setBackgroundThrottling(false)
  window.setPosition(-20_000, -20_000)
  window.show()
  await closeFolderTip(window)
  await ready(window, "!!document.querySelector('[data-notes-navigation]')")
  await click(window, '[data-notes-navigation]')
  await ready(window, "!!document.querySelector('[data-new-note]')")
  await click(window, '[data-new-note]')
  await ready(window, "!!document.querySelector('[data-note-editor] .ProseMirror')")
  const js = (script: string) => window.webContents.executeJavaScript(script)
  await js("document.querySelector('[data-note-editor] input').focus()")
  window.webContents.insertText(title)
  await ready(
    window,
    "document.querySelector('[data-note-save-state]')?.dataset.noteSaveState === 'saved' && " +
      `document.querySelector('[data-notes-list]')?.innerText.includes(${JSON.stringify(title)})`
  )
  const database = databaseOf(settings.profile, settings.library)
  assert.equal(typeof savedBody(database), 'string', 'the note already exists before the last edit')

  await until(
    'the parent did not observe an unfinished ZIP',
    () => existsSync(settings.receiving),
    45_000
  )
  // Hold the editor's 700 ms autosave only. The actual renderer close-save IPC still runs.
  await js(`(() => {
    const schedule = window.setTimeout.bind(window)
    window.setTimeout = (callback, delay, ...args) => schedule(callback, delay === 700 ? 120000 : delay, ...args)
    document.querySelector('[data-note-editor] .ProseMirror').focus()
  })()`)
  window.webContents.insertText(body)
  await ready(
    window,
    `document.querySelector('[data-note-editor] .ProseMirror').innerText.includes(${JSON.stringify(body)})`
  )
  assert.ok(!String(savedBody(database)).includes(body), 'the last edit is still unsaved')
  writeFileSync(settings.closing, String(Date.now()))
  window.close()
}

// Build first, then npm exec -- tsx tests/desktop/update-closing.ts
async function runner() {
  await inTemp(async (root) => {
    const entry = await stageDesktop(root, 'update-closing.ts', true)
    const program = await installedIn(root)
    const bytes = await zipIn(root, {
      ...updatedFiles,
      'download-data.bin': randomBytes(512 * 1024)
    })
    const home = path.join(root, 'electron')
    const profile = path.join(home, 'profile')
    const libraryRoot = path.join(root, 'trial library')
    const library = randomUUID()
    await putFiles(libraryRoot, {
      'Lingo Craft/vault.json': JSON.stringify({ layout: 2, library })
    })
    await putFiles(profile, {
      'folder.json': JSON.stringify({ format: 2, root: libraryRoot, library, former: [] })
    })
    const receiving = path.join(root, 'zip-seen')
    const closing = path.join(root, 'closing')
    let endedAt: number | undefined
    await serve(
      githubRelease(bytes, {
        packageAtTag(response) {
          response.once('close', () => {
            endedAt = Date.now()
          })
          beginPackage(response, bytes)
        }
      }),
      async (feed) => {
        const child = await launchDesktop(home, entry, {
          program,
          feed,
          libraryRoot,
          library,
          receiving,
          closing
        })
        try {
          await until(
            'the desktop did not write the beginning of the ZIP',
            async () => {
              assert.ok(child.alive(), child.output())
              return hasPartialPackage(path.join(program, 'update'), bytes)
            },
            45_000
          )
          writeFileSync(receiving, 'partial ZIP observed')
          await until(
            'the desktop did not reach the window close',
            () => {
              assert.ok(child.alive() || existsSync(closing), child.output())
              return existsSync(closing)
            },
            45_000
          )
          // Same budget as the existing real-window closing checks.
          await child.finish(
            'the ordinary window close did not end during the stalled package',
            9_000
          )
          const closedWindowAt = Number(await readFile(closing, 'utf8'))
          assert.ok(closedWindowAt > 0)
          assert.ok(
            endedAt === undefined || endedAt >= closedWindowAt,
            'the package connection was still open when the window closed'
          )
          assert.match(String(savedBody(databaseOf(profile, library))), new RegExp(body))
          assert.equal(existsSync(path.join(profile, 'closing-questions.txt')), false)
          console.log(
            'B6 ordinary window close saves unsaved text and exits during a stalled package'
          )
        } finally {
          await child.dispose()
        }
      }
    )
  })
}

void (process.versions.electron ? inElectron() : runner()).catch(async (error: unknown) => {
  console.error(error)
  if (process.versions.electron) (await import('electron')).app.exit(1)
  else process.exitCode = 1
})
