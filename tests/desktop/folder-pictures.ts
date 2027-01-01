import net from 'node:net'
import { blockDrive, observeDrive } from '../image-drive'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  existsSync,
  unlinkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { lineText, noteFileText, nameOfCounts, readPart } from '../folder-support'
import { locked } from '../image-lock'
import { notesChannels } from '../../src/shared/contracts/notes'
import { ipcMain, type BrowserWindow } from 'electron'
import { attachmentChannels } from '../../src/shared/contracts/attachments'
import { messages } from '../../src/renderer/src/i18n/messages'
import type { DictionaryPreviewEntry } from '../../src/shared/contracts/dictionary'
import type { Tools } from './folder-entry'

// Use the same canvas on the way in and the digest of the bytes on the way out.
// A fresh colour for each paste makes an old or substituted clipboard visible.
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
function message(key: string, locale = 0, count = 1) {
  const words: Record<string, readonly string[]> = messages
  const sentence = words[key]?.[locale]
  assert.ok(sentence, key)
  return sentence.replace('{count}', String(count))
}

function observeDictionaryClose() {
  const post = Worker.prototype.postMessage
  const passes: Array<() => void> = []
  const closed = new Set<string>()
  Worker.prototype.postMessage = function (
    this: Worker,
    ...args: Parameters<Worker['postMessage']>
  ) {
    const [message] = args
    if (message?.type === 'call' && message.command === 'folder.pass') {
      passes.push(() => post.apply(this, args))
      return
    }
    if (message?.request?.type === 'close') closed.add(message.request.id)
    post.apply(this, args)
  }
  return {
    passes,
    closed,
    restore() {
      Worker.prototype.postMessage = post
      for (const send of passes.splice(0)) send()
    }
  }
}

export function picturePhases(t: Tools): Record<string, () => Promise<void>> {
  const {
    test,
    open,
    pass,
    quit,
    js,
    q,
    press,
    shown,
    gone,
    has,
    until,
    text,
    read,
    part,
    folder,
    root,
    delay,
    BODY,
    openNote,
    createNote
  } = t
  const media = '[data-note-media]'
  const ready = '[data-image-state=ready]'
  const running = '[data-image-import=running]'
  const failed = '[data-image-import=failed]'
  const saved = '[data-note-save-state=saved]'
  const library = () =>
    JSON.parse(readFileSync(path.join(root, 'folder.json'), 'utf8')).library as string
  const objects = () => path.join(root, 'data', 'attachments', library(), 'objects')
  const images = () => part('images')
  const note = async (title: string) => {
    if (!(await has('[data-dictionary-page]'))) await press('[data-dictionary-navigation]')
    await createNote(title)
    await pass()
    const id = await openNote(title)
    await shown(BODY)
    return id
  }
  const body = async (id: string) => JSON.parse((await read(id)).bodyJson).document
  async function one(id: string, bytes: Buffer) {
    const doc = await body(id)
    const pictures = doc.content.filter((node: { type: string }) => node.type === 'managedMedia')
    assert.equal(pictures.length, 1, JSON.stringify(doc))
    const attrs = pictures[0].attrs
    assert.equal(attrs.asset.revision, digest(bytes))
    return attrs
  }
  async function picture() {
    const color = randomBytes(3).toString('hex')
    return Buffer.from(
      await js(`(()=>{
         const c=document.createElement('canvas'); c.width=40; c.height=32
        const ctx=c.getContext('2d');ctx.fillStyle='#${color}';ctx.fillRect(0,0,40,32)
        return c.toDataURL().split(',')[1]})()`),
      'base64'
    )
  }
  async function paste(bytes: Buffer, fault = '') {
    // One synthetic clipboard event. No second paste and no OS clipboard.
    await js(`(()=>{
         const host=${q(BODY)}
    host.focus()
    const transfer=new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(atob('${bytes.toString('base64')}'),c=>c.charCodeAt(0))],'caption.png',{type:'image/png'}))
    window.injected=false
    if('${fault}'==='read'){
      const read=File.prototype.arrayBuffer
      File.prototype.arrayBuffer=function(){
        File.prototype.arrayBuffer=read
        window.injected=true
        return Promise.reject(new Error('clipboard read failed'))
      }
    }
    if('${fault}'==='insert'){
      // Tiptap attaches its editor to the editable element. Refuse exactly the
      // transaction which would change the document by inserting the picture.
      const view=host.editor.view
      const dispatch=view.dispatch
      view.dispatch=function(tr){
        if(tr.docChanged && JSON.stringify(tr.doc.toJSON()).includes('managedMedia')){
          view.dispatch=dispatch
          window.injected=true
          return
        }
        return dispatch.call(this,tr)
      }
    }
    host.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}))
  })()`)
  }
  async function endPaste() {
    if (await has('[data-image-cancel]:not(:disabled)')) await press('[data-image-cancel]')
  }
  async function inserted(id: string, bytes: Buffer) {
    await until(
      'paste completed or failed',
      async () => (await has(media)) || (await has(failed)),
      6000
    )
    assert.equal(await has(failed), false, await text(failed))
    await shown(media)
    await until(
      'the pasted image decodes or reports failure',
      async () =>
        (await has(ready)) ||
        (await js(
          'Array.from(document.querySelectorAll(' +
            JSON.stringify(media + ' img') +
            ')).some(i=>i.complete&&i.src&&!i.naturalWidth)'
        )),
      6000
    )
    assert.ok(await has(ready), await text(media))
    await gone('[data-image-import]')
    await until(
      'the saved picture',
      async () => (await read(id)).bodyJson.includes(digest(bytes)),
      6000
    )
    await shown(saved)
    assert.equal(await js(`document.querySelectorAll('${media}').length`), 1)
    return one(id, bytes)
  }
  // Faults at the real page boundary. Never change the file the retry has to read.
  let refuse = ''
  let reached = false
  let cancelled = 0
  let cancellationDone = 0
  let adopted = 0
  let release: (() => void) | undefined
  function intercept() {
    const handle = ipcMain.handle.bind(ipcMain)
    ipcMain.handle = (channel, listener) =>
      handle(channel, async (event, ...args) => {
        if (channel === attachmentChannels.cancel) {
          cancelled++
          const result = await listener(event, ...args)
          cancellationDone++
          return result
        }
        if (channel === attachmentChannels.adopt) adopted++
        const stage =
          channel === attachmentChannels.prepare
            ? 'prepare'
            : channel === attachmentChannels.adopt
              ? 'adopt'
              : ''
        if (stage === 'adopt' && refuse === 'committed') {
          refuse = ''
          const committed = await listener(event, ...args)
          assert.ok(committed.ok)
          await new Promise<void>((resolve) => {
            release = resolve
          })
          return committed
        }
        if (stage === 'adopt' && refuse === 'hold-adopt') {
          refuse = ''
          await new Promise<void>((resolve) => {
            release = resolve
          })
        }
        if (stage && (refuse === stage || (stage === 'prepare' && refuse === 'decode'))) {
          const fault = refuse
          refuse = ''
          reached = true
          if (fault === 'decode') {
            const answer = await listener(event, ...args)
            assert.ok(answer.ok)
            return { ...answer, asset: { ...answer.asset, width: answer.asset.width + 1 } }
          }
          return { ok: false, code: 'failed' }
        }
        if (channel === attachmentChannels.prepare && refuse === 'hold') {
          refuse = ''
          await new Promise<void>((resolve) => {
            release = resolve
          })
        }
        return listener(event, ...args)
      })
  }
  async function pause(bytes: Buffer, stage = 'hold') {
    refuse = stage
    release = undefined
    await paste(bytes)
    await until('a delayed reply from ' + stage, () => !!release, 5000)
    await shown(running)
  }
  async function begin() {
    await open()
    await pass()
    if (await has('[data-folder-message="offline"]')) {
      await press('[data-folder-dismiss]')
      await gone('[data-folder-notice]')
    }
  }
  const row = (id: string) => `[data-note-id="${id}"]`
  async function retries(only: string) {
    intercept()
    await begin()
    for (const fault of ['prepare', 'decode', 'adopt', 'insert', 'read']) {
      if (fault !== only) continue
      await test('I1 paste: retry after ' + fault, async () => {
        const id = await note('Retry ' + fault)
        const bytes = await picture()
        refuse = fault
        reached = false
        await paste(bytes, fault)
        await until(
          'the fault at ' + fault,
          async () => reached || (await js('window.injected')),
          6000
        )
        await until(
          'paste settled after ' + fault,
          async () =>
            (await has(failed)) || (await has(media)) || !(await has('[data-image-import]')),
          4500
        )
        assert.ok(await has(failed), 'no failure shown after ' + fault)
        assert.ok((await text(failed)).includes(message('n2ImageFailed')))
        assert.ok((await text(failed)).includes(message('n2ImageKept')))
        assert.equal(await text('[data-image-retry]'), message('noteRetry'))
        assert.equal(await has(media), false)
        assert.doesNotMatch((await read(id)).bodyJson, /managedMedia/)
        await press('[data-image-retry]')
        await inserted(id, bytes)
        await pass()
        await one(id, bytes)
        assert.deepEqual(readFileSync(part('images', digest(bytes) + '.png')), bytes)
        t.facts['retry-' + fault] = digest(bytes)
      })
    }
    await endPaste()
    quit()
  }
  async function leave(only: string) {
    intercept()
    await begin()
    const next = await createNote('Elsewhere')

    if (only === 'committed')
      await test('I1 paste: a delayed reply after adoption cannot discard the reference', async () => {
        const id = await note('Adoption committed')
        const bytes = await picture()
        try {
          await pause(bytes, 'committed')
          if (await has('[data-image-cancel]:not(:disabled)')) await press('[data-image-cancel]')
        } finally {
          release?.()
        }
        await inserted(id, bytes)
      })
    for (const way of ['note', 'page', 'cancel']) {
      if (way !== only) continue
      await test('I1 paste: ' + way + ' during preparation', async () => {
        const title = 'Leaving ' + way
        const id = await note(title)
        const bytes = await picture()
        const before = cancelled
        const beforeAdopt = adopted
        try {
          await pause(bytes)
          if (way === 'cancel') {
            assert.equal(await text('[data-image-cancel]'), message('n2Cancel'))
            await press('[data-image-cancel]')
            await gone('[data-image-import]')
            await until('the explicit cancellation', () => cancelled > before, 4000)
          } else {
            await press(way === 'note' ? row(next) : '[data-dictionary-navigation]')
            await delay(250)
            assert.ok(await has(row(id) + '[aria-current=true]'), 'still at the source')
            assert.ok(await has(running))
            assert.equal(cancelled, before)
          }
        } finally {
          release?.()
        }
        if (way === 'page') {
          await until('the dictionary', () => has('[data-dictionary-page]'), 5000)
          // The dictionary opens while the hidden note still finishes the paste.
          const revision = digest(bytes)
          await until(
            'the picture in the saved note after leaving the page',
            async () => (await read(id)).bodyJson.includes(revision),
            6000
          )
        }
        if (way === 'note')
          await until('the next note', () => has(row(next) + '[aria-current=true]'), 5000)
        if (way === 'cancel') {
          await pass()
          assert.equal(adopted, beforeAdopt)
          assert.doesNotMatch((await read(id)).bodyJson, /managedMedia/)
          assert.equal(existsSync(part('images', digest(bytes) + '.png')), false)
        } else {
          await one(id, bytes)
          assert.doesNotMatch((await read(next)).bodyJson, /managedMedia/)
          assert.equal(cancelled, before)
        }
      })
    }
    if (only === 'cancel') {
      await test('I13 paste: Cancel is disabled before registration runs', async () => {
        const id = await note('Adoption pending')
        const bytes = await picture()
        const before = cancelled
        let disabled = false
        try {
          await pause(bytes, 'hold-adopt')
          await shown('[data-image-cancel]')
          disabled = await has('[data-image-cancel]:disabled')
          assert.doesNotMatch((await read(id)).bodyJson, /managedMedia/)
        } finally {
          release?.()
        }
        await inserted(id, bytes)
        assert.equal(cancelled, before)
        assert.ok(disabled, 'Cancel was enabled while adoption was pending')
      })
      await test('I11 I13 paste: Cancel after refused registration leaves no note image or export', async () => {
        const id = await note('Adoption refused')
        const bytes = await picture()
        const revision = digest(bytes)
        const before = cancellationDone
        refuse = 'adopt'
        await paste(bytes)
        await shown(failed)
        await shown('[data-image-cancel]:not(:disabled)')
        const local = readdirSync(objects()).find((name) => name.startsWith(revision + '.'))
        assert.ok(local, 'the prepared copy identifies the refused record')
        const assetId = local.slice(revision.length + 1)
        await press('[data-image-cancel]')
        await gone('[data-image-import]')
        await until('the cancellation completed', () => cancellationDone > before)
        await pass()
        assert.equal(await has(media), false)
        assert.doesNotMatch((await read(id)).bodyJson, /managedMedia/)
        assert.ok(!(await readPart(folder)).lines.some((line) => line.id === assetId))
        assert.ok(!existsSync(part('images', revision + '.png')))
      })
    }
    await endPaste()
    quit()
  }
  const line = '[data-folder-status]'
  async function sentence(key: string, count = 1) {
    const expected = message(key, 0, count)
    await until(expected, async () => (await text(line)) === expected, 4000).catch(async () =>
      assert.equal(await text(line), expected)
    )
  }
  function block(bytes: Buffer) {
    const file = part('images', digest(bytes) + '.png')
    // The test owns this new empty directory. A non-file refuses publication.
    mkdirSync(file, { recursive: true })
    return () => rmdirSync(file)
  }
  async function renameObjects(from: string, to: string) {
    await until(
      `rename ${from} to ${to}`,
      () => {
        try {
          renameSync(from, to)
          return true
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw error
          return false
        }
      },
      700
    )
  }
  async function close() {
    let closing = false
    intercept()
    await begin()
    await test('I7: two waiting images and a count that cannot be read', async () => {
      const id = await note('Two waiting pictures')
      const first = await picture()
      const second = await picture()
      const free = block(first)
      const more = block(second)
      try {
        for (const bytes of [first, second]) {
          await paste(bytes)
          await gone('[data-image-import]')
          await until('the paste in storage', async () =>
            (await read(id)).bodyJson.includes(digest(bytes))
          )
        }
        await t.folderPage()
        await pass()
        assert.equal((await t.status()).waiting, 2)
        await sentence('folderPending', 2)
        const dir = objects()
        const held = path.join(root, 'held-objects')
        await renameObjects(dir, held)
        try {
          writeFileSync(dir, 'not readable as a directory', { flag: 'wx' })
          try {
            await pass()
            assert.equal((await t.status()).waiting, null)
            await sentence('folderUnknown')
          } finally {
            unlinkSync(dir)
          }
        } finally {
          await renameObjects(held, dir)
        }
      } finally {
        free()
        more()
      }
      await pass()
    })
    await test('I1 I7: close while preparing, with one picture already waiting', async () => {
      const bytes = await picture()
      block(bytes)
      const id = await note('Waiting picture')
      await paste(bytes)
      await inserted(id, bytes)
      await t.folderPage()
      await pass()
      await sentence('folderOne')
      const last = await picture()
      t.facts.closingDigest = digest(last)
      t.facts.waitingDigest = digest(bytes)
      await note('Closing paste')
      await pause(last)
      t.report()
      setTimeout(() => release?.(), 600)
      // Leave the obstruction until the parent has checked the closed database.
      closing = true
      t.app.quit()
    })
    if (!closing) {
      release?.()
      quit()
    }
  }
  const notice = '[data-folder-gone]'
  const noted = '[data-folder-noted]'
  const firstName = 'ab'.repeat(32) + '.png'
  const secondName = 'cd'.repeat(32) + '.png'
  async function statement(count: number, locale: number) {
    const expected = message('folderGone', locale, count)
    assert.ok(expected.includes(String(count)))
    assert.match(expected, /Dropbox/i)
    assert.match(expected, [/恢复|还原|找回/, /restore|recover/i, /復元|戻/][locale])
    await until(expected, async () => (await text(notice)).includes(expected), 5000)
    assert.equal(await text(noted), message('folderNoted', locale))
  }
  async function notices() {
    let holdAcknowledgement = false
    let acknowledge: (() => void) | undefined
    let holdSave = false
    let save: (() => void) | undefined
    const handle = ipcMain.handle.bind(ipcMain)
    ipcMain.handle = (channel, listener) =>
      handle(channel, async (event, ...args) => {
        if (channel === notesChannels.save && holdSave) {
          holdSave = false
          await new Promise<void>((resolve) => {
            save = resolve
          })
        }
        if (channel === 'folder:noted' && holdAcknowledgement) {
          holdAcknowledgement = false
          await new Promise<void>((resolve) => {
            acknowledge = resolve
          })
        }
        return listener(event, ...args)
      })

    await begin()
    await test('I16: loss appears on the open Notes and Library pages and one click clears it', async () => {
      const title = 'Notice with a note open'
      const id = await note(title)
      const bytes = await picture()
      const { file } = remote(bytes)
      const libraryPage = async () => {
        await press('[data-library-navigation-page]')
        await shown('[data-library-choose]')
      }
      const oneSentence = async () => {
        await statement(1, 0)
        assert.equal(await js(`document.querySelectorAll('${notice}').length`), 1)
        assert.ok(await js(`${q(notice)}.checkVisibility()`))
      }
      writeFileSync(file, bytes, { flag: 'wx' })
      try {
        await pass()
        assert.equal((await t.status()).gone, null)
        const draft = 'Typing while the folder is checked'
        holdSave = true
        try {
          await t.write(BODY, draft)
          await until('the typed text is waiting for its save', () => !!save)
          unlinkSync(file)
          await pass()
          assert.equal((await t.status()).gone?.count, 1)
          await oneSentence()
          assert.ok(await has(row(id) + '[aria-current=true]'), 'the same note is still open')
          assert.ok((await text(BODY)).includes(draft))
          assert.ok(!(await read(id)).bodyJson.includes(draft))
        } finally {
          holdSave = false
          save?.()
        }
        await shown(saved)

        await libraryPage()
        await oneSentence()
        await t.folderPage()
        await oneSentence()
        writeFileSync(file, bytes, { flag: 'wx' })
        await pass()
        await gone(notice)

        await libraryPage()
        unlinkSync(file)
        await pass()
        assert.equal((await t.status()).gone?.count, 1)
        await oneSentence()
        assert.ok(await has('[data-library-choose]'), 'the library page is still open')
        const finding = (await t.status()).gone
        assert.ok(finding)
        for (const args of [[0], [1.5], [-1], ['1'], []]) {
          const call = `window.folder.noted(...${JSON.stringify(args)})`
          await assert.rejects(() => js(call), /Invalid folder request/, call)
          assert.deepEqual((await t.status()).gone, finding)
          await oneSentence()
        }
        await press(noted)
        await until('the finding is acknowledged', async () => (await t.status()).gone === null)
        await gone(notice)
        await openNote(title)
        assert.equal(await has(notice), false)
        assert.ok((await text(BODY)).includes(draft))
        await t.folderPage()
        assert.equal(await has(notice), false)
      } finally {
        // Leave this finding settled so the existing restart cases keep their own findings.
        if (!existsSync(file)) writeFileSync(file, bytes, { flag: 'wx' })
        await pass()
      }
    })
    await test('I9: the number and how to get the images back, in each language', async () => {
      await t.folderPage()
      mkdirSync(images(), { recursive: true })
      for (const name of [firstName, secondName])
        writeFileSync(part('images', name), 'seen by name', { flag: 'wx' })
      await pass()
      assert.equal(await has(notice), false)
      unlinkSync(part('images', firstName))
      await pass()
      await statement(1, 0)
      await press('[data-settings-language]')
      await shown('[data-language-option="en"]')
      await press('[data-language-option="en"]')
      await until('English', () => js("document.documentElement.lang==='en'"))
      await t.folderPage()
      await statement(1, 1)
      await press('[data-settings-language]')
      await shown('[data-language-option="ja"]')
      await press('[data-language-option="ja"]')
      await until('Japanese', () => js("document.documentElement.lang==='ja'"))
      await t.folderPage()
      await statement(1, 2)
      await press('[data-settings-language]')
      await shown('[data-language-option="zh-CN"]')
      await press('[data-language-option="zh-CN"]')
      await until('Chinese', () => js("document.documentElement.lang==='zh-CN'"))
      await t.folderPage()
      await statement(1, 0)
    })
    await test('I9: a second loss overtakes the click on the first', async () => {
      // Hold the acknowledgement after the page has chosen its upper bound.
      assert.ok(await has(noted))
      const first = (await t.status()).gone
      assert.equal(first?.count, 1)
      holdAcknowledgement = true
      await press(noted)
      await until('the click on the first sentence', () => !!acknowledge, 4000)
      try {
        unlinkSync(part('images', secondName))
        await pass()
        assert.equal((await t.status()).gone.count, 2)
        assert.ok((await t.status()).gone.upTo > first.upTo)
      } finally {
        acknowledge?.()
      }
      await until('only the later finding', async () => (await t.status()).gone?.count === 1)
      await statement(1, 0)
    })
    quit()
  }
  async function again() {
    await begin()
    await test('I9: already noted across restart', async () => {
      await t.folderPage()
      await pass()
      assert.equal((await t.status()).gone, null)
      assert.equal(await has(notice), false)
    })
    quit()
  }
  async function restart() {
    await begin()
    await test('I9: the later loss survives restart, noting it ends the sentence', async () => {
      await t.folderPage()
      await statement(1, 0)
      await press(noted)
      await gone(notice)
      await pass()
      assert.equal((await t.status()).gone, null)
    })
    quit()
  }

  async function dictionaries() {
    const search = '[data-dictionary-search]'
    const shelf = '[data-imported-dictionary]'
    const preview = '[data-style-preview]'
    const word = '[data-style-preview-word]'
    const css = '[data-style-css]'
    const typedCss = '/* typed in this window */'
    const file = part('dictionaries')
    const name = readdirSync(file, { recursive: true, encoding: 'utf8' }).find((n) =>
      n.endsWith('.mdx')
    )
    assert.ok(name)
    const source = path.join(file, name)
    // A worker can keep the main file open on Windows. A short file is
    // unavailable by decision 8 and can be restored without unlinking it.
    const original = readFileSync(source)
    assert.ok(original.length > 1)
    const dictionaryId = path.basename(path.dirname(source))
    const previewInWorker = async (window: BrowserWindow) => {
      const reply: DictionaryPreviewEntry = await window.webContents.executeJavaScript(
        `window.dictionary.previewEntry(${JSON.stringify(dictionaryId)}, '食べる')`
      )
      assert.ok(reply.ok && reply.entry, 'the dictionary is open in the worker')
    }
    await test('I12: the startup pass releases an open dictionary before the window finishes opening', async () => {
      const probe = observeDictionaryClose()
      let loading: BrowserWindow | undefined
      let finishOpening: () => void = () => undefined
      const gate = new Promise<void>((resolve) => {
        finishOpening = resolve
      })
      // Open the document and its preload normally, but hold bootstrap's
      // loadFile await so the startup pass can finish inside that interval.
      const hold = (_event: Electron.Event, window: BrowserWindow) => {
        const loadFile = window.loadFile.bind(window)
        window.loadFile = async (...args) => {
          await loadFile(...args)
          loading = window
          await gate
        }
      }
      t.app.once('browser-window-created', hold)
      const opening = begin()
      void opening.catch(() => undefined)
      try {
        await until('the startup pass is held and the page has loaded', () =>
          probe.passes.length ? loading : undefined
        )
        assert.ok(loading)
        const web = loading.webContents
        await previewInWorker(loading)
        await web.executeJavaScript(
          'window.startupPassSeen = false; void window.folder.onChanged(({status}) => { if (status.checkedAt) window.startupPassSeen = true })'
        )
        writeFileSync(source, original.subarray(0, 1))
        const send = probe.passes.shift()
        assert.ok(send, 'the startup pass is still held')
        send()
        await until('the completed startup pass reached the page', () =>
          web.executeJavaScript('window.startupPassSeen')
        )
        await until(
          'the startup pass closed the dictionary while the window was still opening',
          () => probe.closed.has(dictionaryId),
          5000
        )
      } finally {
        writeFileSync(source, original)
        t.app.removeListener('browser-window-created', hold)
        probe.restore()
        finishOpening()
        await opening
      }
    })
    await test('I12: acknowledging a finding releases an open dictionary without a pass', async () => {
      const { file } = remote(await picture())
      writeFileSync(file, 'seen by name', { flag: 'wx' })
      await pass()
      unlinkSync(file)
      await pass()
      await t.folderPage()
      await statement(1, 0)
      await previewInWorker(t.window())
      await until('no pass is in progress', async () => !(await t.status()).running)
      const probe = observeDictionaryClose()
      try {
        writeFileSync(source, original.subarray(0, 1))
        await press(noted)
        await gone(notice)
        assert.equal((await t.status()).gone, null)
        await until(
          'acknowledgement closed the dictionary',
          () => probe.closed.has(dictionaryId),
          5000
        )
      } finally {
        writeFileSync(source, original)
        probe.restore()
        if ((await t.status()).gone) {
          writeFileSync(file, 'seen by name', { flag: 'wx' })
          await pass()
        }
      }
    })
    async function cycle(section: string, field: string, typed: string) {
      const frame = section + ' [data-dictionary-frame]'
      const there = () => js(`${q(frame)}?.contentDocument?.body?.innerText.includes('吃')`)
      await until('the imported entry', there, 8000)
      const draft = async () => {
        assert.equal(await t.value(field), typed)
        if (field === word) assert.equal(await t.value(css), typedCss)
      }
      writeFileSync(source, original.subarray(0, 1))
      try {
        await pass()
        await until('the old entry clears', async () => !(await there()), 6000).catch(async () => {
          assert.fail(
            'after two passes ' + section + ' still shows the old entry: ' + (await text(shelf))
          )
        })
        assert.ok(await has(shelf))
        assert.ok((await text(shelf)).includes(message('dictionaryNotHere')))
        await draft()
        if (field === word)
          assert.ok((await text(preview)).includes(message('dictionaryStylePreviewEmpty')))
      } finally {
        writeFileSync(source, original)
      }
      await pass()
      await until('same entry after return', there, 8000)
      await draft()
      assert.ok(!(await text(shelf)).includes(message('dictionaryNotHere')))
    }
    await press('[data-dictionary-navigation]')
    await shown(search)
    await test('I12: shelf and lookup follow a file-only pass both ways', async () => {
      const query = '食べる'
      await t.type(search, query)
      await cycle('[data-dictionary-hits]', search, query)
    })
    await test('I12: preview follows both ways with word and CSS draft', async () => {
      await press('[data-dictionary-style]')
      await shown('[data-style-mode="custom"]:not(:disabled)')
      await press('[data-style-mode="custom"]')
      await shown(css)
      await t.type(css, typedCss)
      const typed = '食べる'
      await t.type(word, typed)
      await cycle(preview, word, typed)
    })
    await test('I12: the unchanged draft can be discarded', async () => {
      if (await has('[data-dictionary-style-editor]')) {
        // The smoke window is hidden. Deliver Escape to the sheet even without OS focus.
        await js(
          q('[data-dictionary-style-editor]') +
            ".dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true}))"
        )
        await until(
          'Escape must close the style editor or show its discard question',
          async () =>
            !(await has('[data-dictionary-style-editor]')) || (await has('[role=alertdialog]')),
          4000
        )
        if (await has('[role=alertdialog]')) {
          await js(
            `Array.from(document.querySelectorAll('[role=alertdialog] button')).find(b=>b.textContent===${JSON.stringify(message('exampleDiscard'))})?.click()`
          )
          await gone('[data-dictionary-style-editor]')
        }
      }
    })
    quit()
  }
  async function arrival(which: string) {
    let stop = false
    let resume: (() => void) | undefined
    const handle = ipcMain.handle.bind(ipcMain)
    ipcMain.handle = (channel, listener) =>
      handle(channel, async (event, ...args) => {
        if (stop && channel === notesChannels.save) {
          stop = false
          await new Promise<void>((resolve) => {
            resume = resolve
          })
        }
        return listener(event, ...args)
      })
    await begin()
    const reasons = [
      ['late', 'n2MissingImage'],
      ['absent', 'n2MissingImage'],
      ['damaged', 'n2DamagedImage'],
      ['locked', 'n2UnreadableImage']
    ] as const
    for (const [kind, key] of reasons) {
      if (kind !== which) continue
      await test(
        'I8: ' + kind + ' at its place, then back without disturbing the edit',
        async () => {
          const bytes = await picture()
          const { file, record, attrs, sendNote } = remote(bytes)
          if (kind !== 'late') record()
          if (kind !== 'absent') writeFileSync(file, bytes, { flag: 'wx' })
          await pass()
          const title = 'Copy ' + kind
          const doc = JSON.parse(t.plain('ABC'))
          const caption = 'Caption ' + kind
          doc.document.content.push({
            type: 'managedMedia',
            attrs: { ...attrs, blockId: randomUUID(), alt: caption }
          })
          const id =
            kind === 'late'
              ? sendNote(title, JSON.stringify(doc))
              : await t.saveNote('notes.create', { title, bodyJson: JSON.stringify(doc) })
          await pass()
          const unavailable = async () => {
            await press('[data-dictionary-navigation]')
            await openNote(title)
            await shown(media)
            const reason = message(key)
            for (const [, other] of reasons)
              if (other !== key) assert.notEqual(reason, message(other))
            await until(reason, async () => (await text(media)).includes(reason), 5000)
            assert.ok((await text(media)).includes(caption))
            assert.equal(await has(ready), false)
            assert.equal(
              await js(`${q(media)}.dataset.blockId`),
              doc.document.content[1].attrs.blockId
            )
            const position = () =>
              js(
                `(()=>{const p=${q(BODY + ' p')};p.parentElement.focus();getSelection().collapse(p.firstChild,1)})()`
              )
            await position()
            await t.window().webContents.insertText('S')
            await until(
              'saved while missing',
              async () => (await read(id)).bodyJson.includes('ASBC'),
              5000
            )
            await shown(saved)
            assert.deepEqual(await one(id, bytes), doc.document.content[1].attrs)
            await press('[data-dictionary-navigation]')
            await openNote(title)
            await until(
              'still unavailable on reopening',
              async () => (await text(media)).includes(reason),
              5000
            )
            assert.ok((await text(BODY)).includes('ASBC'))
            assert.ok((await text(media)).includes(caption))
            assert.deepEqual(await one(id, bytes), doc.document.content[1].attrs)
            await position()
            stop = true
            await t.window().webContents.insertText('X')
            await until('the first edit waiting for a save', () => !!resume, 5000)
            assert.ok((await text(BODY)).includes('AXSBC'))
            // Type once more with a save already out, so the live document is newer than
            // both the disk and the in-flight snapshot throughout the pass.
            await t.window().webContents.insertText('Y')
            assert.ok((await text(BODY)).includes('AXYSBC'))
            assert.equal(await js('getSelection().anchorOffset'), 3)
          }
          try {
            if (kind === 'late') {
              await unavailable()
              record()
            } else if (kind === 'locked') await locked(file, unavailable)
            else {
              if (kind === 'absent') assert.ok(!existsSync(file))
              else writeFileSync(file, Buffer.alloc(bytes.length))
              try {
                await unavailable()
              } finally {
                writeFileSync(file, bytes)
              }
            }
            await pass()
            await until(
              'the restored picture decodes',
              () => js("!!document.querySelector('[data-image-state=ready] img')?.naturalWidth"),
              5000
            )
            assert.equal(await js(`${q(ready + ' img')}.naturalWidth`), attrs.width)
            assert.ok((await text(ready)).includes(caption))
            assert.ok((await text(BODY)).includes('AXYSBC'))
            assert.equal(
              await js(
                `getSelection().anchorNode===${q(BODY + ' p')}.firstChild && getSelection().anchorOffset===3`
              ),
              true
            )
            assert.equal(await has(saved), false)
            await t.window().webContents.insertText('Z')
            assert.ok((await text(BODY)).includes('AXYZSBC'))
          } finally {
            stop = false
            resume?.()
            resume = undefined
          }
          await until(
            'the text is saved with its reference',
            async () => (await read(id)).bodyJson.includes('AXYZSBC'),
            6000
          )
          await shown(saved)
          assert.deepEqual(await one(id, bytes), doc.document.content[1].attrs)
          await press('[aria-label="' + message('noteUndo') + '"]')
          await until('only typing was undone', async () => !(await text(BODY)).includes('Z'), 5000)
          assert.match(await text(BODY), /A(?:XY?)?SBC/)
          assert.ok(await has(ready))
          await shown(saved)
          assert.deepEqual(await one(id, bytes), doc.document.content[1].attrs)
        }
      )
    }
    quit()
  }
  function remote(bytes: Buffer) {
    // Only the other computer can publish this image.
    const assetId = randomUUID()
    const revision = digest(bytes)
    const attrs = {
      asset: { libraryId: library(), assetId, revision },
      mediaKind: 'image',
      width: 40,
      height: 32,
      title: ''
    }
    const device = randomUUID()
    const log = part('images/index', `2026-12.${device}.jsonl`)
    const record = () => {
      mkdirSync(path.dirname(log), { recursive: true })
      writeFileSync(
        log,
        lineText({
          library: library(),
          kind: 'managed-asset',
          id: assetId,
          device,
          change: randomUUID(),
          time: new Date().toISOString(),
          data: {
            revision,
            mime: 'image/png',
            size: bytes.length,
            width: 40,
            height: 32,
            name: 'remote.png'
          }
        }) + '\n',
        { flag: 'wx' }
      )
    }
    mkdirSync(images(), { recursive: true })
    const file = part('images', revision + '.png')
    function sendNote(title: string, body: string) {
      const id = randomUUID()
      const counts = { [device]: 1 }
      const folder = part('notes', id)
      mkdirSync(folder, { recursive: true })
      writeFileSync(
        path.join(folder, nameOfCounts(counts)),
        noteFileText({
          library: library(),
          id,
          counts,
          device,
          title,
          body,
          savedAt: new Date().toISOString()
        }),
        { flag: 'wx' }
      )
      return id
    }
    return { file, record, attrs, sendNote }
  }
  async function together(hang: boolean) {
    await begin()
    await test(
      'I7 I8 six images on the same page ' + (hang ? 'while the disk waits' : 'on a healthy disk'),
      async () => {
        const title = hang ? 'Slow pictures' : 'Six pictures'
        const doc = JSON.parse(t.plain('ABC'))
        const files: string[] = []
        for (let n = 0; n < 6; n++) {
          const bytes = await picture()
          const { record, file, attrs } = remote(bytes)
          files.push(file)
          record()
          writeFileSync(file, bytes, { flag: 'wx' })
          doc.document.content.push({
            type: 'managedMedia',
            attrs: { ...attrs, blockId: randomUUID(), alt: 'Remote ' + n }
          })
        }
        await pass()
        const id = await t.saveNote('notes.create', { title, bodyJson: JSON.stringify(doc) })
        await pass()
        const failedLoad = () =>
          js(
            `Array.from(document.querySelectorAll('${media} img')).some(i=>i.complete&&i.src&&!i.naturalWidth)`
          )
        const decoded = () =>
          js(
            `Array.from(document.querySelectorAll('${ready} img')).filter(i=>i.naturalWidth===40).length`
          )
        // Fit all six in the scroll viewport so each starts loading without a scroll.
        t.window().webContents.setZoomFactor(0.6)
        const show = async () => {
          await openNote(title)
          await shown(media)
          await until(
            'all six image blocks mounted',
            () => js(`document.querySelectorAll('${media}').length===6`),
            4000
          )
        }
        if (!hang) {
          const drive = observeDrive(folder)
          try {
            await show()
            await until(
              'six decoded pictures or a failed image',
              async () => (await decoded()) === 6 || (await failedLoad()),
              8000
            )
            assert.equal(await decoded(), 6, 'remote PNGs decoded: ' + (await text(BODY)))
            drive.check()
            assert.ok(drive.calls > 0)
          } finally {
            drive.restore()
          }
          return
        }
        const local = await picture()
        const server = net.createServer()
        const pipe = `\\\\.\\pipe\\lingo-craft-test-${randomUUID()}`
        const sockets: net.Socket[] = []
        server.on('connection', (socket) => {
          sockets.push(socket.on('error', () => {}))
        })
        await new Promise<void>((resolve, reject) =>
          server.once('error', reject).listen(pipe, resolve)
        )
        // The folder pass runs in a worker. Keep its destination blocked while
        // the main process waits, so the paste must be served from objects.
        const free = block(local)
        const { drive, finish } = blockDrive(folder, pipe)
        try {
          await show()
          await until(
            'the first disk call or an unserved picture',
            async () => sockets.length > 0 || (await failedLoad()),
            4000
          )
          assert.equal(
            sockets.length,
            1,
            'no folder operation before the page failed to load its pictures'
          )
          await pass()
          await js(
            `(()=>{const p=${q(BODY + ' p')};p.parentElement.focus();getSelection().collapse(p.firstChild,1)})()`
          )
          await t.window().webContents.insertText('S')
          await until(
            'saved during download',
            async () => (await read(id)).bodyJson.includes('ASBC'),
            4000
          )
          await paste(local)
          await until(
            'local paste and save',
            async () => (await read(id)).bodyJson.includes(digest(local)),
            4500
          )
          await until('only the local paste is visible', async () => (await decoded()) === 1, 4000)
          await until(
            'all six are unreadable',
            async () => (await text(BODY)).split(message('n2UnreadableImage')).length === 7,
            12500
          )
          drive.check()
          assert.equal(drive.calls, 1, 'only one folder operation while the drive is blocked')
        } finally {
          for (const socket of sockets) socket.destroy()
          server.close()
          try {
            await finish()
          } finally {
            free()
          }
        }
        await pass()
        await until(
          'all pictures after the disk returns',
          async () => (await decoded()) === 7,
          8000
        )
        assert.deepEqual(readFileSync(part('images', digest(local) + '.png')), local)
        // The paste splits the paragraph. A caption can contribute its own text.
        const blocks = (await body(id)).content
        const order = blocks.map(
          (node: {
            type: string
            attrs: { asset: { revision: string } }
            content?: { text: string }[]
          }) =>
            node.type === 'managedMedia'
              ? node.attrs.asset.revision
              : node.content?.map((child) => child.text).join('')
        )
        assert.deepEqual(
          order.filter((block: string) => block !== ''),
          ['AS', digest(local), 'BC', ...files.map((file) => path.basename(file, '.png'))]
        )
        assert.deepEqual(
          await js(
            `Array.from(document.querySelectorAll('${BODY} > p')).map(p=>p.textContent).filter(Boolean)`
          ),
          ['AS', 'BC']
        )
      }
    )
    quit()
  }
  return {
    'picture-together': () => together(false),
    'picture-blocked': () => together(true),
    'picture-again': again,
    ...Object.fromEntries(
      ['prepare', 'decode', 'adopt', 'insert', 'read'].map((fault) => [
        'picture-retry-' + fault,
        () => retries(fault)
      ])
    ),
    ...Object.fromEntries(
      ['committed', 'note', 'page', 'cancel'].map((way) => [
        'picture-leave-' + way,
        () => leave(way)
      ])
    ),
    'picture-close': close,
    'picture-notices': notices,
    'picture-restart': restart,
    'picture-arrival': () => arrival('absent'),
    'picture-damaged': () => arrival('damaged'),
    'picture-locked': () => arrival('locked'),
    'picture-late': () => arrival('late'),
    'picture-dictionaries': dictionaries
  }
}
