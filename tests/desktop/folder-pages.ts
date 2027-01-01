import { ipcMain, webContents } from 'electron'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync
} from 'node:fs'
import fsPromises from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import type { Tools } from './folder-entry'
import { homeOf, logFile } from '../../src/main/folder/layout'
import { writeFileSync } from './ui'
import {
  AGAIN,
  DELETED,
  LOCALES,
  OPENS_LATER,
  RECORDING,
  RESULT,
  closingQuestion,
  means,
  saidIn,
  type Locale
} from './patterns'

// One folder (0136), F8: what the review of step 1 found on the pages (W1, W2, W7, W10, W11, C2,
// C5 to C8), and the review of its tests (V2, V3, V11 to V17). scripts/smoke.ts (verifyFolderPages)
// starts one phase after another; those that end in -a and -b run at once, where one computer
// changes what the other shows. Test-only.

const LOOKING = '正在检查所选文件夹…'
// `assistantHistoryNotSaved`: the one notice for it (decision 15.2).
const NOT_SAVED = '这段对话没能保存到本机记录（可能太长或文件不可用），对话本身不受影响。'
// `assistantConversationFull`: stands beside it when the conversation is full.
const FULL = '这段对话已满。请开始新对话。'
// `aiErrorAttachmentMissing`: a content that a question needs is not to be had (decision 16.3).
const FILE_GONE = '附件已经不在了，请重新上传后再发送。'
// `exampleResolveBeforeRegenerate`: a card waits, so no answer is made anew.
const CARD_FIRST = '先保存或取消确认卡片，再重新生成。'
// `library-other`: what the page of the material says of the folder of another library.
const OTHER_LIBRARY = '这个文件夹已经属于另一个资料库'
// `assistantHistoryUnavailable`: the list of the conversations cannot be read.
const NO_LIST = '对话记录暂时读不出来。'
// `chatCurrentExcluded`: what the question about clearing the history says.
const NOT_INCLUDED = '不包含当前对话'
const GONE = '这篇笔记已被永久删除。文字还在这里，可以复制。'
const pdf = path.join('第一课', '课本.pdf')
const NEW_BOOK = '第三课/新书.pdf'
const LATE_BOOK = '第三课/晚到的书.pdf'
const MORE_BOOKS = ['第三课/又一本.pdf', '第三课/再一本.pdf']

// A reply that comes when the test lets it. The program did its part before.
function gate() {
  let release!: () => void
  const opened = new Promise<void>((resolve) => (release = resolve))
  return { opened, release }
}

export function pagePhases(t: Tools): Record<string, () => Promise<void>> {
  const { root, folder, part, tell, hear, until, delay, js, q, has, text, value } = t
  // A case of F13 has to look at the page at its end (`ends`).
  let looked = false
  const test = (name: string, run: () => Promise<void>) =>
    t.test(name, async () => {
      looked = false
      await run()
      if (name.startsWith('F13:')) assert.ok(looked, 'the test looks at every round at its end')
    })
  const { shown, gone, press, type, write, open, quit, pass, status, sha, plain, openai } = t

  // --- the database of this computer -------------------------------------------------

  const choice = (): { root: string | null; library: string } =>
    JSON.parse(readFileSync(path.join(root, 'folder.json'), 'utf8'))
  const databaseFile = () => {
    const { library } = choice()
    return path.join(root, 'data', 'libraries', library, 'library.sqlite')
  }
  function database<T>(work: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(databaseFile())
    try {
      db.exec('PRAGMA busy_timeout = 5000')
      return work(db)
    } finally {
      db.close()
    }
  }
  // A real refusal of SQLite, in the thread of the program and at this statement only.
  const refuse = (on: string, when = '1') =>
    database((db) =>
      db.exec(
        `DROP TRIGGER IF EXISTS test_refuses; CREATE TRIGGER test_refuses BEFORE ${on} WHEN ${when} BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`
      )
    )
  const allow = () => database((db) => db.exec('DROP TRIGGER IF EXISTS test_refuses'))
  const bodies = () =>
    database((db) =>
      db
        .prepare('SELECT body_json FROM notes WHERE purged = 0')
        .all()
        .map((row) => String(row.body_json))
        .join('\n')
    )

  // --- files of another computer -----------------------------------------------------

  // Texts that several computers saved at once, each going out from the text that stands.
  function foreignTexts(id: string, texts: readonly string[]) {
    const directory = part('notes', id)
    const [file] = readdirSync(directory).filter((name) => name.endsWith('.json'))
    const { sum: _sum, ...now } = JSON.parse(readFileSync(path.join(directory, file), 'utf8'))
    for (const [index, written] of texts.entries()) {
      const revision = randomUUID()
      const counts = Object.fromEntries(
        Object.entries({ ...now.counts, [randomUUID()]: 1 }).sort(([a], [b]) => (a < b ? -1 : 1))
      )
      const bare = JSON.stringify({
        ...now,
        counts,
        savedAt: new Date(Date.now() - 1000 * (texts.length - index)).toISOString(),
        device: randomUUID(),
        revision,
        bodyRevision: revision,
        body: plain(written)
      })
      writeFileSync(
        path.join(directory, `${sha(JSON.stringify(counts)).slice(0, 20)}.json`),
        `${bare.slice(0, -1)},"sum":"${sha(bare).slice(0, 16)}"}`
      )
    }
  }
  // What another computer writes into its log.
  function foreignLine(
    line: Record<string, unknown> & { kind: string; id: string },
    device: string = randomUUID()
  ) {
    const time = new Date().toISOString()
    const { sum: _sum, ...now } = {
      v: 1,
      format: 1,
      deleted: false,
      data: {},
      library: choice().library,
      ...line
    } as Record<string, unknown>
    const bare = JSON.stringify({ ...now, device, change: randomUUID(), time })
    const log = part(logFile(line.kind, time, device)!)
    mkdirSync(path.dirname(log), { recursive: true })
    appendFileSync(log, `${bare.slice(0, -1)},"sum":"${sha(bare).slice(0, 16)}"}\n`)
  }
  const newer = (kind: string, id: string) =>
    foreignLine({ kind, id, format: 99, data: { written: 'by a newer program' } })
  // The records of this file as they lie in the folder.
  function linesOf(kind: string, name: string) {
    const records = part(homeOf(kind)!)
    return readdirSync(records, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.jsonl'))
      .flatMap((name) => readFileSync(path.join(records, name), 'utf8').split('\n'))
      .filter((line) => line.includes(`"kind":"${kind}"`) && line.includes(name))
      .map((line) => JSON.parse(line))
  }
  // Deleted there.
  function deletedElsewhere(kind: string, name: string) {
    const lines = linesOf(kind, name)
    assert.equal(new Set(lines.map(({ id }) => id)).size, 1, `one record of ${kind}, ${name}`)
    foreignLine({ ...lines[0], deleted: true })
  }

  // --- replies -----------------------------------------------------------------------

  // What happens to the replies of a channel, one after another; the request itself goes its way.
  // Called before the program registers its handlers. `seen` hears each of them with its request, `asks`
  // each request.
  function replies(
    wanted: string,
    seen: (reply: never, input: never) => void = () => undefined,
    asks: (input: never) => void = () => undefined
  ) {
    const plans: ((reply: unknown) => Promise<unknown>)[] = []
    const handle = ipcMain.handle.bind(ipcMain)
    ipcMain.handle = (channel, listener) =>
      handle(
        channel,
        channel !== wanted
          ? listener
          : async (event, ...args) => {
              asks(args[0] as never)
              const reply = await listener(event, ...args)
              seen(reply as never, args[0] as never)
              const plan = plans.shift()
              return plan ? plan(reply) : reply
            }
      )
    return plans
  }
  // The answers that the page hands over, try after try. What was given stands in the facts:
  // scripts/smoke.ts looks for exactly these in the database after the end.
  interface Try {
    readonly requestId: string
    readonly sessionId: string
    readonly rating: number
  }
  function submissions() {
    const tries: Try[] = []
    const plans = replies('review:submit', undefined, (input: Try) => void tries.push(input))
    const given: unknown[] = []
    const rate = async (word: string, kind: 'recognition' | 'recall', rating: number) => {
      const first = tries.length
      await press(`[data-review-rate="${rating}"]`)
      await until('the answer is handed over', () => tries.length > first)
      const { requestId, sessionId } = tries[first]
      given.push({ word, kind, rating, requestId })
      t.facts.answers = given
      return {
        sessionId,
        // "A new try has the same request id and counts once."
        triedAgain() {
          const all = tries.slice(first).map((one) => `${one.rating} ${one.requestId}`)
          assert.ok(all.length > 1, 'it was tried again')
          assert.deepEqual([...new Set(all)], [`${rating} ${requestId}`], 'the same answer')
        }
      }
    }
    return { plans, rate }
  }
  // X1: the sessions of the review that have begun.
  function sessions() {
    const begun: string[] = []
    replies('review:begin', (reply: { ok: boolean; sessionId: string }) => {
      if (reply.ok) begun.push(reply.sessionId)
    })
    return begun
  }

  // --- calls to the disk -------------------------------------------------------------

  // From `hold` on no call of the main process into this folder comes back before the test lets it,
  // as in tests/folder-app-late.test.ts: well, or with an error of the drive.
  function drive() {
    const names = ['readdir', 'opendir', 'readFile', 'open', 'stat', 'lstat', 'access'] as const
    const held: ((error?: Error) => void)[] = []
    let slow = ''
    for (const name of names) {
      const real = fsPromises[name] as (...args: unknown[]) => Promise<unknown>
      const waits = async (...args: unknown[]) => {
        if (slow && !path.relative(slow, String(args[0])).startsWith('..'))
          await new Promise<void>((resolve, reject) =>
            held.push((error) => (error ? reject(error) : resolve()))
          )
        return real(...args)
      }
      Object.assign(fsPromises, { [name]: waits })
    }
    return {
      hold: (directory: string) => void (slow = directory),
      // Only what is out stays out.
      async out() {
        await until('the second look is out', () => held.length > 0)
        slow = ''
      },
      comeBack(how: 'well' | 'with an error') {
        slow = ''
        const error = Object.assign(new Error('EIO: the drive (test)'), { code: 'EIO' })
        for (const end of held.splice(0)) end(how === 'well' ? undefined : error)
      }
    }
  }

  // --- the pages ---------------------------------------------------------------------

  const visible = (): Promise<string> => js('document.body.innerText')
  // The user can click into it: in sight, under nothing else, not disabled, and it takes the focus.
  async function canBeUsed(selector: string) {
    const at = q(selector)
    const seen = await js(
      `(() => { const at=${at}; at.scrollIntoView({ block: 'center' }); const r=at.getBoundingClientRect(); const top=document.elementFromPoint(r.x + r.width/2, r.y + Math.min(r.height/2, 12)); return { shown: at.checkVisibility({ opacityProperty: true, visibilityProperty: true }), large: r.width > 20 && r.height > 8, free: !!top && at.contains(top), disabled: !!at.disabled } })()`
    )
    assert.deepEqual(seen, { shown: true, large: true, free: true, disabled: false }, selector)
    await js(`getSelection().removeAllRanges(); ${at}.blur(); ${at}.focus()`)
    assert.ok(await js(`${at} === document.activeElement`), 'it takes the focus')
  }
  // The user can take the text along: it is in sight, all of it can be selected with the command
  // of the menu, and the page's own copying gives it: a page that prevents it and gives nothing
  // gives nothing here either. That goes into a clipboard of the test: the
  // one of the user stays as it is.
  async function copied(selector: string): Promise<string> {
    const at = q(selector)
    assert.ok(await has(selector), `the text is there to be copied: ${selector}`)
    await canBeUsed(selector)
    t.window().webContents.selectAll()
    await delay(150)
    return js(
      `(() => { const at=${at}; const own = 'selectionStart' in at ? at.value.slice(at.selectionStart, at.selectionEnd) : getSelection().toString(); const data = new DataTransfer(); const goesOn = at.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true })); return data.getData('text/plain') || (goesOn ? own : '') })()`
    )
  }
  // What the real use case answers to a change of a note, asked past the page.
  async function noteRefusal(useCase: string, input: Record<string, unknown>) {
    const { libraryId } = await js('window.notes.status()')
    const request = {
      ...{ contractVersion: 1, libraryId, requestId: randomUUID(), useCase, useCaseVersion: 1 },
      input: { contractVersion: 1, libraryId, ...input }
    }
    const { kind, reason } = await js(`window.notes.save(${JSON.stringify(request)})`)
    return reason === undefined ? { kind } : { kind, reason }
  }
  // An addition as the card makes it, with its separator: nothing is wrong with the request.
  const append = (noteId: string, expectedRevision: string) =>
    noteRefusal('notes.append', {
      noteId,
      expectedRevision,
      bodyJson: JSON.stringify({
        schemaVersion: 1,
        document: {
          type: 'doc',
          content: [
            { type: 'horizontalRule', attrs: { blockId: randomUUID() } },
            ...JSON.parse(plain('noch einmal')).document.content
          ]
        }
      })
    })
  async function dismissTip() {
    await shown('[data-folder-message="offline"]')
    await press('[data-folder-dismiss]')
    await gone('[data-folder-notice]')
  }
  // The program may end here instead of asking: then the report says what that means.
  async function asks(name: string, lost: string, run: () => Promise<void>) {
    t.cases.push({ name, error: `AssertionError: the program closed without a question: ${lost}` })
    t.report()
    t.cases.pop()
    await test(name, run)
  }
  async function question(by: 'quit' | 'window' | (() => Promise<unknown>) = 'quit') {
    const before = t.questions.length
    t.answer(0)
    if (by === 'quit') t.app.quit()
    else if (by === 'window') t.window().close()
    else await by()
    await until('the question at closing', () => t.questions.length > before, 9000)
    await until('the pages take typing again', () => js('document.body.inert === false'))
    await delay(300)
    assert.equal(t.questions.length, before + 1, 'asked once')
    const asked = t.questions.at(-1)!
    assert.deepEqual([asked.cancelId, asked.defaultId], [0, 0], 'to stay is what Escape does')
    return asked
  }
  // The program may change the folder instead of saying that something would be lost. Then it is
  // over with this phase: the report says what that means, and nothing else is asked of it.
  let changed = false
  const relaunch = () => {
    changed = true
    t.facts.relaunched = true
  }
  async function stopsChange(name: string, lost: string) {
    if (changed) return
    const error = `AssertionError: the folder was changed without a word: ${lost}`
    t.cases.push({ name, error })
    t.report()
    t.cases.pop()
    // The library in use: as the choice is written, as the program says it and for its pages.
    const inUse = async () => {
      const { root: at, library } = await status()
      const { libraryId } = await js('window.notes.status()')
      return {
        at,
        library,
        libraryId,
        choice: readFileSync(path.join(root, 'folder.json'), 'utf8')
      }
    }
    await test(name, async () => {
      const before = await inUse()
      assert.deepEqual([before.at, before.libraryId], [folder, before.library])
      await t.folderPage()
      await press('[data-folder-choose]')
      await shown('[data-folder-offer="start-or-wait"] [data-folder-start]')
      await press('[data-folder-start]')
      await until(
        'the warning',
        async () => {
          if (changed || t.window().isDestroyed()) throw new Error(error)
          return has('[data-folder-warning="start"] ~ * [data-folder-lose]')
        },
        9000
      )
      assert.deepEqual(await inUse(), before, 'the present library stays in use')
      await press('[data-folder-cancel]')
      await gone('[data-folder-offer]')
      assert.deepEqual(await inUse(), before, 'and so it is afterwards')
    })
    if (t.window().isDestroyed()) changed = true
  }
  // The same, and nothing is in its way. The program ends then: its report is written before.
  async function changeGoesThrough() {
    // Where the first attempt was stopped the folder may have its library by now.
    const go = '[data-folder-start], [data-folder-open]'
    await t.folderPage()
    await press('[data-folder-choose]')
    await shown(go)
    t.facts.questions = t.questions.length
    t.answer(1)
    t.report()
    await press(go)
  }
  async function language(locale: string) {
    await press('[data-settings-language]')
    await shown(`[data-language-option="${locale}"]`)
    await press(`[data-language-option="${locale}"]`)
    await until('the language', () => js(`document.documentElement.lang === '${locale}'`))
  }
  async function reviewPage() {
    await press('[data-study-page="japanese/vocabulary"]')
    await shown('[data-words-tab="review"]')
    await press('[data-words-tab="review"]')
    await shown('[data-review]')
  }
  async function review(kind: 'recognition' | 'recall' = 'recognition') {
    await reviewPage()
    // The counts come later and move the buttons: a click on the way there hits nothing.
    await until('the counts', () => has('[data-review-start]:not(:disabled)'))
    await press(`[data-review-kind="${kind}"]`)
    await until('the kind', () => has(`[data-review-kind="${kind}"][aria-pressed="true"]`))
    await until('the review', () => has('[data-review-start]:not(:disabled)'))
    await press('[data-review-start]')
  }
  async function reveal() {
    await until('a word', () => has('[data-review-reveal]:not(:disabled)'))
    await press('[data-review-reveal]')
    await until('its answer', () => has('[data-review-rate="3"]:not(:disabled)'))
    return text('[data-review-headword]')
  }
  const answers = () =>
    database((db) => Number(db.prepare('SELECT count(*) AS n FROM review_events').get()!.n))
  // The user looks something up in the meantime.
  async function leave() {
    await press('[data-dictionary-navigation]')
    await gone('[data-review]')
    await shown('[data-dictionary-search]')
  }
  // Decision 8.1: "The page shows what is held when it is opened again."
  async function heldAnswer(word: string) {
    await reviewPage()
    await until('the held answer', async () => {
      return (await has('[data-review-retry]')) && (await has('[data-review-problem]'))
    })
    assert.ok((await text('[data-review]')).includes(word), `it says which word: ${word}`)
    assert.doesNotMatch(await text('[data-review-problem]'), DELETED)
  }

  // An answer that is let go: not on the page any more, and the next review can begin.
  async function letGo() {
    await leave()
    await reviewPage()
    await delay(500)
    assert.equal(await has('[data-review-retry]'), false)
    await until('the next review', () => has('[data-review-start]:not(:disabled)'))
  }

  // --- the assistant -----------------------------------------------------------------

  const INPUT = '[data-assistant-input]'
  const CARD_TEXT = '[data-note-card-section] textarea'
  // The question about a text that would go: the first button keeps it, the last throws it away.
  const ASKED = '[role="alertdialog"][data-state="open"]'
  // It is answered, and has left the page: until then it takes the clicks that are meant for this.
  async function answerAsked(button: 'first' | 'last') {
    // It comes with a movement: a click is for the place where the button stands at the end.
    await until('the question stands still', () =>
      js(`!${q(ASKED)}?.getAnimations({ subtree: true }).some((at) => at.playState === 'running')`)
    )
    await press(`${ASKED} button${button === 'last' ? ':last-of-type' : ''}`)
    await until('the page without the question', () =>
      js(
        `!document.querySelector('[role="alertdialog"], [data-slot="alert-dialog-overlay"]') && getComputedStyle(document.body).pointerEvents !== 'none'`
      )
    )
  }
  const messages = (): Promise<string> =>
    js(
      `[...document.querySelectorAll('[data-assistant-message]')].map((at) => at.textContent).join('\\n')`
    )
  // Question and answer in their order, without the cards that stand on them.
  const rounds = (): Promise<string[]> =>
    js(
      `[...document.querySelectorAll('[data-assistant-message]')].map((at) => { const bare = at.cloneNode(true); for (const card of bare.querySelectorAll('[id^="assistant-card-"], textarea')) card.remove(); return bare.textContent })`
    )
  // F13: "at the end of each every round that no save has left out is there once, in its order, and what
  // the user has typed since, in the field and on a card, is as it was typed." Questions and answers follow
  // each other in the list.
  async function ends(expected: string[], typed: { field?: string; card?: string } = {}) {
    const now = await rounds()
    const page = now.join(' | ')
    assert.equal(now.length, expected.length, page)
    for (const [at, what] of expected.entries()) assert.ok(what && now[at].includes(what), page)
    assert.equal(await value(INPUT), typed.field ?? '', 'the field')
    assert.equal(await has(CARD_TEXT), typed.card !== undefined, 'a card with a text')
    if (typed.card !== undefined) assert.equal(await value(CARD_TEXT), typed.card, 'the card')
    looked = true
  }
  // Each case begins with it, also after one that failed and left the panel closed.
  async function newConversation() {
    await t.assistant()
    // It takes no click for the moment in which a saved conversation is still being opened.
    await until('a new conversation', async () => {
      await press('[data-assistant-new]')
      await delay(300)
      if (await has(ASKED)) await answerAsked('last')
      return !(await messages())
    })
    await shown(INPUT)
    await type(INPUT, '')
    await removeFiles()
  }
  async function openConversation(title: string) {
    const chat = await until('the saved conversation', async () => {
      const { chats } = await js('window.chats.list()')
      return chats.find((one: { title: string }) => one.title === title)
    })
    const opens = `[data-assistant-history-item="${chat.id}"] [data-assistant-history-open]`
    if (!(await has('[data-assistant-history]'))) await press('[data-assistant-history-toggle]')
    await shown(opens)
    await press(opens)
  }

  // The files of the next question, known by their content: "a file for the next question stays".
  const picture = (end: string) =>
    `iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42${end}AAAABJRU5ErkJggg==`
  const [mine, its] = [picture('mNk+M9QDwADhgGAWjR9aw'), picture('mP8z8BQDwAEhQGAhKmMIQ')]
  const FILES = '[data-assistant-draft-attachments]'
  const attached = '[data-assistant-draft-attachments="1"]'
  const filesWaiting = async () =>
    Number(await js(`${q(FILES)}?.dataset.assistantDraftAttachments ?? 0`))
  // A file from the clipboard: it is nowhere else. It goes into the field that the user can use now.
  const image = (png: string) =>
    `new File([Uint8Array.from(atob('${png}'), (one) => one.charCodeAt(0))], 'bild.png', { type: 'image/png' })`
  async function paste(file: string) {
    await canBeUsed(INPUT)
    await js(
      `(() => { const data = new DataTransfer(); data.items.add(${file}); ${q(INPUT)}.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); return true })()`
    )
  }
  const stands = (count: number) =>
    until('the file is attached', async () => (await filesWaiting()) === count)
  async function attach(png: string) {
    const before = await filesWaiting()
    await paste(image(png))
    await stands(before + 1)
  }
  // Decision 16.4: "A file on its way is shown", from the paste until the main process has answered.
  const COMING = '[data-assistant-draft-coming]'
  const filesComing = async () =>
    Number(await js(`${q(COMING)}?.dataset.assistantDraftComing ?? 0`))
  // The answer to the next file is late: the main process has it, and the page does not know it.
  function late(plans: ReturnType<typeof replies>) {
    const { opened, release } = gate()
    const state = { id: '', release }
    plans.push(async (reply) => {
      const { added } = reply as { added: { id: string }[] }
      state.id = added[0]?.id ?? 'refused'
      await opened
      return reply
    })
    return state
  }
  // The user takes them away again.
  async function removeFiles() {
    for (let left = await filesWaiting(); left; left = await filesWaiting()) {
      const REMOVE = '[data-assistant-file-remove]'
      if (!(await has(REMOVE))) await press(FILES)
      await shown(REMOVE)
      await press(REMOVE)
      await until('one less', async () => (await filesWaiting()) < left)
    }
    await delay(300)
  }
  // Sends what stands there, with this question or with the one that is written already, and says
  // which of the two pictures went along (also with what the conversation has said before).
  let sendings = 0
  async function sends(question?: string) {
    const went = goesAlong()
    const reply = `看到了图片${++sendings}。`
    openai.chat.toolSteps = [{ text: reply }]
    if (question !== undefined) {
      await type(INPUT, '')
      await write(INPUT, question)
    }
    await press('[data-assistant-send]')
    await until(`it is answered: ${question ?? 'what stood there'}`, async () =>
      (await messages()).includes(reply)
    )
    return went()
  }
  // The answer to the last sending, or to one before it.
  const lately = (back = 0) => `看到了图片${sendings - back}。`
  // What stands in the place of an answer that was stopped before it began.
  const STOPPED = '已停止'
  // Which of the two pictures the requests from now on carry.
  function goesAlong() {
    const before = openai.requests.length
    return () => {
      const bodies = openai.requests.slice(before).map(({ body }) => body)
      assert.ok(bodies.length > 0, 'something was sent')
      return {
        mine: bodies.some((body) => body.includes(mine)),
        its: bodies.some((body) => body.includes(its))
      }
    }
  }
  const ANEW = '[data-assistant-regenerate]'
  const canBeAnew = () => until('its end', () => has(`${ANEW}:not(:disabled)`))
  // The last answer is made anew, in the same conversation.
  async function anew(answer: string) {
    await canBeAnew()
    const went = goesAlong()
    openai.chat.toolSteps = [{ text: answer }]
    await press(ANEW)
    await until('the new answer', async () => (await messages()).includes(answer))
    await canBeAnew()
    return went()
  }

  // The conversations on the disk, and what refuses to save them: a real refusal of SQLite.
  const REFUSED = '不能保存'
  const chats = (sql: string) => {
    const db = new DatabaseSync(path.join(root, 'assistant', 'chats.sqlite'))
    try {
      db.exec(`PRAGMA busy_timeout = 5000; DROP TRIGGER IF EXISTS test_refuses; ${sql}`)
    } finally {
      db.close()
    }
  }
  const refuseChats = () =>
    chats(
      `CREATE TRIGGER test_refuses BEFORE INSERT ON chats WHEN NEW.items_json LIKE '%${REFUSED}%' BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`
    )
  // The conversation as it is stored, by its first question.
  const stored = async (title: string): Promise<string> => {
    const { chats: kept } = await js('window.chats.list()')
    const chat = kept.find((one: { title: string }) => one.title === title)
    if (!chat) return ''
    // Past the replies of this test.
    const db = new DatabaseSync(path.join(root, 'assistant', 'chats.sqlite'), {
      readOnly: true
    })
    try {
      return String(
        db.prepare('SELECT items_json FROM chats WHERE id = ?').get(chat.id)?.items_json
      )
    } finally {
      db.close()
    }
  }
  // Its questions and answers, as they are stored.
  const storedRounds = async (title: string): Promise<string[]> =>
    JSON.parse(await stored(title)).map((one: { content: string }) => one.content)
  // The contents of the files that are stored with it.
  const storedFiles = async (title: string): Promise<string[]> => {
    const { chats: kept } = await js('window.chats.list()')
    const chat = kept.find((one: { title: string }) => one.title === title)
    const db = new DatabaseSync(path.join(root, 'assistant', 'chats.sqlite'), { readOnly: true })
    try {
      return db
        .prepare('SELECT content FROM attachments WHERE chat_id = ? ORDER BY rowid')
        .all(chat?.id ?? '')
        .map((row) => Buffer.from(row.content as Uint8Array).toString('base64'))
    } finally {
      db.close()
    }
  }
  // They are lost there: what the limits of the store do, which no test can fill.
  const losesFiles = async (title: string) => {
    const { chats: kept } = await js('window.chats.list()')
    const { id } = kept.find((one: { title: string }) => one.title === title)
    chats(`DELETE FROM attachments WHERE chat_id = '${id}'`)
  }
  const missing = '[data-assistant-message] [data-missing]'
  const isStored = (title: string, what: string) =>
    until(`"${what}" is stored`, async () => (await stored(title)).includes(what), 6000)
  const backToThePage = async () => {
    if (await has('[data-assistant-history]')) await press('[data-assistant-history-toggle]')
    await shown(INPUT)
  }
  // Holds the next reply of a channel.
  function hold(plans: ReturnType<typeof replies>) {
    const { opened, release } = gate()
    const state = { out: false, release }
    plans.push(async (reply) => {
      state.out = true
      await opened
      return reply
    })
    return state
  }
  // "Send in a new conversation" is chosen, and the question of the program has gone.
  const sendsInANewOne = async (answer: string, by = '[data-assistant-send]') => {
    await press(by)
    const begins = '[data-assistant-history-transfer-new]'
    await until('the choice', () =>
      js(
        `(() => { const at=${q(begins)}; if (!at) return false; const r=at.getBoundingClientRect(); return !!document.elementFromPoint(r.x + r.width/2, r.y + r.height/2)?.closest('${begins}') })()`
      )
    )
    openai.chat.toolSteps = [{ text: answer }]
    await press(begins)
    await gone(begins)
    await delay(300)
  }
  const service = async (mode: 'api' | 'chatgpt') => {
    if (await has('[data-assistant-close]')) await press('[data-assistant-close]')
    await gone('[data-assistant-panel]')
    await js(`window.ai.setMode('${mode}')`)
    await t.assistant()
  }

  // --- recordings --------------------------------------------------------------------

  const attempts = () =>
    database((db) =>
      db
        .prepare('SELECT id, status, source_json FROM speaking_attempts ORDER BY created_at')
        .all()
        .map(({ id, status, source_json }) => ({
          id: String(id),
          status: String(status),
          source: source_json !== null
        }))
    )
  const waitingRecordings = (library: string) =>
    path.join(root, 'data', 'speech', library, 'recordings')
  const recording = (id: string) => {
    const { root: selected, library } = choice()
    const name = `${id}.wav`
    const files = [path.join(waitingRecordings(library), name)]
    if (selected) files.push(path.join(selected, 'Lingo Craft', 'recordings', name))
    // These attempts have no Keep change. With no selected folder they can only wait locally.
    return Math.max(
      ...files.map((file) => {
        const entry = statSync(file, { throwIfNoEntry: false })
        return entry?.isFile() ? entry.size : 0
      })
    )
  }
  const PANEL = '[data-speaking-panel]'
  const key = () =>
    js(
      `window.speech.saveCredentials('azure', { key: '0123456789abcdef0123456789abcdef', region: 'japaneast' })`
    )
  async function panel(open: string) {
    await until('the practice', () => has(open))
    await press(open)
    await shown('[data-speaking-record]')
    await delay(400)
  }
  async function practise() {
    await press('[data-dictionary-navigation]')
    await shown('[data-dictionary-search]')
    await type('[data-dictionary-search]', 'たべる')
    await panel('[data-dictionary-entry="1358280"] [data-speaking-open]')
  }
  const closePanel = async () => {
    await press(`${PANEL} > button[aria-label]`)
    await gone(PANEL)
  }
  async function record() {
    await press('[data-speaking-record]')
    await until('the recording', () => has('[data-speaking-finish]'))
    await delay(1500)
  }
  // In one moment: the recording ends, and the page is left before it has the file.
  async function endAndLeave() {
    await js(
      `${q('[data-speaking-finish]')}.click(); ${q('[data-notes-navigation]')}.click(); true`
    )
    await gone('[data-speaking-record], [data-speaking-finish]')
  }
  const DISCARD = '[data-speaking-discard]'
  // The source of the recording goes while it is made: another computer deletes the material.
  async function recordWithoutSource(file: string, ...kinds: string[]) {
    const opens = `[data-open-resource="${file}"]`
    await press('[data-library-navigation-page]')
    // An earlier phase may have registered it.
    await until('the list', () => has(`${opens}, [data-register-all]:not(:disabled)`))
    if (!(await has(opens))) await press('[data-register-all]')
    await until('registered', () => has(opens))
    await pass()
    await press(opens)
    const span = `[...document.querySelectorAll('.page .textLayer span')].find((at) => at.textContent === 'Lingo page 1')`
    await until('the page of the book', () => js(`!!${span}`))
    await delay(500)
    await js(
      `(() => { const node=${span}.firstChild; const range=document.createRange(); range.setStart(node, 0); range.setEnd(node, node.length); getSelection().removeAllRanges(); getSelection().addRange(range); document.querySelector('[data-pdf-container]').dispatchEvent(new MouseEvent('mouseup', { bubbles: true })) })()`
    )
    await shown('[data-reading-language=en-US]')
    await press('[data-reading-language=en-US]')
    await panel('[data-reading-speech] [data-speaking-open]')
    await record()
    for (const kind of kinds) deletedElsewhere(kind, path.posix.basename(file))
    await pass()
    await press('[data-speaking-finish]')
    await until('it is told', () => has(`${DISCARD}, [data-speaking-notice]`))
    return opens
  }
  // Every file that is the user's, with its content.
  const treeOf = (directory: string) =>
    Object.fromEntries(
      readdirSync(directory, { recursive: true, encoding: 'utf8' })
        .sort()
        .map((name) => {
          const file = path.join(directory, name)
          const found = statSync(file)
          if (found.isDirectory()) return [name, 'a folder']
          const content = sha(readFileSync(file).toString('base64'))
          return [name, `${found.size} ${found.mtimeMs} ${content}`]
        })
    )

  // Why no new try can save an answer: what the database says, and what the page has to tell.
  interface Reason {
    readonly code: string
    happens(entryId: string, exerciseId: string): Promise<void>
    tells(told: string): boolean
  }
  const NEWER_CARD: Reason = {
    code: 'record_newer',
    async happens(_entry, exercise) {
      newer('exercise', exercise)
      await pass()
    },
    tells: (told) => told.includes(t.NEWER) && !DELETED.test(told)
  }
  const CARD_GONE: Reason = {
    code: 'not_found',
    async happens(entry) {
      assert.ok((await js(`window.words.unsave(${JSON.stringify(entry)})`)).ok)
    },
    tells: (told) => DELETED.test(told) && !told.includes(t.NEWER)
  }

  return {
    async 'pages-seed'() {
      await open()
      await test('the material of the next phases', async () => {
        await dismissTip()
        for (const title of [
          '只改标题',
          '两对版本',
          '另两对版本',
          '写着时永久删除',
          '卡片要加进去',
          '另一条'
        ])
          await t.createNote(title)
        await press('[data-dictionary-navigation]')
        await shown('[data-dictionary-install-button]')
        await press('[data-dictionary-install-button]')
        await until('the dictionary', () => has('[data-dictionary-search]'), 40_000)
        for (const [typed, word] of [
          ['たべる', '食べる'],
          ['たべもの', '食べ物'],
          ['たべほうだい', '食べ放題'],
          ['なま', '生'],
          ['てれび', 'テレビ']
        ]) {
          await type('[data-dictionary-search]', typed)
          await until('the word', () =>
            js(`${q('[data-entry-headword]')}?.textContent === ${JSON.stringify(word)}`)
          )
          await press('[data-save-word]')
          await shown('[data-save-word][aria-pressed="true"]')
        }
        await press('[data-dictionary-import]')
        await until('the dictionary to import', () => has('[data-dictionary-proposal]'))
        await press('[data-dictionary-confirm]')
        await until('the import', () => has('[data-dictionary-import-notice="done"]'))
        await pass()
        assert.equal((await status()).waiting, 0)
      })
      quit()
    },

    // The other computer. It changes while pages-b shows.
    async 'pages-a'() {
      await open()
      await test('the changes of the other computer', async () => {
        const settled = async () => {
          await pass()
          await until('nothing waits', async () => (await status()).waiting === 0)
        }
        await hear('b-title')
        const id = await t.idOf('只改标题')
        const now = await t.read(id)
        await t.saveNote('notes.update', {
          noteId: id,
          changes: { body: { expectedRevision: now.bodyRevision, json: plain('甲改过的正文。') } }
        })
        await settled()
        tell('a-body')
        await hear('b-done')
      })
      quit()
    },
    async 'pages-gone-a'() {
      await open()
      await test('a note is deleted for good on the other computer', async () => {
        await hear('b-typing')
        await t.forGood('写着时永久删除')
        tell('a-deleted')
      })
      quit()
    },
    async 'pages-card-a'() {
      await open()
      let target = ''
      await test('the target of a card is deleted for good on the other computer', async () => {
        await hear('b-card')
        target = await t.idOf('卡片要加进去')
        await t.forGood('卡片要加进去')
        tell('a-deleted-target')
      })
      await test('C6: an addition to such a note is refused with the deletion as its reason', async () => {
        const id = await t.idOf('另一条')
        const { revision } = await t.read(id)
        assert.deepEqual(await append(id, revision), { kind: 'committed' }, 'the counterpart')
        assert.deepEqual(await append(target, revision), {
          kind: 'not_committed',
          reason: 'note_not_found'
        })
      })
      quit()
    },
    async 'pages-style-a'() {
      await open()
      await test('the last dictionary is deleted for good on the other computer', async () => {
        await hear('b-look')
        const list = await js('window.dictionary.imported()')
        const [{ id: dictionary }] = list.dictionaries ?? list
        assert.ok((await js(`window.dictionary.change({ kind: 'trash', id: '${dictionary}' })`)).ok)
        assert.ok((await js(`window.dictionary.purge('${dictionary}')`)).ok)
        await pass()
        assert.equal((await status()).waiting, 0)
        tell('a-deleted-dictionary')
      })
      quit()
    },

    async 'pages-b'() {
      await open()
      await dismissTip()
      await pass()

      await test('W10: one click marks one of two pairs of a note as read, in the notice and with the note', async () => {
        const [first, second] = [await t.idOf('两对版本'), await t.idOf('另两对版本')]
        for (const id of [first, second])
          foreignTexts(id, ['第一台写的。', '第二台写的。', '第三台写的。'])
        await pass()
        const all = [...(await unreadPairs(first)), ...(await unreadPairs(second))]
        assert.equal(new Set(all).size, 4, 'three texts of one note make two pairs')
        const unread = async () => [...(await unreadPairs(first)), ...(await unreadPairs(second))]
        await press('[data-notes-navigation]')
        const told = await noticedPair()
        await press(`[data-note-pair="${told}"] [data-note-seen]`)
        await until('the click is taken', async () => !(await unread()).includes(told))
        const rest = all.filter((pair) => pair !== told)
        assert.deepEqual((await unread()).sort(), [...rest].sort(), 'only this pair is read')
        t.facts.pairs = rest

        // The other note: its details name each pair by itself.
        const other = (await unreadPairs(first)).length === 2 ? first : second
        await openById(other)
        const [pair] = await unreadPairs(other)
        await press(conflictSeen(pair))
        await until('the click is taken', async () => !(await unread()).includes(pair))
        const left = rest.filter((one) => one !== pair)
        assert.deepEqual((await unread()).sort(), [...left].sort(), 'only this pair is read')
        t.facts.pairs = left
        assert.ok(left.includes(await noticedPair()), 'the notice goes on with one of the others')
      })

      let inConflict = false
      await test('W2: the title saved over a new text nobody has seen here, then the text edited: both are there', async () => {
        const id = await t.openNote('只改标题')
        // Of this note alone: other notes have pairs and notices of their own.
        const pairs = async (): Promise<{ noteId: string; copyId: string }[]> =>
          (await js(`window.notes.details(${JSON.stringify(id)})`)).conflicts
        const stored = async () => {
          const ids = new Set([
            id,
            ...(await pairs()).flatMap((pair) => [pair.noteId, pair.copyId])
          ])
          const found = await Promise.all([...ids].map((one) => t.read(one)))
          return found.map((note) => note?.bodyJson ?? '').join('\n')
        }
        assert.deepEqual(await pairs(), [], 'it has one text so far')
        await js(`${q(t.TITLE)}.focus()`)
        tell('b-title')
        await hear('a-body')
        await pass()
        assert.ok(!(await text(t.BODY)).includes('甲改过的正文。'), 'not replaced under the cursor')
        await write(t.TITLE, '，乙改的标题')
        await until(
          'the title is saved',
          async () =>
            /乙改的标题/.test((await t.read(id)).title) &&
            (await has('[data-note-save-state="saved"]'))
        )
        await write(t.BODY, '乙接着写。')
        await until('the save is told', () =>
          js(
            `['saved','conflict','failed'].includes(${q('[data-note-save-state]')}?.dataset.noteSaveState)`
          )
        )
        await delay(1500)
        assert.ok(
          (await stored()).includes('甲改过的正文。'),
          'the text of the other computer is covered by a text whose writer has not seen it'
        )
        assert.equal(await has(`[data-note-id="${id}"][aria-current="true"]`), true)
        inConflict = await has('[data-note-save-state="conflict"]')
        assert.ok(
          (await stored()).includes('乙接着写。') ||
            (inConflict && (await text(t.BODY)).includes('乙接着写。')),
          'what was typed here is there'
        )
        assert.ok(inConflict || (await pairs()).length, 'the two versions of this note are told')
      })
      tell('b-done')
      // As long as it is a draft on the page only.
      if (inConflict)
        await asks(
          'W2: such a text in conflict stops the closing, and is still there',
          'the text typed here is lost',
          async () => {
            await question('window')
            assert.equal(await has('[data-note-save-state="conflict"]'), true)
            assert.match(await copied(t.BODY), /乙接着写。/)
            // The notice of the note is where the user takes the latest text instead.
            await press('[data-note-editor] [role="alert"] button')
            await until('the latest text', async () =>
              (await text(t.BODY)).includes('甲改过的正文。')
            )
          }
        )
      t.answer(1)
      quit()
    },

    // Each draft by itself: nothing else here holds the closing that is asked about at its end.
    async 'pages-gone-b'() {
      await open()
      await pass()
      await test('C6: a note deleted for good elsewhere while typing: said so, no new try, and copied', async () => {
        const id = await t.openNote('写着时永久删除')
        await js(`${q(t.BODY)}.focus()`)
        tell('b-typing')
        await hear('a-deleted')
        await pass()
        await write(t.BODY, '乙写的，还没有保存。')
        await shown('[data-note-error="note_not_found"]')
        // The page names the reason that the use case gives.
        const expectedRevision = randomUUID()
        assert.deepEqual(
          await noteRefusal('notes.update', {
            noteId: id,
            changes: { body: { expectedRevision, json: plain('noch einmal') } }
          }),
          { kind: 'not_committed', reason: 'note_not_found' }
        )
        assert.equal(await text('[data-note-error]'), GONE)
        assert.equal(await has('[data-note-retry]'), false)
        assert.doesNotMatch(await text('[data-note-editor]'), AGAIN)
        assert.match(await copied(t.BODY), /乙写的，还没有保存。/)
      })
      await test('C6: such a note, when it is left: the text stays, and no new try is offered', async () => {
        const other = await t.idOf('另一条')
        await press(`[data-note-id="${other}"]`)
        await shown('[data-note-navigation-blocked]')
        assert.match(await text(t.BODY), /乙写的，还没有保存。/)
        assert.doesNotMatch(await text('[data-note-navigation-blocked]'), AGAIN)
        assert.equal(await text('[data-note-error]'), GONE, 'it goes on saying why')
      })
      await asks(
        'C6: such a note on another page and back, and a closing asks',
        'the text is lost',
        async () => {
          await press('[data-settings-theme]')
          await press('[data-notes-navigation]')
          await shown('[data-note-error="note_not_found"]')
          assert.match(await copied(t.BODY), /乙写的，还没有保存。/)
          await question('window')
          assert.match(await copied(t.BODY), /乙写的，还没有保存。/)
        }
      )
      t.answer(1)
      quit()
    },

    async 'pages-card-b'() {
      await open()
      await pass()
      const field = '[data-note-card-section] textarea'
      const typed = '助手要加的，用户改过。'
      await test('C6: a card that was to add to a note deleted for good elsewhere: said so, no new try, and copied', async () => {
        await t.signIn()
        await t.assistant()
        const target = await t.idOf('卡片要加进去')
        await t.ask('加到这条笔记里', [
          {
            calls: [
              {
                name: 'propose_note',
                args: { title: '卡片要加进去', text: '助手要加的。', noteId: target }
              }
            ]
          },
          { text: '等你确认。' }
        ])
        await shown(field)
        await until('the card is ready', () => has('[data-note-card-confirm]:not(:disabled)'))
        await type(field, typed)
        assert.equal(await copied(field), typed, 'the counterpart')
        tell('b-card')
        await hear('a-deleted-target')
        await pass()
        if (await has('[data-note-card-confirm]:not(:disabled)')) {
          await press('[data-note-card-confirm]')
          await until('the refusal', () =>
            js(`!['pending','saving'].includes(${q('[data-note-card]')}.dataset.noteCardPhase)`)
          )
        }
        const card = await text('[data-note-card]')
        assert.doesNotMatch(card, AGAIN)
        assert.match(card, DELETED, 'it says why')
        assert.equal(await has('[data-note-card-confirm]:not(:disabled)'), false)
        assert.equal(await copied(field), typed)
        // The same reason here, where the deletion came from the other computer.
        assert.deepEqual(await append(target, randomUUID()), {
          kind: 'not_committed',
          reason: 'note_not_found'
        })
      })
      await asks('C6: such a card, and a closing asks', 'the text is lost', async () => {
        await question()
        assert.equal(await copied(field), typed)
      })
      t.answer(1)
      quit()
    },

    async 'pages-style-b'() {
      await open()
      await pass()
      const style = '[data-dictionary-style-editor]'
      const css = '[data-style-css]'
      const typed = '/* 乙写的样式，还没有保存。 */'
      let before = ''
      let dictionary = ''
      let look: unknown
      await test('W1: the draft of the look of the last dictionary stays when that is deleted elsewhere', async () => {
        await press('[data-dictionary-navigation]')
        await until('the dictionary', () => has('[data-dictionary-style]'))
        await press('[data-dictionary-style]')
        await shown(style)
        await until('the look', () => has('[data-style-mode="custom"]:not(:disabled)'))
        await press('[data-style-mode="custom"]')
        await shown(css)
        await delay(400)
        await type(css, typed)
        before = await text(style)
        assert.equal(await copied(css), typed, 'the counterpart')
        const list = await js('window.dictionary.imported()')
        dictionary = (list.dictionaries ?? list)[0].id
        look = (await js(`window.dictionary.style('${dictionary}')`)).style
        tell('b-look')
        await hear('a-deleted-dictionary')
        await pass()
        await until('the list without it', async () => !(await has('[data-dictionary-shelf]')))
        await delay(500)
        assert.ok(await has(css), 'the form stays with its text')
        assert.equal(await value(css), typed)
        assert.equal(await copied(css), typed)
      })
      await test('W1: the form says that its dictionary is deleted, and offers no new try', async () => {
        assert.ok(await has(style), 'the form is still there')
        const { code } = await js(
          `window.dictionary.saveStyle('${dictionary}', ${JSON.stringify(look)}, null)`
        )
        assert.equal(code, 'not_found', 'the use case refuses it for this reason')
        if (await has('[data-style-save]:not(:disabled)')) {
          await press('[data-style-save]')
          await delay(1000)
        }
        assert.doesNotMatch(before, DELETED)
        assert.match(await text(style), DELETED)
        assert.doesNotMatch(await text(style), AGAIN)
        assert.equal(await copied(css), typed, 'the text stays also after a try')
      })
      await asks('W1: a closing asks about this draft', 'the draft is lost', async () => {
        await question()
        assert.equal(await copied(css), typed)
      })
      tell('b-ended')
      t.answer(1)
      quit()
    },

    async 'pages-unread'() {
      await open()
      await test('W10: after a restart exactly the pairs that were not read are told, and each is read by itself', async () => {
        const ids = [await t.idOf('两对版本'), await t.idOf('另两对版本')]
        const unread = async () => (await Promise.all(ids.map(unreadPairs))).flat().sort()
        const { facts } = JSON.parse(readFileSync(path.join(root, 'pages-b.json'), 'utf8'))
        const left = (facts.pairs ?? []) as string[]
        assert.equal(left.length, 2, 'one of each note was not read before the restart')
        assert.deepEqual(await unread(), [...left].sort())
        await press('[data-notes-navigation]')
        const told = await noticedPair()
        assert.ok(left.includes(told))
        await press(`[data-note-pair="${told}"] [data-note-seen]`)
        const [last] = left.filter((pair) => pair !== told)
        await until('the notice of the other pair', async () => (await noticedPair()) === last)
        assert.deepEqual(await unread(), [last])
        const owners = await Promise.all(
          ids.map(async (id) => ((await unreadPairs(id)).includes(last) ? id : null))
        )
        await openById(owners.find((id) => id !== null)!)
        await press(conflictSeen(last))
        await until('the click is taken', async () => !(await unread()).length)
        await gone('[data-note-pair]')
        await pass()
        await delay(300)
        assert.equal(await has('[data-note-pair]'), false)
      })
      quit()
    },

    // R1: "a new answer to an earlier question leaves the question that is being written."
    async 'pages-again'() {
      await open()
      await t.signIn()
      await t.assistant()
      const typed = '下一个问题，还没有发送。'
      await test('R1: the last answer is made anew: the question that is being written stays', async () => {
        await t.ask('第一个问题', [{ text: '第一个回答。' }])
        await write(INPUT, typed)
        openai.chat.toolSteps = [{ text: '重新写的回答。' }]
        await press('[data-assistant-regenerate]')
        await until('the new answer', async () => (await messages()).includes('重新写的回答。'))
        await until('its end', () => has('[data-assistant-regenerate]:not(:disabled)'))
        assert.equal(await value(INPUT), typed)
      })
      await asks('R1: and it stops the closing', 'the question is lost', async () => {
        await question('window')
        assert.equal(await value(INPUT), typed)
      })
      t.answer(1)
      quit()
    },

    // R7: "the question goes along when another conversation is opened or begun, and a card with
    // text that the user typed or changed asks before it goes with its conversation."
    async 'pages-conversations'() {
      await open()
      await t.signIn()
      await t.assistant()
      const typed = '还没有发送的问题。'
      const old = '旧的对话'
      await t.ask(old, [{ text: '旧的回答。' }])
      const goes: Record<string, () => Promise<void>> = {
        'a saved conversation is opened': () => openConversation(old),
        async 'a new conversation is begun'() {
          await until('the button', () => has('[data-assistant-new]:not(:disabled)'))
          await press('[data-assistant-new]')
        }
      }
      const wait = { text: '等你确认。' }
      const cards: Record<string, { field: string; given: string; propose(): Promise<void> }> = {
        'the card of a note': {
          field: CARD_TEXT,
          given: '助手写的。',
          propose: () =>
            t.ask('把笔记存起来', [
              {
                calls: [
                  {
                    name: 'propose_note',
                    args: { title: '提案', text: '助手写的。', noteId: null }
                  }
                ]
              },
              wait
            ])
        },
        'the card of an example': {
          field: '[data-example-item-ja="0"]',
          given: '毎晩食べる。',
          async propose() {
            const { words } = await js('window.words.list()')
            const { entryId } = words.find(
              (word: { headword: string }) => word.headword === '食べる'
            )
            const examples = [{ ja: '毎晩食べる。', reading: 'まいばんたべる。', zh: '每晚吃。' }]
            await t.ask('把例句存起来', [
              { calls: [{ name: 'propose_save_examples', args: { entryId, examples, note: '' } }] },
              wait
            ])
          }
        }
      }
      const arrived = (what: string) =>
        until('the other conversation', async () => {
          const now = await messages()
          return what === 'a new conversation is begun' ? !now : now.includes('旧的回答。')
        })
      for (const [what, go] of Object.entries(goes)) {
        await test(`R7: an unsent question stays when ${what}`, async () => {
          await newConversation()
          await t.ask('现在的对话', [{ text: '现在的回答。' }])
          await write(INPUT, typed)
          await go()
          await arrived(what)
          await delay(300)
          assert.equal(await value(INPUT), typed)
        })
        for (const [card, { field, given, propose }, question] of Object.entries(cards).flatMap(
          ([card, one]) => ['', typed].map((question) => [card, one, question] as const)
        ))
          await test(`R7: ${card} whose text the user has changed asks first when ${what}, ${question ? 'and an unsent question stays' : 'also with no question written'}`, async () => {
            await newConversation()
            await propose()
            await shown(field)
            assert.equal(await value(field), given)
            await type(field, '用户改过的卡片。')
            if (question) await write(INPUT, question)
            assert.equal(await value(INPUT), question)
            const asked = async () => {
              await go()
              await until('the question before the card goes', () => has(ASKED), 4000)
            }
            await asked()
            await answerAsked('first')
            await delay(300)
            if (await has('[data-assistant-history-back]'))
              await press('[data-assistant-history-back]')
            await until('the card that was kept', () => has(field), 4000)
            assert.equal(await value(field), '用户改过的卡片。', 'kept: the card is there')
            assert.ok((await messages()).includes('存起来'), 'with its conversation')
            assert.equal(await value(INPUT), question, 'and the question')
            await asked()
            await answerAsked('last')
            await arrived(what)
            await delay(300)
            assert.equal(await has(field), false, 'the card is thrown away')
            assert.equal(await value(INPUT), question, 'and nothing else: the question goes along')
          })
      }
      t.answer(1)
      quit()
    },

    // V1, decision 15.3 and 15.4: "the field for the question belongs to no conversation", so it is as
    // it stands when the other one comes. "First it writes until both numbers are equal. When that
    // fails, or a card holds text that the user changed, the user is asked; to throw it away covers
    // what was held when the question was put and nothing later." And "when it is there, the open one
    // is looked at again".
    async 'pages-conversations-late'() {
      const opens = replies('chats:open')
      const saves = replies('chats:save')
      await open()
      await t.signIn()
      await t.assistant()
      const old = '早先的对话'
      const oldAnswer = '早先的回答。'
      const sent = '刚发出去的问题'
      // Each round has a question of its own: the conversation that is saved is found by it.
      let rounds = 0
      const isSaved = async (question: string) => {
        const { chats: kept } = await js('window.chats.list()')
        return kept.some((one: { title: string }) => one.title === question)
      }
      await t.ask(old, [{ text: oldAnswer }])
      const backToThePage = async () => {
        // Its own button waits for the opening; the one of the assistant does not.
        if (await has('[data-assistant-history]')) await press('[data-assistant-history-toggle]')
        await shown(INPUT)
      }
      for (const [what, before] of [
        ['the user types', ''],
        ['the user types on', '写了一半']
      ])
        await test(`V1: a saved conversation opens slowly and ${what} meanwhile: the question is there as it stands then`, async () => {
          await newConversation()
          if (before) await write(INPUT, before)
          const { opened, release } = gate()
          let waits = false
          opens.push(async (reply) => {
            waits = true
            await opened
            return reply
          })
          try {
            await openConversation(old)
            await until('it is being opened', () => waits)
            await backToThePage()
            // Behind what is there, as with the key End.
            await js(
              `(() => { const at=${q(INPUT)}; at.setSelectionRange(at.value.length, at.value.length); return true })()`
            )
            await write(INPUT, '，等待时写的。')
            assert.equal(await value(INPUT), `${before}，等待时写的。`)
          } finally {
            release()
          }
          await until('that conversation', async () => (await messages()).includes(oldAnswer))
          await delay(300)
          assert.equal(await value(INPUT), `${before}，等待时写的。`)
        })

      // The thread of the conversations refuses this one for real: its database is not that of the
      // library. Its reply is held, so that the user is quicker.
      const chats = (sql: string) => {
        const db = new DatabaseSync(path.join(root, 'assistant', 'chats.sqlite'))
        try {
          db.exec(`PRAGMA busy_timeout = 5000; DROP TRIGGER IF EXISTS test_refuses; ${sql}`)
        } finally {
          db.close()
        }
      }
      const goes: Record<string, { go(): Promise<void>; arrived(now: string): boolean }> = {
        'a new conversation': {
          async go() {
            await until('the button', () => has('[data-assistant-new]:not(:disabled)'))
            await press('[data-assistant-new]')
          },
          arrived: (now) => !now
        },
        'a saved conversation': {
          go: () => openConversation(old),
          arrived: (now) => now.includes(oldAnswer)
        }
      }
      async function sentAndGone(refused: boolean, go: () => Promise<void>) {
        await newConversation()
        const question = `${sent}${++rounds}`
        if (refused)
          chats(
            `CREATE TRIGGER test_refuses BEFORE INSERT ON chats WHEN NEW.items_json LIKE '%${sent}%' BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`
          )
        const { opened, release } = gate()
        let said: boolean | null = null
        saves.push(async (reply) => {
          said = (reply as { ok: boolean }).ok
          await opened
          return reply
        })
        try {
          await t.ask(question, [{ text: '刚写的回答。' }])
          await until('its saving has no reply yet', () => said !== null)
          assert.equal(said, !refused)
          await go()
          await delay(500)
          assert.equal(await has(ASKED), false, 'nothing has failed yet')
        } finally {
          release()
        }
        return question
      }
      for (const [what, { go, arrived }] of Object.entries(goes)) {
        await test(`V1: a question is sent, ${what} asked for at once, and its saving fails: the user is asked, and it stays or goes`, async () => {
          try {
            const question = await sentAndGone(true, go)
            await until('the question before it goes', () => has(ASKED), 6000)
            await answerAsked('first')
            await delay(300)
            await backToThePage()
            assert.ok((await messages()).includes(question), 'kept: it is still on the page')
            await go()
            await until('the question once more', () => has(ASKED), 6000)
            await answerAsked('last')
            await until(what, async () => arrived(await messages()))
            assert.ok(!(await messages()).includes(question), 'thrown away by the user')
            assert.equal(await isSaved(question), false, 'it was stored nowhere')
          } finally {
            chats('')
          }
        })
        await test(`V1: a question is sent, ${what} asked for at once, and its saving succeeds late: nothing is asked, and it comes`, async () => {
          const question = await sentAndGone(false, go)
          await until(
            what,
            async () => {
              assert.equal(await has(ASKED), false, 'nothing is lost, nothing is asked')
              return arrived(await messages())
            },
            6000
          )
          assert.ok(await isSaved(question), 'and it is saved')
        })
      }

      // The card is changed while something is waited for: what was looked at before is not enough.
      const waits: Record<string, { replies: typeof opens; what: keyof typeof goes }> = {
        'the opening of a saved conversation': { replies: opens, what: 'a saved conversation' },
        'the saving before a new conversation': { replies: saves, what: 'a new conversation' },
        'the saving before a saved conversation': { replies: saves, what: 'a saved conversation' }
      }
      const changed = '等待时改过的卡片。'
      const typed = '等待时写的问题。'
      for (const [wait, { replies: held, what }] of Object.entries(waits))
        await test(`V1: the text of a card is changed while ${wait} is waited for: the user is asked, and card, question and conversation stay or go`, async () => {
          const { go, arrived } = goes[what]
          await newConversation()
          const { opened, release } = gate()
          let out = false
          const waiting = async (reply: unknown) => {
            out = true
            await opened
            return reply
          }
          const question = `把笔记存起来${++rounds}`
          const args = { title: '提案', text: '助手写的。', noteId: null }
          const propose = async () => {
            await t.ask(question, [
              { calls: [{ name: 'propose_note', args }] },
              { text: '等你确认。' }
            ])
            await shown(CARD_TEXT)
          }
          try {
            // However often this conversation is saved: each reply waits.
            if (held === saves) held.push(...Array(4).fill(waiting))
            await propose()
            if (held === opens) {
              await until('it is saved', () => isSaved(question))
              held.push(waiting)
              await go()
              await until('the reply is out', () => out)
            } else {
              await until('the reply is out', () => out)
              await go()
            }
            await delay(300)
            await backToThePage()
            await until('the card is still there', () => has(CARD_TEXT), 4000)
            await type(CARD_TEXT, changed)
            await write(INPUT, typed)
          } finally {
            release()
            held.length = 0
          }
          const asked = () => until('the question before the card goes', () => has(ASKED), 6000)
          await asked()
          await answerAsked('first')
          await delay(300)
          await backToThePage()
          await until('the card that was kept', () => has(CARD_TEXT), 4000)
          assert.equal(await value(CARD_TEXT), changed, 'kept: the card')
          assert.equal(await value(INPUT), typed, 'the question')
          assert.ok((await messages()).includes(question), 'and the conversation')
          await go()
          await asked()
          await answerAsked('last')
          await until(what, async () => arrived(await messages()))
          assert.equal(await has(CARD_TEXT), false, 'the card is thrown away')
          assert.equal(await value(INPUT), typed, 'and nothing else')
          assert.ok(await isSaved(question), 'the conversation itself was saved')
        })
      t.answer(1)
      quit()
    },

    // Q1 to Q4, decision 15: the four ways to leave a conversation are one. The orders of events are
    // gone through in tests/conversation-store.test.ts; here are those that the program lost.
    async 'pages-conversations-again'() {
      const opens = replies('chats:open')
      const adding = replies('ai:attach-add')
      const details = replies('words:detail')
      const noteSaves = replies('notes:save')
      const refused: string[] = []
      const saves = replies('chats:save', (reply: { ok: boolean; code?: string }) => {
        if (!reply.ok) refused.push(String(reply.code))
      })
      await open()
      await t.signIn()
      await t.assistant()
      const begin = async () => {
        await until('the button', () => has('[data-assistant-new]:not(:disabled)'))
        await press('[data-assistant-new]')
      }
      const settled = () =>
        until('nothing is being opened', async () => !(await has('[data-assistant-history]')), 8000)
      const other = '另一个对话'
      await t.ask(other, [{ text: '另一个回答。' }])
      await isStored(other, '另一个回答。')

      // Q1: "send in a new conversation" is offered when the question goes to another service.
      await js("window.ai.saveKey('openai', 'sk-test-01234567890123456789')")
      await js("window.ai.useProvider('openai')")
      const typings: Record<
        string,
        { typed(question: string): Promise<void>; more: string | null }
      > = {
        'nothing is typed meanwhile': { typed: async () => undefined, more: null },
        'the user types on meanwhile': {
          typed: () => write(INPUT, '，等待时又写的。'),
          more: '，等待时又写的。'
        },
        'the user types the same words anew meanwhile': {
          async typed(question) {
            await type(INPUT, '')
            await write(INPUT, question)
          },
          more: ''
        }
      }
      let rounds = 0
      for (const [what, { typed, more }] of Object.entries(typings))
        await test(`Q1: a question is sent in a new conversation while the old one is saved slowly, and ${what}: ${more === null ? 'the field is empty' : 'what was typed stays'}`, async () => {
          await service('chatgpt')
          await newConversation()
          const [first, question] = [`旧对话${++rounds}`, `在新对话里问的${rounds}`]
          const saving = hold(saves)
          try {
            await t.ask(first, [{ text: '旧对话的回答。' }])
            await until('its saving has no reply yet', () => saving.out)
            await service('api')
            await write(INPUT, question)
            await sendsInANewOne('新对话的回答。')
            assert.ok((await messages()).includes(first), 'the old one is still there')
            await typed(question)
          } finally {
            saving.release()
          }
          await until('the answer in the new one', async () =>
            (await messages()).includes('新对话的回答。')
          )
          await delay(300)
          const now = await messages()
          assert.ok(now.includes(question) && !now.includes(first), now)
          assert.equal(await value(INPUT), more === null ? '' : `${question}${more}`)
          await isStored(first, '旧对话的回答。')
        })
      await service('chatgpt')

      await test('Q2: a question was not saved, and the same conversation is opened again: it is shown and stored with the question', async () => {
        await newConversation()
        const [first, question] = ['再次打开的对话', `${REFUSED}的问题一`]
        await t.ask(first, [{ text: '第一个回答。' }])
        await isStored(first, '第一个回答。')
        try {
          refuseChats()
          refused.length = 0
          await t.ask(question, [{ text: '没有保存的回答。' }])
          await until('it was refused', () => refused.length > 0)
        } finally {
          chats('')
        }
        await delay(300)
        assert.equal((await stored(first)).includes(question), false, 'it is not stored')
        await openConversation(first)
        await settled()
        await delay(500)
        assert.equal(await has(ASKED), false, 'it can be saved now, so nothing is asked')
        const now = await messages()
        assert.ok(now.includes(question) && now.includes('没有保存的回答。'), now)
        await t.ask('之后的问题', [{ text: '之后的回答。' }])
        await isStored(first, '之后的回答。')
        assert.ok((await stored(first)).includes(question), 'nothing is written over it')
      })

      // The answer that ends meanwhile is in the test of the store: while one is under way the
      // program opens none. A card changes the conversation in the same way.
      await test('Q2: the same conversation is opened again, and what the user decides on a card is stored while it is read: it is shown and stays as it was stored', async () => {
        await newConversation()
        const first = '读取时改变的对话'
        const args = { title: '提案', text: '助手写的。', noteId: null }
        await t.ask(first, [{ calls: [{ name: 'propose_note', args }] }, { text: '等你确认。' }])
        await shown(CARD_TEXT)
        await isStored(first, '等你确认。')
        const discarded = '"discarded"'
        assert.equal((await stored(first)).includes(discarded), false)
        const reading = hold(opens)
        try {
          await openConversation(first)
          await until('it has been read', () => reading.out)
          await backToThePage()
          await press('[data-note-card-discard]')
          await isStored(first, discarded)
        } finally {
          reading.release()
        }
        await delay(1500)
        await backToThePage()
        assert.ok((await messages()).includes('等你确认。'))
        await t.ask('卡片之后的问题', [{ text: '卡片之后的回答。' }])
        await isStored(first, '卡片之后的回答。')
        assert.ok((await stored(first)).includes(discarded), 'the decision is not written over')
      })

      // W4, decision 15.1: whatever changes the conversation raises its number at once. The look of the
      // card at the records ends between the reading and the coming. What the page wants to draw later, by
      // the messages of a port, comes later still here.
      await test('W4: the look of a change card ends while the same conversation is read again: what is shown and stored afterwards has it', async () => {
        await newConversation()
        const first = '读取时查完记录的对话'
        const looking = hold(details)
        const reading = hold(opens)
        const failed = '"failed"'
        try {
          await t.ask(first, [
            { calls: [{ name: 'propose_remove_words', args: { entryIds: [randomUUID()] } }] },
            { text: '等你确认删除。' }
          ])
          await until('the card looks at the records', () => looking.out)
          await isStored(first, '等你确认删除。')
          assert.equal((await stored(first)).includes(failed), false, 'the card has no state yet')
          await openConversation(first)
          await until('it has been read', () => reading.out)
          await js(
            `(() => { const real = MessagePort.prototype.postMessage; const waiting = []; MessagePort.prototype.postMessage = function (...args) { waiting.push(() => real.apply(this, args)) }; window.drawAgain = () => { MessagePort.prototype.postMessage = real; for (const one of waiting.splice(0)) one(); return true }; return true })()`
          )
          looking.release()
          await delay(500)
          reading.release()
          await delay(500)
        } finally {
          looking.release()
          reading.release()
          await js('window.drawAgain?.() ?? true')
        }
        await settled()
        await delay(1000)
        await backToThePage()
        assert.ok((await messages()).includes('等你确认删除。'))
        const status = '[data-assistant-proposal-status="failed"]'
        const card = '[data-change-card-phase="blocked"]'
        assert.ok(await has(`${status}, ${card}`), 'it is shown')
        await t.ask('查完之后的问题', [{ text: '查完之后的回答。' }])
        await isStored(first, '查完之后的回答。')
        assert.ok((await stored(first)).includes(failed), 'and stored')
      })

      // What the page says beside the messages, wherever: that it is full, or that old ones were
      // removed, does not say that this is not saved.
      const says = (): Promise<string> =>
        js(
          `[...document.querySelectorAll('p, li, div, span, button, label, h1, h2, h3')].filter((at) => !at.closest('[data-assistant-message], [data-assistant-history]') && at.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && [...at.childNodes].some((one) => one.nodeType === 3 && one.data.trim())).map((at) => at.innerText).join('\\n')`
        )
      const tellsNotSaved = async () => (await says()).includes(NOT_SAVED)
      const toldAsNotSaved = async () => {
        await until('the page says that it is not saved', tellsNotSaved, 4000).catch(async () =>
          assert.fail(`it does not say that this is not saved: ${await says()}`)
        )
      }
      await test('Q3: a question is sent while an earlier saving is slow, and its own one is refused: it is told, and the user is asked before it goes', async () => {
        await newConversation()
        const [first, question] = ['慢慢保存的对话', `${REFUSED}的问题二`]
        assert.equal(await tellsNotSaved(), false, 'nothing is said before')
        try {
          refuseChats()
          refused.length = 0
          const saving = hold(saves)
          try {
            await t.ask(first, [{ text: '慢慢保存的回答。' }])
            await until('its saving has no reply yet', () => saving.out)
            await t.ask(question, [{ text: '没有保存的回答。' }])
            // With two writes at a time the later one is refused now; with one it has to wait.
            await delay(1000)
          } finally {
            saving.release()
          }
          await until('the later one was refused', () => refused.length > 0, 6000)
          await delay(500)
          await toldAsNotSaved()
          await begin()
          await until('the question before it goes', () => has(ASKED), 6000)
          await answerAsked('first')
          await delay(300)
          assert.ok((await messages()).includes(question), 'kept: it is still on the page')
        } finally {
          chats('')
        }
        await begin()
        await until('a new conversation', async () => !(await messages()), 6000)
        await isStored(first, question)
      })

      // The program's own "full": 200 rounds, none of which may be left out, and one more. 199 of
      // them hold a write in flight, in a library that nobody can ask here; the 200th a card.
      await test('Q3: a question is sent while an earlier saving is slow, and its own one finds the conversation full: it is told as not saved, and the user is asked before it goes', async () => {
        await newConversation()
        const title = '写不下的对话 0'
        // Asked of the same service as here: otherwise the page asks whether to go on.
        const [{ recipient }] = JSON.parse(await stored(other))
        assert.ok(recipient)
        const saved = await js(
          `window.chats.save({ id: 'full-q3', items: Array.from({ length: 199 }, (_, n) => [
            { role: 'user', content: '写不下的对话 ' + n, purpose: 'chat', state: 'done', recipient: ${JSON.stringify(recipient)} },
            { role: 'assistant', content: '已提交 ' + n, purpose: 'chat', state: 'done',
              proposals: [{ kind: 'add-words', words: [{ headword: '食べる', reading: 'たべる' }] }],
              proposalStatuses: ['outcome_unknown'],
              proposalDispatches: [{ state: 'dispatched', libraryId: 'library-1',
                writes: [{ kind: 'word-save', requestId: 'request-' + String(n).padStart(4, '0'), sourceId: 1358280 }] }] }
          ]).flat() })`
        )
        assert.equal(saved.ok, true, JSON.stringify(saved))
        await openConversation(title)
        await settled()
        await until('it is shown', async () => (await messages()).includes('已提交 198'))
        await delay(500)
        const [first, question] = ['第二百个问题', '写不下的问题']
        const args = { title: '提案', text: '助手写的。', noteId: null }
        assert.equal(await tellsNotSaved(), false, 'nothing is said before')
        refused.length = 0
        const saving = hold(saves)
        try {
          await t.ask(first, [{ calls: [{ name: 'propose_note', args }] }, { text: '等你确认。' }])
          await shown(CARD_TEXT)
          await until('its saving has no reply yet', () => saving.out)
          await t.ask(question, [{ text: '写不下的回答。' }])
          await delay(1000)
        } finally {
          saving.release()
        }
        await until('the later one was refused', () => refused.length > 0, 6000)
        await delay(500)
        assert.deepEqual([...new Set(refused)], ['full'], 'the case is met')
        await toldAsNotSaved()
        const both = await says()
        assert.ok(both.includes(FULL) && both.includes(NOT_SAVED), `both are said: ${both}`)
        await begin()
        await until('the question before it goes', () => has(ASKED), 6000)
        await answerAsked('first')
        await delay(300)
        assert.ok((await messages()).includes(question), 'kept: it is still on the page')
        await begin()
        await until('the question again', () => has(ASKED), 6000)
        await answerAsked('last')
        await until('a new conversation', async () => !(await messages()), 6000)
        const kept = await stored(title)
        assert.ok(kept.includes(first) && !kept.includes(question), 'the user threw it away')
      })

      // Q4: the files of the next question.
      const withPicture = '自己带着图片的对话'
      await test('Q4: another conversation is opened, a changed card asks, and the user stays: the file for the next question is still there and is sent', async () => {
        await newConversation()
        await attach(its)
        assert.deepEqual(await sends(withPicture), { mine: false, its: true })
        await isStored(withPicture, `看到了图片${sendings}。`)
        await newConversation()
        const args = { title: '提案', text: '助手写的。', noteId: null }
        await t.ask('把笔记存起来，带文件', [
          { calls: [{ name: 'propose_note', args }] },
          { text: '等你确认。' }
        ])
        await shown(CARD_TEXT)
        await attach(mine)
        await type(CARD_TEXT, '用户改过的卡片。')
        // The other one has a file of its own, which must not take the place of this one.
        await openConversation(withPicture)
        await until('the question before the card goes', () => has(ASKED), 6000)
        await answerAsked('first')
        await delay(500)
        await backToThePage()
        assert.equal(await value(CARD_TEXT), '用户改过的卡片。', 'the card stays')
        assert.ok(await has(attached), 'the file stands beside the question')
        assert.deepEqual(
          await sends('这是什么？'),
          { mine: true, its: false },
          'the file goes along'
        )
        await type(CARD_TEXT, '助手写的。')
        await press('[data-note-card-discard]')
      })
      await test('Q4: another conversation is opened and cannot be read: the file for the next question is still there and is sent', async () => {
        await newConversation()
        const first = '读取失败时留下的对话'
        await t.ask(first, [{ text: '留下的回答。' }])
        await isStored(first, '留下的回答。')
        await attach(mine)
        let failed = false
        opens.push(async () => {
          failed = true
          return { ok: false, code: 'unavailable' }
        })
        await openConversation(withPicture)
        await until('the reading has failed', () => failed)
        await delay(500)
        await backToThePage()
        assert.ok((await messages()).includes(first), 'the open one stays')
        assert.ok(await has(attached), 'the file stands beside the question')
        assert.deepEqual(
          await sends('这是什么？'),
          { mine: true, its: false },
          'the file goes along'
        )
      })
      // T19-6: the going is refused only at the last look, when the other one has been read.
      await test('Q4: a card begins to write while the other conversation is read, and the open one stays: the file for the next question is still there and is sent', async () => {
        await newConversation()
        const first = '读取时卡片开始写入'
        const args = { title: '读取时写入的笔记', text: '助手写的。', noteId: null }
        await t.ask(first, [{ calls: [{ name: 'propose_note', args }] }, { text: '等你确认。' }])
        await until('the card is ready', () => has('[data-note-card-confirm]:not(:disabled)'))
        await isStored(first, '等你确认。')
        await attach(mine)
        const reading = hold(opens)
        const writing = hold(noteSaves)
        try {
          await openConversation(withPicture)
          await until('it has been read', () => reading.out)
          await backToThePage()
          await press('[data-note-card-confirm]')
          await until('the card writes', () => writing.out)
          reading.release()
          await delay(1500)
          await backToThePage()
          assert.ok((await messages()).includes(first), 'a card that is writing keeps it')
        } finally {
          reading.release()
          writing.release()
        }
        await until('it has written', () => has('[data-note-card-view]'))
        await delay(500)
        assert.ok((await messages()).includes(first), 'it is not left afterwards either')
        assert.ok(await has(attached), 'the file stands beside the question')
        assert.deepEqual(
          await sends('这是什么？'),
          { mine: true, its: false },
          'the file goes along'
        )
      })
      // Decision 15.2: a card writes only when the conversation that holds its record is stored.
      await test('a card is confirmed, and the save of the conversation has no reply yet: it writes only after the reply', async () => {
        await newConversation()
        const args = { title: '保存之后才写入', text: '助手写的。', noteId: null }
        const calls = [{ name: 'propose_note', args }]
        await t.ask('先保存再写入', [{ calls }, { text: '等你确认。' }])
        await until('the card is ready', () => has('[data-note-card-confirm]:not(:disabled)'))
        await isStored('先保存再写入', '等你确认。')
        const saving = hold(saves)
        const writing = hold(noteSaves)
        try {
          await press('[data-note-card-confirm]')
          await until('the conversation is being saved', () => saving.out)
          await delay(800)
          assert.equal(writing.out, false, 'the note is not written yet')
          saving.release()
          await until('the card writes', () => writing.out)
        } finally {
          saving.release()
          writing.release()
        }
        await until('it has written', () => has('[data-note-card-view]'))
      })
      // Decision 15.3 and 15.4: "a file for the next question stays". That of the other one is sent
      // too, with what the conversation has said before.
      const own = `[data-assistant-message=user] [title="bild.png"]`
      const hasCome = () =>
        until('it has come', async () => (await messages()).includes(withPicture), 6000)
      await test('Q4: another conversation with a file of its own comes: the file for the next question stays and is sent, and that of the other one is there', async () => {
        await newConversation()
        await attach(mine)
        const reading = hold(opens)
        try {
          await openConversation(withPicture)
          await until('it has been read', () => reading.out)
          await backToThePage()
          assert.ok(await has(attached), 'before it has come')
        } finally {
          reading.release()
        }
        await hasCome()
        await settled()
        await delay(500)
        assert.ok(await has(attached), 'and afterwards')
        assert.ok(await has(own), 'its own file is shown')
        assert.equal(await has(missing), false, 'and there')
        assert.deepEqual(await sends('比较一下这两张图。'), { mine: true, its: true })
        assert.equal(await filesWaiting(), 0, 'it has gone with this question')
      })
      // F13, decision 16.1 and 16.4: "Nothing goes because no list has it".
      for (const [when, slow] of [
        ['its answer comes meanwhile', false],
        ['its answer comes only when the other one has come', true]
      ] as const)
        await test(`F13: a picture is pasted while another conversation is being opened, and ${when}: both files are there and are sent`, async () => {
          await newConversation()
          const had = await storedRounds(withPicture)
          const reading = hold(opens)
          const coming = slow ? late(adding) : null
          try {
            await openConversation(withPicture)
            await until('it has been read', () => reading.out)
            await backToThePage()
            await paste(image(mine))
            if (coming) await until('the main process has it', () => coming.id)
            else await stands(1)
            reading.release()
            await hasCome()
            await settled()
            await delay(500)
          } finally {
            reading.release()
            coming?.release()
          }
          await stands(1)
          assert.ok(await has(own), 'its own file is shown')
          assert.equal(await has(missing), false, 'and there')
          assert.deepEqual(await sends('比较一下这两张图。'), { mine: true, its: true })
          await ends([...had, '比较一下这两张图。', lately()])
        })
      // Decision 16.2: "Which files of the conversation the store does not have … is said by the answer
      // to an opening". The store takes files for its limits; here one is taken from it.
      await test('F13: another conversation comes whose file the store has no more: that is shown as missing, and the file for the next question stays and is sent', async () => {
        await newConversation()
        await attach(mine)
        const kept = await storedFiles(withPicture)
        assert.ok(kept.includes(its), 'it was stored')
        const had = await storedRounds(withPicture)
        await losesFiles(withPicture)
        await openConversation(withPicture)
        await hasCome()
        await settled()
        await until('its file is shown as missing', () => has(missing), 4000)
        assert.ok(await has(attached), 'the other one stands beside the question')
        assert.deepEqual(await sends('只看我这张。'), { mine: true, its: false })
        await ends([...had, '只看我这张。', lately()])
      })
      await test('Q4: a new conversation is begun: the file for the next question stays and is sent, and that of the one before is not', async () => {
        await newConversation()
        await attach(its)
        const first = '新对话之前的对话'
        assert.deepEqual(await sends(first), { mine: false, its: true })
        await isStored(first, `看到了图片${sendings}。`)
        await attach(mine)
        await begin()
        await until('a new conversation', async () => !(await messages()), 6000)
        await delay(500)
        assert.ok(await has(attached), 'the file stands beside the question')
        assert.deepEqual(await sends('新对话里的图片。'), { mine: true, its: false })
      })
      // 15.4: "whose text and files are taken from the field together, in one moment".
      await test('Q4: a question with a picture is sent in a new conversation while the old one is saved slowly, and the user writes another with a picture of its own: that one stays whole and is not sent with the first', async () => {
        await service('chatgpt')
        await newConversation()
        const [first, question, next] = ['带图片换对话之前', '带图片的第一个问题', '第二个问题']
        const saving = hold(saves)
        let before = 0
        try {
          await t.ask(first, [{ text: '旧对话的回答。' }])
          await until('its saving has no reply yet', () => saving.out)
          await service('api')
          await attach(its)
          await write(INPUT, question)
          before = openai.requests.length
          await sendsInANewOne('第一张图片的回答。')
          assert.ok((await messages()).includes(first), 'the old one is still there')
          await type(INPUT, '')
          await write(INPUT, next)
          await attach(mine)
        } finally {
          saving.release()
        }
        await until('the answer in the new one', async () =>
          (await messages()).includes('第一张图片的回答。')
        )
        await delay(500)
        const sent = openai.requests.slice(before).map(({ body }) => body)
        const asked = sent.filter((body) => body.includes(question))
        assert.ok(asked.length > 0 && asked.every((body) => body.includes(its)), 'with its picture')
        assert.ok(!sent.some((body) => body.includes(mine)), 'and not with the other one')
        assert.ok(!(await messages()).includes(next), 'the second one is not sent')
        assert.equal(await value(INPUT), next, 'its text stands there')
        assert.ok(await has(attached), 'and its picture alone')
        assert.equal((await sends()).mine, true, 'they go together')
        assert.ok((await messages()).includes(next))
        await service('chatgpt')
      })
      await test('Q4: a picture is put beside a suggestion in which nobody has typed, and another conversation comes: the text goes, the picture stays and is sent', async () => {
        await newConversation()
        const first = '回答得很慢的对话'
        const { delayMs } = openai.chat
        openai.chat.toolSteps = []
        openai.chat.delayMs = 60_000
        try {
          await write(INPUT, first)
          await press('[data-assistant-send]')
          await until('it is on its way', async () => (await messages()).includes(first))
          // While an answer is under way a suggestion waits in the field.
          await press('[data-dictionary-navigation]')
          await shown('[data-dictionary-search]')
          await type('[data-dictionary-search]', 'たべる')
          const explains = '[data-dictionary-entry="1358280"] [data-dictionary-ai="explain"]'
          await until('the word', () => has(explains))
          await press(explains)
          await until('the suggestion', async () => (await value(INPUT)) !== '')
          await attach(mine)
          await press('[data-assistant-stop]')
          await gone('[data-assistant-stop]')
        } finally {
          openai.chat.delayMs = delayMs
        }
        await isStored(first, first)
        assert.notEqual(await value(INPUT), '', 'nobody has touched it')
        await openConversation(other)
        await until('it has come', async () => (await messages()).includes('另一个回答。'), 6000)
        await settled()
        await delay(500)
        assert.equal(await value(INPUT), '', 'the suggestion goes with its conversation')
        assert.ok(await has(attached), 'the picture stays')
        assert.deepEqual(await sends('建议旁边的图片。'), { mine: true, its: false })
      })

      // "While one is under way no question is sent and no other begins; the user can go on typing."
      for (const during of ['the open one is saved', 'the other one is read'] as const)
        await test(`F12: while a conversation is left and ${during}, no question is sent and no second leaving begins; what is typed stays`, async () => {
          await newConversation()
          const first = `离开时的对话：${during}`
          const question = `离开时写的：${during}`
          const saved = during === 'the open one is saved'
          const holding = hold(saved ? saves : opens)
          let asked = 0
          try {
            await t.ask(first, [{ text: '离开前的回答。' }])
            if (saved) await until('its saving has no reply yet', () => holding.out)
            else await isStored(first, '离开前的回答。')
            await openConversation(other)
            if (!saved) await until('it has been read', () => holding.out)
            await delay(300)
            await backToThePage()
            assert.ok((await messages()).includes(first), 'the open one is still there')
            asked = openai.requests.length
            await write(INPUT, question)
            // Every way to do it, whether a button takes the click or not.
            await js(
              `(() => { ${q('[data-assistant-send]')}?.click(); ${q(INPUT)}?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true })()`
            )
            await delay(300)
            await js(`${q('[data-assistant-new]')}?.click(); true`)
            await delay(500)
            assert.equal(openai.requests.length, asked, 'no question is sent')
            const now = await messages()
            assert.ok(now.includes(first) && !now.includes(question), now)
          } finally {
            holding.release()
          }
          await until(
            'the other one',
            async () => (await messages()).includes('另一个回答。'),
            6000
          )
          await delay(1000)
          assert.ok((await messages()).includes('另一个回答。'), 'and no new one after it')
          assert.equal(openai.requests.length, asked, 'nor is it sent afterwards')
          assert.equal(await value(INPUT), question, 'what was typed stays')
          await isStored(first, '离开前的回答。')
        })
      t.answer(1)
      quit()
    },

    // Decision 15.5 and 8.1: "The field with typed text, or with a file that no question has taken
    // yet, counts as decision 8 says: a screenshot from the clipboard is nowhere else."
    async 'pages-file-unsent'() {
      const saves = replies('chats:save')
      // Every file that the main process has taken in.
      const takenIn: string[] = []
      const takes = ({ added = [] }: { added?: { id: string }[] }) =>
        void takenIn.push(...added.map(({ id }) => id))
      const adding = replies('ai:attach-add', takes)
      replies('ai:attach-pick', takes)
      const details = replies('words:detail')
      // A file on its way before the main process has it: the reading of its content has not ended. The page
      // reads what is pasted or dropped, by whichever call; what is chosen lies on the disk.
      const chosen: string[] = []
      const disk = drive()
      const drop = (file: string) =>
        js(
          `(() => { const data = new DataTransfer(); data.items.add(${file}); for (const type of ['dragenter', 'dragover', 'drop']) ${q(INPUT)}.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true })); return true })()`
        )
      const GIVEN: Record<string, () => Promise<unknown>> = {
        pasted: () => paste(image(mine)),
        dropped: () => drop(image(mine)),
        async chosen() {
          const directory = path.join(root, 'chosen')
          mkdirSync(directory, { recursive: true })
          const file = path.join(directory, 'bild.png')
          writeFileSync(file, Buffer.from(mine, 'base64'))
          chosen.splice(0, chosen.length, file)
          disk.hold(directory)
          await press('[data-assistant-plus]')
          await shown('[data-assistant-attach]')
          await press('[data-assistant-attach]')
        }
      }
      async function readsSlowly(how: string) {
        await js(
          `(() => { const waiting = []; const undo = []; const late = (on, name, wait) => { const real = on[name]; if (!real) return; on[name] = function (...args) { return this instanceof File || args[0] instanceof File ? wait(() => real.apply(this, args)) : real.apply(this, args) }; undo.push(() => { on[name] = real }) }; const later = (read) => new Promise((resolve, reject) => waiting.push(() => read().then(resolve, reject))); for (const name of ['arrayBuffer', 'bytes']) late(Blob.prototype, name, later); late(Blob.prototype, 'stream', (read) => { const through = new TransformStream(); waiting.push(() => void read().pipeTo(through.writable)); return through.readable }); for (const name of ['readAsArrayBuffer', 'readAsDataURL', 'readAsBinaryString']) late(FileReader.prototype, name, (read) => void waiting.push(read)); window.readOn = () => { for (const one of [...undo.splice(0), ...waiting.splice(0)]) one(); return true }; return true })()`
        )
        await GIVEN[how]()
        await until('it is shown as on its way', async () => (await filesComing()) === 1, 4000)
        assert.equal(await filesWaiting(), 0, 'it does not stand there yet')
      }
      const readsOn = async () => {
        disk.comeBack('well')
        await js('window.readOn?.() ?? true')
      }
      // The question that would take the file is not sent, and the file is taken away.
      async function waitsAndIsTakenAway(question: string) {
        await write(INPUT, question)
        const before = openai.requests.length
        await js(
          `(() => { ${q('[data-assistant-send]')}?.click(); ${q(INPUT)}?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true })()`
        )
        await delay(500)
        assert.equal(openai.requests.length, before, 'the question waits for it')
        assert.equal(await value(INPUT), question, 'and stays in the field')
        await press(COMING)
        await shown('[data-assistant-file-coming] [data-assistant-file-remove]')
        await press('[data-assistant-file-coming] [data-assistant-file-remove]')
        await until('it is taken away', async () => (await filesComing()) === 0)
      }
      const doesNotComeBack = async () => {
        await delay(500)
        assert.deepEqual(
          [await filesWaiting(), await filesComing()],
          [0, 0],
          'it does not come back'
        )
      }
      let choosing: Promise<void> | undefined
      await open({
        pickAiFiles: async () => {
          const files = chosen.splice(0)
          await choosing
          return files
        }
      })
      await t.signIn()
      await t.assistant()
      await newConversation()
      await t.ask('等着图片的对话', [{ text: '请给我图片。' }])
      await attach(mine)
      assert.equal(await value(INPUT), '', 'no text waits')
      for (const by of ['quit', 'window'] as const)
        await asks(
          `Q4: a file waits for the next question, and no text: the closing asks (${by})`,
          'the picture is lost',
          async () => {
            await question(by)
            assert.ok(await has(attached), 'it is still there')
          }
        )
      await test('Q4: who stays sends it', async () => {
        assert.deepEqual(await sends('这是什么？'), { mine: true, its: false })
        assert.equal(await filesWaiting(), 0)
      })
      // A question "takes only these files with it", also the one that is asked once more.
      await test('Q4: the last answer is made anew: a file that waits for the next question stays and is not sent', async () => {
        await attach(its)
        assert.equal((await anew('重新看的回答。')).its, false)
        assert.ok(await has(attached), 'the file stands beside the question')
        assert.equal((await sends('那这张呢？')).its, true, 'and goes with the next one')
      })
      await removeFiles()

      // --- F13: the custody of the files (decision 16)
      await js("window.ai.saveKey('openai', 'sk-test-01234567890123456789')")
      await js("window.ai.useProvider('openai')")
      // A new answer in a new conversation, because another service gets the question now.
      async function anewInANewOne(answer: string) {
        const went = goesAlong()
        await sendsInANewOne(answer, ANEW)
        return async () => {
          await until('the answer in the new one', async () => (await messages()).includes(answer))
          await canBeAnew()
          return went()
        }
      }
      const isListed = async (title: string) => {
        const { chats: kept } = await js('window.chats.list()')
        return kept.filter((one: { title: string }) => one.title === title).length
      }
      const ids = async (): Promise<string[]> =>
        (await js('window.chats.list()')).chats.map((one: { id: string }) => one.id)

      await test('F13: a file is on its way: it is shown, a question that would take it is not sent, and it can be taken away; when its content comes late it does not come back', async () => {
        await newConversation()
        const coming = late(adding)
        const question = '等文件的问题'
        try {
          await paste(image(mine))
          await until('the main process has it', () => coming.id)
          await until('it is shown as on its way', async () => (await filesComing()) === 1, 4000)
          assert.equal(await filesWaiting(), 0, 'it does not stand there yet')
          await waitsAndIsTakenAway(question)
        } finally {
          coming.release()
        }
        await doesNotComeBack()
        const had = await js(`window.ai.attachTake(['${coming.id}'])`)
        assert.deepEqual([had.ok, had.missing], [false, [coming.id]], 'the main process let it go')
        assert.deepEqual(await sends(), { mine: false, its: false })
        await ends([question, lately()])
      })
      for (const how of Object.keys(GIVEN))
        await test(`F13: a file is ${how}, and its content is read slowly: it is shown, a question that would take it is not sent, it can be taken away and does not come back; the next one comes and is sent`, async () => {
          await newConversation()
          const question = `内容还没读完（${how}）`
          takenIn.length = 0
          try {
            await readsSlowly(how)
            await waitsAndIsTakenAway(question)
            await readsOn()
            await doesNotComeBack()
            // The content that came late, if it came at all, is held no longer.
            for (const id of takenIn) {
              const had = await js(`window.ai.attachTake(['${id}'])`)
              assert.deepEqual([had.ok, had.missing], [false, [id]], 'the main process let it go')
            }
            await readsSlowly(how)
          } finally {
            await readsOn()
          }
          await stands(1)
          assert.deepEqual(await sends(), { mine: true, its: false })
          await ends([question, lately()])
        })
      // Decision 16.4: "A file on its way is shown" until the main process has answered, and 16.1: "the
      // reason is told, for each refused one of several". Which message arrives first is not settled.
      await test('F13: four files are chosen, and what the main process tells about each arrives after the end of the choice: two stand there, the reason for each of the others is told, and none is on its way', async () => {
        await newConversation()
        const directory = path.join(root, 'chosen-several')
        mkdirSync(directory, { recursive: true })
        const files = ['eins.png', 'notiz.txt', 'zwei.png', 'brief.txt'].map((name) =>
          path.join(directory, name)
        )
        writeFileSync(files[0], Buffer.from(mine, 'base64'))
        writeFileSync(files[1], 'nur Text')
        writeFileSync(files[2], Buffer.from(its, 'base64'))
        writeFileSync(files[3], 'nur Text')
        chosen.splice(0, chosen.length, ...files)
        const frame = Object.getPrototypeOf(webContents.getAllWebContents()[0].mainFrame)
        const { send } = frame
        frame.send = function (channel: string, ...args: unknown[]) {
          if (channel !== 'ai:attach-pick') return send.call(this, channel, ...args)
          setTimeout(() => send.call(this, channel, ...args), 500)
        }
        try {
          await press('[data-assistant-plus]')
          await shown('[data-assistant-attach]')
          await press('[data-assistant-attach]')
          await stands(2)
          await until('none is on its way', async () => (await filesComing()) === 0, 4000)
          const page = await visible()
          for (const name of ['notiz.txt', 'brief.txt'])
            assert.ok(page.includes(`“${name}”没有附上：只支持 PNG、JPEG、WebP 图片和 PDF`), page)
          assert.deepEqual(await sends('两张都到了。'), { mine: true, its: true })
          await ends(['两张都到了。', lately()])
        } finally {
          frame.send = send
          for (let left = await filesComing(); left; left = await filesComing()) {
            const REMOVE = '[data-assistant-file-coming] [data-assistant-file-remove]'
            if (!(await has(REMOVE))) await press(COMING)
            await shown(REMOVE)
            await press(REMOVE)
            await until('one less', async () => (await filesComing()) < left)
          }
        }
      })
      // Whoever writes "the first picture" means the first one that was given (0117).
      await test('F13: two pictures are dropped together, and the first one arrives last: they stand and are sent in the order in which they were given', async () => {
        await newConversation()
        const coming = late(adding)
        try {
          await js(
            `(() => { const data = new DataTransfer(); for (const one of [${image(mine).replace('bild.png', 'erstes.png')}, ${image(its).replace('bild.png', 'zweites.png')}]) data.items.add(one); for (const type of ['dragenter', 'dragover', 'drop']) ${q(INPUT)}.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true })); return true })()`
          )
          await stands(1)
          assert.equal(await filesComing(), 1, 'the other one is on its way')
        } finally {
          coming.release()
        }
        await stands(2)
        if (!(await has('[data-assistant-files]'))) await press(FILES)
        await shown('[data-assistant-files]')
        const names = await text('[data-assistant-files]')
        assert.match(names, /erstes\.png[^]*zweites\.png/)
        await press(FILES)
        await gone('[data-assistant-files]')
        const before = openai.requests.length
        assert.deepEqual(await sends('哪张是第一张？'), { mine: true, its: true })
        const { body } = openai.requests[before]
        assert.ok(body.indexOf(mine) < body.indexOf(its), 'as they were given')
        await ends(['哪张是第一张？', lately()])
      })
      // Decision 16.4: "the choice of files has its place from the moment in which it was asked for".
      await test('F13: files are being chosen, their names come late, and a picture is pasted meanwhile: the chosen ones stand before it, in the order of the choice, and are sent so', async () => {
        await newConversation()
        const directory = path.join(root, 'chosen-late')
        mkdirSync(directory, { recursive: true })
        const files = [
          [path.join(directory, 'gewählt.png'), Buffer.from(mine, 'base64')],
          [
            path.join(directory, 'zweite.png'),
            Buffer.from(picture('mNgYGD4DwABBAEAwS2OUA'), 'base64')
          ]
        ] as const
        for (const [file, content] of files) writeFileSync(file, content)
        // With two of them the page hears the names first.
        chosen.splice(0, chosen.length, ...files.map(([file]) => file))
        const { opened, release } = gate()
        choosing = opened
        try {
          await press('[data-assistant-plus]')
          await shown('[data-assistant-attach]')
          await press('[data-assistant-attach]')
          await until('it is being chosen', async () => (await filesComing()) === 1, 4000)
          await gone('[data-assistant-attach]')
          await delay(300)
          await paste(image(its).replace('bild.png', 'eingefügt.png'))
          await stands(1)
        } finally {
          choosing = undefined
          release()
        }
        await stands(3)
        if (!(await has('[data-assistant-files]'))) await press(FILES)
        await shown('[data-assistant-files]')
        assert.match(
          await text('[data-assistant-files]'),
          /gewählt\.png[^]*zweite\.png[^]*eingefügt\.png/
        )
        await press(FILES)
        await gone('[data-assistant-files]')
        const before = openai.requests.length
        assert.deepEqual(await sends('先选的在前面吗？'), { mine: true, its: true })
        const { body } = openai.requests[before]
        assert.ok(body.indexOf(mine) < body.indexOf(its), 'as they were given')
        await ends(['先选的在前面吗？', lately()])
      })
      // "A question that takes none from there does not wait."
      await test('F13: a slow file for the next question does not hold up an answer that is made anew, and is not sent with it', async () => {
        await newConversation()
        await attach(its)
        assert.deepEqual(await sends('慢文件之前的问题'), { mine: false, its: true })
        const coming = late(adding)
        try {
          await paste(image(mine))
          await until('the main process has it', () => coming.id)
          assert.deepEqual(await anew('没有等文件。'), { mine: false, its: true })
          assert.equal(await filesWaiting(), 0, 'it is still on its way')
        } finally {
          coming.release()
        }
        await stands(1)
        assert.deepEqual(await sends('现在加上它。'), { mine: true, its: true })
        await ends(['慢文件之前的问题', '没有等文件。', '现在加上它。', lately()])
      })

      // W2: the first save of its question comes after the answer. 20 MB is what one request may have.
      await test('F13: a picture is sent, and before the answer has ended so large a file is put to the next question that both are over the limit of a request: the picture is stored and is there later', async () => {
        await newConversation()
        const first = '大文件之前的图片'
        const { delayMs } = openai.chat
        openai.chat.toolSteps = []
        openai.chat.delayMs = 60_000
        const went = goesAlong()
        try {
          await attach(its)
          await write(INPUT, first)
          await press('[data-assistant-send]')
          await until('it is on its way', async () => (await messages()).includes(first))
          await paste(
            "new File(['%PDF-1.7\\n', new Uint8Array(20 * 1024 * 1024 - 64)], 'gross.pdf', { type: 'application/pdf' })"
          )
          await stands(1)
          await until('the request has gone', () =>
            openai.requests.some(({ body }) => body.includes(first))
          )
          assert.deepEqual(went(), { mine: false, its: true })
          await press('[data-assistant-stop]')
          await gone('[data-assistant-stop]')
        } finally {
          openai.chat.delayMs = delayMs
        }
        await isStored(first, first)
        await delay(500)
        assert.deepEqual(await storedFiles(first), [its], 'its content is stored')
        assert.equal(await has(missing), false)
        await removeFiles()
        assert.deepEqual(await sends('还看得到那张图吗？'), { mine: false, its: true })
        await newConversation()
        await openConversation(first)
        await until('it has come', async () => (await messages()).includes(first), 6000)
        await delay(500)
        assert.equal(await has(missing), false)
        assert.deepEqual(await sends('再打开以后呢？'), { mine: false, its: true })
        await ends([first, STOPPED, '还看得到那张图吗？', lately(1), '再打开以后呢？', lately()])
      })

      // W3, decision 16.3: "carried into a new conversation … taken before the old one goes".
      await test('F13: an answer is made anew after the service was changed, into a new conversation: the file of its question goes along and is stored there', async () => {
        await service('chatgpt')
        await newConversation()
        const question = '换服务以后重答的图片'
        await attach(its)
        assert.deepEqual(await sends(question), { mine: false, its: true })
        await isStored(question, `看到了图片${sendings}。`)
        const [old] = await ids()
        await service('api')
        const answered = await anewInANewOne('换了服务的回答。')
        assert.deepEqual(await answered(), { mine: false, its: true }, 'the file of its question')
        assert.equal(await has(missing), false)
        await until('the new one is stored', async () => (await isListed(question)) === 2, 6000)
        assert.ok(
          (await stored(question)).includes('换了服务的回答。'),
          'the newest is the new one'
        )
        assert.deepEqual(await storedFiles(question), [its], 'with the content')
        // The old one goes: this one has a copy of its own.
        assert.ok((await js(`window.chats.remove('${old}')`)).ok)
        assert.deepEqual(await sends('旧对话删掉以后呢？'), { mine: false, its: true })
        await ends([question, '换了服务的回答。', '旧对话删掉以后呢？', lately()])
        await service('chatgpt')
      })
      // "So the question does not depend on the conversation from which it came."
      await test('F13: an answer is made anew into a new conversation whose save fails, and the old conversation is deleted: the file of the question is still there, is sent and is stored', async () => {
        await service('chatgpt')
        await newConversation()
        const question = `${REFUSED}而旧对话已删的图片`
        await attach(its)
        assert.deepEqual(await sends(question), { mine: false, its: true })
        await isStored(question, `看到了图片${sendings}。`)
        const [old] = await ids()
        await service('api')
        try {
          refuseChats()
          const answered = await anewInANewOne('新对话存不下来。')
          assert.deepEqual(await answered(), { mine: false, its: true })
          await until('it was refused', async () => (await visible()).includes(NOT_SAVED), 6000)
          assert.ok((await js(`window.chats.remove('${old}')`)).ok)
          assert.equal(await isListed(question), 0, 'it is stored nowhere')
        } finally {
          chats('')
        }
        assert.deepEqual(await sends('旧对话已经没有了。'), { mine: false, its: true })
        await isStored(question, '旧对话已经没有了。')
        assert.deepEqual(await storedFiles(question), [its])
        assert.equal(await has(missing), false)
        await ends([question, '新对话存不下来。', '旧对话已经没有了。', lately()])
        await service('chatgpt')
      })
      // Decision 16.3: "when a content cannot be had, the old one stays, with everything as it was, and
      // that is told". No question goes without a file of its own.
      for (const [where, question] of [
        ['in a new conversation', '文件没有了还要重答'],
        ['in the same conversation', '文件没有了还要在原处重答']
      ])
        await test(`F13: an answer is to be made anew ${where}, and the file of its question is not to be had: the old one stays, it is told, and nothing is sent`, async () => {
          await service('chatgpt')
          await newConversation()
          await attach(its)
          assert.deepEqual(await sends(question), { mine: false, its: true })
          const reply = `看到了图片${sendings}。`
          await isStored(question, reply)
          await delay(300)
          await losesFiles(question)
          const before = openai.requests.length
          if (where === 'in a new conversation') {
            await service('api')
            await sendsInANewOne('不该有的回答。', ANEW)
          } else {
            await canBeAnew()
            openai.chat.toolSteps = [{ text: '不该有的回答。' }]
            await press(ANEW)
          }
          await until('it is told', async () => (await visible()).includes(FILE_GONE), 6000)
          await until('the file is shown as missing', () => has(missing), 4000)
          // Now that this is known, too, the question is not asked without its file.
          if (where !== 'in a new conversation' && (await has(`${ANEW}:not(:disabled)`)))
            await press(ANEW)
          await delay(800)
          assert.ok((await messages()).includes(reply), 'the old one stays, with its answer')
          assert.equal(openai.requests.length, before, 'nothing is sent')
          assert.equal(await isListed(question), 1)
          assert.ok((await stored(question)).includes(reply), 'and so it is stored')
          await ends([question, reply])
          openai.chat.toolSteps = []
          await service('chatgpt')
        })

      // A save that fails lets go of nothing (16.1, 16.2).
      await test('F13: the save of a question with a file has failed, and the answer is made anew in the same conversation: the file goes along and is stored', async () => {
        await service('chatgpt')
        await newConversation()
        const question = `${REFUSED}的图片一`
        try {
          refuseChats()
          await attach(its)
          assert.deepEqual(await sends(question), { mine: false, its: true })
          await until('it was refused', async () => (await visible()).includes(NOT_SAVED), 6000)
        } finally {
          chats('')
        }
        assert.deepEqual(await anew('保存失败以后重答。'), { mine: false, its: true })
        await isStored(question, '保存失败以后重答。')
        assert.deepEqual(await storedFiles(question), [its])
        assert.equal(await has(missing), false)
        await ends([question, '保存失败以后重答。'])
      })
      await test('F13: the save of a question with a file has failed, and the answer is made anew in a new conversation while the old one is thrown away: the file goes along and is stored', async () => {
        await service('chatgpt')
        await newConversation()
        const question = `${REFUSED}的图片二`
        try {
          refuseChats()
          await attach(its)
          assert.deepEqual(await sends(question), { mine: false, its: true })
          await until('it was refused', async () => (await visible()).includes(NOT_SAVED), 6000)
          await service('api')
          const answered = await anewInANewOne('丢掉旧对话以后重答。')
          await until('the question before it goes', () => has(ASKED), 6000)
          chats('')
          await answerAsked('last')
          assert.deepEqual(await answered(), { mine: false, its: true })
        } finally {
          chats('')
        }
        await isStored(question, '丢掉旧对话以后重答。')
        assert.equal(await isListed(question), 1, 'the old one is stored nowhere')
        assert.deepEqual(await storedFiles(question), [its])
        assert.equal(await has(missing), false)
        await ends([question, '丢掉旧对话以后重答。'])
        await service('chatgpt')
      })

      await service('chatgpt')

      // 16.2: "Which files the store does not have is said by the answer to a save." A conversation
      // keeps 50 MB, which the page cannot reach here: the answer is altered by the test.
      await test('F13: the answer to a save names a file that the store has not: it is shown as missing', async () => {
        await newConversation()
        await attach(its)
        let told = ''
        saves.push(async (reply) => {
          const [file] = JSON.parse(await stored('存不下的图片'))[0].attachments
          told = file.id
          return { ...(reply as object), missing: [file.id] }
        })
        assert.deepEqual(await sends('存不下的图片'), { mine: false, its: true })
        await until('the save has been answered', () => told)
        await until('it is shown as missing', () => has(missing), 4000)
        saves.length = 0
        await ends(['存不下的图片', lately()])
      })
      // 16.3: "when one cannot be had, nothing is sent, that is told, and the file is shown as missing".
      await test('F13: the file of an earlier message is not to be had when the next question is sent: nothing is sent, it is told and shown, and the file of the question stays its own', async () => {
        await newConversation()
        const first = '后来丢了的图片'
        await attach(its)
        assert.deepEqual(await sends(first), { mine: false, its: true })
        await isStored(first, `看到了图片${sendings}。`)
        await delay(300)
        await losesFiles(first)
        await attach(mine)
        const before = openai.requests.length
        await write(INPUT, '还要问的问题')
        await press('[data-assistant-send]')
        await until('it is shown as missing', () => has(missing), 6000)
        await until('it is told', async () => (await visible()).includes(FILE_GONE), 4000)
        assert.equal(openai.requests.length, before, 'nothing is sent')
        // Asked again, now without the lost one.
        assert.deepEqual(await anew('只看新的图片。'), { mine: true, its: false })
        await isStored(first, '只看新的图片。')
        assert.deepEqual(await storedFiles(first), [mine])
        await ends([first, lately(), '还要问的问题', '只看新的图片。'])
      })

      // Decision 16.2: "one that was stored only after the question was shown, above all the open one that
      // the question calls not included, stays". The look of a card at the records ends meanwhile, and
      // with this change the conversation is saved again.
      for (const [where, clears] of [
        ['beside the conversations', 'assistant-history-clear'],
        ['in the settings', 'chat-history-clear']
      ])
        await test(`F13: the history is to be cleared (${where}), and the open conversation, which the question calls not included, is stored before the user says yes: it stays, with its file`, async () => {
          await newConversation()
          await t.ask('另外一段对话', [{ text: '另外的回答。' }])
          await isStored('另外一段对话', '另外的回答。')
          await newConversation()
          const [first, reply] = [`${REFUSED}的唯一图片（${where}）`, '等你确认要不要删。']
          const looking = hold(details)
          try {
            refuseChats()
            await attach(its)
            await t.ask(first, [
              { calls: [{ name: 'propose_remove_words', args: { entryIds: [randomUUID()] } }] },
              { text: reply }
            ])
            await until('the card looks at the records', () => looking.out)
            await until('it was refused', async () => (await visible()).includes(NOT_SAVED), 6000)
            if (where === 'in the settings') {
              await press('[data-assistant-close]')
              await gone('[data-assistant-panel]')
              await press('[data-settings-ai]')
              await shown('[data-chat-manage-history]')
              await press('[data-chat-manage-history]')
            } else await press('[data-assistant-history-toggle]')
            await shown(`[data-${clears}]`)
            await press(`[data-${clears}]`)
            await shown(`[data-${clears}-confirm]:not(:disabled)`)
            const says = await js(`${q('[role=alertdialog]')}.innerText`)
            assert.ok(says.includes(NOT_INCLUDED), says)
            assert.equal(await isListed(first), 0, 'it is not stored yet')
            chats('')
            looking.release()
            await isStored(first, reply)
            await press(`[data-${clears}-confirm]`)
            await gone(`[data-${clears}-confirm]`)
          } finally {
            looking.release()
            chats('')
          }
          await until('the other one is gone', async () => !(await isListed('另外一段对话')), 6000)
          await delay(500)
          assert.equal(await isListed(first), 1, 'the open one stays')
          assert.deepEqual(await storedFiles(first), [its], 'with its file')
          if (where === 'in the settings') await t.assistant()
          await backToThePage()
          assert.ok((await messages()).includes(reply), 'and on the page')
          assert.equal(await has(missing), false)
          assert.deepEqual(await sends('清空以后呢？'), { mine: false, its: true })
          await ends([first, reply, '清空以后呢？', lately()])
        })

      // W1, decision 16.4: "counts as waiting, so the closing asks". The program may close here.
      await newConversation()
      for (const by of ['quit', 'window'] as const)
        await asks(
          `F13: a picture is pasted while the window closes, and is still on its way: the closing asks, and who stays has it and sends it (${by})`,
          'the picture is lost',
          async () => {
            const coming = late(adding)
            try {
              await paste(image(mine))
              await until('the main process has it', () => coming.id)
              await question(by)
            } finally {
              coming.release()
            }
            await stands(1)
            assert.deepEqual(await sends(`关窗时的图片（${by}）。`), { mine: true, its: false })
            await ends([`关窗时的图片（${by}）。`, lately()])
            await newConversation()
          }
        )
      for (const how of Object.keys(GIVEN))
        await asks(
          `F13: a picture is ${how} and still being read while the window closes: the closing asks, and who stays has it and sends it`,
          'the picture is lost',
          async () => {
            try {
              await readsSlowly(how)
              await question('window')
            } finally {
              await readsOn()
            }
            await stands(1)
            assert.deepEqual(await sends(`还没读完就关窗（${how}）。`), { mine: true, its: false })
            await ends([`还没读完就关窗（${how}）。`, lately()])
            await newConversation()
          }
        )
      // The closing has begun, waits for a save, and the picture comes meanwhile.
      await asks(
        'F13: a picture that was on its way comes while the closing waits for a save: the closing asks, and who stays has it and sends it',
        'the picture is lost',
        async () => {
          const saving = hold(saves)
          const coming = late(adding)
          try {
            await t.ask('关窗时还在保存', [{ text: '还在保存的回答。' }])
            await until('its saving has no reply yet', () => saving.out)
            await paste(image(mine))
            await until('the main process has it', () => coming.id)
            await question(async () => {
              t.app.quit()
              await delay(500)
              coming.release()
              await delay(500)
              saving.release()
            })
          } finally {
            coming.release()
            saving.release()
          }
          await stands(1)
          assert.deepEqual(await sends('关窗之后的图片。'), { mine: true, its: false })
          await ends(['关窗时还在保存', '还在保存的回答。', '关窗之后的图片。', lately()])
        }
      )
      await removeFiles()
      await isStored('关窗时还在保存', `看到了图片${sendings}。`)
      // Sent, and nothing else waits: scripts/smoke.ts looks that the closing asks nothing.
      await delay(500)
      t.answer(1)
      t.facts.questions = t.questions.length
      quit()
    },
    // Decision 16.2: "Each of the three names the conversations that the question showed to the user and
    // takes these alone … the page leaves it in the step in which the user says yes, before the deletion is
    // sent … what the user puts in after the yes is never part of what goes."
    async 'pages-file-deletion'() {
      const [taken, letGoOf]: [string[], string[]] = [[], []]
      const taking = replies(
        'ai:attach-take',
        undefined,
        (ids: string[]) => void taken.push(...ids)
      )
      replies('ai:attach-release', undefined, (ids: string[]) => void letGoOf.push(...ids))
      const adding = replies('ai:attach-add')
      const saves = replies('chats:save')
      const openings = replies('chats:open')
      const services = replies('ai:use-provider')
      const deletions = {
        remove: replies('chats:remove'),
        clear: replies('chats:clear'),
        shorter: replies('chats:set-retention')
      }
      const lists = replies('chats:list')
      await open()
      await t.signIn()
      await t.assistant()
      await js("window.ai.saveKey('openai', 'sk-test-01234567890123456789')")
      const listed = async (title: string) => {
        const { chats: kept } = await js('window.chats.list()')
        return kept.filter((one: { title: string }) => one.title === title).length
      }
      const days = 24 * 60 * 60 * 1000
      const ages = (title: string, by: number) =>
        chats(`UPDATE chats SET updated_at = updated_at - ${by * days} WHERE title = '${title}'`)
      const settings = async () => {
        if (await has('[data-assistant-close]')) await press('[data-assistant-close]')
        await gone('[data-assistant-panel]')
        // The page learns the time to keep when it opens.
        await press('[data-library-navigation-page]')
        await gone('[data-chat-manage-history]')
        await press('[data-settings-ai]')
        await shown('[data-chat-manage-history]')
        if (!(await has('[data-chat-history-clear]'))) await press('[data-chat-manage-history]')
        await shown('[data-chat-history-clear]')
      }
      const says = () => js(`${q('[role=alertdialog]')}.innerText`) as Promise<string>
      const history = async () => {
        if (!(await has('[data-assistant-history]'))) await press('[data-assistant-history-toggle]')
        await shown('[data-assistant-history]')
      }
      // Up to the question, and the selector of its yes.
      const HOW: Record<
        string,
        { by: keyof typeof deletions; asks: (title: string) => Promise<string> }
      > = {
        'the open conversation is deleted by itself': {
          by: 'remove',
          async asks(title) {
            const { chats: kept } = await js('window.chats.list()')
            const { id } = kept.find((one: { title: string }) => one.title === title)
            await history()
            const button = `[data-assistant-history-item="${id}"] [data-assistant-history-delete]`
            await shown(button)
            await press(button)
            return '[data-delete-confirm]'
          }
        },
        'the history is cleared beside the conversations': {
          by: 'clear',
          async asks() {
            await history()
            await shown('[data-assistant-history-clear]')
            await press('[data-assistant-history-clear]')
            return '[data-assistant-history-clear-confirm]'
          }
        },
        'the history is cleared in the settings': {
          by: 'clear',
          async asks() {
            await settings()
            await press('[data-chat-history-clear]')
            return '[data-chat-history-clear-confirm]'
          }
        },
        'a shorter time to keep is chosen': {
          by: 'shorter',
          async asks(title) {
            ages(title, 8)
            await settings()
            await press('[data-chat-retention]')
            await shown('[data-chat-retention-option="7"]')
            await press('[data-chat-retention-option="7"]')
            return '[data-chat-retention-confirm-apply]'
          }
        }
      }
      const yes = async (confirm: string) => {
        await press(confirm)
        await gone(confirm)
      }
      const back = async () => {
        // The list of the conversations stands in the place of the conversation.
        if (await has('[data-assistant-history]')) await backToThePage()
        await t.assistant()
        await shown(INPUT)
      }
      const forGood = async () => {
        assert.ok((await js('window.chats.setRetention(null, [])')).ok)
      }
      let number = 0
      // A conversation with a picture, stored and open.
      const begins = async (what: string) => {
        await forGood()
        await back()
        await newConversation()
        const title = `${what}${++number}`
        await attach(its)
        assert.deepEqual(await sends(title), { mine: false, its: true })
        await isStored(title, `看到了图片${sendings}。`)
        return title
      }

      for (const [how, { by, asks: asked }] of Object.entries(HOW)) {
        await test(`F13: ${how}, and before the late answer a question with a new picture is sent and another one is put into the field: both stay`, async () => {
          const old = await begins('要删的对话')
          const confirm = await asked(old)
          await shown(`${confirm}:not(:disabled)`)
          const deleting = hold(deletions[by])
          const question = `确认以后的问题${number}`
          try {
            await yes(confirm)
            await until('the store has done it', () => deleting.out)
            await back()
            assert.equal((await messages()).includes(old), false, 'the page has left it')
            await attach(mine)
            assert.deepEqual(await sends(question), { mine: true, its: false })
            await attach(its)
            await write(INPUT, '还没发的问题')
          } finally {
            deleting.release()
          }
          await delay(800)
          await back()
          assert.ok((await messages()).includes(question), 'the new question stays')
          assert.ok(await has(attached), 'and what stands in the field')
          assert.equal(await value(INPUT), '还没发的问题')
          await isStored(question, question)
          assert.deepEqual(await storedFiles(question), [mine])
          assert.equal(await listed(old), 0)
          assert.deepEqual(await sends(), { mine: true, its: true }, 'every picture is there')
          assert.equal(await has(missing), false)
          await ends([question, lately(1), '还没发的问题', lately()])
          await forGood()
        })
        // The daily cleaning is one more that takes conversations; here its work is done by the test.
        await test(`F13: ${how}, and the daily cleaning has taken it between the question and the yes: it does not come back`, async () => {
          const old = await begins('清理先删的对话')
          const confirm = await asked(old)
          await shown(`${confirm}:not(:disabled)`)
          chats(`DELETE FROM chats WHERE title = '${old}'`)
          await yes(confirm)
          await delay(500)
          await back()
          assert.equal((await messages()).includes(old), false, 'the page has left it')
          assert.deepEqual(await sends(`清理以后的问题${number}`), { mine: false, its: false })
          await isStored(`清理以后的问题${number}`, `看到了图片${sendings}。`)
          assert.equal(await listed(old), 0)
          await ends([`清理以后的问题${number}`, lately()])
          await forGood()
        })
      }
      // Decision 16.2: "A failure is told wherever the user is then".
      const told = async () => {
        const at = '[data-chat-deletion-failed]'
        await until('it is told', () => has(at), 4000)
        assert.ok((await text(at)).includes('对话删除失败'), await text(at))
        await shown(`${at} button`)
        await press(`${at} button`)
        await gone(at)
        await delay(300)
      }
      for (const [how, { by, asks: asked }] of Object.entries(HOW))
        await test(`F13: ${how}, the user goes to another page, and it fails: it is told there`, async () => {
          const old = await begins('删不掉也要说的对话')
          const confirm = await asked(old)
          await shown(`${confirm}:not(:disabled)`)
          const deleting = hold(deletions[by])
          try {
            chats(
              "CREATE TRIGGER test_refuses BEFORE DELETE ON chats BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END"
            )
            await yes(confirm)
            await until('the store has refused it', () => deleting.out)
            if (await has('[data-assistant-close]')) await press('[data-assistant-close]')
            await press('[data-notes-navigation]')
            await gone('[data-chat-manage-history], [data-assistant-history]')
            deleting.release()
            await told()
          } finally {
            deleting.release()
            chats('')
          }
          assert.equal(await listed(old), 1, 'it is still in the history')
          await back()
          await ends([])
          await forGood()
        })
      await test('F13: the deletion of the open conversation fails: it is told, the field keeps its picture, and the conversation is opened again and carried on', async () => {
        const old = await begins('删不掉的对话')
        await attach(mine)
        const confirm = await HOW['the open conversation is deleted by itself'].asks(old)
        try {
          chats(
            "CREATE TRIGGER test_refuses BEFORE DELETE ON chats BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END"
          )
          await yes(confirm)
          await told()
        } finally {
          chats('')
        }
        await backToThePage()
        assert.ok(await has(attached), 'the picture of the field stays')
        await openConversation(old)
        await until('it is open again', async () => (await messages()).includes(old), 6000)
        assert.deepEqual(await sends('删不掉就继续问。'), { mine: true, its: true })
        await isStored(old, '删不掉就继续问。')
        assert.deepEqual((await storedFiles(old)).sort(), [its, mine].sort())
        await ends([old, lately(1), '删不掉就继续问。', lately()])
      })
      // Z3: "the last one stays, with the message that it cannot be read". The list is refused by the
      // test: the thread that keeps the conversations cannot be made to fail for one request alone.
      await test('F13: a deletion fails, and the list cannot be read again after it: both are told, and the list stays', async () => {
        const old = await begins('删不掉也读不出的对话')
        const confirm = await HOW['the open conversation is deleted by itself'].asks(old)
        const shownNow = () =>
          js("document.querySelectorAll('[data-assistant-history-item]').length")
        const count = await shownNow()
        assert.ok(count > 0)
        try {
          chats(
            "CREATE TRIGGER test_refuses BEFORE DELETE ON chats BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END"
          )
          lists.push(async () => ({ ok: false, code: 'unavailable' }))
          await yes(confirm)
          await told()
          await until('it is told', async () => (await visible()).includes(NO_LIST), 4000)
          assert.equal(await shownNow(), count, 'the list stays')
          assert.ok((await text('[data-assistant-history]')).includes(old))
        } finally {
          chats('')
          lists.length = 0
        }
        await backToThePage()
        await ends([])
      })
      await test('F13: the files for an answer made anew are fetched, and its conversation is deleted meanwhile: nothing is sent, and the files are let go of', async () => {
        const old = await begins('重做时被删的对话')
        taken.length = letGoOf.length = 0
        openai.chat.toolSteps = [{ text: '不该有的回答。' }]
        const before = openai.requests.length
        const fetching = hold(taking)
        try {
          await canBeAnew()
          await press(ANEW)
          await until('they are being fetched', () => fetching.out)
          const confirm = await HOW['the open conversation is deleted by itself'].asks(old)
          await shown(`${confirm}:not(:disabled)`)
          await yes(confirm)
          await until('it is gone', async () => !(await listed(old)), 6000)
          // What the deletion let go of does not count: the program can have taken them after that.
          letGoOf.length = 0
        } finally {
          fetching.release()
        }
        await delay(800)
        assert.equal(openai.requests.length, before, 'nothing is sent')
        assert.ok(taken.length > 0)
        assert.deepEqual(
          taken.filter((id) => !letGoOf.includes(id)),
          [],
          'they are let go of once they have arrived'
        )
        await back()
        await ends([])
      })
      // Z4: "A conversation that was left and opened again is another one here, although its id is the same".
      await test('F13: a conversation is deleted while a save of it is under way, the deletion fails, it is opened again and its next save fails: the late answer to the first save does not take "not saved" away', async () => {
        const old = await begins('删不掉又打开的对话')
        const saving = hold(saves)
        const slow = `保存很慢的问题${number}`
        const had = [old, lately()]
        const question = `重新打开以后的问题${number}`
        try {
          await sends(slow)
          had.push(slow, lately())
          await until('its save has no answer yet', () => saving.out)
          const confirm = await HOW['the open conversation is deleted by itself'].asks(old)
          chats(
            "CREATE TRIGGER test_refuses BEFORE DELETE ON chats BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END"
          )
          await yes(confirm)
          await told()
          await backToThePage()
          await openConversation(old)
          await until('it is open again', async () => (await messages()).includes(old), 6000)
          chats(
            "CREATE TRIGGER test_refuses BEFORE UPDATE ON chats BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END"
          )
          await sends(question)
          await until('it is told', async () => (await visible()).includes(NOT_SAVED), 6000)
          saving.release()
          await delay(800)
          assert.ok((await visible()).includes(NOT_SAVED), 'it is still told')
          await ends([...had, question, lately()])
        } finally {
          saving.release()
          chats('')
          saves.length = 0
        }
        const last = `现在能保存了${number}`
        await sends(last)
        await isStored(old, last)
        await ends([...had, question, lately(1), last, lately()])
      })
      // Y11: nothing is to be deleted, so no deletion has failed.
      await test('a longer time to keep cannot be stored: that is told, and not that a deletion has failed', async () => {
        assert.ok((await js('window.chats.setRetention(30, [])')).ok)
        await settings()
        await press('[data-chat-retention]')
        await shown('[data-chat-retention-option="182"]')
        const at = '[data-chat-deletion-failed]'
        try {
          chats(
            "CREATE TRIGGER test_refuses BEFORE UPDATE ON settings BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END"
          )
          await press('[data-chat-retention-option="182"]')
          await until('it is told', () => has(at), 4000)
          const says = await text(at)
          assert.equal(says.includes('对话删除失败'), false, says)
          assert.ok(says.includes('保留期限没有保存'), says)
          await press(`${at} button`)
          await gone(at)
        } finally {
          chats('')
          await forGood()
        }
        await back()
      })
      // "One that … became too old, only after the question was shown, above all the open one that the
      // question calls not included, stays."
      await test('F13: a shorter time is chosen, and the open conversation, which the question calls not included, becomes too old before the yes: it stays, with its file', async () => {
        const other = await begins('早就旧了的对话')
        const old = await begins('差一点到期的对话')
        ages(other, 9)
        ages(old, 6)
        await settings()
        await press('[data-chat-retention]')
        await shown('[data-chat-retention-option="7"]')
        await press('[data-chat-retention-option="7"]')
        const confirm = '[data-chat-retention-confirm-apply]'
        await shown(confirm)
        assert.ok((await says()).includes(NOT_INCLUDED), await says())
        ages(old, 2)
        await yes(confirm)
        await until('the other one is gone', async () => !(await listed(other)), 6000)
        await delay(500)
        await forGood()
        assert.equal(await listed(old), 1, 'the open one stays')
        assert.deepEqual(await storedFiles(old), [its])
        await back()
        assert.deepEqual(await sends('到期以后呢？'), { mine: false, its: true })
        await ends([old, lately(1), '到期以后呢？', lately()])
      })
      // "An opening of one of them that is still under way … end[s] in the same step."
      await test('F13: a conversation is being opened and has been read, and the history with it is cleared: it does not come to the page, and what is asked then is stored', async () => {
        const first = await begins('正在打开的对话')
        await begins('开着的对话')
        const reading = hold(openings)
        const deleting = hold(deletions.clear)
        try {
          await openConversation(first)
          await until('it has been read', () => reading.out)
          const confirm = await HOW['the history is cleared in the settings'].asks(first)
          await shown(`${confirm}:not(:disabled)`)
          await yes(confirm)
          await until('it is gone', async () => !(await listed(first)), 6000)
          reading.release()
          await delay(800)
          await back()
          assert.equal((await messages()).includes(first), false, 'it does not come after the yes')
        } finally {
          reading.release()
          deleting.release()
        }
        await delay(800)
        await back()
        assert.equal((await messages()).includes(first), false, 'it is not on the page')
        const question = `清空时在打开${number}`
        await attach(mine)
        assert.deepEqual(await sends(question), { mine: true, its: false })
        await isStored(question, `看到了图片${sendings}。`)
        assert.deepEqual(await storedFiles(question), [mine])
        await ends([question, lately()])
      })
      await test('F13: a conversation is being opened and has been read, and a shorter time to keep takes it alone: it does not come to the page, and the open one stays', async () => {
        const first = await begins('正在打开就删的对话')
        const open = await begins('一直开着的对话')
        const reading = hold(openings)
        try {
          await openConversation(first)
          await until('it has been read', () => reading.out)
          const confirm = await HOW['a shorter time to keep is chosen'].asks(first)
          await shown(`${confirm}:not(:disabled)`)
          await yes(confirm)
          await until('it is gone', async () => !(await listed(first)), 6000)
        } finally {
          reading.release()
        }
        await delay(800)
        await back()
        const page = await messages()
        assert.deepEqual([page.includes(first), page.includes(open)], [false, true])
        assert.deepEqual(await sends('还在这里吗？'), { mine: false, its: true })
        await ends([open, lately(1), '还在这里吗？', lately()])
        await forGood()
      })
      // Decision 16.1: "the page never lets go of a file that stands on it".
      await test('F13: a question with a picture is being carried into a new conversation, and the open one is deleted meanwhile: the picture stays in the field, or stands in the new one', async () => {
        await service('chatgpt')
        const old = await begins('边带走边删的对话')
        await attach(mine)
        const question = `带走时被删${number}`
        await write(INPUT, question)
        await service('api')
        const carrying = hold(taking)
        try {
          await sendsInANewOne('带走以后的回答。')
          await until('its content has been taken', () => carrying.out)
          const confirm = await HOW['the history is cleared in the settings'].asks(old)
          await shown(`${confirm}:not(:disabled)`)
          await yes(confirm)
          await until('it is gone', async () => !(await listed(old)), 6000)
        } finally {
          carrying.release()
        }
        await delay(1000)
        await back()
        assert.equal((await messages()).includes(old), false)
        let answer = '带走以后的回答。'
        if (await has(attached)) {
          assert.equal(await value(INPUT), question, 'the question stands with it')
          assert.deepEqual(await sends(), { mine: true, its: false })
          answer = lately()
        } else await until('its answer', async () => (await messages()).includes(answer))
        await isStored(question, question)
        assert.deepEqual(await storedFiles(question), [mine])
        await ends([question, answer])
        await service('chatgpt')
      })

      // Decision 15.3: "While one is under way … the service is not changed, and none begins while the
      // service is being changed". The other service is chosen where the user chooses it.
      const PROVIDER = '[data-assistant-api-provider]'
      const choose = async (provider: string) => {
        if (await has(`${PROVIDER}:disabled`)) return
        await press(PROVIDER)
        const option = `[data-assistant-api-provider-option="${provider}"]`
        await shown(option)
        await press(option)
        await gone('[data-assistant-api-provider-menu]')
      }
      const key = `sk-ant-${'0'.repeat(40)}`
      const kept = await js(`window.ai.saveKey('anthropic', '${key}')`)
      assert.ok(kept.ok, JSON.stringify(kept))
      await js("window.ai.useProvider('openai')")
      for (const [name, first] of [
        [
          'a question with a picture is being carried into a new conversation, and the service is changed meanwhile',
          'the question'
        ],
        [
          'the service is being changed, and a question with a picture is to be carried into a new conversation',
          'the service'
        ]
      ])
        await test(`F13: ${name}: the question stands on the page with its picture`, async () => {
          await js("window.ai.useProvider('openai')")
          await service('chatgpt')
          const question = await begins('换服务时带走的问题')
          await service('api')
          await canBeAnew()
          const carrying = hold(taking)
          const changing = hold(services)
          try {
            if (first === 'the question') {
              await sendsInANewOne('换了服务。', ANEW)
              await until('its content has been taken', () => carrying.out)
              await choose('anthropic')
              await delay(300)
              carrying.release()
              await delay(800)
            } else {
              await choose('anthropic')
              await until('it is being changed', () => changing.out)
              openai.chat.toolSteps = [{ text: '换了服务。' }]
              if (await has(`${ANEW}:not(:disabled)`)) await press(ANEW)
              await delay(300)
              const begins = '[data-assistant-history-transfer-new]'
              if (await has(`${begins}:not(:disabled)`)) await press(begins)
              await delay(500)
              carrying.release()
            }
          } finally {
            carrying.release()
            changing.release()
          }
          await delay(1000)
          taking.length = 0
          services.length = 0
          // What waits for the user stands on the page as well.
          if (await has('[data-assistant-history-transfer-cancel]'))
            await press('[data-assistant-history-transfer-cancel]')
          const changed = '换了服务。'
          await ends([question, (await messages()).includes(changed) ? changed : lately()])
          assert.equal(await has(missing), false)
          await isStored(question, question)
          assert.deepEqual(await storedFiles(question), [its])
        })

      await js("window.ai.useProvider('openai')")
      await service('chatgpt')

      // Decision 16.1: "the reason is told, for each refused one of several that came together, also when
      // others of them were taken", and 16.4: "none waits for another one".
      const dropAll = (...given: string[]) =>
        js(
          `(() => { const data = new DataTransfer(); for (const one of [${given.join(',')}]) data.items.add(one); for (const type of ['dragenter', 'dragover', 'drop']) ${q(INPUT)}.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true })); return true })()`
        )
      for (const [when, given] of [
        ['first', ["new File(['nur Text'], 'notiz.txt')", image(mine)]],
        ['last', [image(mine), "new File(['nur Text'], 'notiz.txt')"]]
      ] as const)
        await test(`F13: two files come together, and the ${when} one is refused: the other one stands there, and the reason stays on the page`, async () => {
          await back()
          await newConversation()
          await dropAll(...given)
          await stands(1)
          await delay(800)
          const page = await visible()
          assert.ok(page.includes('“notiz.txt”没有附上：只支持 PNG、JPEG、WebP 图片和 PDF'), page)
          await ends([])
          await removeFiles()
        })
      await test('F13: two files come together, and the first one is never read: the other one arrives, the closing asks, and the first one is taken away', async () => {
        await newConversation()
        await js(
          `(() => { const undo = []; const slow = (one) => one instanceof File && one.name === 'langsam.png'; const on = (where, name, never) => { const real = where[name]; if (!real) return; where[name] = function (...args) { return slow(this) || slow(args[0]) ? never() : real.apply(this, args) }; undo.push(() => { where[name] = real }) }; for (const name of ['arrayBuffer', 'bytes']) on(Blob.prototype, name, () => new Promise(() => {})); on(Blob.prototype, 'stream', () => new ReadableStream()); for (const name of ['readAsArrayBuffer', 'readAsDataURL', 'readAsBinaryString']) on(FileReader.prototype, name, () => undefined); window.readOn = () => { for (const one of undo.splice(0)) one(); return true }; return true })()`
        )
        try {
          await dropAll(image(its).replace('bild.png', 'langsam.png'), image(mine))
          await stands(1)
          assert.equal(await filesComing(), 1, 'the first one is still on its way')
          await question('window')
          if (!(await has('[data-assistant-file-coming]'))) await press(COMING)
          await shown('[data-assistant-file-coming] [data-assistant-file-remove]')
          await press('[data-assistant-file-coming] [data-assistant-file-remove]')
          await until('it is taken away', async () => (await filesComing()) === 0)
          assert.deepEqual(await sends('只有第二张。'), { mine: true, its: false })
          await ends(['只有第二张。', lately()])
        } finally {
          await js('window.readOn()')
          while (await filesComing()) {
            const REMOVE = '[data-assistant-file-coming] [data-assistant-file-remove]'
            if (!(await has(REMOVE))) await press(COMING)
            await shown(REMOVE)
            const left = await filesComing()
            await press(REMOVE)
            await until('one less', async () => (await filesComing()) < left)
          }
        }
      })

      // Decision 16.2: "The rounds that a save left out for its limits leave the page with its answer, also
      // when the conversation has changed meanwhile". The limits are far away: the answer is altered here.
      await test('F13: a save has left out the first round with its picture, its answer comes after the next question, whose save fails: the round leaves the page', async () => {
        await newConversation()
        const first = `存不下的第一轮${++number}`
        await attach(its)
        const { opened, release } = gate()
        let out = false
        // The save after its answer; the one that has only the question has nothing to leave out.
        const alters = async (reply: unknown): Promise<unknown> => {
          if (!(await stored(first)).includes('第二轮的回答')) {
            saves.unshift(alters)
            return reply
          }
          await losesFiles(first)
          out = true
          await opened
          return { ...(reply as object), omitted: true, dropped: [0, 1] }
        }
        assert.deepEqual(await sends(first), { mine: false, its: true })
        await isStored(first, `看到了图片${sendings}。`)
        await delay(300)
        saves.push(alters)
        await t.ask('第二轮', [{ text: '第二轮的回答。' }])
        await until('its save has no answer yet', () => out)
        try {
          chats(
            "CREATE TRIGGER test_refuses BEFORE UPDATE ON chats BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END"
          )
          openai.chat.toolSteps = [{ text: '第三轮的回答。' }]
          await write(INPUT, '第三轮')
          await press('[data-assistant-send]')
          await until('it is asked', async () => (await messages()).includes('第三轮'))
          release()
          await until('it was refused', async () => (await visible()).includes(NOT_SAVED), 6000)
        } finally {
          release()
          chats('')
          saves.length = 0
        }
        await delay(500)
        // The first round has left the page, and the later ones stay. Its file was gone for the third one.
        await ends(['第二轮', '第二轮的回答。', '第三轮', FILE_GONE])
      })
      adding.length = 0
      await removeFiles()
      await newConversation()
      await delay(500)
      t.answer(1)
      quit()
    },
    // Decision 16.5: "What waits keeps no copy". The limits of the store are far away: the answer of a save
    // is altered here, and the file is lost to the store as it would be with it.
    async 'pages-late'() {
      const taking = replies('ai:attach-take')
      // The saves that the store has refused, as it answers them itself: what each of them had.
      const refusedSaves: string[] = []
      const saves = replies('chats:save', (reply: { ok: boolean }, input: unknown) => {
        if (!reply.ok) refusedSaves.push(JSON.stringify(input))
      })
      const isRefused = (what: string) =>
        until(
          `the save with "${what}" has failed`,
          () => refusedSaves.some((one) => one.includes(what)),
          6000
        )
      const noteSaves = replies('notes:save')
      const states = replies('ai:status')
      const starts = replies('ai:chat-start')
      await open()
      await t.signIn()
      await t.assistant()
      await js("window.ai.saveKey('openai', 'sk-test-01234567890123456789')")
      await js("window.ai.useProvider('openai')")
      let number = 0
      const losesFile = async (title: string, png: string) => {
        const { chats: kept } = await js('window.chats.list()')
        const { id } = kept.find((one: { title: string }) => one.title === title)
        const hex = Buffer.from(png, 'base64').toString('hex')
        chats(`DELETE FROM attachments WHERE chat_id = '${id}' AND content = X'${hex}'`)
      }
      // The save that has this text says, late, that it has left out the first round.
      function leavesOut(title: string, text: string) {
        const { opened, release } = gate()
        const state = { out: false, release }
        const alters = async (reply: unknown): Promise<unknown> => {
          if (!(await stored(title)).includes(text)) {
            saves.unshift(alters)
            return reply
          }
          // First the file: this also takes away the trigger that a test sets once the save is out.
          await losesFile(title, its)
          state.out = true
          await opened
          return { ...(reply as object), omitted: true, dropped: [0, 1] }
        }
        saves.push(alters)
        return state
      }
      const times = (page: string, what: string) => page.split(what).length - 1
      const CONTINUE = '[data-assistant-history-transfer-continue]'
      for (const [when, waits] of [
        ['the files of its question are fetched', 'files'],
        ['the user is asked who may get the history', 'asked']
      ] as const)
        await test(`F13: the last answer is being made anew, and while ${when} the late answer of a save takes the first round away: every other round is there once, and what is typed stays`, async () => {
          await service('chatgpt')
          await newConversation()
          const [first, second] = [`让位的第一轮${++number}。`, `要重做的第二轮${number}。`]
          await attach(its)
          assert.deepEqual(await sends(first), { mine: false, its: true })
          await isStored(first, `看到了图片${sendings}。`)
          await delay(300)
          const old = `看到了图片${sendings + 1}。`
          const saving = leavesOut(first, old)
          const typed = `等的时候写的${number}`
          const answer = `重做的回答${number}。`
          let fetching: ReturnType<typeof hold> | undefined
          try {
            await attach(mine)
            assert.equal((await sends(second)).mine, true)
            await until('its save has no answer yet', () => saving.out)
            await canBeAnew()
            const went = goesAlong()
            openai.chat.toolSteps = [{ text: answer }]
            if (waits === 'files') {
              fetching = hold(taking)
              await press(ANEW)
              await until('they are being fetched', () => fetching!.out)
              // "No other question is sent while it waits … what is typed meanwhile stays in the field."
              await write(INPUT, typed)
              await js(
                `${q(INPUT)}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); true`
              )
            } else {
              await write(INPUT, typed)
              await service('api')
              await canBeAnew()
              await press(ANEW)
              await shown(CONTINUE)
            }
            saving.release()
            await until('the first round has gone', async () => !(await messages()).includes(first))
            fetching?.release()
            if (waits === 'asked') await press(CONTINUE)
            await until('the new answer', async () => (await messages()).includes(answer), 8000)
            await canBeAnew()
            assert.deepEqual(
              went(),
              { mine: true, its: false },
              'and the request has what is there'
            )
          } finally {
            saving.release()
            fetching?.release()
            saves.length = 0
            taking.length = 0
          }
          const page = await messages()
          assert.deepEqual(
            [first, second, old, answer].map((what) => times(page, what)),
            [0, 1, 0, 1],
            page
          )
          await ends([second, answer], { field: typed })
          await isStored(second, answer).catch(() => isStored(first, answer))
        })
      await service('chatgpt')
      await test('F13: an answer is being made anew, a card is opened on the old one meanwhile, and the file of its question is not to be had: the file is shown as missing, the card stays, and nothing is sent', async () => {
        await service('chatgpt')
        await newConversation()
        const [question, onCard] = ['文件没有了，卡片也开着', '等文件的时候写的。']
        await attach(its)
        assert.deepEqual(await sends(question), { mine: false, its: true })
        const reply = `看到了图片${sendings}。`
        await isStored(question, reply)
        await delay(300)
        await losesFiles(question)
        const before = openai.requests.length
        openai.chat.toolSteps = [{ text: '不该有的回答。' }]
        const fetching = hold(taking)
        try {
          await canBeAnew()
          await press(ANEW)
          await until('it is being fetched', () => fetching.out)
          await press('article:last-of-type [data-assistant-save-note]')
          await shown(CARD_TEXT)
          await type(CARD_TEXT, onCard)
          fetching.release()
          await until('the file is shown as missing', () => has(missing), 4000)
          await delay(500)
          assert.equal(openai.requests.length, before, 'nothing is sent')
          assert.ok((await visible()).includes(CARD_FIRST), 'the card is told first')
          await ends([question, reply], { card: onCard })
        } finally {
          fetching.release()
          openai.chat.toolSteps = []
          taking.length = 0
        }
        await press('[data-note-card-discard]')
      })
      // Decision 16.2: "one that must stay there now (its card is open) has its files shown as missing."
      await test('F13: a save has left out the first round with its picture, a card of it is open, and no further save succeeds: the round stays, and its file is shown as missing at once', async () => {
        await newConversation()
        const first = `卡片开着的第一轮${++number}。`
        const onCard = `迟到以前写在卡片上的${number}。`
        await attach(its)
        assert.deepEqual(await sends(first), { mine: false, its: true })
        await isStored(first, `看到了图片${sendings}。`)
        await delay(300)
        const answer = `第二轮的回答${number}。`
        const saving = leavesOut(first, answer)
        try {
          await t.ask(`第二轮${number}`, [{ text: answer }])
          await until('its save has no answer yet', () => saving.out)
          assert.equal(await has(missing), false, 'the case is met: nothing is missing yet')
          // The save went out without the card, so the store was free to leave the round out.
          await js(
            `document.querySelectorAll('[data-assistant-message]')[1].closest('article').querySelector('[data-assistant-save-note]').click()`
          )
          await shown(CARD_TEXT)
          await type(CARD_TEXT, onCard)
          chats(
            "CREATE TRIGGER test_refuses BEFORE UPDATE ON chats BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END"
          )
          const requests = openai.requests.length
          saving.release()
          await until('its file is shown as missing', () => has(missing), 3000)
          assert.ok((await messages()).includes(first), 'the round stays')
          assert.ok(await has(CARD_TEXT), 'with its card')
          assert.equal(openai.requests.length, requests, 'no question was needed for it')
          // The next save is made, and it fails.
          await t.ask(`第三轮${number}`, [{ text: `第三轮的回答${number}。` }])
          await until('it is told', async () => (await visible()).includes(NOT_SAVED), 6000)
          const third = [`第三轮${number}`, `第三轮的回答${number}。`]
          await isRefused(third[1])
          await ends([first, lately(), `第二轮${number}`, answer, ...third], { card: onCard })
          assert.ok(await has(missing), 'its file is shown as missing')
        } finally {
          saving.release()
          chats('')
          saves.length = 0
        }
        await press('[data-note-card-discard]')
      })
      // 16.5: "what had to hold for the step to begin must hold when it makes its change": no answer is made
      // anew in a full conversation. The store's "full" is put in here; Q3 has the real one.
      await test('F13: the last answer is being made anew, and while the files of its question are fetched the late answer of a save says that the conversation is full: nothing is sent, and the old answer stays', async () => {
        await newConversation()
        const question = `要满了的问题${++number}。`
        const old = `看到了图片${sendings + 1}。`
        const { opened, release } = gate()
        let out = false
        const full = async (reply: unknown): Promise<unknown> => {
          if (!(await stored(question)).includes(old)) {
            saves.unshift(full)
            return reply
          }
          out = true
          await opened
          return { ok: false, code: 'full' }
        }
        saves.push(full)
        let fetching: ReturnType<typeof hold> | undefined
        try {
          await attach(mine)
          await sends(question)
          await until('its save has no answer yet', () => out)
          await canBeAnew()
          fetching = hold(taking)
          await press(ANEW)
          await until('they are being fetched', () => fetching!.out)
          const requests = openai.requests.length
          release()
          await until('it is full', () => has('[data-assistant-conversation-full]'))
          fetching.release()
          await delay(800)
          assert.equal(openai.requests.length, requests, 'nothing is sent')
          await ends([question, old])
        } finally {
          release()
          fetching?.release()
          saves.length = 0
          taking.length = 0
        }
      })
      // "The rounds for a request are put together after the last wait before it is sent."
      await test('F13: a page of the open book is being read for a question, and the late answer of a save takes the first round away: the request does not have it', async () => {
        const opens = '[data-open-resource$=".pdf"]'
        const span = "document.querySelector('.page .textLayer span')"
        await press('[data-library-navigation-page]')
        await until('the list', () => has(`${opens}, [data-register-all]:not(:disabled)`))
        if (!(await has(opens))) await press('[data-register-all]')
        await until('registered', () => has(opens))
        await press(opens)
        await until('the page of the book', () => js(`!!${span}`))
        await newConversation()
        const [first, second, third] = [1, 2, 3].map((at) => `读书时的第${at}个问题${number}。`)
        number++
        await attach(its)
        assert.deepEqual(await sends(first), { mine: false, its: true })
        await isStored(first, `看到了图片${sendings}。`)
        await delay(300)
        const saving = leavesOut(first, `看到了图片${sendings + 1}。`)
        try {
          await sends(second)
          await until('its save has no answer yet', () => saving.out)
          await js(
            `(() => { const real = Worker.prototype.postMessage; const kept = []; Worker.prototype.postMessage = function (...args) { kept.push(() => real.apply(this, args)) }; window.pageOn = () => { Worker.prototype.postMessage = real; const count = kept.length; for (const one of kept.splice(0)) one(); return count }; return true })()`
          )
          const before = openai.requests.length
          openai.chat.toolSteps = [{ text: '读过这一页的回答。' }]
          await write(INPUT, third)
          await press('[data-assistant-send]')
          await until('it is asked', async () => (await messages()).includes(third))
          assert.equal(openai.requests.length, before, 'the case is met: the page is being read')
          saving.release()
          await until('the first round has gone', async () => !(await messages()).includes(first))
          assert.equal(openai.requests.length, before, 'the page is still being read')
          assert.ok((await js('window.pageOn()')) > 0, 'its reading was held')
          await until('the answer', async () => (await messages()).includes('读过这一页的回答。'))
          const { body } = openai.requests[before]
          assert.deepEqual(
            [first, second, third].map((what) => body.includes(what)),
            [false, true, true]
          )
          await ends([second, lately(), third, '读过这一页的回答。'])
        } finally {
          await js('window.pageOn?.() ?? 0')
          saving.release()
          saves.length = 0
        }
      })
      // Z2, 16.5: "what had to hold for the step to begin must hold when it makes its change". Every order
      // that can happen; no save succeeds from the beginning, and the one that follows them is seen to fail.
      const EVENTS = {
        late: 'the late answer of a save takes the first round away',
        files: 'the files of the question come',
        types: 'the user types',
        card: 'the user opens a card on the old answer and writes on it'
      } as const
      type Happens = keyof typeof EVENTS
      const orders = (left: readonly Happens[]): Happens[][] =>
        left.length
          ? left.flatMap((one) =>
              orders(left.filter((other) => other !== one)).map((rest) => [one, ...rest])
            )
          : [[]]
      const possible = [
        ...orders(['late', 'files', 'types']),
        // The old answer has gone with the coming of the files: no card is opened on it any more.
        ...orders(['late', 'files', 'types', 'card']).filter(
          (order) => order.indexOf('card') < order.indexOf('files')
        )
      ]
      for (const order of possible)
        await test(`F13: the last answer is being made anew, no save succeeds any more, and: ${order.map((one) => EVENTS[one]).join('; ')}: after each of them every round is there once, in its order, with what is typed`, async () => {
          await newConversation()
          const [first, second] = [`顺序的第一轮${++number}。`, `顺序的第二轮${number}。`]
          const [typed, onCard] = [`顺序里写的${number}`, `用户在卡片上写的${number}。`]
          const answer = `顺序里重做的回答${number}。`
          await attach(its)
          assert.deepEqual(await sends(first), { mine: false, its: true })
          const firstAnswer = `看到了图片${sendings}。`
          await isStored(first, firstAnswer)
          await delay(300)
          const old = `看到了图片${sendings + 1}。`
          const saving = leavesOut(first, old)
          // The store has the file of the first round no more, and the page does not know it yet: the
          // request cannot have it, so "nothing is sent, that is told, and the file is shown as missing".
          const early = order.indexOf('files') < order.indexOf('late')
          const comes = early ? FILE_GONE : answer
          let fetching: ReturnType<typeof hold> | undefined
          const done = new Set<Happens>()
          let asked = ''
          const holds = async (after: string, field = done.has('types') ? typed : '') => {
            const replaced = done.has('files') && !order.includes('card')
            const expected = [
              ...(done.has('late') ? [] : [first, firstAnswer]),
              second,
              replaced ? comes : old,
              ...(asked ? [asked, lately()] : [])
            ]
            try {
              await ends(expected, { field, card: done.has('card') ? onCard : undefined })
            } catch (error) {
              throw new Error(`after: ${after}`, { cause: error })
            }
          }
          try {
            await attach(mine)
            assert.equal((await sends(second)).mine, true)
            await until('its save has no answer yet', () => saving.out)
            chats(
              "CREATE TRIGGER test_refuses BEFORE UPDATE ON chats BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END"
            )
            await canBeAnew()
            openai.chat.toolSteps = [{ text: answer }]
            fetching = hold(taking)
            await press(ANEW)
            await until('they are being fetched', () => fetching!.out)
            const requests = openai.requests.length
            const happens: Record<Happens, () => Promise<unknown>> = {
              async late() {
                saving.release()
                await until('the first round has gone', async () => (await rounds()).length === 2)
              },
              async files() {
                fetching!.release()
                if (order.includes('card')) {
                  await until(
                    'it is told',
                    async () => (await visible()).includes(CARD_FIRST),
                    4000
                  )
                  await delay(300)
                  assert.equal(openai.requests.length, requests, 'nothing is asked')
                } else
                  await until(
                    'what comes in its place',
                    async () => (await messages()).includes(comes),
                    8000
                  )
              },
              types: () => write(INPUT, typed),
              async card() {
                await press('article:last-of-type [data-assistant-save-note]')
                await shown(CARD_TEXT)
                await type(CARD_TEXT, onCard)
              }
            }
            for (const one of order) {
              await happens[one]()
              done.add(one)
              await holds(EVENTS[one])
            }
            // The next save is made, and it fails.
            asked = `都来过以后的问题${number}`
            await sends(asked)
            await isRefused(asked)
            await until('it is told', async () => (await visible()).includes(NOT_SAVED), 4000)
            await holds('after the save that failed', '')
            const after = `失败以后写的${number}`
            await write(INPUT, after)
            await holds('after the typing that followed it', after)
          } finally {
            saving.release()
            fetching?.release()
            chats('')
            saves.length = 0
            taking.length = 0
          }
          if (order.includes('card')) await press('[data-note-card-discard]')
          const last = `之后的问题${number}`
          await sends(last)
          const answered = order.includes('card') ? old : comes
          await ends([second, answered, asked, lately(1), last, lately()])
          await until(
            'all of it is stored',
            async () =>
              (await stored(second)).includes(last) || (await stored(first)).includes(last),
            6000
          )
        })
      // 16.5: "A question that a button puts into the field and sends by itself …"
      const EXPLAINS = '[data-dictionary-entry="1358280"] [data-dictionary-ai="explain"]'
      const word = async () => {
        await press('[data-dictionary-navigation]')
        await shown('[data-dictionary-search]')
        await type('[data-dictionary-search]', 'たべる')
        await until('the word', () => has(EXPLAINS))
      }
      const PASSAGE = '[data-assistant-context]'
      const CHANGED = '用户改过的问题'
      const changes: Record<string, { does(): Promise<unknown>; holds(): Promise<void> }> = {
        'a picture is pasted beside it': {
          does: () => attach(mine),
          async holds() {
            assert.ok(await has(attached), 'the picture stays')
            assert.ok(await has(PASSAGE), 'and the passage')
          }
        },
        'its passage is taken away': {
          does: async () => {
            await press(`${PASSAGE} button`)
            await gone(PASSAGE)
          },
          async holds() {
            assert.equal(await has(PASSAGE), false)
          }
        },
        'its text is changed': {
          does: () => type(INPUT, CHANGED),
          holds: async () => undefined
        }
      }
      for (const [what, { does, holds }] of Object.entries(changes))
        await test(`F13: a button puts a question into the field, and before the service has answered ${what}: nothing is sent, and what stands there stays`, async () => {
          await newConversation()
          await word()
          openai.chat.toolSteps = [{ text: '不该有的回答。' }]
          const before = openai.requests.length
          const asking = hold(states)
          let put = ''
          try {
            await press(EXPLAINS)
            await until('the service is asked', () => asking.out)
            await until('the question stands there', async () => (await value(INPUT)) !== '')
            put = await value(INPUT)
            await does()
          } finally {
            asking.release()
          }
          await delay(1000)
          assert.equal(openai.requests.length, before, 'nothing is sent')
          // The question stays, or what the user has made of it.
          await ends([], { field: what === 'its text is changed' ? CHANGED : put })
          await holds()
          states.length = 0
          await removePassages()
        })
      for (const what of ['another one', 'the same one'] as const)
        await test(`F13: a button puts a question into the field, and before the service has answered ${what} is opened: nothing is sent`, async () => {
          const [here, there] = [`提问时开着的${++number}`, `提问时打开的${number}`]
          for (const title of [there, here]) {
            await newConversation()
            await sends(title)
            await isStored(title, `看到了图片${sendings}。`)
          }
          await word()
          openai.chat.toolSteps = [{ text: '不该有的回答。' }]
          const before = openai.requests.length
          const opened = what === 'the same one' ? here : there
          const asking = hold(states)
          try {
            await press(EXPLAINS)
            await until('the service is asked', () => asking.out)
            await openConversation(opened)
            await until('it is open', async () => !(await has('[data-assistant-history]')), 6000)
            await until('with its rounds', async () => (await messages()).includes(opened))
          } finally {
            asking.release()
          }
          await delay(1000)
          assert.equal(openai.requests.length, before, 'nothing is sent')
          // The words that a button has put there belong to the conversation that was left.
          await ends([opened, lately(what === 'the same one' ? 0 : 1)])
          states.length = 0
          await removePassages()
        })
      async function removePassages() {
        while (await has(PASSAGE)) {
          const count = () => js(`document.querySelectorAll('${PASSAGE}').length`)
          const before = await count()
          await press(`${PASSAGE} button`)
          await until('one less', async () => (await count()) < before)
        }
      }
      // While an answer is under way the passage waits in the field.
      const passageWaits = async (question: string) => {
        const { delayMs } = openai.chat
        openai.chat.toolSteps = []
        openai.chat.delayMs = 60_000
        try {
          await write(INPUT, question)
          await press('[data-assistant-send]')
          await until('it is on its way', async () => (await messages()).includes(question))
          await word()
          await press(EXPLAINS)
          await until('the passage waits', () => has(PASSAGE))
        } finally {
          openai.chat.delayMs = delayMs
          if (await has('[data-assistant-stop]')) await press('[data-assistant-stop]')
          await gone('[data-assistant-stop]')
        }
      }
      await test('F13: a passage waits for the next question, and the last answer is made anew: the passage stays', async () => {
        await service('chatgpt')
        await newConversation()
        const question = `摘录等着时重做${++number}`
        await passageWaits(question)
        const field = await value(INPUT)
        const answer = `摘录还在的回答${number}。`
        await anew(answer)
        await ends([question, answer], { field })
        assert.ok(await has(PASSAGE), 'it stays')
        await removePassages()
      })
      await test('F13: a passage waits for the next question, and after a change of the service the last answer is made anew in a new conversation: the passage stays', async () => {
        await service('chatgpt')
        await newConversation()
        const question = `摘录等着时换对话${++number}`
        await passageWaits(question)
        const field = await value(INPUT)
        await service('api')
        await canBeAnew()
        const answer = `新对话里重做的回答${number}。`
        await sendsInANewOne(answer, ANEW)
        await until('the new answer', async () => (await messages()).includes(answer), 8000)
        assert.ok(await has(PASSAGE), 'it stays')
        await ends([question, answer], { field })
        await removePassages()
        await service('chatgpt')
      })
      await test('F13: a sending was stopped, and its refusal comes late, when the next question has been answered: nothing changes', async () => {
        await newConversation()
        const [first, second] = [`停下的问题${++number}`, `停下以后的问题${number}`]
        const { opened, release } = gate()
        const { delayMs } = openai.chat
        let out = false
        starts.push(async () => {
          out = true
          await opened
          return { ok: false, code: 'failed' }
        })
        try {
          // The service gives no answer before the stop.
          openai.chat.toolSteps = []
          openai.chat.delayMs = 60_000
          await write(INPUT, first)
          await press('[data-assistant-send]')
          await until('it is on its way', () => out)
          await press('[data-assistant-stop]')
          await gone('[data-assistant-stop]')
          assert.ok((await rounds()).length === 2 && (await messages()).includes(first))
          openai.chat.delayMs = delayMs
          await sends(second)
          const before = [await rounds(), await visible()]
          release()
          await delay(800)
          assert.deepEqual([await rounds(), await visible()], before)
          await ends([first, STOPPED, second, lately()])
        } finally {
          openai.chat.delayMs = delayMs
          release()
          starts.length = 0
        }
      })
      // F8: "The state of a note card changes, and in the same moment … the conversation is left." The page
      // draws a change a moment after it has heard of it; that moment is held here.
      await test('F8: a card hears that its note is written, and before the page has drawn it a new conversation is begun: the conversation is stored with the card as written', async () => {
        await newConversation()
        const first = `写完就离开的对话${++number}。`
        const args = { title: `写完就离开${number}`, text: '助手写的。', noteId: null }
        await t.ask(first, [{ calls: [{ name: 'propose_note', args }] }, { text: '等你确认。' }])
        await until('the card is ready', () => has('[data-note-card-confirm]:not(:disabled)'))
        await isStored(first, '等你确认。')
        const written = '"proposalStatuses":["completed"]'
        const writing = hold(noteSaves)
        try {
          await press('[data-note-card-confirm]')
          await until('the card writes', () => writing.out)
          await delay(500)
          assert.equal((await stored(first)).includes(written), false, 'not told yet')
          await js(
            `(() => { const real = MessagePort.prototype.postMessage; const kept = []; MessagePort.prototype.postMessage = function (...args) { kept.push(() => real.apply(this, args)) }; window.drawOn = () => { MessagePort.prototype.postMessage = real; for (const one of kept.splice(0)) one(); return kept.length }; return true })()`
          )
          writing.release()
          await delay(500)
          await js(`${q('[data-assistant-new]')}.click(); window.drawOn(); true`)
        } finally {
          await js('window.drawOn?.() ?? 0')
          writing.release()
        }
        await delay(1000)
        if (await has(ASKED)) await answerAsked('first')
        await isStored(first, written)
      })
      await newConversation()
      await delay(500)
      t.answer(1)
      quit()
    },
    async 'pages-file-unsent-change'() {
      await open({ relaunch })
      await t.signIn()
      await t.assistant()
      await newConversation()
      await attach(mine)
      assert.equal(await value(INPUT), '', 'no text waits')
      await stopsChange(
        'Q4: a file waits for the next question, and no text: it stops a change of the folder',
        'the picture is lost'
      )
      if (changed) return quit()
      await test('Q4: it is still there, and the user takes it away', async () => {
        await t.assistant()
        assert.ok(await has(attached))
        await removeFiles()
      })
      await changeGoesThrough()
    },

    // V14: the saving of the conversation after an earlier answer is still out when the next question
    // is sent. The closing waits for that one, and the question, whose answer is under way, is saved
    // too. scripts/smoke.ts looks for it when the program has ended.
    async 'pages-question-under-way'() {
      const saves = replies('chats:save')
      await open()
      await t.signIn()
      await t.assistant()
      await newConversation()
      const { opened, release } = gate()
      let out = false
      // However often it is saved after the first answer: each reply waits.
      saves.push(
        ...Array(4).fill(async (reply: unknown) => {
          out = true
          await opened
          return reply
        })
      )
      await t.ask('V14 的第一个问题', [{ text: '第一个回答。' }])
      await until('its saving has no reply yet', () => out)
      openai.chat.delayMs = 60_000
      await write(INPUT, 'V14 的第二个问题')
      await press('[data-assistant-send]')
      await until('the second question is on its way', async () =>
        (await messages()).includes('V14 的第二个问题')
      )
      assert.equal(await value(INPUT), '', 'it is sent')
      t.answer(0)
      quit()
      await delay(1000)
      release()
    },

    // V11: "whatever the form of the refusal (an addition to a note that is not carried out because
    // the note is another one meanwhile too), the closing stops like after a failed save."
    async 'pages-card-changed'() {
      const field = '[data-note-card-section] textarea'
      const given = '助手要加上的一段。'
      let target = ''
      let refused: { kind: string; reason?: string } | null = null
      // The note is changed in the moment in which the addition is handed over, and the user closes.
      const handle = ipcMain.handle.bind(ipcMain)
      ipcMain.handle = (channel, listener) =>
        handle(
          channel,
          channel !== 'notes:save'
            ? listener
            : async (event, request) => {
                if (request.useCase !== 'notes.append' || refused) return listener(event, request)
                const { body_revision } = database((db) =>
                  db.prepare('SELECT body_revision FROM notes WHERE id = ?').get(target)!
                )
                const { libraryId } = request
                const body = { expectedRevision: body_revision, json: plain('同时改过的正文。') }
                const changed = await listener(event, {
                  ...request,
                  requestId: randomUUID(),
                  useCase: 'notes.update',
                  input: { contractVersion: 1, libraryId, noteId: target, changes: { body } }
                })
                assert.equal(changed.kind, 'committed')
                t.app.quit()
                refused = await listener(event, request)
                return refused
              }
        )
      await open()
      await test('a card with an addition to a note', async () => {
        await t.createNote('会同时改的笔记')
        target = await t.idOf('会同时改的笔记')
        await t.signIn()
        await t.assistant()
        const args = { title: '会同时改的笔记', text: given, noteId: target }
        await t.ask('加到这条笔记里', [
          { calls: [{ name: 'propose_note', args }] },
          { text: '等你确认。' }
        ])
        await until('the card is ready', () => has('[data-note-card-confirm]:not(:disabled)'))
        assert.equal(await value(field), given)
      })
      await asks(
        'V11: the addition is not carried out while the program closes, because the note has changed: it is stopped, and the text is there',
        'the addition is lost',
        async () => {
          await question(() => press('[data-note-card-confirm]'))
          assert.deepEqual(
            [refused?.kind, refused?.reason],
            ['not_committed', 'revision_conflict'],
            'refused for this reason'
          )
          assert.equal(await value(field), given)
          assert.ok(!bodies().includes(given), 'and it is not in the note')
        }
      )
      t.answer(1)
      quit()
    },

    // R2: "while the form reads what is stored, an earlier version or a file, it takes no typing."
    async 'pages-style-late'() {
      const file = path.join(root, '从文件来.css')
      writeFileSync(file, '.d { color: rgb(9, 9, 9) }')
      const css = '[data-style-css]'
      const plans = {
        look: replies('dictionary:style'),
        version: replies('dictionary:style-version'),
        file: replies('dictionary:import-css')
      }
      await open({ pickDictionaryCss: async () => file })
      const EDITOR = '[data-dictionary-style-editor]'
      const custom = async () => {
        if (!(await has(css)) && (await has('[data-style-mode="custom"]:not(:disabled)')))
          await press('[data-style-mode="custom"]')
      }
      // With the real keys of the window, into the form if that takes them.
      async function keys(typed: string) {
        await custom()
        await js(`${q(css)}?.focus(); true`)
        await t.window().webContents.insertText(typed)
        await delay(300)
        return (await has(css)) ? value(css) : ''
      }
      // The reply is on its way and the user types. An error is made up by the test, in the place
      // of the reply: what the program answers when it cannot read.
      async function reading(
        reads: keyof typeof plans,
        error: string | null,
        begin: () => Promise<void>,
        arrives?: string
      ) {
        const { opened, release } = gate()
        let here = false
        plans[reads].push(async (reply) => {
          here = true
          await opened
          return error === null ? reply : { ok: false, code: error }
        })
        const early = `/* 读取${reads}时写的 */`
        const late = '/* 读完以后写的 */'
        // What the form holds before the reading begins; it may hide the field meanwhile.
        const was = (await has(css)) ? await value(css) : ''
        assert.equal(was !== '', reads !== 'look', 'the form holds a text, unless it is opened now')
        try {
          await begin()
          await until('it is being read', () => here)
          for (let turn = 0; turn < 3; turn++) {
            const now = await keys(early)
            if (await has(css)) assert.equal(now, was, 'while it reads, the form takes no typing')
          }
        } finally {
          release()
        }
        const now = error === null && arrives !== undefined ? arrives : was
        await until('what was read is there, and the form takes typing again', async () => {
          const taken = await keys(late)
          return taken.includes(late) && taken.replaceAll(late, '') === now
        })
        await delay(500)
        const kept = await value(css)
        assert.ok(kept.includes(late), 'and nothing writes over it')
        assert.ok(!kept.includes(early), 'what was typed before does not come after all')
      }
      // The form is closed, whatever a case before has left: what it has typed is thrown away.
      async function closed() {
        if (!(await has(EDITOR))) return
        await until('the form has gone', async () => {
          if (await has(ASKED)) await press(`${ASKED} button:last-of-type`)
          else {
            t.window().webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
            t.window().webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
          }
          await delay(300)
          return !(await has(EDITOR))
        })
      }
      async function form() {
        await closed()
        await press('[data-dictionary-style]')
        await until('what is stored', () => has('[data-style-save]:not(:disabled)'))
        await until('the form', () => has('[data-style-mode="custom"]:not(:disabled)'))
        await press('[data-style-mode="custom"]')
        await shown(css)
      }
      const save = async (content: string) => {
        await type(css, content)
        await press('[data-style-save]')
        await until('it is saved', async () => {
          const { dictionaries } = await js('window.dictionary.imported()')
          const { style } = await js(`window.dictionary.style('${dictionaries[0].id}')`)
          return style.css === content && has('[data-style-save]:not(:disabled)')
        })
        await delay(300)
      }
      await test('the dictionary of the next cases', async () => {
        await press('[data-dictionary-navigation]')
        await press('[data-dictionary-import]')
        await until('the dictionary to import', () => has('[data-dictionary-proposal]'))
        await press('[data-dictionary-confirm]')
        await until('the import', () => has('[data-dictionary-style]'))
      })
      for (const [how, look, version, unread] of [
        ['well', null, null, null],
        ['with an error', 'failed', 'failed', 'unreadable']
      ] as const) {
        await test(`R2: while the stored look is read the form takes no typing; it does when that has ended ${how}`, async () => {
          await closed()
          await reading('look', look, async () => {
            await press('[data-dictionary-style]')
            await shown(EDITOR)
          })
        })
        await test(`R2: while an earlier version is read the form takes no typing; it does when that has ended ${how}`, async () => {
          await form()
          await save('.d { color: rgb(1, 1, 1) }')
          await save('.d { color: rgb(2, 2, 2) }')
          await reading(
            'version',
            version,
            async () => {
              await press('[data-style-versions]')
              // The newest stands first; it is what the form shows already.
              await shown('[role="option"] ~ [role="option"]')
              await press('[role="option"] ~ [role="option"]')
            },
            '.d { color: rgb(1, 1, 1) }'
          )
        })
        await test(`R2: while a file is read the form takes no typing; it does when that has ended ${how}`, async () => {
          await form()
          await reading(
            'file',
            unread,
            () => press('[data-style-import-css]'),
            readFileSync(file, 'utf8')
          )
        })
      }
      t.answer(1)
      quit()
    },

    // R6: "cancelling the question gives the answer up, and nothing of it is carried out any more."
    async 'pages-answer-held'() {
      const { hold, out, comeBack } = drive()
      await open({ relaunch })
      const target = () => text('[data-folder-target]')
      const record = () => readFileSync(path.join(root, 'folder.json'), 'utf8')
      const cancelled = (how: 'well' | 'with an error', next: boolean) => async () => {
        const before = record()
        await t.folderPage()
        await press('[data-folder-choose]')
        await shown('[data-folder-offer="start-or-wait"] [data-folder-start]')
        // Data are in use here: the question says that they are not moved.
        assert.match(await text('[data-folder-reason]'), /不会自动搬走现在的数据/)
        assert.match(
          await text('[data-folder-wait]'),
          /^使用已有数据\s*先把原来的 Lingo Craft 文件夹复制到这里/
        )
        assert.match(
          await text('[data-folder-start]'),
          /^新建空的学习库\s*现在的笔记和单词留在原来/
        )
        const given = await target()
        let back = false
        try {
          hold(given)
          await press('[data-folder-start]')
          await out()
          await until(
            'the question can be cancelled while the second look is out',
            () => has('[data-folder-cancel]:not(:disabled)'),
            3000
          )
          await press('[data-folder-cancel]')
          await gone('[data-folder-offer]')
          await until('another choice', () => has('[data-folder-choose]:not(:disabled)'))
          let other = ''
          if (next) {
            await press('[data-folder-choose]')
            await shown('[data-folder-offer="start-or-wait"] [data-folder-start]')
            other = await target()
            assert.notEqual(other, given)
          }
          comeBack(how)
          back = true
          await delay(1000)
          assert.equal(changed, false, 'no restart')
          assert.equal(record(), before, 'no record')
          assert.equal(existsSync(path.join(given, 'Lingo Craft')), false, 'no marker')
          if (next) assert.equal(await target(), other, 'the newer offer stays')
          else assert.equal(await has('[data-folder-offer]'), false, 'the question stays away')
          assert.equal(await has('[data-folder-error], [data-folder-notice]'), false, 'no message')
          assert.equal(await js('document.body.inert'), false, 'the pages take typing')
          assert.equal((await status()).root, folder, 'the folder before is in use')
        } finally {
          // With an error, so that nothing is carried out also where it was not given up.
          if (!back) comeBack('with an error')
        }
        if (!next) return
        // "Use existing data" with data in use: only the sentence what to do first.
        await press('[data-folder-wait]')
        await shown('[data-folder-error="folderAgain"]')
        assert.match(await text('[data-folder-error]'), /请先把原来的 Lingo Craft 文件夹复制到这里/)
        assert.equal(record(), before, 'no record')
        assert.equal((await status()).root, folder, 'the folder before is in use')
        await press('[data-folder-cancel]')
        await gone('[data-folder-offer]')
      }
      // Once with another choice after it, which the given one could meet, and once with none.
      for (const next of [true, false])
        for (const how of ['well', 'with an error'] as const)
          await test(
            `R6: during the second look the question is cancelled and ${next ? 'another folder looked at' : 'nothing else chosen'}; it comes back ${how}`,
            cancelled(how, next)
          )
      if (t.cases.some(({ error }) => error)) {
        t.answer(1)
        return quit()
      }
      await test('R6: the other folder is chosen', changeGoesThrough)
      if (!t.cases.at(-1)?.error) return
      quit()
    },

    // What a look at a chosen folder does to the pages. Its reply is held back by the test.
    async 'pages-look'() {
      const looks = replies('folder:look')
      const late = (end: (reply: unknown) => unknown = (reply) => reply) => {
        const { opened, release } = gate()
        looks.push(async (reply) => {
          await opened
          return end(reply)
        })
        return release
      }
      const fails = () => {
        throw new Error('EIO: the earlier look')
      }
      await open()
      await test('C7: the library page says that a folder is being looked at', async () => {
        await press('[data-library-navigation-page]')
        await until('the list', () => js(`document.querySelectorAll('tbody tr').length === 1`))
        assert.ok(!(await visible()).includes(LOOKING))
        const release = late()
        await press('[data-library-choose]')
        await delay(500)
        const during = await visible()
        release()
        await shown('[data-folder-offer]')
        const after = await visible()
        await press('[data-folder-cancel]')
        await gone('[data-folder-offer]')
        assert.ok(during.includes(LOOKING), 'it says so while the look is out')
        assert.ok(!after.includes(LOOKING), 'and no longer when it has come back')
      })
      const target = () => text('[data-folder-target]')
      for (const [name, end] of [
        ['with an offer', undefined],
        ['with an error', fails]
      ] as const) {
        await test(`C8: an earlier look comes back late ${name}: the newer offer stays`, async () => {
          await t.folderPage()
          const release = late(end)
          await press('[data-folder-choose]') // the second folder, held back
          await delay(300)
          assert.equal(await has('[data-folder-offer]'), false)
          await press('[data-folder-choose]') // the third
          await shown('[data-folder-offer="start-or-wait"]')
          const offered = await target()
          assert.match(offered, /第三个$/)
          release()
          await delay(500)
          assert.equal(await target(), offered)
          assert.equal(await has('[data-folder-error], [data-folder-notice]'), false)
          await press('[data-folder-cancel]')
          await gone('[data-folder-offer]')
          await delay(200)
          assert.equal(await has('[data-folder-notice]'), false, 'no error comes after it either')
        })
        await test(`C8: an earlier look comes back late ${name}: the newer one is still said to be out`, async () => {
          await t.folderPage()
          const first = late(end)
          const second = late()
          await press('[data-folder-choose]')
          await delay(300)
          await press('[data-folder-choose]')
          await delay(300)
          first()
          await delay(500)
          assert.equal(await has('[data-folder-offer], [data-folder-notice]'), false)
          assert.ok((await visible()).includes(LOOKING), 'the newer look is still out')
          second()
          await shown('[data-folder-offer="start-or-wait"]')
          assert.match(await target(), /第三个$/)
          await press('[data-folder-cancel]')
          await gone('[data-folder-offer]')
        })
      }
      // Decision 7: "The copies with images, daily and by hand, are made no more."
      await test('I10 C5: no full copy is offered', async () => {
        await press('[data-notes-navigation]')
        await shown('[data-new-note]')
        assert.equal(
          await has(
            '[data-note-backups],[data-backup-toggle],[data-backup-target],[data-backup-start]'
          ),
          false
        )
      })
      await test('C7: the damaged lines of one file count as one file', async () => {
        const log = part('learning/words', `2026-12.${randomUUID()}.jsonl`)
        const note = part('notes', await t.idOf('另一条'), 'damaged.json')
        mkdirSync(path.dirname(log), { recursive: true })
        writeFileSync(log, '{"v":1,"kind":"rev\n{"v":1,"kind":\n{"v":1,\n')
        writeFileSync(note, '{"v":1,"id":')
        try {
          await pass()
          const lines = (await status()).skipped.filter(
            ({ file }: { file: string }) => file === log
          )
          assert.equal(lines.length, 3, 'three damaged lines are known')
          await t.folderPage()
          await shown('[data-folder-skipped]')
          const told = await text('[data-folder-skipped]')
          assert.deepEqual(told.match(/\d+/g), ['2'], `two files, not four: ${told}`)
          await press('[data-folder-skipped]')
          const names = await text('[data-folder-page]')
          assert.ok(names.includes(log) && names.includes(note), names)
        } finally {
          rmSync(path.dirname(log), { recursive: true, force: true })
          rmSync(note, { force: true })
        }
      })
      quit()
    },

    // C7: the question at the closing is in the language of the program.
    async 'pages-language'() {
      await open()
      const typed = 'まだ送っていない質問。Not sent yet.'
      await t.signIn()
      await t.assistant()
      await type('[data-assistant-input]', typed)
      await questionIn('zh-CN')
      for (const locale of LOCALES.filter((one) => one !== 'zh-CN'))
        await test(`C7: the question at the closing, ${locale}`, async () => {
          await language(locale)
          await questionIn(locale)
          assert.equal(await value('[data-assistant-input]'), typed)
        })
      t.answer(1)
      quit()
    },
    async 'pages-language-again'() {
      await open()
      await test('C7: the question at the closing after a restart, in the language kept', async () => {
        await until('the language', () => js("document.documentElement.lang === 'ja'"))
        await t.assistant()
        await type('[data-assistant-input]', 'まだ送っていない質問。')
        await questionIn('ja')
        await language('zh-CN')
      })
      t.answer(1)
      quit()
    },

    async 'pages-examples'() {
      await open()
      const examples = ['毎朝パンを食べる。', '昼に魚を食べる。', '夜は何も食べない。'].map(
        (ja) => ({
          ja,
          reading: ja,
          zh: `译文：${ja}`
        })
      )
      const [held, refused, removed] = examples.map(({ ja }) => ja)
      const card = '[data-example-card]'
      await test('W11: the taking back of three examples keeps the result of each', async () => {
        await t.signIn()
        await js('window.ai.setAutoApply(true)')
        await t.assistant()
        const { words } = await js('window.words.list()')
        const { entryId } = words.find((word: { headword: string }) => word.headword === '食べる')
        const stored = async (): Promise<{ id: string; ja: string }[]> =>
          (await js(`window.words.detail(${JSON.stringify(entryId)})`)).word.examples
        await t.ask('把这三个例句存起来', [
          { calls: [{ name: 'propose_save_examples', args: { entryId, examples, note: '' } }] },
          { text: '存好了。' }
        ])
        await shown(`${card}[data-example-phase="saved"] [data-example-undo]`)
        const idOf = Object.fromEntries((await stored()).map(({ id, ja }) => [ja, id]))
        assert.equal(Object.keys(idOf).length, 3)
        await pass()
        newer('word-example', idOf[held])
        await pass()
        assert.equal((await status()).held, 1, 'one is held for a newer program')
        refuse('UPDATE ON word_examples', `OLD.id = '${idOf[refused]}'`)
        try {
          await press('[data-example-undo]')
          await until('the end of the undo', () =>
            js(`${q(card)}.dataset.examplePhase !== 'undoing'`)
          )
          await delay(300)
        } finally {
          allow()
        }
        assert.deepEqual(
          (await stored()).map(({ ja }) => ja).sort(),
          [held, refused].sort(),
          'one is taken back, two stay'
        )
        // What can be seen of the largest part of the card that speaks of this example alone.
        const entry = (ja: string): Promise<string> =>
          js(`(() => {
            const others = ${JSON.stringify(examples.map((item) => item.ja))}.filter((item) => item !== ${JSON.stringify(ja)})
            const parts = [...${q(card)}.querySelectorAll('*')].filter((item) => item.textContent.includes(${JSON.stringify(ja)}) && !others.some((other) => item.textContent.includes(other)))
            const [part] = parts.sort((a, b) => b.textContent.length - a.textContent.length)
            if (!part) return ''
            part.scrollIntoView({ block: 'center' })
            const seen = []
            const texts = document.createTreeWalker(part, NodeFilter.SHOW_TEXT)
            for (let node = texts.nextNode(); node; node = texts.nextNode()) {
              const range = document.createRange()
              range.selectNodeContents(node)
              const { width, height } = range.getBoundingClientRect()
              const { offsetWidth, offsetHeight } = node.parentElement
              if (width > 2 && height > 2 && offsetWidth > 2 && offsetHeight > 2 && node.parentElement.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
                seen.push(node.data)
            }
            return seen.join(' ')
          })()`)
        const told = await Promise.all([held, refused, removed].map(entry))
        assert.ok(told[0].includes(t.NEWER), `the held one is told with its reason: "${told[0]}"`)
        for (const [place, wanted] of (['held', 'refused', 'removed'] as const).entries())
          for (const [result, meaning] of Object.entries(RESULT))
            assert.equal(
              means(meaning, told[place]),
              result === wanted,
              `${wanted}, in sight and by its own reason: "${told[place]}"`
            )
      })
      await js('window.ai.setAutoApply(false)')
      quit()
    },

    // Decision 8.1: "A refusal that no new try can change is told and not tried again; an answer is
    // then let go." Nothing is ever refused by the test here: the use case does it.
    async 'pages-review-gone'() {
      const seen: { ok: boolean; code?: string }[] = []
      const submitted = replies('review:submit', (reply) => void seen.push(reply))
      await open()
      const told = /变化|变了|不在|删除|没有保存|未能保存|没有记录/
      const limit = async (count: number) =>
        assert.ok((await js(`window.review.settings(${count})`)).ok)
      await test('C2: an answer that no new try can save is told, not tried again and let go', async () => {
        await review()
        await reveal()
        await limit(0)
        try {
          await press('[data-review-rate="3"]')
          await shown('[data-review-problem]')
          assert.deepEqual(seen.at(-1), { ok: false, code: 'stale' })
          assert.match(await text('[data-review-problem]'), told)
          assert.equal(await has('[data-review-retry]'), false, 'no new try is offered')
          await letGo()
          assert.equal(seen.length, 1, 'and none was made')
        } finally {
          await limit(20)
        }
      })
      await test('C2: the same when its reply comes only after the page was left: it is told there or on the page', async () => {
        await leave()
        await review()
        await reveal()
        await limit(0)
        const { opened, release } = gate()
        submitted.push((reply) => opened.then(() => reply))
        try {
          const before = seen.length
          await press('[data-review-rate="3"]')
          await until('the refusal', () => seen.length > before)
          await leave()
          assert.doesNotMatch(await visible(), told, 'the counterpart')
          release()
          await delay(800)
          const there = await visible()
          await reviewPage()
          await delay(500)
          assert.match(`${there}\n${await visible()}`, told)
          await letGo()
          assert.equal(seen.length, before + 1, 'no new try')
        } finally {
          release()
          await limit(20)
        }
      })
      // None of them stops the closing.
      t.answer(1)
      t.facts.questions = t.questions.length
      quit()
    },

    async 'pages-review-refused'() {
      const { plans, rate } = submissions()
      await open()
      await review()
      const word = await reveal()
      refuse('INSERT ON review_events')
      const refused = await rate(word, 'recognition', 4)
      await shown('[data-review-problem]')
      await asks(
        'C2: an answer that the database has refused holds the closing',
        'the answer of the review is lost',
        async () => {
          await question()
          assert.equal(await text('[data-review-headword]'), word)
          await shown('[data-review-retry]')
          assert.equal(answers(), 0)
        }
      )
      allow()
      await test('C2: it is saved with the next try', async () => {
        await press('[data-review-retry]')
        await gone('[data-review-problem]')
        await until('it is saved', () => answers() > 0)
        assert.equal(answers(), 1)
        refused.triedAgain()
      })
      // One that is under way and is taken: waited for, and nothing is asked.
      const next = await reveal()
      plans.push(async (reply) => {
        await delay(1500)
        return reply
      })
      await rate(next, 'recognition', 2)
      t.answer(1)
      t.facts.questions = t.questions.length
      quit()
    },
    async 'pages-review-late'() {
      const { plans, rate } = submissions()
      await open()
      const before = answers()
      await review()
      const word = await reveal()
      refuse('INSERT ON review_events')
      // The refusal of a database that is slow: it arrives while the program closes.
      plans.push(async (reply) => {
        await delay(1500)
        return reply
      })
      const late = await rate(word, 'recognition', 2)
      assert.equal(await has('[data-review-problem]'), false)
      await asks(
        'C2: an answer that the database refuses during the closing holds it',
        'the answer of the review is lost',
        async () => {
          await question('window')
          assert.equal(await text('[data-review-headword]'), word)
          await shown('[data-review-retry]')
          assert.equal(answers(), before)
        }
      )
      allow()
      await test('C2: it is saved with the next try after such a closing', async () => {
        await press('[data-review-retry]')
        await gone('[data-review-problem]')
        await until('it is saved', () => answers() > before)
        assert.equal(answers(), before + 1)
        late.triedAgain()
      })
      t.answer(1)
      t.facts.questions = t.questions.length
      quit()
    },

    // V2, V11: the window holds an answer, not the page.
    async 'pages-review-left'() {
      const { rate } = submissions()
      const begun = sessions()
      await open({ relaunch })
      const kind = 'recall'
      let word = ''
      await test('C2: an answer that the database refused is held when the page is left, and shown again', async () => {
        await review(kind)
        word = await reveal()
        refuse('INSERT ON review_events')
        const held = await rate(word, kind, 2)
        await shown('[data-review-problem]')
        await leave()
        await heldAnswer(word)
        assert.notEqual(begun.at(-1), held.sessionId, 'X1: a new session has begun')
        // Held also after a try that fails again.
        await press('[data-review-retry]')
        await until('the end of the try', () => has('[data-review-retry]:not(:disabled)'))
        held.triedAgain()
        await leave()
        await heldAnswer(word)
        await leave()
      })
      await stopsChange(
        'C2: from another page it stops a change of the folder',
        'the answer of the review is lost'
      )
      if (changed) return quit()
      await asks(
        'C2: from another page it stops the closing',
        'the answer of the review is lost',
        async () => {
          await question('window')
          await heldAnswer(word)
          await leave()
        }
      )
      // Nobody tries it again: the closing itself saves it.
      allow()
      t.answer(1)
      t.facts.questions = t.questions.length
      quit()
    },
    async 'pages-review-left-late'() {
      const { plans, rate } = submissions()
      await open({ relaunch })
      const kind = 'recall'
      await test('C2: an answer whose refusal comes after the page was left: held and shown again', async () => {
        await review(kind)
        const word = await reveal()
        refuse('INSERT ON review_events')
        const { opened, release } = gate()
        plans.push((reply) => opened.then(() => reply))
        await rate(word, kind, 4)
        await leave()
        release()
        await delay(500)
        await heldAnswer(word)
        await leave()
      })
      await stopsChange('C2: it stops a change of the folder', 'the answer of the review is lost')
      if (changed) return quit()
      allow()
      await test('C2: once it can be saved, the change of the folder saves it', changeGoesThrough)
      if (!t.cases.at(-1)?.error) return
      t.answer(1)
      quit()
    },
    // After the change that went through: the program as it starts then.
    async 'pages-other'() {
      await open()
      await test('V11: when saving works again, the program really is in the other library', async () => {
        const vault = JSON.parse(
          readFileSync(path.join(folder, 'Lingo Craft', 'vault.json'), 'utf8')
        )
        const { root: at, library } = await status()
        assert.deepEqual([at, library], [folder, vault.library])
        assert.equal((await js('window.notes.status()')).libraryId, vault.library)
        assert.deepEqual((await js('window.notes.list()')).notes, [])
        assert.equal(answers(), 0)
      })
      quit()
    },
    // The database has it, and its reply is lost: the new try has the same id and counts once.
    async 'pages-review-lost'() {
      const { plans, rate } = submissions()
      const begun = sessions()
      await open()
      allow() // also when the phase before ended early
      const kind = 'recall'
      // Answered, saved, and the page is left before its reply is lost.
      const lose = async (rating: number) => {
        await review(kind)
        const word = await reveal()
        const { opened, release } = gate()
        const before = answers()
        plans.push(() =>
          opened.then(() => {
            throw new Error('fixture: saved, the reply is lost')
          })
        )
        const lost = await rate(word, kind, rating)
        await until('the answer in the database', () => answers() === before + 1)
        await leave()
        release()
        await delay(500)
        await heldAnswer(word)
        assert.notEqual(begun.at(-1), lost.sessionId, 'X1: a new session has begun')
        return { ...lost, count: before + 1 }
      }
      await test('C2, X1: an answer whose reply was lost after the page was left: held, and its new try in a new session counts once', async () => {
        const { triedAgain, count } = await lose(4)
        await press('[data-review-retry]')
        await gone('[data-review-problem]')
        triedAgain()
        assert.equal(answers(), count)
        await letGo()
      })
      await test('C2: such an answer that nobody tries again: the closing does', async () => {
        await lose(1)
        await leave()
      })
      t.answer(1)
      t.facts.questions = t.questions.length
      quit()
    },

    // The last of the reviews: the word is held for a newer program from here on.
    async 'pages-review-newer'() {
      const exercises = new Map<string, string>()
      replies('review:queue', (reply: { ok: boolean; cards?: Record<string, string>[] }) => {
        for (const { headword, exerciseId } of reply.cards ?? [])
          exercises.set(headword, exerciseId)
      })
      const seen: { ok: boolean; code?: string }[] = []
      replies('review:submit', (reply) => void seen.push(reply))
      await open()
      allow() // also when a phase before ended early
      await test('C2: a word that a newer program has answered: told with its reason, and let go', async () => {
        await review('recall')
        const word = await reveal()
        assert.ok(exercises.get(word), 'its exercise is known')
        newer('exercise', exercises.get(word)!)
        await pass()
        await press('[data-review-rate="3"]')
        await shown('[data-review-problem]')
        assert.deepEqual(seen.at(-1), { ok: false, code: 'record_newer' })
        assert.ok((await text('[data-review-problem]')).includes(t.NEWER))
        assert.equal(await has('[data-review-retry]'), false)
        await letGo()
      })
      t.answer(1)
      t.facts.questions = t.questions.length
      quit()
    },

    // R8: "a refusal that no new try can change ... one that comes during a closing stops that
    // closing, once, so that it can be told."
    ...refusedForGood('pages-review-newer-late', NEWER_CARD, true),
    ...refusedForGood('pages-review-gone-late', CARD_GONE, true),
    ...refusedForGood('pages-review-unopened-late', NEWER_CARD, false),

    // "A recording is held from its end, before the page has the file."
    async 'pages-speaking-left'() {
      await open({ relaunch })
      allow()
      await test('V11: a recording that ends while the user leaves the page is saved, and sent once', async () => {
        assert.ok((await key()).ok)
        await practise()
        await record()
        await endAndLeave()
        await until('the attempt', () => attempts().length === 1, 10_000)
        const [{ id, status: now }] = attempts()
        assert.equal(now, 'pending')
        assert.ok(recording(id) > 16_000, 'with its file')
        await until('it is sent', () => t.assessed() === 1)
      })
      const before = attempts().length
      // The last closing saves the second one, on this computer only.
      t.facts.attempts = 2
      t.facts.assessed = 1
      await test('V11: such a recording that the database refuses is held, and shown again', async () => {
        refuse('INSERT ON speaking_attempts')
        await practise()
        await record()
        await endAndLeave()
        await delay(2500)
        assert.equal(attempts().length, before)
        await practise()
        await until('the held recording', () => has('[data-speaking-resubmit]'))
        await shown('[data-speaking-notice]')
        await closePanel()
      })
      await stopsChange(
        'V11: from another page it stops a change of the folder',
        'the recording is lost'
      )
      if (changed) return quit()
      await asks('V11: and the closing', 'the recording is lost', async () => {
        await question()
        await practise()
        await until('the held recording', () => has('[data-speaking-resubmit]'))
        await closePanel()
      })
      allow()
      t.facts.questions = t.questions.length
      t.answer(1)
      quit()
    },
    // Its source goes while it is made: no new try can save it, but it is the only one there is.
    async 'pages-speaking-source'() {
      await open()
      allow()
      const kept = attempts().length
      t.facts.attempts = kept
      t.facts.assessed = 0
      await test('V11: a recording whose source was deleted meanwhile is told, not tried again, and held', async () => {
        await recordWithoutSource('第一课/课本.pdf', 'resource')
        assert.equal(attempts().length, kept)
        await shown(DISCARD)
        assert.equal(await has('[data-speaking-resubmit]'), false, 'no new try is offered')
        assert.match(await text(PANEL), DELETED, 'it says why')
      })
      await asks('V11: such a recording holds the closing', 'the recording is lost', async () => {
        await question('window')
        await shown(DISCARD)
      })
      await test('V11: the user throws it away', async () => {
        await press(DISCARD)
        await gone(DISCARD)
        assert.equal(attempts().length, kept)
      })
      t.facts.questions = t.questions.length
      t.answer(1)
      quit()
    },

    // Y1: "if it cannot be opened any more, because the source is gone, the question at the closing
    // names what is held, and to close all the same throws it away."
    async 'pages-speaking-gone'() {
      await open()
      allow()
      const kept = attempts().length
      t.facts.attempts = kept
      t.facts.assessed = 0
      let opens = ''
      await test('Y1: a recording whose source was deleted, and the user leaves the page: it cannot be opened again', async () => {
        opens = await recordWithoutSource('第二课/读本.pdf', 'resource', 'asset')
        await press('[data-dictionary-navigation]')
        await gone(PANEL)
        await press('[data-library-navigation-page]')
        // The list as it is now, by its button to refresh it.
        await js(
          `[...document.querySelectorAll('main button')].find((at) => at.textContent.trim() === '刷新').click(); true`
        )
        await until('the material that cannot be opened', async () => !(await has(opens)))
        await press('[data-dictionary-navigation]')
      })
      const named = async (by: 'quit' | 'window') => {
        const { message, detail, buttons } = await question(by)
        closingQuestion('zh-CN', message, buttons ?? [])
        const said = `${message}\n${detail ?? ''}`
        assert.ok(saidIn(RECORDING['zh-CN'], said), `it names the recording: ${said}`)
        assert.equal(attempts().length, kept)
      }
      await asks(
        'Y1: the closing is stopped by a question that names the recording',
        'the recording is lost',
        () => named('window')
      )
      await asks(
        'Y1: when that was cancelled it is still held',
        'the recording is lost after the first question',
        () => named('quit')
      )
      // To close all the same ends the program, after one more question.
      t.facts.questions = t.questions.length + 1
      t.answer(1)
      quit()
    },
    // X2: "An attempt that is saved and only waits for its assessment stops nothing."
    async 'pages-speaking-unanswered'() {
      await open()
      allow()
      const before = attempts().length
      await test('X2: an attempt is saved and sent, and the service does not answer', async () => {
        await practise()
        await record()
        await press('[data-speaking-finish]')
        await until('the attempt', () => attempts().length === before + 1, 10_000)
        await until('it is sent', () => t.assessed() === 1)
      })
      t.facts.attempts = before + 1
      t.facts.assessed = 1
      t.facts.questions = t.questions.length
      t.answer(1)
      quit()
    },

    // R3: "one that still runs holds the closing like a form with typed text."
    async 'pages-speaking-running'() {
      await open()
      allow()
      const before = attempts().length
      t.facts.attempts = before + 1
      t.facts.assessed = 1
      await test('a recording is begun', async () => {
        await practise()
        await record()
      })
      await asks(
        'R3: a recording that still runs stops the closing, and runs on',
        'the recording is lost',
        async () => {
          await question('window')
          assert.ok(await has('[data-speaking-finish]'), 'it still runs')
          await delay(500)
          assert.ok(await has('[data-speaking-finish]'), 'and goes on')
          assert.equal(attempts().length, before)
        }
      )
      await test('R3: it is finished and saved', async () => {
        await press('[data-speaking-finish]')
        await until('the attempt', () => attempts().length === before + 1, 10_000)
        assert.ok(recording(attempts().at(-1)!.id) > 16_000, 'with its file')
        await until('it is sent', () => t.assessed() === 1)
      })
      t.facts.questions = t.questions.length
      t.answer(1)
      quit()
    },

    // V10: "no count of replies says it, because something can be handed over and fail while another
    // reply is waited for." The clock of the limit is rung by the test, as in `endedByItself`.
    async 'pages-speaking-limit-fails'() {
      const saves = replies('chats:save')
      const said: { ok: boolean; code?: string }[] = []
      const ids: string[] = []
      replies(
        'speech:assess',
        (reply) => void said.push(reply),
        ({ requestId }: { requestId: string }) => void ids.push(requestId)
      )
      await open()
      allow()
      const before = attempts().length
      t.facts.attempts = before + 1
      t.facts.assessed = 1
      const recordings = waitingRecordings(choice().library)
      const away = `${recordings} away ${randomUUID()}`
      let moved = false
      let blocked = false
      const restoreRecordings = () => {
        if (blocked) {
          rmSync(recordings)
          blocked = false
        }
        if (moved) {
          renameSync(away, recordings)
          moved = false
        }
      }
      const { opened, release } = gate()
      let waits = false
      let setupFailed = false
      let first = 0
      t.app.once('will-quit', restoreRecordings)
      try {
        await test('a recording is begun, the save of a conversation has no reply yet, and the disk takes no recording', async () => {
          await js(
            `(() => { const real = window.setTimeout; window.limits = []; window.setTimeout = (run, ms, ...more) => ms > 20000 ? (window.limits.push(run), 0) : real(run, ms, ...more); return true })()`
          )
          assert.ok((await key()).ok, 'it could be sent')
          await t.signIn()
          await t.assistant()
          saves.push(async (reply) => {
            waits = true
            await opened
            return reply
          })
          await t.ask('录音前的又一个问题', [{ text: '录音前的又一个回答。' }])
          await until('the save is on its way', () => waits)
          await practise()
          await js('window.limits.length = 0; true')
          await record()
          assert.equal(await js('window.limits.length'), 1, 'the clock of the limit runs')
          // The first recording may have no directory yet. A regular file in its place
          // also prevents the real disk from creating it before the attempt is saved.
          mkdirSync(path.dirname(recordings), { recursive: true })
          if (existsSync(recordings)) {
            renameSync(recordings, away)
            moved = true
          }
          const blocker = openSync(recordings, 'wx')
          blocked = true
          closeSync(blocker)
        })
        setupFailed = Boolean(t.cases.at(-1)?.error)
        if (!setupFailed) {
          first = said.length
          await asks(
            'V10: a recording ends by itself during the closing and its saving fails before another page is done: it is stopped',
            'the recording is lost',
            async () => {
              await question(async () => {
                t.window().close()
                await until('the closing has asked the pages', () =>
                  js('document.body.inert === true')
                )
                await delay(200)
                await js('window.limits[0](); true')
                await until('its saving has failed', () => said.length > first, 4000)
                assert.deepEqual(said.at(-1), { ok: false, code: 'failed' })
                assert.equal(
                  attempts().length,
                  before,
                  'the refusal came before the attempt was saved'
                )
                assert.equal(t.assessed(), 0, 'nothing was sent for the refused recording')
                // The page has this reply before the one that is held.
                await delay(200)
                release()
              })
              assert.equal(attempts().length, before)
            }
          )
        }
      } finally {
        release()
        restoreRecordings()
        t.app.removeListener('will-quit', restoreRecordings)
      }
      if (setupFailed) {
        t.answer(1)
        return quit()
      }
      await test('V10: the recording is still held, and a new try saves it, once', async () => {
        await until('the held recording', () => has('[data-speaking-resubmit]'))
        assert.equal(t.assessed(), 0, 'closing has sent nothing before the new try')
        await press('[data-speaking-resubmit]')
        await until('the attempt', () => attempts().length === before + 1, 10_000)
        assert.ok(recording(attempts().at(-1)!.id) > 16_000, 'with its file')
        await until('it is sent', () => t.assessed() === 1)
        await delay(300)
        const own = ids.slice(first)
        assert.ok(own.length > 1, 'it was tried again')
        assert.deepEqual([...new Set(own)], [attempts().at(-1)!.id], 'by the same request')
        assert.equal(attempts().length, before + 1)
      })
      t.facts.questions = t.questions.length
      t.answer(1)
      quit()
    },
    ...endedByItself('pages-speaking-limit', false),
    ...endedByItself('pages-speaking-limit-held', true),

    // R4: "When one of them fails, whatever page gave it, the closing stops like after a failed save."
    ...refusedWord('pages-word-stays', false),
    ...refusedWord('pages-word-left', true),

    // V8: "the page of the material, while it is open, shows what a pass has brought as registered on
    // another computer." That one registers it with its own program, and it comes by the files.
    async 'pages-material-a'() {
      await open()
      await test('a file is registered on the other computer', async () => {
        await hear('b-material')
        const reply = await js(`window.resources.register([${JSON.stringify(NEW_BOOK)}])`)
        assert.ok(reply.ok, JSON.stringify(reply))
        await pass()
        await until('nothing waits', async () => (await status()).waiting === 0)
        tell('a-registered')
      })
      await test('a file comes and is registered on the other computer', async () => {
        await hear('b-searched')
        const file = path.join(folder, LATE_BOOK)
        writeFileSync(file, readFileSync(path.join(folder, NEW_BOOK)))
        assert.ok((await js('window.library.refresh()')).ok)
        const reply = await js(`window.resources.register([${JSON.stringify(LATE_BOOK)}])`)
        assert.ok(reply.ok && reply.registered === 1, JSON.stringify(reply))
        await pass()
        await until('nothing waits', async () => (await status()).waiting === 0)
        tell('a-registered-late')
      })
      await test('two more come there, one after the other', async () => {
        for (const [index, name] of MORE_BOOKS.entries()) {
          await hear(`b-more-${index}`)
          writeFileSync(path.join(folder, name), readFileSync(path.join(folder, NEW_BOOK)))
          assert.ok((await js('window.library.refresh()')).ok)
          const reply = await js(`window.resources.register([${JSON.stringify(name)}])`)
          assert.ok(reply.ok && reply.registered === 1, JSON.stringify(reply))
          await pass()
          await until('nothing waits', async () => (await status()).waiting === 0)
          tell(`a-more-${index}`)
        }
      })
      quit()
    },
    // Z1, decision 11: "whenever the marker names another one, the page gets no list and says that the
    // folder belongs to another library". From the start of the program on, without a reply of the test.
    async 'pages-material-other'() {
      const marker = path.join(folder, 'Lingo Craft', 'vault.json')
      const own = readFileSync(marker)
      const other = () =>
        writeFileSync(marker, JSON.stringify({ layout: 2, library: randomUUID() }))
      const book = path.basename(pdf)
      const listed = async () => (await text('main')).includes(book)
      const refused = async (when: string) => {
        const reply = await js('window.library.current()')
        assert.deepEqual([reply.ok, reply.code], [false, 'library-other'], when)
        assert.equal(await listed(), false, when)
        assert.ok((await visible()).includes(OTHER_LIBRARY), `${when}: ${await visible()}`)
      }
      try {
        other()
        await open()
        await test('F8: the folder belongs to another library at the start: no search gives its list, and the page says why', async () => {
          await press('[data-library-navigation-page]')
          await until('it is told', async () => (await visible()).includes(OTHER_LIBRARY), 6000)
          await refused('the first search')
          await pass()
          await delay(1000)
          await refused('after a message')
          const reply = await js('window.library.refresh()')
          assert.deepEqual([reply.ok, reply.code], [false, 'library-other'], 'a search by hand')
        })
        await test('F8: the own marker is back: the next message brings the list', async () => {
          writeFileSync(marker, own)
          await pass()
          await until('the list', listed, 6000)
          assert.equal((await visible()).includes(OTHER_LIBRARY), false)
        })
        await test('F8: another library lies under the path while the program runs: a search gives no list any more', async () => {
          other()
          await js(
            `[...document.querySelectorAll('main button')].find((at) => at.textContent.trim() === '刷新').click(); true`
          )
          await until(
            'the page says why',
            async () => (await visible()).includes(OTHER_LIBRARY),
            6000
          )
          await refused('on the page')
          writeFileSync(marker, own)
          await pass()
          await until('the list again', listed, 6000)
          assert.equal((await visible()).includes(OTHER_LIBRARY), false)
        })
        // Decision 11: the assistant gets the list, and a file is registered, "only while the marker is
        // there, whole, and names this library, asked after the list has been taken".
        for (const [name, change, given] of [
          ['the folder is exchanged after the list was made', other, false],
          ['the marker is missing', () => rmSync(marker), false],
          ['the own marker is there', () => {}, true]
        ] as const)
          await test(`F1: ${name}: the assistant is told ${given ? 'the material' : 'no name of a file, and nothing is registered'}`, async () => {
            writeFileSync(marker, own)
            assert.equal((await js('window.library.refresh()')).ok, true)
            change()
            if (name === 'the marker is missing') {
              assert.equal((await js('window.library.refresh()')).ok, true, 'the page has the list')
              assert.ok(await listed())
            }
            if (!given) {
              const reply = await js(`window.resources.register(${JSON.stringify([book])})`)
              assert.ok(!reply.ok || !reply.registered, JSON.stringify(reply))
            }
            await t.signIn()
            await t.assistant()
            const sent = openai.requests.length
            await t.ask(`这里有哪些资料？（${name}）`, [
              { calls: [{ name: 'list_library_files', args: { query: '' } }] },
              { text: '好的。' }
            ])
            const outputs = openai.requests
              .slice(sent)
              .flatMap(({ body }) => JSON.parse(body).input as { type?: string; output?: string }[])
              .filter((item) => item.type === 'function_call_output')
            assert.ok(outputs.length, 'the case is met: the tool was asked')
            assert.equal(JSON.stringify(outputs.at(-1)).includes(book), given)
            if (!given) assert.equal(JSON.stringify(outputs).includes(book), false)
            await press('[data-assistant-close]')
          })
      } finally {
        writeFileSync(marker, own)
      }
      await js('window.library.refresh()')
      quit()
    },
    async 'pages-material-b'() {
      // How often the page has had the folder searched; its answer can be late.
      const searched = { count: 0 }
      const searching = replies('library:refresh', undefined, () => void searched.count++)
      const asking = replies('resources:status')
      const starting = replies('library:current')
      const opens = `[data-open-resource="${NEW_BOOK}"]`
      const isRegistered = async () => {
        const { registered } = await js('window.resources.status()')
        return registered.some((one: { relativePath: string }) => one.relativePath === NEW_BOOK)
      }
      const FIRST = 20
      starting.push(
        ...Array(FIRST).fill(async () => ({
          ok: false,
          code: 'library-unavailable',
          message: 'the drive is away (test)'
        }))
      )
      await open()
      // Decision 11: "as long as a folder is chosen and the last search of it failed (the drive was away at
      // the start), each message has it searched again".
      await test('F8: the first search after the start has failed, and the drive comes back: a pass that brings nothing has the folder searched, and the list is there without a click', async () => {
        await press('[data-library-navigation-page]')
        await until('the start has failed', () => starting.length < FIRST)
        await delay(500)
        await pass()
        await until('the list', async () => (await text('main')).includes(NEW_BOOK), 5000)
        assert.equal((await visible()).includes('上次使用的资料库暂时不可用'), false)
        starting.length = 0
      })
      starting.length = 0
      await test('V8: another computer registers a file while the page of the material is open: it is shown without a click', async () => {
        await press('[data-library-navigation-page]')
        await until('the list', async () => (await text('main')).includes(NEW_BOOK))
        await until('what is registered', () => has('[data-unregistered]'))
        await pass()
        assert.deepEqual([await isRegistered(), await has(opens)], [false, false], 'not yet')
        tell('b-material')
        await hear('a-registered')
        await until('a pass has brought it', async () => {
          await pass()
          return isRegistered()
        })
        await until('it is shown as registered', () => has(opens), 5000)
      })
      // Q9, decision 11: "as long as a registered file is not in the list that the last search of the
      // folder gave, each such message, also of a pass that brought no record, has the folder searched
      // again by itself, because the file can come at any time after its record".
      await test('Q9: a file and its registration come after the page has searched the folder: it is shown as registered without a click', async () => {
        const late = `[data-open-resource="${LATE_BOOK}"]`
        assert.equal((await text('main')).includes(LATE_BOOK), false, 'not there yet')
        tell('b-searched')
        await hear('a-registered-late')
        await until('a pass has brought it', async () => {
          await pass()
          const id = database((db) =>
            db.prepare('SELECT id FROM assets WHERE relative_path = ?').get(LATE_BOOK)
          )
          return !!id
        })
        await until('it is shown as registered', () => has(late), 5000)
      })
      await test('Q9: two more come one after the other: each message has a search of its own, and each file is shown', async () => {
        let shownNow = 0
        try {
          await js('window.heard = 0; void window.folder.onChanged(() => { window.heard++ })')
          for (const [index, name] of MORE_BOOKS.entries()) {
            assert.equal((await text('main')).includes(name), false, 'not there yet')
            await js('window.heard = 0')
            searched.count = 0
            tell(`b-more-${index}`)
            await hear(`a-more-${index}`)
            await until('a pass has brought it', async () => {
              await pass()
              return !!database((db) =>
                db.prepare('SELECT id FROM assets WHERE relative_path = ?').get(name)
              )
            })
            await until(`${name} is shown`, () => has(`[data-open-resource="${name}"]`), 5000)
            await delay(1000)
            const heard = await js('window.heard')
            assert.ok(heard > 0, 'the case is met: a message has come')
            assert.ok(searched.count > 0, 'it was searched for this one')
            assert.ok(searched.count <= heard, `${searched.count} searches for ${heard} messages`)
            shownNow = index + 1
          }
        } finally {
          // The other computer goes on, also when this has failed.
          for (let index = shownNow; index < MORE_BOOKS.length; index++) {
            tell(`b-more-${index}`)
            await hear(`a-more-${index}`)
          }
          await pass()
        }
      })
      // T19-8: the same path, two messages; the file comes between them.
      await test('Q9: a registered file is not in the list: the folder is searched once for each message, and not again and again, and when the file has come the next message finds it', async () => {
        const late = `[data-open-resource="${LATE_BOOK}"]`
        // Something of the other computer has come that says nothing of this file.
        const message = async () => {
          await js('window.told = 0')
          searched.count = 0
          foreignLine(linesOf('asset', path.posix.basename(NEW_BOOK))[0])
          await pass()
          await delay(2000)
          const told = await js('window.told')
          assert.ok(told > 0, 'the case is met: a pass has brought something')
          return told
        }
        const bytes = readFileSync(path.join(folder, LATE_BOOK))
        rmSync(path.join(folder, LATE_BOOK))
        try {
          await js('window.library.refresh()')
          assert.ok(searched.count > 0, 'a search is seen')
          await js('void window.folder.onChanged(() => { window.told++ })')
          for (const time of ['first', 'second']) {
            const told = await message()
            assert.ok(searched.count > 0, `it is searched again for the ${time} message`)
            assert.ok(searched.count <= told, `${searched.count} searches for ${told} messages`)
          }
          await until('it is not shown as there', async () => !(await has(late)), 3000)
          writeFileSync(path.join(folder, LATE_BOOK), bytes)
          await message()
          await until('it is shown as registered', () => has(late), 3000)
        } finally {
          writeFileSync(path.join(folder, LATE_BOOK), bytes)
        }
      })
      // A record of the other computer comes that says nothing of this file.
      const record = async () => {
        foreignLine(linesOf('asset', path.posix.basename(NEW_BOOK))[0])
        await pass()
      }
      // The record was here first, a search did not find the file, and no other record comes.
      await test('W6: a registered file comes after its record and after a search: a pass that brings no record has the folder searched, and the file is shown', async () => {
        const late = `[data-open-resource="${LATE_BOOK}"]`
        const file = path.join(folder, LATE_BOOK)
        const bytes = readFileSync(file)
        rmSync(file)
        try {
          await js('window.library.refresh()')
          await record()
          await until('it is not shown as there', async () => !(await has(late)), 4000)
          await delay(1000)
          writeFileSync(file, bytes)
          await delay(300)
          assert.equal(await has(late), false, 'the case is met: no search has found it')
          await js('window.told = 0; void window.folder.onChanged(() => { window.told++ })')
          searched.count = 0
          await pass()
          await until('it is shown as registered', () => has(late), 4000)
          assert.ok((await js('window.told')) > 0, 'by a message of the pass')
          assert.ok(searched.count > 0)
          // With every file there a message needs no search.
          await delay(1000)
          searched.count = 0
          await pass()
          await delay(1500)
          assert.equal(searched.count, 0, 'and then nothing is searched')
        } finally {
          writeFileSync(file, bytes)
        }
      })
      // "messages that come during a search lead to one more when it has ended, and the page shows what
      // the last one found."
      await test('W6: two messages come while the folder is searched slowly: one more search follows, and what it finds is shown', async () => {
        const late = `[data-open-resource="${LATE_BOOK}"]`
        const file = path.join(folder, LATE_BOOK)
        const bytes = readFileSync(file)
        let slow: ReturnType<typeof hold> | null = null
        rmSync(file)
        try {
          await js('window.library.refresh()')
          await record()
          await until('it is not shown as there', async () => !(await has(late)), 4000)
          await delay(1000)
          await js('window.told = 0; void window.folder.onChanged(() => { window.told++ })')
          const message = async () => {
            const before = await js('window.told')
            await record()
            await until('a message', async () => (await js('window.told')) > before)
          }
          slow = hold(searching)
          searched.count = 0
          await message()
          await until('it has read what lies there', () => slow!.out, 6000)
          writeFileSync(file, bytes)
          await message()
          await message()
          await delay(500)
          assert.equal(searched.count, 1, 'the first search is still under way')
          slow.release()
          await until('it is shown as registered', () => has(late), 6000)
          await delay(1500)
          assert.equal(searched.count, 2, 'one more search, not one for each message')
          assert.ok(await has(late), 'and it stays')
        } finally {
          slow?.release()
          writeFileSync(file, bytes)
        }
      })
      // F8: "The list of the material: a search by hand and one by itself at the same time; a message
      // while the state of the registration is asked for, and after it could not be learned."
      // A registered file that the list does not have, and which lies there again.
      const comesUnseen = async (work: (file: string, bytes: Buffer) => Promise<void>) => {
        const late = `[data-open-resource="${LATE_BOOK}"]`
        const file = path.join(folder, LATE_BOOK)
        const bytes = readFileSync(file)
        rmSync(file)
        try {
          await js('window.library.refresh()')
          await record()
          await until('it is not shown as there', async () => !(await has(late)), 4000)
          await delay(1000)
          await work(file, bytes)
          await until('it is shown as registered', () => has(late), 6000)
          await delay(500)
          assert.ok(await has(late), 'and it stays')
        } finally {
          writeFileSync(file, bytes)
        }
      }
      const byHand = () =>
        js(
          `(() => { const one = [...document.querySelectorAll('main button')].find((one) => one.innerText.trim() === '刷新'); one?.click(); return !!one && !one.disabled })()`
        )
      await test('F8: the folder is searched slowly by itself, a file comes, and the user has it searched too: the file is shown', async () => {
        await comesUnseen(async (file, bytes) => {
          const slow = hold(searching)
          try {
            await record()
            await until('it has read what lies there', () => slow.out, 6000)
            writeFileSync(file, bytes)
            await byHand()
            await js('void window.library.refresh()')
            await delay(500)
          } finally {
            slow.release()
          }
        })
      })
      await test('F8: the user has the folder searched slowly, a file comes and a message with it: the file is shown', async () => {
        await comesUnseen(async (file, bytes) => {
          const slow = hold(searching)
          try {
            assert.ok(await byHand(), 'the user can do it')
            await until('it has read what lies there', () => slow.out, 6000)
            writeFileSync(file, bytes)
            await pass()
            await delay(500)
          } finally {
            slow.release()
          }
        })
      })
      await test('F8: a message comes while the state of the registration is asked for: the file that came with it is shown', async () => {
        await comesUnseen(async (file, bytes) => {
          const slow = hold(asking)
          try {
            await record()
            await until('the state is known, and not told', () => slow.out, 6000)
            writeFileSync(file, bytes)
            await pass()
            await delay(500)
          } finally {
            slow.release()
          }
        })
      })
      await test('F8: the state of the registration could not be learned: the next message asks again, and what is registered is shown', async () => {
        const known = `[data-open-resource="${NEW_BOOK}"]`
        await until('it is shown', () => has(known))
        let failed = 0
        // Every one fails until it is seen: any message has the page ask again, also the one that
        // tells the end of the same pass.
        const fails = async () => {
          failed++
          asking.push(fails)
          return { available: false, reason: 'database_unavailable' }
        }
        asking.push(fails)
        await record()
        await until('it is not known', async () => failed > 0 && !(await has(known)), 6000)
        asking.length = 0
        // One that brings nothing of another computer.
        await pass()
        await until('it is shown again', () => has(known), 6000)
      })
      quit()
    },

    // V4, decision 12: "The opening of one for reading asks whose folder it is, and so does each
    // reading of its content from the disk: while the marker names another library, nothing of it is
    // opened or read, so that no place in a file of that library is kept as the place in one of
    // this. A marker that is missing or cannot be read hinders no reading."
    async 'pages-reading'() {
      const [name, title] = ['第四课/读过的书.pdf', '读过的书.pdf']
      const opens = `[data-open-resource="${name}"]`
      const marker = path.join(folder, 'Lingo Craft', 'vault.json')
      const own = readFileSync(marker)
      const putBack = () => {
        // A file is written over, not deleted first: while the program reads it, its name stays taken,
        // and waiting for that here would hold the thread in which the reading ends.
        if (statSync(marker, { throwIfNoEntry: false })?.isDirectory())
          rmSync(marker, { recursive: true })
        writeFileSync(marker, own)
      }
      let assetId = ''
      let place = ''
      const places = () =>
        JSON.stringify(database((db) => db.prepare('SELECT * FROM reading_positions').all()))
      const opened = () => js(`window.reader.open(${JSON.stringify(assetId)})`)
      const list = async () => {
        await press('[data-dictionary-navigation]')
        await gone('[data-reader]')
        await press('[data-library-navigation-page]')
        await until('the list', async () => (await text('main')).includes(title))
      }
      await open()
      try {
        await test('a registered book is opened, and its place is kept', async () => {
          await list()
          if (await has('[data-register-all]:not(:disabled)')) await press('[data-register-all]')
          await until('registered', () => has(opens))
          const { registered } = await js('window.resources.status()')
          assetId = registered.find(
            (one: { relativePath: string }) => one.relativePath === name
          ).assetId
          const { ok, resource } = await opened()
          assert.ok(ok)
          const at = JSON.stringify({ kind: 'pdf-page', page: 2 })
          assert.ok(
            (await js(`window.reader.savePosition(${JSON.stringify(resource.resourceId)}, ${at})`))
              .ok
          )
          await pass()
          place = places()
          assert.match(place, /pdf-page/)
        })
        await test('V4: while the marker names another library it is not opened, and its place stays', async () => {
          await list()
          writeFileSync(marker, JSON.stringify({ layout: 2, library: randomUUID() }))
          assert.equal((await opened()).ok, false, 'the program does not open it')
          if (await has(opens)) await press(opens)
          await delay(1500)
          assert.equal(await has('[data-pdf-container]'), false, 'nor does its page')
          assert.equal(places(), place)
        })
        await test('V4: it is open, and the folder becomes that of another library: the next reading of its content gives nothing of it, and its place stays', async () => {
          writeFileSync(marker, own)
          const file = path.join(folder, name)
          const book = readFileSync(file)
          const { ok, resource } = await opened()
          assert.ok(ok)
          const read = (range?: string): Promise<{ status: number; begins: string }> =>
            js(
              `fetch(${JSON.stringify(resource.url)}, ${JSON.stringify(range ? { headers: { Range: range } } : {})}).then(async (reply) => ({ status: reply.status, begins: (await reply.text()).slice(0, 8) }))`
            )
          const part = 'bytes=0-7'
          assert.deepEqual(await read(), { status: 200, begins: '%PDF-1.7' })
          assert.deepEqual(await read(part), { status: 206, begins: '%PDF-1.7' })
          try {
            writeFileSync(marker, JSON.stringify({ layout: 2, library: randomUUID() }))
            writeFileSync(file, Buffer.from('anderes Buch'.repeat(200)))
            for (const range of [undefined, part, 'bytes=-8']) {
              const { status, begins } = await read(range)
              const what = `${range ?? 'all of it'}: ${status} ${begins}`
              assert.ok(status >= 400 && status !== 416, what)
              assert.ok(!'anderes Buch'.repeat(2).includes(begins) || !begins, what)
            }
            assert.equal(places(), place)
          } finally {
            writeFileSync(file, book)
          }
        })
        const { library } = JSON.parse(own.toString())
        const ofNewer = (named: unknown) => () =>
          writeFileSync(marker, JSON.stringify({ layout: 3, library: named }))
        // Q7: "also one of a layout that this program is too old for".
        await test('Q7: while a marker of a newer layout names another library it is not opened or read, and its place stays', async () => {
          writeFileSync(marker, own)
          await pass()
          await list()
          const { ok, resource } = await opened()
          assert.ok(ok)
          const read = () =>
            js(`fetch(${JSON.stringify(resource.url)}).then(({ status }) => status)`)
          assert.equal(await read(), 200)
          ofNewer(randomUUID())()
          assert.equal((await opened()).ok, false, 'the program does not open it')
          assert.ok((await read()) >= 400, 'and does not read it')
          if (await has(opens)) await press(opens)
          await delay(1500)
          assert.equal(await has('[data-pdf-container]'), false, 'nor does its page')
          assert.equal(places(), place)
        })
        for (const [what, change] of Object.entries({
          'is missing': () => rmSync(marker),
          'is cut short': () => writeFileSync(marker, '{'),
          'cannot be read': () => {
            rmSync(marker)
            mkdirSync(marker)
          },
          'is of a newer layout and names this library': ofNewer(library),
          'is of a newer layout and names none': ofNewer(undefined),
          'is of a newer layout and names what is no library id': ofNewer('meine Bibliothek')
        }))
          for (const when of ['the page has been read before', 'the page is read anew'] as const)
            await test(`V4: while the marker ${what} it is opened as before, ${when}`, async () => {
              putBack()
              await pass()
              // Something to register, so that the page can be refused.
              const other = path.join(folder, 'nicht angemeldet.mp3')
              writeFileSync(other, 'mp3')
              assert.equal((await js('window.library.refresh()')).ok, true)
              await list()
              await until('the book', () => has(opens))
              const { registered } = await js('window.resources.status()')
              change()
              assert.equal((await opened()).ok, true)
              if (when === 'the page is read anew') {
                // Decision 11: what is registered is told "without asking whose the folder is", and the
                // rest is refused. The page searches and asks; when nothing can be read, there is no list.
                const unread = what === 'cannot be read'
                await js(
                  `[...document.querySelectorAll('main button')].find((at) => at.textContent.trim() === '刷新').click(); true`
                )
                await until(
                  'the page has searched',
                  async () => (await js('window.library.current()')).ok === !unread
                )
                await delay(800)
                assert.deepEqual((await js('window.resources.status()')).registered, registered)
                assert.deepEqual(await js(`window.resources.register(${JSON.stringify([name])})`), {
                  ok: false,
                  code: 'no_library'
                })
                assert.equal(await has(opens), !unread, 'the button for opening')
                if (unread) return
                await press('[data-register-all]')
                await until('the refusal', async () =>
                  (await has('[data-registration-notice]'))
                    ? (await text('[data-registration-notice]')).includes(
                        '暂时无法确认这个文件夹属于当前学习库，操作没有完成。'
                      )
                    : false
                )
                assert.deepEqual((await js('window.resources.status()')).registered, registered)
              }
              await press(opens)
              await shown('[data-pdf-container]')
            })
      } finally {
        putBack()
      }
      await pass()
      quit()
    },

    // Decision 12: a marker that cannot be read "hinders no reading, also when the search of the start
    // has failed". The book was registered and its place kept in the phase before.
    async 'pages-reading-start'() {
      const marker = path.join(folder, 'Lingo Craft', 'vault.json')
      const own = readFileSync(marker)
      const putBack = () => {
        // A file is written over, not deleted first: while the program reads it, its name stays taken,
        // and waiting for that here would hold the thread in which the reading ends.
        if (statSync(marker, { throwIfNoEntry: false })?.isDirectory())
          rmSync(marker, { recursive: true })
        writeFileSync(marker, own)
      }
      const [{ id }] = database((db) =>
        db.prepare("SELECT id FROM assets WHERE relative_path LIKE '%读过的书.pdf'").all()
      ) as { id: string }[]
      try {
        rmSync(marker)
        mkdirSync(marker)
        await open()
        await test('V4: the marker cannot be read when the program starts: the registered book is opened and read', async () => {
          const list = await js('window.library.current()')
          assert.deepEqual([list.ok, list.code], [false, 'library-unavailable'], 'the case is met')
          const { ok, resource, position } = await js(`window.reader.open(${JSON.stringify(id)})`)
          assert.ok(ok)
          assert.deepEqual([position.kind, position.page], ['pdf-page', 2])
          assert.equal(
            await js(`fetch(${JSON.stringify(resource.url)}).then(({ status }) => status)`),
            200
          )
        })
        await test('V4: that marker is of another library when the program looks again: it is not opened', async () => {
          rmSync(marker, { recursive: true })
          writeFileSync(marker, JSON.stringify({ layout: 2, library: randomUUID() }))
          assert.equal((await js(`window.reader.open(${JSON.stringify(id)})`)).ok, false)
        })
      } finally {
        putBack()
      }
      quit()
    },

    // Q12: "A save refused with `record_newer` … says that the program must be updated": the page of
    // the dictionaries, for a change and for an import that finds the held one.
    async 'pages-dictionary-newer'() {
      const NOTICE = '[data-dictionary-import-notice="error"]'
      const imports = async () => {
        await press('[data-dictionary-import]')
        await until('the dictionary to import', () => has('[data-dictionary-proposal]'))
        await press('[data-dictionary-confirm]')
      }
      await open()
      await test('Q12: a dictionary is held for a newer program: the page of the dictionaries says that the program must be updated', async () => {
        await press('[data-dictionary-navigation]')
        await shown('[data-dictionary-import]')
        const list = async () => {
          const found = await js('window.dictionary.imported()')
          return found.dictionaries as { id: string }[]
        }
        if (!(await list()).length) await imports()
        await until('the import', async () => (await list()).length > 0)
        await pass()
        await until('nothing waits', async () => (await status()).waiting === 0)
        const [{ id }] = await list()
        const use = `[data-dictionary-id="${id}"] [data-dictionary-use]`
        await shown(use)
        newer('dictionary', id)
        await pass()
        const tells = async (what: string) => {
          await until(`${what}: it is told`, () => has(NOTICE), 6000)
          assert.ok((await text(NOTICE)).includes(t.NEWER), `${what}: ${await text(NOTICE)}`)
        }
        await press(use)
        await tells('a change')
        await imports()
        await until('the next notice', async () => !(await has('[data-dictionary-proposal]')))
        await tells('an import')
      })
      // "It covers every dictionary of the library (more than the limit when computers have met), as the
      // list on the page does, so that a duplicate is always one that the user can see."
      await test('Q10: more than 500 dictionaries when computers have met: the page shows the last one too', async () => {
        await press('[data-dictionary-navigation]')
        await shown('[data-dictionary-import]')
        const list = async (): Promise<{ id: string }[]> =>
          (await js('window.dictionary.imported()')).dictionaries
        if (!(await list()).length) await imports()
        await until('the import', async () => (await list()).length > 0)
        await pass()
        await until('nothing waits', async () => (await status()).waiting === 0)
        const [{ id }] = await list()
        await shown(`[data-dictionary-id="${id}"]`)
        // All of them stand before it.
        const { data, format } = linesOf('dictionary', id).find((line) => line.format !== 99)!
        const device = randomUUID()
        const many = 520
        for (let n = 1; n <= many; n++)
          foreignLine(
            {
              ...{ kind: 'dictionary', id: randomUUID(), format },
              data: {
                ...data,
                title: `D${n}`,
                position: n,
                files: JSON.stringify([
                  { role: 'mdx', digest: sha(`${n}`), size: 1, name: 'd.mdx' }
                ])
              }
            },
            device
          )
        await pass()
        const count = () =>
          Number(
            database((db) =>
              db.prepare('SELECT count(*) AS n FROM dictionaries WHERE deleted = 0').get()
            )!.n
          )
        assert.equal(count(), many + 1, 'they have come')
        await press('[data-library-navigation-page]')
        await gone('[data-dictionary-import]')
        await press('[data-dictionary-navigation]')
        await until(
          'some of them',
          () => js(`document.querySelectorAll('[data-dictionary-id]').length > 400`),
          8000
        )
        await until('the last one', () => has(`[data-dictionary-id="${id}"]`), 4000)
      })
      quit()
    },

    // W7: the first choice waits for the data of another computer.
    async 'pages-waiting'() {
      const before = treeOf(folder)
      assert.deepEqual(
        Object.keys(before).sort(),
        ['第一课', path.join('第一课', '课本.pdf')].sort()
      )
      await open()
      const page = () => js(`document.querySelector('main')?.innerText ?? document.body.innerText`)
      await test('W7: the material is on its page while the first choice waits', async () => {
        assert.deepEqual(await status().then(({ root, library }) => ({ root, library })), {
          root: folder,
          library: null
        })
        await press('[data-library-navigation-page]')
        await until('the file in the list', async () => (await page()).includes(path.basename(pdf)))
      })
      for (const locale of ['en', 'ja', 'zh-CN'] as const)
        await test(`W7: it cannot be opened or registered, and the page says why, ${locale}`, async () => {
          await language(locale)
          await press('[data-library-navigation-page]')
          await delay(800)
          for (const action of [
            '[data-open-resource]',
            '[data-register-all]',
            '[data-import-files]',
            '[data-unregistered] button'
          ])
            assert.equal(await has(`${action}:not(:disabled)`), false, action)
          assert.equal(await has('[data-pdf-container]'), false)
          const said = await page()
          assert.ok(said.includes(path.basename(pdf)), 'beside the list')
          assert.ok(saidIn(OPENS_LATER[locale], said), said.slice(0, 600))
        })
      await test('W7: the assistant is told the material as well', async () => {
        await t.signIn()
        await t.assistant()
        const sent = openai.requests.length
        await t.ask('这里有哪些资料？', [
          { calls: [{ name: 'list_library_files', args: { query: '' } }] },
          { text: '有一本课本。' }
        ])
        const answers = openai.requests.slice(sent).map(({ body }) => body)
        assert.ok(
          answers.some(
            (body) => body.includes('"function_call_output"') && body.includes('课本.pdf')
          ),
          'the answer of the tool names the file'
        )
        await press('[data-assistant-close]')
      })
      await test('W7: nothing of the folder is changed while it waits', async () => {
        await pass()
        assert.deepEqual(treeOf(folder), before)
        assert.equal(existsSync(path.join(folder, 'Lingo Craft')), false)
        assert.equal(existsSync(path.join(root, 'data', 'libraries')), false)
      })
      quit()
    },
    // The side bar offers the choice while no folder is chosen.
    async 'pages-first'() {
      const looks = replies('folder:look')
      await open()
      await test('C7: a look asked for in the side bar is said there or on the page', async () => {
        await press('[data-dictionary-navigation]')
        if (!(await js(`${q('[data-files-navigation]')}.ariaExpanded === 'true'`)))
          await press('[data-files-navigation]')
        const { opened, release } = gate()
        looks.push(async (reply) => {
          await opened
          return reply
        })
        await press('[data-files-choose]')
        await delay(500)
        const during = await visible()
        release()
        await shown('[data-folder-offer]')
        await press('[data-folder-cancel]')
        await gone('[data-folder-offer]')
        assert.ok(during.includes(LOOKING), 'it says so while the look is out')
      })
      quit()
    }
  }

  // --- phases that differ in one thing ---------------------------------------------------

  // A held answer, tried again by the closing while the user is on another page, and no new try can
  // save it. The page is opened before the next closing, or not.
  function refusedForGood(phase: string, reason: Reason, opened: boolean) {
    return {
      async [phase]() {
        const cards = new Map<string, { entryId: string; exerciseId: string }>()
        replies(
          'review:queue',
          (reply: { cards?: { headword: string; entryId: string; exerciseId: string }[] }) => {
            for (const card of reply.cards ?? []) cards.set(card.headword, card)
          }
        )
        const seen: { ok: boolean; code?: string }[] = []
        // Counted until the process has ended, for scripts/smoke.ts.
        let submits = 0
        replies(
          'review:submit',
          (reply) => void seen.push(reply),
          () => writeFileSync(path.join(root, `${phase}-submits.json`), String(++submits))
        )
        await open()
        allow() // also when a phase before ended early
        await test('an answer is held, and the user goes to another page', async () => {
          await review()
          const word = await reveal()
          const { entryId, exerciseId } = cards.get(word)!
          assert.ok(entryId && exerciseId, 'its records are known')
          refuse('INSERT ON review_events')
          await press('[data-review-rate="3"]')
          await shown('[data-review-retry]')
          await leave()
          allow()
          await reason.happens(entryId, exerciseId)
        })
        const tries = seen.length
        await asks(
          `R8: such an answer is refused for good while the program closes (${phase}): it is stopped, once`,
          'the answer of the review is given up',
          async () => {
            await question('window')
            assert.equal(seen.length, tries + 1, 'the closing has tried it')
            assert.deepEqual(seen.at(-1), { ok: false, code: reason.code })
          }
        )
        if (opened)
          await test('R8: the review page tells the reason, and offers no new try', async () => {
            await reviewPage()
            await shown('[data-review-problem]')
            const told = await text('[data-review-problem]')
            assert.ok(reason.tells(told), `the reason of ${reason.code}: ${told}`)
            assert.equal(await has('[data-review-retry]'), false)
            await delay(500)
            assert.equal(submits, tries + 1, 'and none is made')
          })
        t.facts.submits = tries + 1
        t.facts.questions = t.questions.length
        t.answer(1)
        quit()
      }
    }
  }
  // R3: "so that none ends by itself between the answer of the pages and the end of the program."
  // Two moments are made by the test, both in the page: the clock of the limit is rung when the
  // closing has asked the pages, and to make a file of the recording takes a while, as with one of
  // full length. What then happens is all of the program: it waits for the recording and closes,
  // or it asks. scripts/smoke.ts looks for the recording after the end.
  // `held`: the page has its reply only when the recording has been saved for a while, so that a
  // program that sends while it is closing has the time for it.
  function endedByItself(phase: string, held: boolean) {
    return {
      async [phase]() {
        const saves = replies('chats:save')
        await open()
        allow()
        const before = attempts().length
        t.facts.attempts = before + 1
        // "No closing sends anything to a paid service": scripts/smoke.ts counts until the end.
        t.facts.assessed = 0
        const { opened, release } = gate()
        let waits = false
        await test('a recording is begun, and the save of a conversation has no reply yet', async () => {
          await js(
            `(() => { const real = window.setTimeout; window.limits = []; window.setTimeout = (run, ms, ...more) => ms > 20000 ? (window.limits.push(run), 0) : real(run, ms, ...more); const decode = OfflineAudioContext.prototype.decodeAudioData; OfflineAudioContext.prototype.decodeAudioData = async function (bytes) { await new Promise((go) => real(go, 1500)); return decode.call(this, bytes) }; return true })()`
          )
          assert.ok((await key()).ok, 'it could be sent')
          await t.signIn()
          await t.assistant()
          saves.push(async (reply) => {
            waits = true
            await opened
            return reply
          })
          await t.ask('录音前的问题', [{ text: '录音前的回答。' }])
          await until('the save is on its way', () => waits)
          await practise()
          await js('window.limits.length = 0; true')
          await record()
          assert.equal(await js('window.limits.length'), 1, 'the clock of the limit runs')
        })
        if (t.cases.at(-1)?.error) {
          release()
          t.answer(1)
          return quit()
        }
        t.answer(0)
        const asked = t.questions.length
        // The program may end by itself from here on.
        t.facts.questions = asked
        t.report()
        // How often the service was asked when the closing had stopped: the pages hear of it then.
        const sentBy: number[] = []
        const page = t.window().webContents
        const send = page.send.bind(page)
        page.send = (channel, ...args) => {
          if (channel === 'folder:resume') sentBy.push(t.assessed())
          send(channel, ...args)
        }
        t.window().close()
        await until('the closing has asked the pages', () => js('document.body.inert === true'))
        await delay(200)
        await js('window.limits[0](); true')
        if (held) {
          const end = Date.now() + 3000
          while (attempts().length === before && Date.now() < end) await delay(20)
          await delay(500)
        }
        release()
        await until(
          'the end or a question',
          () => t.window().isDestroyed() || t.questions.length > asked,
          12_000
        )
        if (t.window().isDestroyed()) return
        await test('R3: the closing was stopped, and the recording is saved; only then it is sent', async () => {
          assert.deepEqual(sentBy, [0], 'nothing was sent while it was closing')
          await until('the attempt', () => attempts().length === before + 1, 10_000)
          assert.ok(recording(attempts().at(-1)!.id) > 16_000, 'with its file')
          await until('it is sent', () => t.assessed() === 1)
        })
        t.facts.assessed = 1
        t.facts.questions = t.questions.length
        t.answer(1)
        quit()
      }
    }
  }
  // The word is handed over when the closing has just begun, so that the database refuses it then.
  function refusedWord(phase: string, left: boolean) {
    return {
      async [phase]() {
        let closes = false
        replies('words:save', undefined, () => {
          if (closes) t.app.quit()
          closes = false
        })
        await open()
        const saves = '[data-save-word="1080000"]'
        const isSaved = (now: boolean) =>
          until('the word', () => has(`${saves}[aria-pressed="${now}"]:not(:disabled)`))
        await test('a word that is not in the list', async () => {
          await press('[data-dictionary-navigation]')
          await shown('[data-dictionary-search]')
          await type('[data-dictionary-search]', 'てれび')
          await until('the word', () => has(`${saves}:not(:disabled)`))
          await delay(500)
          if (await has(`${saves}[aria-pressed="true"]`)) await press(saves)
          await isSaved(false)
        })
        refuse('INSERT ON entry_saves', 'NEW.deleted = 0')
        await asks(
          `R4: a word that the database refuses while the program closes${left ? ', and its page is gone' : ''}: it is stopped`,
          'the word is lost',
          async () => {
            await question(() => {
              closes = true
              const goes = left ? `${q('[data-notes-navigation]')}.click();` : ''
              return js(`${q(saves)}.click(); ${goes} true`)
            })
            assert.equal(await has(saves), !left)
          }
        )
        allow()
        if (!left)
          await test('R4: it can be saved again', async () => {
            await isSaved(false)
            await press(saves)
            await isSaved(true)
          })
        t.facts.questions = t.questions.length
        t.answer(1)
        quit()
      }
    }
  }

  // --- two texts of one note -------------------------------------------------------------

  async function unreadPairs(id: string): Promise<string[]> {
    const { conflicts } = await js(`window.notes.details(${JSON.stringify(id)})`)
    return conflicts
      .filter((pair: { unread: boolean }) => pair.unread)
      .map((pair: { id: string }) => pair.id)
  }
  async function noticedPair(): Promise<string> {
    await shown('[data-note-pair]')
    return js(`${q('[data-note-pair]')}.dataset.notePair`)
  }
  // Among the details of the open note, each pair with a button of its own.
  function conflictSeen(pair: string) {
    return `[data-conflict-copies] [data-conflict-seen="${pair}"]`
  }
  async function openById(id: string) {
    await press('[data-notes-navigation]')
    await shown(`[data-note-id="${id}"]`)
    await press(`[data-note-id="${id}"]`)
    await shown(`[data-note-id="${id}"][aria-current="true"]`)
    await shown('[data-conflict-copies]')
  }
  async function questionIn(locale: Locale) {
    const { message, buttons } = await question()
    closingQuestion(locale, message, buttons ?? [])
  }
}
