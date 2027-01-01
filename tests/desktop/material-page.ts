import assert from 'node:assert/strict'
import { ipcMain } from 'electron'
import { readFileSync, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import type { Tools } from './folder-entry'
import type { MaterialPageFixture } from './material-page-fixture'
import {
  keyboard,
  material,
  materialWords as word,
  message,
  problems,
  selector,
  type MaterialLocale
} from './material-page-contract'
import { closeFolderTip } from './ui'

export function materialPagePhases(t: Tools): Record<string, () => Promise<void>> {
  const fixture = () =>
    JSON.parse(readFileSync(path.join(t.root, 'material-page.json'), 'utf8')) as MaterialPageFixture
  const tab = '[data-library-navigation-page]'
  const row = (id: string) => selector('data-library-asset', id)
  const opener = (id: string) => selector('data-open-resource', id)
  const key = (target: string, code?: string) => keyboard(t.window(), target, code)
  const openMenu = async (item: string) => {
    await key(material.menu)
    await key(item)
  }
  const waitText = async (where: string, text: string) => {
    await t.until('catalogue text in ' + where, async () => (await t.text(where)).includes(text))
  }

  return {
    async 'lf2-material'() {
      const data = fixture()
      let files: readonly string[] = [...data.files, t.part(data.orphan)]
      const folder = data.choices
      const handle = ipcMain.handle
      // Desktop only: make a listed record's presence unknown at the presentation
      // boundary. The bridge unit test gets this state from an actual failed pass.
      ipcMain.handle = (channel, listener) =>
        handle.call(
          ipcMain,
          channel,
          channel !== 'library:current'
            ? listener
            : async (...args) => {
                const answer = await listener(...args)
                const unknown = answer?.library?.files?.find(
                  (file: { assetId: string }) => file.assetId === data.rows.unknown
                )
                if (!unknown) return answer
                return {
                  ...answer,
                  library: {
                    ...answer.library,
                    files: answer.library.files.map((row: { assetId: string }) =>
                      row === unknown ? { ...row, state: 'unknown' } : row
                    )
                  }
                }
              }
        )
      try {
        await t.open({ pickFiles: async () => [...files], pickDirectory: async () => folder })
        await closeFolderTip(t.window())
        await t.test('2b: all recorded states and unfinished material', async () => {
          await key(tab)
          for (const [name, state, wording, opens] of [
            ['here', 'here', null, true],
            ['missing', 'missing', word.missing, false],
            ['other-size', 'other-size', word.wrongSize, false],
            ['unknown', 'unknown', null, true]
          ] as const) {
            const id = data.rows[name]
            const scope = row(id) + selector('data-library-state', state)
            await t.shown(scope)
            assert.equal(await t.has(scope + ' ' + opener(id)), opens)
            if (wording) await waitText(scope, message(wording, 'zh-CN', { excerpts: 0 }))
          }
          assert.equal(
            await t.has('[data-register-all], [data-relocate], [data-library-refresh]'),
            false
          )
          await key('[data-settings-folder]')
          await t.shown(
            material.unfinished +
              selector('data-import-unfinished', data.unfinished.copy) +
              '[data-import-whole="true"]'
          )
          await waitText(material.unfinished, data.unfinished.name)
          await waitText(material.unfinished, message(word.whole, 'zh-CN'))
          await key(material.unrecorded)
          await waitText(material.unrecordedList, data.orphan)
          await key(selector('data-import-unfinished', data.unfinished.copy) + ' ' + material.keep)
          await t.gone(selector('data-import-unfinished', data.unfinished.copy))
          await key(tab)
          await waitText('main', data.unfinished.name)
          await t.shown(material.end)
          await key(material.close)
          await t.gone(material.end)
        })
        await t.test(
          '2b: choose and import files, open the end details, leave and close the end',
          async () => {
            await openMenu(material.files)
            await waitText(material.end, message(word.summary, 'zh-CN', { count: 2 }))
            await key(material.details)
            await waitText(material.done, 'picked.pdf')
            await waitText(material.end, 'picked.wav')
            const listed = await t.js(
              '(async () => (await window.library.current()).library.files)()'
            )
            const pdf = listed.find((file: { name: string }) => file.name === 'picked.pdf')
            const audio = listed.find((file: { name: string }) => file.name === 'picked.wav')
            assert.equal(pdf?.kind, 'pdf')
            assert.equal(audio?.kind, 'audio')
            assert.notEqual(pdf.assetId, audio.assetId)
            const problem = selector('data-import-problem', 'unsupported')
            await waitText(problem, 'unsupported.txt')
            await waitText(problem, message(problems.unsupported, 'zh-CN'))
            await waitText(
              selector('data-import-problem', 'inside'),
              message(problems.inside, 'zh-CN')
            )
            await key('[data-notes-navigation]')
            await key(tab)
            await waitText(material.end, message(word.summary, 'zh-CN', { count: 2 }))
            const opened = '[data-import-done] ' + opener(pdf.assetId)
            if (!(await t.has(opened))) await key(material.details)
            await key(opened)
            await t.shown('[data-pdf-container]')
            await key('[data-reader-back]')
            const openedAudio = '[data-import-done] ' + opener(audio.assetId)
            if (!(await t.has(openedAudio))) await key(material.details)
            await key(openedAudio)
            await t.shown('[data-audio-player]')
            await key('[data-reader-back]')
            await key(material.close)
            await t.gone(material.end)
          }
        )
        await t.test(
          '2b: a folder is previewed, one file unticked, and only the remainder imported',
          async () => {
            const list = 'window.library.current().then(result => result.library.files)'
            const before = await t.js(list)
            await openMenu(material.folder)
            await t.shown(material.choice + '[role="dialog"]')
            await key(material.all, 'Escape')
            await t.gone(material.choice)
            assert.deepEqual(await t.js(list), before)
            await t.gone(material.end)
            await openMenu(material.folder)
            await t.shown(material.choice + '[role="dialog"]')
            const one = statSync(path.join(folder, 'one.pdf')).size
            const two = statSync(path.join(folder, 'inner', 'untick.pdf')).size
            const total = (count: number, bytes: number) =>
              message(word.total, 'zh-CN', { count, size: (bytes / 1024).toFixed(1) + ' KB' })
            await waitText(material.total, total(2, one + two))
            const untick = await t.js(
              `Array.from(document.querySelectorAll(${JSON.stringify(material.choiceRow)})).find(e => e.textContent.includes('untick.pdf'))?.dataset.importChoiceIndex`
            )
            assert.equal(typeof untick, 'string')
            const checkbox = selector('data-import-choice-index', untick) + ' [role="checkbox"]'
            await t.until('ticked by default', () => t.has(checkbox + '[aria-checked="true"]'))
            await key(checkbox, 'Space')
            await t.shown(checkbox + '[aria-checked="false"]')
            await waitText(material.total, total(1, one))
            await key(material.all, 'Space')
            await t.shown(checkbox + '[aria-checked="true"]')
            await key(checkbox, 'Space')
            await key(material.accept)
            await waitText(material.end, message(word.summary, 'zh-CN', { count: 1 }))
            await waitText('main', 'one.pdf')
            assert.equal((await t.text('main')).includes('untick.pdf'), false)
            await key(material.close)
            await t.gone(material.end)
          }
        )
        await t.test(
          '2b: the running import survives leaving the page and can be cancelled by keyboard',
          async () => {
            files = data.cancel
            const source = await fs.realpath(files[0])
            const list = 'window.library.current().then(result => result.library.files)'
            const before = await t.js(list)
            let reached = false
            let release!: () => void
            const gate = new Promise<void>((resolve) => {
              release = resolve
            })
            const open = fs.open
            fs.open = async (file, flags, mode) => {
              const handle = await open(file, flags, mode)
              if ((file === files[0] || file === source) && flags === 'r') {
                reached = true
                await gate
              }
              return handle
            }
            syncBuiltinESMExports()
            try {
              await openMenu(material.files)
              await t.until('the real import opens the first source', () => reached)
              await t.shown(material.progress + '[role="status"]')
              await waitText(material.progress, message(word.progress, 'zh-CN', { done: 0, of: 2 }))
              await key('[data-notes-navigation]')
              await key(tab)
              await t.shown(material.progress + '[role="status"]')
              await key(material.cancel)
              release()
              await t.gone(material.progress)
              await t.shown(material.end)
              const state = await t.js('window.resources.state()')
              assert.equal(state.end.cancelled, true)
              assert.deepEqual(state.end.done, [])
              assert.deepEqual(state.end.problems, [])
              assert.deepEqual(await t.js(list), before)
              assert.equal((await t.text('main')).includes('after-cancel.pdf'), false)
            } finally {
              release()
              fs.open = open
              syncBuiltinESMExports()
            }
          }
        )
        await t.test('2b: three catalogues and both themes at 900 and 1400 pixels', async () => {
          for (const locale of ['zh-CN', 'en', 'ja'] as const satisfies readonly MaterialLocale[]) {
            for (const key of [...Object.values(word), ...Object.values(problems)])
              message(key, locale)
            await key('[data-settings-language]')
            await key(selector('data-language-option', locale), 'Space')
            await t.until(locale, () =>
              t.js('document.documentElement.lang === ' + JSON.stringify(locale))
            )
            for (const theme of ['light', 'dark'] as const) {
              await key('[data-settings-theme]')
              await key(selector('data-theme-option', theme), 'Space')
              await t.until(theme, () =>
                t.js(
                  'document.documentElement.classList.contains("dark") === ' + (theme === 'dark')
                )
              )
              await key(tab)
              await waitText(material.menu, message(word.menu, locale))
              await waitText(row(data.rows.missing), message(word.missing, locale))
              await waitText(row(data.rows['other-size']), message(word.wrongSize, locale))
              for (const width of [900, 1400]) {
                t.window().setSize(width, 860)
                await t.capture('lf2-library-' + locale + '-' + theme + '-' + width + '.png')
              }
            }
          }
        })
      } finally {
        ipcMain.handle = handle
        t.quit()
      }
    },

    async 'lf2-reader-edition'() {
      const { reader } = fixture()
      await t.open()
      await closeFolderTip(t.window())
      await t.test(
        '2b: an unavailable edition leaves the saved excerpt readable and does not open it at the old place',
        async () => {
          const words = '[data-study-page="japanese/vocabulary"]'
          await key(words)
          await key('[data-words-tab="excerpts"]')
          await waitText('[data-excerpt-list]', reader.text)
          await key(selector('data-open-source', reader.excerpt))
          await waitText(
            '[data-reader-error="other_edition"]',
            message('reader_other_edition', 'zh-CN')
          )
          assert.equal(await t.has('[data-pdf-container], [data-page-input]'), false)
          await t.capture('lf2-reader-other-edition.png')
          await key(words)
          await key('[data-words-tab="excerpts"]')
          await waitText('[data-excerpt-list]', reader.text)
        }
      )
      t.quit()
    }
  }
}
