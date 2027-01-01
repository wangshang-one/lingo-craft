import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Tools } from './folder-entry'

const question =
  '资料库要换成新的结构。请先让另一台电脑上的 Dropbox 同步完成，并在那里关闭 Lingo Craft。'
const warning = '如果用别的软件同步这个文件夹，请先等它同步完成。'
const count = '旧位置还有 1 个文件，内容都已在新位置核对过。'
const binding = (profile: string): { root: string; library: string } =>
  JSON.parse(readFileSync(path.join(profile, 'folder.json'), 'utf8'))

function contents(root: string) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const file = path.join(entry.parentPath, entry.name)
      return [
        path.relative(root, file),
        entry.isDirectory() ? null : readFileSync(file).toString('hex')
      ] as const
    })
    .sort(([left], [right]) => left.localeCompare(right))
}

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
    async 'lf1-older'() {
      const { library } = binding(t.root)
      const legacy = t.part(library, 'speech')
      const [name] = readdirSync(legacy)
      const source = path.join(legacy, name)
      const target = t.part('read-aloud', name)
      const bytes = readFileSync(source)
      const before = contents(t.folder)
      await openSettings()
      await t.test('旧结构：以后再说保持原样，开始可以回来转换', async () => {
        await dialogText(question)
        await pressWords(dialog, '以后再说')
        await t.gone(dialog)
        await t.folderPage()
        const status = '[data-folder-status="folderOlder"]'
        await t.shown(status)
        assert.equal(await t.text(status), '资料库仍使用旧结构。')
        await t.pass()
        assert.deepEqual(contents(t.folder), before)
        await pressWords('[data-folder-page]', '开始')
        await dialogText(question)
        await pressWords(dialog, '开始')
        await t.until('layout 2', async () => (await t.status()).state === 'ours')
        assert.deepEqual(JSON.parse(readFileSync(t.part('vault.json'), 'utf8')), {
          layout: 2,
          library
        })
        await t.until('copied audio bytes', () => existsSync(target))
        assert.deepEqual(readFileSync(target), bytes)
        assert.deepEqual(readFileSync(source), bytes)
      })
      await t.test('删除旧文件：计数、确认提示、取消与执行', async () => {
        await t.until(count, async () => (await t.text('[data-folder-page]')).includes(count))
        await pressWords('[data-folder-page]', '删除旧文件')
        await dialogText(warning)
        await pressWords(dialog, '取消')
        await t.gone(dialog)
        await t.pass()
        assert.deepEqual(readFileSync(source), bytes)
        assert.deepEqual(readFileSync(target), bytes)
        assert.ok((await t.text('[data-folder-page]')).includes(count))
        await pressWords('[data-folder-page]', '删除旧文件')
        await dialogText(warning)
        await pressWords(dialog, '删除旧文件')
        await t.until('the former file was taken', () => !existsSync(source))
        await t.until(
          'the released count is gone',
          async () => !(await t.text('[data-folder-page]')).includes(count)
        )
        assert.deepEqual(readFileSync(target), bytes)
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
        assert.equal(binding(t.root).library, library)
      })
      t.quit()
    }
  }
}
