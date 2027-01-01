import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { assertBytes } from '../folder-support'
import type { Tools } from './folder-entry'
import { materialPagePhases } from './material-page'
import { message } from './material-page-contract'

export function libraryFolderPhases(t: Tools): Record<string, () => Promise<void>> {
  const dialog = '[role="alertdialog"]'
  const dialogText = async (words: string) => {
    await t.shown(dialog)
    assert.ok((await t.text(dialog)).includes(words), words)
  }
  const pressWords = async (scope: string, words: string) => {
    const code = `Array.from(document.querySelectorAll(${JSON.stringify(scope + ' button')})).filter(b => b.textContent.trim() === ${JSON.stringify(words)} && b.checkVisibility())`
    await t.until(words, () => t.js(`${code}.length === 1 && !${code}[0].disabled`))
    await t.js(`${code}[0].click()`)
  }
  const openSettings = async (relaunch?: () => void) => {
    await t.open(relaunch ? { relaunch } : {})
    await t.shown('[data-folder-message="offline"]')
    await t.press('[data-folder-dismiss]')
    await t.gone('[data-folder-notice]')
  }

  return {
    ...materialPagePhases(t),
    async 'lf1-former'() {
      await openSettings()
      await t.folderPage()
      const former = path.join(
        path.dirname(t.folder),
        'former-library',
        'Lingo Craft',
        'read-aloud'
      )
      const [name] = readdirSync(former)
      const source = path.join(former, name)
      const target = t.part('read-aloud', name)
      const bytes = readFileSync(source)
      const count = message('folderFormer', 'zh-CN', { count: 1 })
      const release = message('folderRelease', 'zh-CN')
      await t.test('删除旧文件：核对计数、取消、再确认时才移除旧位置的来源', async () => {
        await t.until(count, async () => (await t.text('[data-folder-page]')).includes(count))
        assertBytes(readFileSync(target), bytes)
        await pressWords('[data-folder-page]', release)
        await dialogText(message('folderReleaseHint', 'zh-CN'))
        await pressWords(dialog, message('cancel', 'zh-CN'))
        await t.gone(dialog)
        await t.pass()
        assertBytes(readFileSync(source), bytes)
        assertBytes(readFileSync(target), bytes)
        assert.ok((await t.text('[data-folder-page]')).includes(count))
        await pressWords('[data-folder-page]', release)
        await pressWords(dialog, release)
        await t.until('the former file was taken', () => !existsSync(source))
        await t.until(
          'the released count is gone',
          async () => !(await t.text('[data-folder-page]')).includes(count)
        )
        assertBytes(readFileSync(target), bytes)
      })
      await t.test('旧版资料库：从当前资料库选择旧库时拒绝打开', async () => {
        const before = readFileSync(path.join(t.root, 'folder.json'))
        await t.press('[data-folder-choose]')
        await t.shown('[data-folder-offer="refused"] [data-folder-reason="older"]')
        await dialogText(message('folderOlder', 'zh-CN'))
        assert.equal(await t.has('[data-folder-open]'), false)
        assertBytes(readFileSync(path.join(t.root, 'folder.json')), before)
      })
      t.quit()
    },
    async 'lf1-missing'() {
      const before = readFileSync(path.join(t.root, 'folder.json'))
      await openSettings(() => t.tell('relaunch'))
      await t.folderPage()
      await t.test('找不到资料库：选择拒绝另一个库，改用别的资料库提供打开', async () => {
        const status = '[data-folder-status="folderMissing"]'
        await t.shown(status)
        assert.equal(await t.text(status), '找不到资料库。请选择现在的位置。')
        await pressWords('[data-folder-page]', '选择')
        await t.shown('[data-folder-offer="refused"] [data-folder-reason="other"]')
        await dialogText('这个文件夹属于另一个学习库。')
        assert.equal(await t.has('[data-folder-open]'), false)
        assert.deepEqual(readFileSync(path.join(t.root, 'folder.json')), before)
        await pressWords(dialog, '取消')
        await t.gone(dialog)
        await pressWords('[data-folder-page]', '改用别的资料库')
        await t.shown('[data-folder-offer="open"] [data-folder-open]')
        assert.equal(await t.text('[data-folder-open]'), '打开')
      })
      if (t.cases.some(({ error }) => error)) return t.quit()
      t.report()
      await t.press('[data-folder-open]')
    },
    async 'lf1-missing-again'() {
      await t.open()
      await t.test('打开：重启后使用另一个资料库', async () => {
        const other = path.join(path.dirname(t.folder), '另一个资料库')
        const { library } = JSON.parse(
          readFileSync(path.join(other, 'Lingo Craft', 'vault.json'), 'utf8')
        )
        await t.folderPage()
        await t.until('the other library is open', async () => (await t.status()).state === 'ours')
        assert.equal(await t.text('[data-folder-path]'), other)
        assert.equal((await t.status()).library, library)
        const binding = JSON.parse(readFileSync(path.join(t.root, 'folder.json'), 'utf8'))
        assert.equal(binding.library, library)
      })
      t.quit()
    }
  }
}
