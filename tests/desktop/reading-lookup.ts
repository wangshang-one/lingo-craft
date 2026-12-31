import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { click, ready } from './ui'

// Looking words up while reading (0116): a selection or a clicked word shows the
// lookup in place, next to the text; "full entry" opens the Dictionary page with
// the word and where it was met, and "back to the text" returns to it.
export async function verifyReadingLookup(
  window: BrowserWindow,
  capture: (name: string) => Promise<void>,
  selectPdfText: (text: string) => Promise<unknown>,
  probe: { slowNextMs: number; requests: string[]; importedNext: string | null }
): Promise<void> {
  const js = (code: string) => window.webContents.executeJavaScript(code)
  const type = async (selector: string, text: string) => {
    await js(
      `(()=>{const el=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}))})()`
    )
  }
  // Scrolls the element `el` into view and waits for the scroll event itself: in the hidden
  // test window it can arrive late, and the reader closes its tools on scrolling.
  const settleScroll = `const box=document.querySelector('[data-pdf-container]');const before=box.scrollTop;el.scrollIntoView({block:'center'});if(box.scrollTop!==before)await new Promise(done=>{box.addEventListener('scroll',done,{once:true});setTimeout(done,2000)});await new Promise(done=>setTimeout(done,50));`
  const pageThree = () =>
    ready(
      window,
      "Array.from(document.querySelectorAll('.page[data-page-number=\"3\"] .textLayer span')).some(el=>el.textContent==='た')"
    )
  await click(window, '[data-study-page="japanese/vocabulary"]')
  await ready(window, '!!document.querySelector(\'[data-word="食べる"]\')')
  await click(window, '[data-word="食べる"]')
  await ready(window, "!!document.querySelector('[data-open-source]')")
  const wordId = (await js('window.words.list()')).words.find(
    (word: { headword: string }) => word.headword === '食べる'
  ).entryId
  const original = await js(`window.words.detail('${wordId}')`)
  await click(window, '[data-open-source]')
  await pageThree()

  // 1. A selection: the lookup shows in place, nothing is saved by looking.
  assert.equal(await selectPdfText('食べる'), true)
  await ready(window, "!!document.querySelector('[data-selection-lookup]')")
  // An imported dictionary that has the word is named too (read on the Dictionary page).
  probe.importedNext = '测试辞典'
  await click(window, '[data-selection-lookup]')
  await ready(
    window,
    '!!document.querySelector(\'[data-selection-tools] [data-selection-save="1358280"]\')'
  )
  assert.match(
    await js("document.querySelector('[data-selection-imported]').textContent"),
    /测试辞典/
  )
  assert.equal(await js("!!document.querySelector('[data-dictionary-page]')"), false)
  await capture('reading-lookup-selection.png')
  assert.equal(
    (await js(`window.words.detail('${wordId}')`)).word.encounters.length,
    original.word.encounters.length
  )

  // 2. Full entry: the Dictionary page looks the word up and keeps the place.
  await click(window, '[data-selection-full-entry]')
  await ready(
    window,
    '!!document.querySelector(\'[data-dictionary-page] [data-dictionary-entry="1358280"]\')'
  )
  assert.equal(await js("document.querySelector('[data-dictionary-panel-search]').value"), '食べる')
  assert.match(
    await js("document.querySelector('[data-lookup-source]').textContent"),
    /课本.pdf.*3/
  )
  assert.match(
    await js("document.querySelector('[data-slot=breadcrumb-page]').textContent"),
    /词典/
  )
  await capture('reading-lookup-full-entry.png')
  // Back to the text: the reader opens at the same page.
  await click(window, '[data-lookup-back]')
  await pageThree()
  // The reader reports its page once loaded, closing any tools open by then;
  // wait for that before clicking.
  await ready(window, "!!document.querySelector('[data-reader-page-label]')")
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(await js("document.querySelector('[data-page-input]').value"), '3')

  // 3. A clicked word: one inflected word crossing native PDF spans is selected
  // and looked up at once; saving it records where it was met.
  await js('window.getSelection()?.removeAllRanges()')
  const point = await js(`(async()=>{
    const spans=Array.from(document.querySelectorAll('.page[data-page-number="3"] .textLayer span'));
    const el=spans.find(el=>el.textContent==='た');if(!el)throw new Error('Missing split inflection fixture');
    ${settleScroll}
    const r=el.getBoundingClientRect();return {x:r.left+r.width/3,y:r.top+r.height/2};
  })()`)
  const zoom = window.webContents.getZoomFactor()
  const position = { x: Math.round(point.x * zoom), y: Math.round(point.y * zoom) }
  window.webContents.sendInputEvent({
    type: 'mouseDown',
    button: 'left',
    clickCount: 1,
    ...position
  })
  window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...position })
  await ready(
    window,
    '!!document.querySelector(\'[data-selection-tools] [data-selection-save="1358280"]\')'
  )
  assert.equal(await js('window.getSelection().toString()'), '食べた')
  await capture('reading-lookup-point.png')
  await click(window, '[data-selection-save="1358280"]')
  await ready(window, "!!document.querySelector('[data-selection-notice]')")
  const recorded = await js(`window.words.detail('${wordId}')`)
  assert.equal(recorded.word.encounters.length, original.word.encounters.length + 1)
  assert.equal(recorded.word.headword, '食べる')
  assert.ok(
    recorded.word.encounters.some(
      (encounter: { text: string; anchor: { text?: string } }) =>
        encounter.text === '食べた' && encounter.anchor.text === '食べた'
    )
  )

  // 4. A dragged selection across the same spans.
  const drag = await js(
    `(async()=>{const spans=Array.from(document.querySelectorAll('.page[data-page-number="3"] .textLayer span'));const first=spans.find(el=>el.textContent==='食べ'),last=spans.find(el=>el.textContent==='た');const el=first;${settleScroll}const a=first.getBoundingClientRect(),b=last.getBoundingClientRect();return {x1:a.left+1,y1:a.top+a.height/2,x2:b.right-1,y2:b.top+b.height/2}})()`
  )
  window.webContents.sendInputEvent({
    type: 'mouseDown',
    button: 'left',
    clickCount: 1,
    x: Math.round(drag.x1 * zoom),
    y: Math.round(drag.y1 * zoom)
  })
  // Short pauses, as a hand would make: an up sent right after the move can be lost.
  await new Promise((resolve) => setTimeout(resolve, 30))
  window.webContents.sendInputEvent({
    type: 'mouseMove',
    button: 'left',
    modifiers: ['leftbuttondown'],
    x: Math.round(drag.x2 * zoom),
    y: Math.round(drag.y2 * zoom)
  })
  await new Promise((resolve) => setTimeout(resolve, 30))
  window.webContents.sendInputEvent({
    type: 'mouseUp',
    button: 'left',
    clickCount: 1,
    x: Math.round(drag.x2 * zoom),
    y: Math.round(drag.y2 * zoom)
  })
  await ready(
    window,
    "!!document.querySelector('[data-selection-lookup]') && !document.querySelector('[data-selection-results]')"
  )
  assert.equal(await js('window.getSelection().toString()'), '食べた')
  await click(window, '[data-selection-lookup]')
  await ready(window, '!!document.querySelector(\'[data-selection-save="1358280"]\')')
  // A double-click (the browser selects the word) also shows the lookup at once.
  const twice = await js(
    `(async()=>{const el=Array.from(document.querySelectorAll('.page[data-page-number="3"] .textLayer span')).find(el=>el.textContent==='こんにちは');${settleScroll}const r=el.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`
  )
  for (const clickCount of [1, 2]) {
    window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount, ...twice })
    await new Promise((resolve) => setTimeout(resolve, 20))
    window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount, ...twice })
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  await ready(
    window,
    "!!document.querySelector('[data-selection-tools] [data-selection-full-entry]') && window.getSelection().toString().includes('こんにちは')"
  )

  // 5. A longer selection: the Dictionary page offers its words to choose from.
  await js(
    `(()=>{const spans=Array.from(document.querySelectorAll('.page[data-page-number="3"] .textLayer span'));const first=spans.find(el=>el.textContent==='こんにちは'),last=spans.find(el=>el.textContent==='た');const range=document.createRange();range.setStart(first.firstChild,0);range.setEnd(last.firstChild,last.textContent.length);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);document.querySelector('[data-pdf-container]').dispatchEvent(new MouseEvent('mouseup',{bubbles:true}))})()`
  )
  await ready(
    window,
    "!!document.querySelector('[data-selection-lookup]') && !document.querySelector('[data-selection-results]')"
  )
  await click(window, '[data-selection-lookup]')
  await ready(window, "!!document.querySelector('[data-selection-full-entry]')")
  await click(window, '[data-selection-full-entry]')
  await ready(window, "document.querySelectorAll('[data-lookup-token]').length>=3")
  await js(
    "Array.from(document.querySelectorAll('[data-lookup-token]')).find(el=>el.textContent==='食べた').click()"
  )
  await ready(
    window,
    "document.querySelector('[data-dictionary-panel-search]')?.value==='食べた' && !!document.querySelector('[data-dictionary-restored]')"
  )
  await capture('reading-lookup-units.png')
  // Reorder two real lookup replies. The old answer must not replace the new one.
  const beforeSlow = probe.requests.length
  probe.slowNextMs = 900
  await type('[data-dictionary-panel-search]', 'eat')
  for (let i = 0; i < 100 && probe.requests.length === beforeSlow; i++)
    await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(probe.requests.length > beforeSlow)
  // Direct typing detaches PDF provenance.
  await type('[data-dictionary-panel-search]', 'television')
  await ready(window, '!!document.querySelector(\'[data-dictionary-entry="1080000"]\')')
  assert.equal(await js("!!document.querySelector('[data-lookup-source]')"), false)
  await new Promise((resolve) => setTimeout(resolve, 1000))
  assert.equal(await js('!!document.querySelector(\'[data-dictionary-entry="1358280"]\')'), false)
  // The way back stays after typing.
  assert.equal(await js("!!document.querySelector('[data-lookup-back]')"), true)

  // The Dictionary page in three languages and two themes.
  for (const locale of ['zh-CN', 'en', 'ja']) {
    await click(window, '[data-settings-language]')
    await click(window, `[data-language-option="${locale}"]`)
    for (const theme of ['light', 'dark']) {
      await click(window, '[data-settings-theme]')
      await click(window, `[data-theme-option="${theme}"]`)
      await click(window, '[data-dictionary-navigation]')
      await ready(window, "!!document.querySelector('[data-dictionary-search]')")
      await type('[data-dictionary-search]', 'eat')
      await ready(window, '!!document.querySelector(\'[data-dictionary-entry="1358280"]\')')
      window.webContents.sendInputEvent({ type: 'mouseMove', x: 600, y: 20 })
      // Hidden Chromium surfaces may retain old button tiles after a theme
      // change. Invalidate the whole surface before judging theme screenshots.
      const [width, height] = window.getSize()
      window.setSize(width, height + 1)
      await new Promise((resolve) => setTimeout(resolve, 60))
      window.setSize(width, height)
      await new Promise((resolve) => setTimeout(resolve, 60))
      await capture(`reading-lookup-${locale}-${theme}.png`)
    }
  }
  await click(window, '[data-settings-language]')
  await click(window, '[data-language-option="zh-CN"]')
  await click(window, '[data-settings-theme]')
  await click(window, '[data-theme-option="light"]')
  await click(window, '[data-dictionary-navigation]')
  await ready(window, "!!document.querySelector('[data-dictionary-search]')")
  // Opened by hand, the page has no reading context.
  assert.equal(
    await js("!!document.querySelector('[data-lookup-back], [data-lookup-source]')"),
    false
  )
  await type('[data-dictionary-search]', '食べた')
  await ready(
    window,
    "!!document.querySelector('[data-dictionary-restored]') && !!document.querySelector('[data-dictionary-entry=\"1358280\"]')"
  )
  await type('[data-dictionary-search]', 'television')
  await ready(window, '!!document.querySelector(\'[data-dictionary-entry="1080000"]\')')
  assert.equal(
    (await js(`window.words.detail('${wordId}')`)).word.encounters.length,
    original.word.encounters.length + 1
  )
}
