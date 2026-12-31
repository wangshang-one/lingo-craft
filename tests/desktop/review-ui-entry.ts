import { app, ipcMain, type BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { startDesktop } from '../../src/main/bootstrap'
import { reviewChannels } from '../../src/shared/contracts/review'
import { click, closeFolderTip, ready, recordClosingQuestions } from './ui'

const target = process.env.LINGO_CRAFT_TEST_DATA,
  source = process.env.LINGO_CRAFT_TEST_PACK
if (!target || !source) throw new Error('R2 desktop requires isolated profile and generated pack')
app.disableHardwareAcceleration()
app.setPath('userData', target)
recordClosingQuestions(target)
app.getPreferredSystemLanguages = () => ['zh-CN']
let window: BrowserWindow,
  failVoice = false,
  voiceCalls = 0
const fault = { submit: false, undo: false }
const original = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, listener) =>
  original(channel, async (event, ...args) => {
    const result = await listener(event, ...args)
    if (channel === reviewChannels.submit && fault.submit) {
      fault.submit = false
      return { ok: false, code: 'failed' }
    }
    if (channel === reviewChannels.undo && fault.undo) {
      fault.undo = false
      return { ok: false, code: 'failed' }
    }
    return result
  })
const js = (code: string) => window.webContents.executeJavaScript(code)
const type = async (selector: string, value: string) => {
  await js(
    `(()=>{const el=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}))})()`
  )
}
const stats = () => js('window.review.stats()')
const reviews = async () => {
  const s = await stats()
  assert.ok(s.ok)
  return s.stats.days.at(-1).reviews
}
const capture = async (name: string) => {
  window.webContents.sendInputEvent({ type: 'mouseMove', x: 600, y: 20 })
  const [w, h] = window.getSize()
  window.setSize(w, h + 1)
  await new Promise((r) => setTimeout(r, 60))
  window.setSize(w, h)
  await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
  await new Promise((r) => setTimeout(r, 180))
  writeFileSync(
    path.join(target!, name),
    (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG()
  )
}
const home = async () => {
  await click(window, '[data-study-page="japanese/vocabulary"]')
  await ready(window, '!!document.querySelector("[data-words-tab=review]")')
  await click(window, '[data-words-tab=review]')
  await ready(window, '!!document.querySelector("[data-review-start]:not(:disabled)")')
}
const start = async (kind: string) => {
  await click(window, `[data-review-kind="${kind}"]`)
  await ready(window, '!!document.querySelector("[data-review-start]:not(:disabled)")')
  await click(window, '[data-review-start]')
  await ready(window, '!!document.querySelector("[data-review-card]")')
}
const exit = () => click(window, '[data-review-exit]')
const limit = async (n: string) => {
  await type('[data-review-limit]', n)
  await click(window, '[data-review-limit-save]')
  await ready(
    window,
    '!!document.querySelector("[data-review-setting-saved]") && !!document.querySelector("[data-review-start]:not(:disabled)")'
  )
}
app.whenReady().then(async () => {
  try {
    const frame = Buffer.alloc(417)
    frame.set([0xff, 0xfb, 0x90, 0xc4])
    const mp3 = Buffer.concat(Array.from({ length: 40 }, () => frame))
    window = await startDesktop({
      show: false,
      fetchPack: async () => {
        const body = readFileSync(source!)
        return new Response(body, { headers: { 'content-length': String(body.length) } })
      },
      fetchSpeech: async () => {
        voiceCalls++
        return failVoice
          ? new Response('{}', { status: 503 })
          : Response.json({ audioContent: mp3.toString('base64') })
      }
    })
    ipcMain.handle = original
    window.webContents.setBackgroundThrottling(false)
    await closeFolderTip(window)
    await window.webContents.insertCSS(
      '*,*::before,*::after{transition-duration:0s!important;animation-duration:0s!important;caret-color:transparent!important}'
    )
    await ready(window, '!!document.querySelector("[data-dictionary-navigation]")')
    await click(window, '[data-dictionary-navigation]')
    await ready(window, '!!document.querySelector("[data-dictionary-install-button]")')
    await click(window, '[data-dictionary-install-button]')
    await ready(window, '!!document.querySelector("[data-dictionary-search]")')
    const ids: string[] = await js(
      `(async()=>{const digest=(await window.dictionary.status()).pack.sourceDigest;const list=[['食べる','たべる',1358280],['食べ物','たべもの',1358300],['テレビ','テレビ',1080000],['生','なま',1010000]];const ids=[];for(const [headword,reading,sourceId] of list){const r=await window.words.save({requestId:crypto.randomUUID(),entry:{language:'ja',headword,reading,source:{kind:'jmdict',sourceId,packDigest:digest}}});if(!r.ok)throw new Error(r.code);ids.push(r.entryId)}return ids})()`
    )
    assert.equal(ids.length, 4)
    assert.ok(
      (
        await js(
          `window.words.saveExamples({requestId:crypto.randomUUID(),target:{kind:'entry',entryId:'${ids[0]}'},model:'fixture',addToWords:false,examples:[{ja:'ご飯を食べる。',reading:null,zh:null,edited:false}]})`
        )
      ).ok
    )
    await home()
    await type('[data-review-limit]', '101')
    assert.equal(await js('document.querySelector("[data-review-limit-save]").disabled'), true)
    await limit('0')
    await click(window, '[data-review-start]')
    await ready(window, '!!document.querySelector("[data-review-empty]")')
    assert.equal(await reviews(), 0)
    await exit()
    await limit('1')
    await start('recall')
    assert.equal(await js('!!document.querySelector("[data-review-headword]")'), false)
    await ready(
      window,
      'document.querySelector("[data-review-example]")?.textContent.includes("［…］")'
    )
    assert.equal(
      await js('document.querySelector("[data-review-card]").innerText.includes("食べる")'),
      false,
      'recall answer is not exposed before reveal'
    )
    await capture('review-recall-hidden.png')
    await click(window, '[data-review-reveal]')
    fault.submit = true
    await click(window, '[data-review-rate="3"]')
    await ready(window, '!!document.querySelector("[data-review-retry]")')
    assert.equal(await reviews(), 1)
    await capture('review-submit-retry.png')
    await click(window, '[data-review-retry]')
    await ready(window, '!!document.querySelector("[data-review-empty]")')
    assert.equal(await reviews(), 1)
    fault.undo = true
    await click(window, '[data-review-undo]')
    await ready(window, '!!document.querySelector("[data-review-undo-retry]")')
    assert.equal(await reviews(), 0)
    await click(window, '[data-review-undo-retry]')
    await ready(window, '!!document.querySelector("[data-review-prompt]")')
    assert.equal(await reviews(), 0)
    await capture('review-undo-restored.png')
    await click(window, '[data-review-reveal]')
    await click(window, '[data-review-rate="3"]')
    await ready(window, '!!document.querySelector("[data-review-empty]")')
    await exit()
    await start('recognition')
    assert.equal(await js('document.querySelector("[data-review-headword]").textContent'), '食べる')
    await click(window, '[data-review-reveal]')
    await click(window, '[data-review-rate="3"]')
    await ready(window, '!!document.querySelector("[data-review-empty]")')
    assert.equal(await reviews(), 2)
    const byRecognition = await js('window.review.stats("recognition")')
    assert.equal(
      byRecognition.stats.days.at(-1).newWords,
      0,
      'another format does not count another new word'
    )
    await exit()
    await start('listening')
    assert.equal(await js('document.querySelectorAll("[data-review-choice]").length'), 4)
    assert.equal(await js('!!document.querySelector("[data-review-answer]")'), false)
    await click(window, '[data-review-audio] [data-speak-button]')
    await ready(window, '!!document.querySelector("[data-speak-error=not_configured]")')
    assert.equal(voiceCalls, 0)
    assert.equal(await js('document.querySelector("[data-review-check]").disabled'), true)
    assert.ok(
      (await js('window.speech.saveCredentials("google",{key:"AIzaR2SyntheticKey-000000000000"})'))
        .ok
    )
    failVoice = true
    await click(window, '[data-review-audio] [data-speak-button]')
    await ready(window, '!!document.querySelector("[data-speak-error]")')
    assert.equal(await reviews(), 2)
    failVoice = false
    await click(window, '[data-review-audio] [data-speak-button]')
    await ready(window, '!!document.querySelector("[data-review-audio] [data-speak=done]")')
    const wrong = await js(
      `Array.from(document.querySelectorAll('[data-review-choice]')).find(b=>b.textContent!=='食べる').dataset.reviewChoice`
    )
    await click(window, `[data-review-choice="${wrong}"]`)
    await click(window, '[data-review-check]')
    await ready(window, '!!document.querySelector("[data-review-correct=false]")')
    for (const r of [2, 3, 4])
      assert.equal(await js(`document.querySelector('[data-review-rate="${r}"]').disabled`), true)
    await capture('review-listening-wrong.png')
    await click(window, '[data-review-rate="1"]')
    await ready(window, '!!document.querySelector("[data-review-empty]")')
    assert.equal(await reviews(), 3)
    await click(window, '[data-review-undo]')
    await ready(window, '!!document.querySelector("[data-review-audio]")')
    assert.equal(await reviews(), 2)
    const beforeCache = voiceCalls
    await click(window, '[data-review-audio] [data-speak-button]')
    await ready(window, '!!document.querySelector("[data-review-audio] [data-speak=done]")')
    assert.equal(voiceCalls, beforeCache, 'replaying cached audio makes no service call')
    await click(window, `[data-review-choice="${ids[0]}"]`)
    await click(window, '[data-review-check]')
    await ready(window, '!!document.querySelector("[data-review-correct=true]")')
    assert.equal(await js(`document.querySelector('[data-review-rate="1"]').disabled`), true)
    await capture('review-listening-correct.png')
    await click(window, '[data-review-undo]')
    await ready(window, '!!document.querySelector("[data-review-undo-confirm]")')
    await js(
      `Array.from(document.querySelector('[data-review-undo-confirm]').querySelectorAll('button')).find(b=>b.textContent==='取消').click()`
    )
    await click(window, '[data-review-skip]')
    await ready(window, '!!document.querySelector("[data-review-empty]")')
    assert.equal(await reviews(), 2)
    await capture('review-skipped.png')
    await click(window, '[data-review-statistics]')
    await ready(window, 'document.querySelectorAll("[data-review-day]").length===7')
    await capture('review-statistics.png')
    for (const locale of ['zh-CN', 'en', 'ja'])
      for (const theme of ['light', 'dark']) {
        await click(window, '[data-settings-language]')
        await click(window, `[data-language-option="${locale}"]`)
        await click(window, '[data-settings-theme]')
        await click(window, `[data-theme-option="${theme}"]`)
        await home()
        await capture(`review-home-${locale}-${theme}.png`)
      }
    const loaded = once(window.webContents, 'did-finish-load')
    window.webContents.reload()
    await loaded
    await ready(window, `!!document.querySelector('[data-study-page="japanese/vocabulary"]')`)
    await home()
    assert.equal(
      await js('document.querySelector("[data-review-undo]").disabled'),
      true,
      'reopening does not grant historical undo'
    )
    assert.equal(await js('document.querySelector("[data-review-limit]").value'), '1')
    assert.equal(await reviews(), 2)
    writeFileSync(
      path.join(target!, 'review.json'),
      JSON.stringify(
        {
          passed: true,
          voiceCalls,
          effective: 2,
          newWords: (await stats()).stats.days.at(-1).newWords
        },
        null,
        2
      )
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
