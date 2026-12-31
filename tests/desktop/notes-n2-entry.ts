import { app, ipcMain, desktopCapturer, type BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import path from 'node:path'
import assert from 'node:assert/strict'
import { startDesktop } from '../../src/main/bootstrap'
import { notesChannels } from '../../src/shared/contracts/notes'
import { attachmentChannels } from '../../src/shared/contracts/attachments'
import { click as clickUi, closeFolderTip, menu, ready, recordClosingQuestions } from './ui'
const click = async (w: BrowserWindow, selector: string) => {
  try {
    await clickUi(w, selector)
  } catch (e) {
    throw new Error(`${String(e)}: click ${selector}`)
  }
}

const target = process.env.LINGO_CRAFT_TEST_DATA
// The database of the chosen library (0136, decision 2).
const database = process.env.LINGO_CRAFT_TEST_DATABASE
if (!target || !database) throw new Error('N2 requires an isolated profile and its library')
app.disableHardwareAcceleration()
app.setPath('userData', target)
recordClosingQuestions(target)
app.getPreferredSystemLanguages = () => ['zh-CN']
let window: BrowserWindow,
  picked: string | null = null,
  failSave = false,
  loseAdopt = false,
  delayPrepare = false,
  release: (() => void) | null = null
const original = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, listener) =>
  original(channel, async (event, ...args) => {
    if (channel === notesChannels.save && failSave)
      return { kind: 'unresolved', reason: 'fixture: storage unavailable' }
    const result = await listener(event, ...args)
    if (channel === attachmentChannels.adopt && loseAdopt) {
      loseAdopt = false
      throw new Error('fixture: lost committed adoption reply')
    }
    if (channel === attachmentChannels.prepare && delayPrepare) {
      delayPrepare = false
      await new Promise<void>((r) => {
        release = r
      })
    }
    return result
  })
const js = (code: string) =>
  window.webContents.executeJavaScript(code).catch((error: unknown) => {
    throw new Error(`${String(error)}: ${code}`)
  })
const type = (selector: string, value: string) =>
  js(
    `(()=>{const el=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}))})()`
  )
const openNotes = async () => {
  await click(window, '[data-notes-navigation]')
  await ready(window, '!!document.querySelector("[data-new-note]")')
}
const saved = () =>
  ready(
    window,
    'document.querySelector("[data-note-save-state]")?.dataset.noteSaveState === "saved"'
  )
const capture = async (name: string) => {
  const [w, h] = window.getSize()
  window.setSize(w, h + 1)
  await new Promise((r) => setTimeout(r, 60))
  window.setSize(w, h)
  await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
  await js(
    `Promise.all(Array.from(document.images).filter(i=>i.closest('[data-note-media]')).map(i=>i.decode().catch(()=>undefined)))`
  )
  await new Promise((r) => setTimeout(r, 400))
  const screenshot = await window.webContents.capturePage(undefined, {
    stayHidden: true,
    stayAwake: true
  })
  writeFileSync(path.join(target!, name), screenshot.toPNG())
  if (/^notes-(zh-CN|en|ja)-(light|dark)\.png$/.test(name)) {
    const r = await js(
      `(()=>{const r=document.querySelector('[data-image-state=ready] img').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,viewport:innerWidth}})()`
    )
    const scale = screenshot.getSize().width / r.viewport
    const crop = screenshot
      .crop({
        x: Math.round((r.x + 20) * scale),
        y: Math.round((r.y + 20) * scale),
        width: Math.round((r.width - 40) * scale),
        height: Math.round((r.height - 40) * scale)
      })
      .toBitmap()
    let ink = 0
    for (let i = 0; i < crop.length; i += 4)
      if (crop[i] < 180 && crop[i + 1] < 180 && crop[i + 2] < 180) ink++
    writeFileSync(path.join(target!, name + '.pixels.json'), JSON.stringify({ ink }))
    assert.ok(ink > 50, `generated image content must actually paint: ${name}, ink=${ink}`)
  }
  if (process.env.LINGO_CRAFT_TEST_VISIBLE === '1') {
    const [width, height] = window.getSize()
    const own = (
      await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width, height },
        fetchWindowIcons: false
      })
    ).find((s) => s.id === window.getMediaSourceId())
    if (own && !own.thumbnail.isEmpty())
      writeFileSync(path.join(target!, name + '.native.png'), own.thumbnail.toPNG())
  }
}
const create = async (title: string, text: string) => {
  await click(window, '[data-new-note]')
  await ready(window, '!!document.querySelector(".ProseMirror")')
  await type('[data-note-editor] input', title)
  await js('document.querySelector(".ProseMirror").focus()')
  await window.webContents.insertText(text)
  await saved()
  return js(
    'document.querySelector("[data-note-id][aria-current=true]").dataset.noteId'
  ) as Promise<string>
}
const imageCount = () => js('document.querySelectorAll("[data-note-media]").length')

app.whenReady().then(async () => {
  try {
    window = await startDesktop({
      show: false,
      pickNoteImage: async () => picked
    })
    window.webContents.setBackgroundThrottling(false)
    await closeFolderTip(window)
    if (process.env.LINGO_CRAFT_TEST_VISIBLE === '1') window.showInactive()
    const fixtures = await js(
      `(()=>{const c=document.createElement('canvas');c.width=320;c.height=180;const x=c.getContext('2d');x.fillStyle='#ece7f7';x.fillRect(0,0,320,180);x.fillStyle='#5e4b80';x.font='24px sans-serif';x.fillText('Lingo Craft · N2',32,70);x.fillRect(32,105,250,6);return ['image/png','image/jpeg','image/webp'].map(t=>c.toDataURL(t).split(',')[1])})()`
    )
    const files = ['diagram.png', 'diagram.jpg', 'diagram.webp'].map((name, i) => {
      const f = path.join(target!, name)
      writeFileSync(f, Buffer.from(fixtures[i], 'base64'))
      return f
    })
    await ready(window, '!!document.querySelector("[data-notes-navigation]")')
    await openNotes()
    const first = await create('语法笔记 · Grammar', '助詞の使い方を整理する。'),
      second = await create('例句 · Examples', '日本語の例文。')
    // Literal body search, independent from titles.
    await type('[data-notes-search]', '助詞')
    await ready(
      window,
      `document.querySelectorAll('[data-note-id]').length===1 && !!document.querySelector('[data-note-id="${first}"]')`
    )
    await type('[data-notes-search]', '')
    await ready(window, 'document.querySelectorAll("[data-note-id]").length===2')
    // Failed save blocks navigation and preserves the unsaved title/body.
    failSave = true
    await type('[data-note-editor] input', '仍在草稿中的名称')
    await ready(
      window,
      'document.querySelector("[data-note-save-state]")?.dataset.noteSaveState==="failed"'
    )
    await click(window, `[data-note-id="${first}"]`)
    await ready(window, '!!document.querySelector("[data-note-navigation-blocked]")')
    assert.equal(
      await js('document.querySelector("[data-note-editor] input").value'),
      '仍在草稿中的名称'
    )
    await capture('notes-save-blocked.png')
    failSave = false
    await click(window, `[data-note-id="${first}"]`)
    await ready(
      window,
      `document.querySelector('[data-note-id="${first}"]')?.getAttribute('aria-current')==='true'`
    )
    // Stable link and backlink; the label remains when its target is renamed.
    await click(window, '[data-insert-link]')
    await ready(window, `!!document.querySelector('[data-link-target="${second}"]')`)
    await click(window, `[data-link-target="${second}"]`)
    await saved()
    await click(window, '.ProseMirror [data-note-object]')
    await ready(window, `!!document.querySelector('[data-backlink="${first}"]')`)
    await type('[data-note-editor] input', '例句 · Examples')
    await saved()
    await click(window, `[data-backlink="${first}"]`)
    await ready(window, '!!document.querySelector(".ProseMirror [data-note-object]")')
    assert.match(
      await js('document.querySelector(".ProseMirror [data-note-object]").textContent'),
      /仍在草稿中的名称/
    )
    // Lost adoption reply: retry the same request, one image and one asset.
    picked = files[0]
    loseAdopt = true
    await click(window, '[data-insert-image]')
    await ready(window, '!!document.querySelector("[data-image-import=failed]")')
    assert.equal(await imageCount(), 0)
    await click(window, '[data-image-retry]')
    await ready(window, '!!document.querySelector("[data-image-state=ready]")')
    await saved()
    assert.equal(await imageCount(), 1)
    const lib = (await js('window.notes.status()')).libraryId
    await click(window, '[data-note-media]')
    await ready(window, '!!document.querySelector("[data-image-options]")')
    await type('[data-image-options] input:not([type=number])', '助詞の図 · Particle diagram')
    await type('[data-image-options] input[type=number]', '280')
    await saved()
    const block = await js('document.querySelector("[data-note-media]").dataset.blockId')
    picked = files[1]
    await click(window, '[data-replace-image]')
    await ready(
      window,
      '!!document.querySelector("[data-image-state=ready]") && !document.querySelector("[data-image-import]")'
    )
    await saved()
    assert.equal(await imageCount(), 1)
    assert.equal(await js('document.querySelector("[data-note-media]").dataset.blockId'), block)
    // User-initiated clipboard image through the real paste handler and WebP decoder.
    await js(
      `(()=>{const d=new DataTransfer();d.items.add(new File([Uint8Array.from(atob(${JSON.stringify(fixtures[2])}),c=>c.charCodeAt(0))],'clipboard.webp',{type:'image/webp'}));document.querySelector('.ProseMirror').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))})()`
    )
    await ready(window, 'document.querySelectorAll("[data-image-state=ready]").length===2')
    await saved()
    // Decision 2: only Cancel gives up a pending import.
    picked = files[0]
    delayPrepare = true
    await click(window, '[data-insert-image]')
    await ready(window, '!!document.querySelector("[data-image-import=running]")')
    while (!release) await new Promise((r) => setTimeout(r, 25))
    await click(window, '[data-image-cancel]')
    release()
    release = null
    await ready(window, '!document.querySelector("[data-image-import]")')
    await click(window, `[data-note-id="${second}"]`)
    await ready(
      window,
      `document.querySelector('[data-note-id="${second}"][aria-current=true]') !== null`
    )
    assert.equal(await imageCount(), 0)
    // A corrupt PNG container fails full decode and creates no node.
    const corrupt = Buffer.from(readFileSync(files[0]))
    corrupt.fill(0, 50, Math.min(80, corrupt.length))
    picked = path.join(target!, 'corrupt.png')
    writeFileSync(picked, corrupt)
    await click(window, '[data-insert-image]')
    await ready(window, '!!document.querySelector("[data-image-import=failed]")')
    assert.equal(await imageCount(), 0)
    await click(window, '[data-image-cancel]')
    // Recoverable delete flushes edits and restores the very same identity.
    await type('[data-note-editor] input', '恢复测试 · Restored')
    // 0115: moved to the trash from the list's right-click menu (the open note:
    // what was just typed is saved first).
    await menu(window, `[data-note-id="${second}"]`, '[data-note-menu-trash]')
    await ready(window, '!document.querySelector("[data-note-editor]")')
    await click(window, '[data-notes-trash]')
    await ready(window, `!!document.querySelector('[data-note-id="${second}"]')`)
    await click(window, `[data-note-id="${second}"]`)
    await ready(window, '!!document.querySelector("[data-restore-note]")')
    await capture('notes-trash.png')
    await click(window, '[data-restore-note]')
    await ready(window, '!!document.querySelector("[data-note-editor]")')
    assert.equal(
      await js('document.querySelector("[data-note-editor] input").value'),
      '恢复测试 · Restored'
    )
    // 0115: a note in the trash deleted forever after a confirmation; only a synced
    // marker row is left, without title, body or history.
    const temporary = await js(`(async () => {
      const s = await window.notes.status()
      const r = await window.notes.save({ contractVersion: 1, libraryId: s.libraryId, requestId: crypto.randomUUID(), useCase: 'notes.create', useCaseVersion: 1, input: { contractVersion: 1, libraryId: s.libraryId, title: '临时笔记', bodyJson: '{"schemaVersion":1,"document":{"type":"doc","content":[]}}' } })
      return r.noteId
    })()`)
    // Made through the API, not the page: switch views so the list is read again.
    await click(window, '[data-notes-trash]')
    await click(window, '[data-notes-active]')
    await ready(window, `!!document.querySelector('[data-note-id="${temporary}"]')`)
    await menu(window, `[data-note-id="${temporary}"]`, '[data-note-menu-trash]')
    await ready(window, `!document.querySelector('[data-note-id="${temporary}"]')`)
    await click(window, '[data-notes-trash]')
    await ready(window, `!!document.querySelector('[data-note-id="${temporary}"]')`)
    await menu(window, `[data-note-id="${temporary}"]`, '[data-note-menu-purge]')
    await ready(window, '!!document.querySelector("[data-note-purge-confirm]")')
    await capture('notes-purge-confirm.png')
    await click(window, '[data-note-purge-confirm]')
    await ready(window, `!document.querySelector('[data-note-id="${temporary}"]')`)
    await ready(window, '!document.querySelector("[data-note-purge-dialog]")')
    {
      const check = new DatabaseSync(database, {
        readOnly: true
      })
      try {
        const row = check
          .prepare('SELECT title, deleted, purged, dirty, format_version FROM notes WHERE id = ?')
          .get(temporary) as Record<string, unknown>
        assert.deepEqual(
          [row.title, row.deleted, row.purged, row.dirty, row.format_version],
          ['', 1, 1, 1, 2]
        )
        assert.equal(
          (
            check
              .prepare('SELECT count(*) AS n FROM note_revisions WHERE note_id = ?')
              .get(temporary) as { n: number }
          ).n,
          0,
          'history gone'
        )
      } finally {
        check.close()
      }
    }
    await click(window, '[data-notes-active]')
    await ready(
      window,
      'document.querySelector("[data-notes-active]").getAttribute("aria-pressed") === "true"'
    )
    await ready(window, `!!document.querySelector('[data-note-id="${first}"]')`)
    await click(window, `[data-note-id="${first}"]`)
    await ready(window, 'document.querySelectorAll("[data-image-state=ready]").length===2')
    // Existing sync conflict records are surfaced, not merged on read.
    const db = new DatabaseSync(database)
    db.prepare("INSERT INTO sync_conflicts VALUES (?,'note',?,'body',?,?)").run(
      randomUUID(),
      first,
      second,
      new Date().toISOString()
    )
    db.close()
    await click(window, `[data-note-id="${second}"]`)
    await click(window, `[data-note-id="${first}"]`)
    await ready(window, '!!document.querySelector("[data-conflict-copies]")')
    await capture('notes-conflict.png')
    await js(
      `Array.from(document.querySelector('[data-conflict-copies]').querySelectorAll('button')).find(b=>b.textContent==='标记已读').click()`
    )
    await ready(window, '!document.querySelector("[data-note-conflict]")')
    // Decision 7: "The copies with images, daily and by hand, are made no more."
    assert.equal(
      await js(
        '!!document.querySelector("[data-note-backups],[data-backup-toggle],[data-backup-target],[data-backup-start]")'
      ),
      false
    )
    const imageFile = await js(
      `(async()=>{const r=await window.notes.read(${JSON.stringify(first)});const found=[];const walk=n=>{if(n.type==='managedMedia')found.push(n.attrs.asset);for(const c of n.content??[])walk(c)};walk(JSON.parse(r.note.bodyJson).document);const a=found[0];return 'lingo-asset://notes/'+a.libraryId+'/'+a.assetId+'/'+a.revision})()`
    )
    // Editing with a missing image and its return are exercised in picture-arrival.
    for (const locale of ['zh-CN', 'en', 'ja'])
      for (const theme of ['light', 'dark']) {
        await click(window, '[data-settings-language]')
        await click(window, `[data-language-option="${locale}"]`)
        await click(window, '[data-settings-theme]')
        await click(window, `[data-theme-option="${theme}"]`)
        await openNotes()
        await ready(window, `!!document.querySelector('[data-note-id="${first}"]')`)
        await click(window, `[data-note-id="${first}"]`)
        await ready(window, 'document.querySelectorAll("[data-image-state=ready]").length===2')
        await capture(`notes-${locale}-${theme}.png`)
      }
    const loaded = once(window.webContents, 'did-finish-load')
    window.webContents.reload()
    await loaded
    await ready(window, '!!document.querySelector("[data-notes-navigation]")')
    await openNotes()
    await ready(window, `!!document.querySelector('[data-note-id="${first}"]')`)
    await click(window, `[data-note-id="${first}"]`)
    await ready(window, 'document.querySelectorAll("[data-image-state=ready]").length===2')
    // Paste the app's serialized nodes without reading or replacing the OS clipboard.
    await click(window, '.ProseMirror p')
    await js(
      `(async()=>{const r=await window.notes.read(${JSON.stringify(first)});const nodes=[];const walk=n=>{nodes.push(n);for(const c of n.content??[])walk(c)};walk(JSON.parse(r.note.bodyJson).document);const host=document.createElement('div');for(const [type,tag,key] of [['managedMedia','figure','data-note-media'],['objectLink','span','data-note-object']]){const n=nodes.find(n=>n.type===type);const el=document.createElement(tag);el.setAttribute(key,JSON.stringify(n.attrs));el.textContent=n.attrs.alt??n.attrs.label;host.append(el)}const d=new DataTransfer();d.setData('text/html',host.innerHTML);document.querySelector('.ProseMirror').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))})()`
    )
    await ready(window, 'document.querySelectorAll("[data-image-state=ready]").length===3')
    await saved()
    const copied = await js(
      `(async()=>{const r=await window.notes.read(${JSON.stringify(first)});const nodes=[];const walk=n=>{nodes.push(n);for(const c of n.content??[])walk(c)};walk(JSON.parse(r.note.bodyJson).document);return {blocks:nodes.filter(n=>n.type==='managedMedia').map(n=>n.attrs.blockId),refs:nodes.filter(n=>n.type==='objectLink').map(n=>n.attrs.refId)}})()`
    )
    assert.equal(new Set(copied.blocks).size, 3)
    assert.equal(copied.refs.length, 2)
    assert.equal(new Set(copied.refs).size, 2)
    // Protocol only serves this library and exact registered revisions.
    assert.equal(
      await js(
        `fetch(${JSON.stringify(imageFile.replace(lib, 'another-library'))}).then(r=>r.status)`
      ),
      404
    )
    writeFileSync(
      path.join(target!, 'notes-n2.json'),
      JSON.stringify({ passed: true, first, second }, null, 2)
    )
    app.quit()
  } catch (error) {
    console.error(error)
    if (window) {
      writeFileSync(path.join(target!, 'failure.txt'), String(error))
      await capture('failure.png')
    }
    app.exit(1)
  }
})
