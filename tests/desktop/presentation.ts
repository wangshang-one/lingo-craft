import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { click, ready } from './ui'

// Presentation regressions use only the isolated desktop host and its fixture.
export async function verifyPresentation(
  window: BrowserWindow,
  target: string,
  capture: (name: string) => Promise<void>
): Promise<void> {
  const js = (code: string): Promise<any> => window.webContents.executeJavaScript(code)
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 180))
  const measurements: unknown[] = []
  for (const locale of ['zh-CN', 'en', 'ja']) {
    for (const theme of ['light', 'dark']) {
      window.webContents.setZoomFactor(1)
      window.setSize(1240, 820)
      await js(
        `localStorage.setItem('lingo-craft.ui-language', ${JSON.stringify(locale)}); localStorage.setItem('lingo-craft.theme', '${theme}')`
      )
      await new Promise<void>((resolve) => {
        window.webContents.once('did-finish-load', () => resolve())
        window.webContents.reload()
      })
      await ready(
        window,
        "document.querySelector('.library-panel')?.getAttribute('aria-busy') === 'false'"
      )
      assert.equal(await js('document.documentElement.dataset.startupTheme'), theme)
      assert.equal(
        await js("document.documentElement.classList.contains('dark')"),
        theme === 'dark'
      )
      assert.equal(await js("!!document.querySelector('.startup-placeholder')"), false)
      assert.match(
        await js(
          "getComputedStyle(document.querySelector('.panel-heading .file-path')).fontFamily"
        ),
        /^"?Segoe UI/
      )
      await click(window, '#assistant-trigger')
      await ready(window, "!!document.querySelector('#assistant-panel [data-assistant-input]')")
      const contrast = await js(`(() => {
        const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently:true});
        ctx.canvas.width = ctx.canvas.height = 1;
        const color = value => { ctx.clearRect(0,0,1,1); ctx.fillStyle=value; ctx.fillRect(0,0,1,1); return [...ctx.getImageData(0,0,1,1).data].slice(0,3); };
        const luminance = rgb => rgb.map(v => {v/=255; return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
        return ['[data-filter=pdf]','[data-assistant-history-toggle]'].map(selector => {
          const e=document.querySelector(selector);
          // The background actually behind the text: the nearest one that is painted.
          let back=e.parentElement; while (back && ['rgba(0, 0, 0, 0)', 'transparent'].includes(getComputedStyle(back).backgroundColor)) back=back.parentElement;
          const a=luminance(color(getComputedStyle(e).color)), b=luminance(color(getComputedStyle(back ?? document.body).backgroundColor));
          return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
        });
      })()`)
      assert.ok(contrast.every((ratio: number) => ratio >= 4.5))
      // 0116: what is typed stays while the assistant changes place: the right
      // panel, a floating window when the app window gets narrower, a sheet in
      // the narrowest window, and back.
      const draft = `草稿 ${theme}`
      await js(
        `(() => { const el=document.querySelector('[data-assistant-input]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(draft)}); el.dispatchEvent(new Event('input',{bubbles:true})) })()`
      )
      await click(window, '[data-assistant-close]')
      await click(window, '#assistant-trigger')
      await ready(window, "!!document.querySelector('#assistant-panel')")
      assert.equal(await js("document.querySelector('[data-assistant-input]').value"), draft)
      // Spec D9 (0133): docked whenever there is room. At 1000 px the panel
      // stays on the right, no wider than min(900, half, window − 361).
      window.setSize(1000, 700)
      await ready(window, 'innerWidth <= 1000 && innerWidth > 900')
      await ready(window, "!!document.querySelector('#assistant-panel[data-assistant-mode=side]')")
      const docked = await js(
        "[innerWidth, document.querySelector('#assistant-panel').getBoundingClientRect().width]"
      )
      assert.ok(
        docked[1] <= Math.min(900, Math.floor(docked[0] / 2), docked[0] - 361) + 1,
        JSON.stringify(docked)
      )
      assert.equal(
        await js(
          "document.querySelector('[data-assistant-mode-toggle]')?.dataset.assistantModeToggle"
        ),
        'float'
      )
      assert.equal(
        JSON.parse(await js("localStorage.getItem('lingo-craft.assistant-layout-v1')")).mode,
        'side'
      )
      assert.equal(await js("document.querySelector('[data-assistant-input]').value"), draft)
      // At 900 px, the narrowest docked window, the panel still fits.
      window.setSize(920, 700)
      await ready(window, 'innerWidth <= 920 && innerWidth >= 900')
      await ready(window, "!!document.querySelector('#assistant-panel[data-assistant-mode=side]')")
      await capture(`${locale}-${theme}-docked-narrow.png`)
      assert.equal(await js("document.querySelector('[data-assistant-input]').value"), draft)
      window.setSize(860, 600)
      await ready(window, "!!document.querySelector('[role=dialog][data-assistant-mode=sheet]')")
      assert.equal(await js("document.querySelector('[data-assistant-input]').value"), draft)
      window.setSize(1240, 820)
      await ready(
        window,
        "!document.querySelector('[role=dialog]') && !!document.querySelector('#assistant-panel')"
      )
      await settle()
      assert.equal(await js("document.querySelector('[data-assistant-input]').value"), draft)
      await js(
        `(() => { const el=document.querySelector('[data-assistant-input]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify('')}); el.dispatchEvent(new Event('input',{bubbles:true})) })()`
      )
      await click(window, '[data-assistant-close]')
      await click(window, '[data-settings-language]')
      await click(window, '[data-sidebar=trigger]')
      await ready(
        window,
        "document.querySelector('[data-slot=sidebar]').dataset.state === 'collapsed'"
      )
      assert.equal(
        await js("document.querySelector('[data-library-navigation-page]').checkVisibility()"),
        true
      )
      await click(window, '[data-library-navigation-page]')
      assert.equal(await js("document.querySelector('.library-page').parentElement.hidden"), false)
      assert.equal(
        await js("document.querySelector('[data-files-navigation]').checkVisibility()"),
        true
      )
      await click(window, '[data-files-navigation]')
      await ready(
        window,
        "document.querySelector('[data-slot=sidebar]').dataset.state === 'expanded'"
      )
      assert.equal(
        await js("document.querySelector('[data-files-navigation]').ariaExpanded"),
        'true'
      )
      window.setSize(860, 600)
      window.webContents.setZoomFactor(1.25)
      await settle()
      const compact = await js(
        `(() => {
          const boxes = Object.fromEntries(['.library-page', '.library-page header', '.library-stats', '.panel-heading', '.library-location', '.toolbar', 'tbody tr'].map(selector => {
            const e = document.querySelector(selector), r = e.getBoundingClientRect();
            return [selector, {top:r.top,height:r.height,width:r.width,display:getComputedStyle(e).display}];
          }));
          return {row:boxes['tbody tr'].top,height:innerHeight,boxes};
        })()`
      )
      await writeFile(
        path.join(target, `compact-${locale}-${theme}.json`),
        JSON.stringify(compact, null, 2)
      )
      await capture(`review-compact-${locale}-${theme}.png`)
      assert.ok(
        compact.row + 48 < compact.height,
        'Compact summary leaves the first resource on screen'
      )
      window.setContentSize(1280, 800)
      window.webContents.setZoomFactor(4)
      await settle()
      await js(
        "document.querySelector('tbody').scrollIntoView(); document.querySelector('.file-table').scrollLeft=0"
      )
      const reflow = await js(`(() => {
        const table=document.querySelector('.file-table'), name=document.querySelector('.file-name strong');
        return {viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,nameWidth:name.getBoundingClientRect().width,tableWidth:table.clientWidth,tableScroll:table.scrollWidth};
      })()`)
      assert.ok(Math.abs(reflow.viewport - 320) <= 1)
      assert.ok(reflow.documentWidth <= reflow.viewport + 1)
      assert.ok(reflow.nameWidth >= 150, 'File names cannot be squeezed to zero width')
      assert.ok(reflow.tableScroll > reflow.tableWidth)
      await js("document.querySelector('.file-table').focus()")
      window.webContents.focus()
      window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' })
      window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Right' })
      await settle()
      const scroll = await js(
        "({left:document.querySelector('.file-table').scrollLeft,active:document.activeElement.outerHTML.slice(0,250),focused:document.hasFocus()})"
      )
      assert.ok(scroll.left > 0, `Keyboard scroll: ${JSON.stringify(scroll)}`)
      await js("document.querySelector('.file-table').scrollLeft=0; document.activeElement.blur()")
      await capture(`review-reflow-${locale}-${theme}.png`)
      measurements.push({ locale, theme, contrast, compact, reflow })
    }
  }
  window.webContents.setZoomFactor(1)
  window.setSize(1240, 820)
  await writeFile(
    path.join(target, 'presentation-checks.json'),
    JSON.stringify({ passed: true, measurements }, null, 2)
  )
}
