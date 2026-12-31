import { app, ipcMain, type BrowserWindow } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { startDesktop } from '../../src/main/bootstrap'
import { speechChannels, type SpeakRequest } from '../../src/shared/contracts/speech'
import { audioName, mp3 as silentMp3 } from '../read-aloud-fixture'
import { locked } from '../image-lock'
import { click as clickUi, closeFolderTip, ready as readyUi, recordClosingQuestions } from './ui'
const ready = async (w: BrowserWindow, condition: string) => {
  try {
    await readyUi(w, condition)
  } catch (e) {
    throw new Error(String(e) + ': ' + condition)
  }
}
const click = async (w: BrowserWindow, selector: string) => {
  try {
    if (
      selector.startsWith('[data-reading-speech]') ||
      selector.startsWith('[data-reading-language')
    ) {
      const point = await w.webContents.executeJavaScript(
        `(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw new Error('missing control');const r=e.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`
      )
      w.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point })
      w.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point })
      await new Promise((r) => setTimeout(r, 80))
      return
    }
    await clickUi(w, selector)
  } catch (e) {
    throw new Error(`${e}: click ${selector}`)
  }
}

const profile = process.env.LINGO_CRAFT_TEST_DATA
if (!profile) throw new Error('S3 requires an isolated profile')
app.setPath('userData', profile)
recordClosingQuestions(profile)
app.disableHardwareAcceleration()
app.getPreferredSystemLanguages = () => ['zh-CN']
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
let window: BrowserWindow,
  loseAssessment = true,
  holdVoice = false,
  releaseVoice: (() => void) | null = null,
  releaseAssessment: (() => void) | null = null
const calls: { text: string; language: string; kind: string }[] = []
const purchases: string[] = []
const requests: SpeakRequest[] = []
let spokenUrl = ''
let armed = 0
const original = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, handler) =>
  original(channel, async (event, ...args) => {
    if (channel === speechChannels.armMicrophone) armed++
    if (channel === speechChannels.speak) requests.push(args[0])
    const result = await handler(event, ...args)
    if (channel === speechChannels.speak && result.ok) spokenUrl = result.url
    if (channel === speechChannels.assess && loseAssessment) {
      loseAssessment = false
      throw new Error('fixture: assessment committed, reply lost')
    }
    return result
  })
const mp3 = silentMp3()
const js = (code: string) =>
  window.webContents.executeJavaScript(code).catch((e) => {
    throw new Error(`${e}: ${code}`)
  })
const frames = async () => {
  for (let i = 0; i < 2; i++) {
    await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
    await new Promise((r) => setTimeout(r, 80))
  }
}
const capture = async (name: string) => {
  await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
  await new Promise((r) => setTimeout(r, 220))
  const screenshot = await window.webContents.capturePage(undefined, {
    stayHidden: true,
    stayAwake: true
  })
  writeFileSync(path.join(profile!, name), screenshot.toPNG())
  if (name.startsWith('s3-reading-') || name === 's3-selection-too-long.png') {
    const sample = await js(`(()=>{
      const el=document.querySelector('[data-selection-tools]'),r=el.getBoundingClientRect();
      const ctx=document.createElement('canvas').getContext('2d');ctx.fillStyle=getComputedStyle(el).backgroundColor;ctx.fillRect(0,0,1,1);
      return {x:r.right-12,y:r.bottom-12,viewport:innerWidth,rgb:[...ctx.getImageData(0,0,1,1).data].slice(0,3),opacity:getComputedStyle(el).opacity};
    })()`)
    assert.equal(sample.opacity, '1')
    const scale = screenshot.getSize().width / sample.viewport
    const pixel = screenshot
      .crop({
        x: Math.round(sample.x * scale),
        y: Math.round(sample.y * scale),
        width: 1,
        height: 1
      })
      .toBitmap()
    const actual = [pixel[2], pixel[1], pixel[0]]
    assert.ok(
      actual.every((v, i) => Math.abs(v - sample.rgb[i]) <= 3),
      `selection tool background must paint opaquely: ${name} ${actual} vs ${sample.rgb}`
    )
    writeFileSync(path.join(profile!, name + '.pixels.json'), JSON.stringify({ actual, ...sample }))
  }
}
const openReader = async () => {
  if ((await js("document.querySelector('[data-files-navigation]').ariaExpanded")) === 'false')
    await click(window, '[data-files-navigation]')
  await click(window, '[data-library-root]')
  await ready(window, `!!document.querySelector('[data-open-resource="第一课/课本.pdf"]')`)
  await click(window, '[data-open-resource="第一课/课本.pdf"]')
  await ready(window, '!!document.querySelector("[data-page-input]")')
  await ready(window, '!!document.querySelector("[data-pdf-container] .page .textLayer span")')
  await js(
    `(()=>{const e=document.querySelector('[data-page-input]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'3');e.dispatchEvent(new Event('input',{bubbles:true}));e.form.requestSubmit()})()`
  )
  await ready(
    window,
    `Array.from(document.querySelectorAll('.page[data-page-number="3"] .textLayer span')).some(e=>e.textContent==='食べる')`
  )
}
const select = async (text: string, long = false) => {
  await js(
    `(()=>{const spans=Array.from(document.querySelectorAll('.page[data-page-number="3"] .textLayer span'));const el=spans.find(e=>${long ? "e.textContent.startsWith('Long speech selection ')" : `e.textContent===${JSON.stringify(text)}`});el?.scrollIntoView({block:'center'})})()`
  )
  // Hidden Chromium windows deliver pending scroll events on a later frame.
  // Let the real reader's scroll-to-dismiss handler finish before selecting.
  await frames()
  await js(
    `(()=>{const spans=Array.from(document.querySelectorAll('.page[data-page-number="3"] .textLayer span'));const found=spans.filter(e=>${long ? "e.textContent.startsWith('Long speech selection ')" : `e.textContent===${JSON.stringify(text)}`});if(!found.length)throw new Error('fixture selection missing');const r=document.createRange();r.setStart(found[0].firstChild,0);r.setEnd(found.at(-1).firstChild,found.at(-1).firstChild.textContent.length);const s=getSelection();s.removeAllRanges();s.addRange(r);document.querySelector('[data-pdf-container]').dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));})()`
  )
  await ready(window, '!!document.querySelector("[data-reading-speech]")')
  await new Promise((r) => setTimeout(r, 300))
}
const closePractice = async () => {
  await click(window, '[data-speaking-panel] > button[aria-label]')
  await ready(window, '!document.querySelector("[data-speaking-panel]")')
}
async function publishedFile(file: string) {
  await js('window.folder.request("full")')
  const deadline = Date.now() + 8000
  while (!existsSync(file) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 25))
  assert.ok(existsSync(file), 'the audio has arrived in the shared folder')
  await ready(window, 'window.folder.status().then(s=>s.waiting===0&&!s.running)')
}
app.whenReady().then(async () => {
  try {
    window = await startDesktop({
      show: false,
      fetchSpeech: async (request) => {
        purchases.push(request.url)
        if (request.url.includes('.stt.')) {
          const info = JSON.parse(
            Buffer.from(request.headers['Pronunciation-Assessment'], 'base64').toString()
          )
          calls.push({
            text: info.ReferenceText,
            language: new URL(request.url).searchParams.get('language')!,
            kind: 'assessment'
          })
          await new Promise<void>((r) => {
            releaseAssessment = r
          })
          return new Response(
            JSON.stringify({
              RecognitionStatus: 'Success',
              NBest: [
                {
                  Display: 'Lingo page 3',
                  PronunciationAssessment: {
                    PronScore: 88,
                    AccuracyScore: 89,
                    FluencyScore: 90,
                    CompletenessScore: 100
                  },
                  Words: [
                    {
                      Word: 'Lingo',
                      PronunciationAssessment: { AccuracyScore: 89, ErrorType: 'None' }
                    }
                  ]
                }
              ]
            })
          )
        }
        if (!request.url.includes('googleapis')) {
          calls.push({ text: 'fixture Azure fallback', language: 'ja-JP', kind: 'tts' })
          return new Response(new Uint8Array(mp3))
        }
        const payload = JSON.parse(request.body as string)
        calls.push({ text: payload.input.text, language: payload.voice.languageCode, kind: 'tts' })
        if (holdVoice) {
          holdVoice = false
          await new Promise<void>((r) => {
            releaseVoice = r
          })
        }
        return new Response(JSON.stringify({ audioContent: mp3.toString('base64') }))
      }
    })
    assert.equal(window.isVisible(), false)
    window.webContents.setBackgroundThrottling(false)
    await closeFolderTip(window)
    // Capture stable states in the hidden test window, as the other UI suites do.
    await window.webContents.insertCSS(
      '*, *::before, *::after { animation-duration: 0s !important; transition-duration: 0s !important; caret-color: transparent !important; }'
    )
    await js(
      `(()=>{window.__s3Events=[];for(const kind of ['scroll','mousedown','mouseup','click'])document.addEventListener(kind,e=>window.__s3Events.push({kind,target:e.target.tagName,dataset:{...e.target.dataset},time:performance.now()}),true);return true})()`
    )
    await ready(window, '!!document.querySelector("[data-register-all]")')
    await click(window, '[data-register-all]')
    await ready(window, 'document.querySelectorAll("[data-unregistered]").length===0')
    assert.ok(
      (await js('window.speech.saveCredentials("google",{key:"AIzaS3SyntheticKey-000000000000"})'))
        .ok
    )
    assert.ok(
      (
        await js(
          'window.speech.saveCredentials("azure",{key:"S3AzureSyntheticKey-000000000000",region:"japaneast"})'
        )
      ).ok
    )
    await openReader()
    await select('食べる')
    assert.equal(calls.length, 0, 'selecting text makes no external call')
    await click(window, '[data-reading-speech] [data-speak-button]')
    await ready(window, '!!document.querySelector("[data-reading-speech] [data-speak=done]")')
    assert.deepEqual(calls[0], { text: '食べる', language: 'ja-JP', kind: 'tts' })
    await click(window, '[data-reading-speech] [data-speak-button]')
    await ready(window, '!!document.querySelector("[data-reading-speech] [data-speak=done]")')
    assert.equal(calls.length, 1)
    // B16: the first click after a drive corruption may show an offer, but cannot buy
    // anything (including from the other provider). Only the explicit follow-up may buy.
    const binding = JSON.parse(readFileSync(path.join(profile, 'folder.json'), 'utf8'))
    const published = path.join(
      binding.root,
      'Lingo Craft',
      binding.library,
      'speech',
      audioName(spokenUrl, mp3)
    )
    await publishedFile(published)
    writeFileSync(published, silentMp3(1))
    await click(window, '[data-reading-speech] [data-speak-button]')
    await ready(
      window,
      '!!document.querySelector("[data-reading-speech] [data-speak-error=audio_unreadable]")'
    )
    assert.equal(purchases.length, 1)
    const offer = '[data-reading-speech] [data-speak-again]'
    await ready(window, '!!document.querySelector(' + JSON.stringify(offer) + ')')
    await click(window, offer)
    await ready(window, '!!document.querySelector("[data-reading-speech] [data-speak=done]")')
    assert.equal(requests.at(-1)?.again, true)
    assert.equal(purchases.length, 2)
    assert.ok(purchases.every((url) => url.includes('googleapis')))
    await select('Lingo page 3')
    await click(window, '[data-reading-language=en-US]')
    await click(window, '[data-reading-speech] [data-speaking-open]')
    await ready(window, '!!document.querySelector("[data-speaking-record]")')
    await frames()
    await ready(
      window,
      'document.querySelector("[data-speaking-panel]").getAnimations().every(a=>a.playState==="finished")'
    )
    await click(window, '[data-speaking-record]')
    await ready(window, '!!document.querySelector("[data-speaking-finish]")')
    assert.equal(armed, 1)
    await new Promise((r) => setTimeout(r, 1300))
    await click(window, '[data-speaking-finish]')
    // One folder (0136), X2: the recording is saved before the service answers. The page says until
    // then that it is assessed, and offers no new try.
    while (!releaseAssessment) await new Promise((r) => setTimeout(r, 25))
    await new Promise((r) => setTimeout(r, 400))
    assert.equal((await js('window.speech.attempts("Lingo page 3","en-US")')).attempts.length, 1)
    const offered = '[data-speaking-record], [data-speaking-retry], [data-speaking-resubmit]'
    assert.deepEqual(
      await js(
        `Array.from(document.querySelectorAll('${offered}')).filter((e) => !e.disabled).map((e) => e.outerHTML.slice(0, 200))`
      ),
      [],
      'nothing is offered while the assessment is under way'
    )
    const before = calls.filter((c) => c.kind === 'assessment').length
    assert.equal(before, 1)
    // The reply is lost (`loseAssessment`): the page reads the result of the saved attempt.
    ;(releaseAssessment as () => void)()
    await ready(window, '!!document.querySelector("[data-speaking-result]")')
    assert.equal(loseAssessment, false, 'the case is met')
    assert.equal(await js('!!document.querySelector("[data-speaking-resubmit]")'), false)
    assert.equal(await js('!!document.querySelector("[data-speaking-notice]")'), false)
    assert.equal(
      calls.filter((c) => c.kind === 'assessment').length,
      before,
      'it is not assessed twice after a lost reply'
    )
    const attempts = await js('window.speech.attempts("Lingo page 3","en-US")')
    assert.equal(attempts.attempts.length, 1)
    assert.equal(attempts.attempts[0].source.anchor.page, 3)
    assert.equal(attempts.attempts[0].source.anchor.text, 'Lingo page 3')
    await capture('s3-selection-result.png')

    // A14's page reports the reason that the real asset protocol refuses playback.
    const id = attempts.attempts[0].id
    const recording = path.join(
      binding.root,
      'Lingo Craft',
      binding.library,
      'recordings',
      id + '.wav'
    )
    await publishedFile(recording)
    const whole = readFileSync(recording)
    const changed = Buffer.from(whole)
    changed[changed.length - 1] ^= 1
    writeFileSync(recording, changed)
    const play = '[data-speaking-play="' + id + '"]'
    const problem = (meaning: RegExp) =>
      ready(
        window,
        meaning.toString() +
          '.test(document.querySelector("[data-speaking-panel]")?.innerText ?? "")'
      )
    try {
      await click(window, play)
      await problem(/损坏|損傷|damaged/i)
    } finally {
      writeFileSync(recording, whole)
    }
    await closePractice()
    if (process.platform === 'win32') {
      await select('Lingo page 3')
      await click(window, '[data-reading-language=en-US]')
      await click(window, '[data-reading-speech] [data-speaking-open]')
      await ready(window, '!!document.querySelector(' + JSON.stringify(play) + ')')
      await locked(recording, async () => {
        await click(window, play)
        await problem(/无法读取|暂时不能读取|読み込め|cannot be read/i)
      })
      await closePractice()
    }
    assert.equal(calls.filter((c) => c.kind === 'assessment').length, 1)
    // Closing while the fake microphone is being obtained must stop the late stream.
    await select('食べる')
    await click(window, '[data-reading-speech] [data-speaking-open]')
    await ready(window, '!!document.querySelector("[data-speaking-record]")')
    await frames()
    await ready(
      window,
      'document.querySelector("[data-speaking-panel]").getAnimations().every(a=>a.playState==="finished")'
    )
    await js(
      `(()=>{const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);window.__originalMedia=original;navigator.mediaDevices.getUserMedia=async(c)=>{const stream=await original(c);window.__lateStream=stream;await new Promise(r=>{window.__releaseMedia=r});return stream};return true})()`
    )
    await click(window, '[data-speaking-record]')
    await ready(window, 'typeof window.__releaseMedia==="function"')
    await closePractice()
    await js('window.__releaseMedia();true')
    await ready(window, 'window.__lateStream.getTracks().every(t=>t.readyState==="ended")')
    await js('navigator.mediaDevices.getUserMedia=window.__originalMedia;true')
    assert.equal(calls.filter((c) => c.kind === 'assessment').length, 1)
    // A request that has already timed out must also dispose of its late stream.
    await select('食べる')
    await click(window, '[data-reading-speech] [data-speaking-open]')
    await ready(window, '!!document.querySelector("[data-speaking-record]")')
    await frames()
    await ready(
      window,
      'document.querySelector("[data-speaking-panel]").getAnimations().every(a=>a.playState==="finished")'
    )
    await js(
      `(()=>{window.__releaseMedia=null;window.__originalTimeout=window.setTimeout;window.setTimeout=(fn,ms,...args)=>window.__originalTimeout(fn,ms===15000?60:ms,...args);navigator.mediaDevices.getUserMedia=async(c)=>{const stream=await window.__originalMedia(c);window.__lateStream=stream;await new Promise(r=>{window.__releaseMedia=r});return stream};return true})()`
    )
    await click(window, '[data-speaking-record]')
    await ready(window, 'typeof window.__releaseMedia==="function"')
    await ready(window, '!!document.querySelector("[data-speaking-notice]")')
    await js('window.__releaseMedia();true')
    await ready(window, 'window.__lateStream.getTracks().every(t=>t.readyState==="ended")')
    await js(
      'navigator.mediaDevices.getUserMedia=window.__originalMedia;window.setTimeout=window.__originalTimeout;true'
    )
    await closePractice()
    assert.equal(calls.filter((c) => c.kind === 'assessment').length, 1)
    await select('', true)
    await ready(window, '!!document.querySelector("[data-reading-speech-too-long]")')
    assert.equal(
      await js('!!document.querySelector("[data-reading-speech] [data-speak-button]")'),
      false
    )
    await capture('s3-selection-too-long.png')
    // A late voice generation is cached, but cannot play after page selection tools close.
    await select('Lingo page 3')
    holdVoice = true
    await click(window, '[data-reading-speech] [data-speak-button]')
    await ready(window, '!!document.querySelector("[data-reading-speech] [data-speak=loading]")')
    while (!releaseVoice) await new Promise((r) => setTimeout(r, 25))
    await js(
      `(()=>{const e=document.querySelector('[data-page-input]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'2');e.dispatchEvent(new Event('input',{bubbles:true}));e.form.requestSubmit()})()`
    )
    await ready(window, '!document.querySelector("[data-reading-speech]")')
    releaseVoice()
    releaseVoice = null
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(await js('!!document.querySelector("[data-speak=playing]")'), false)
    for (const locale of ['zh-CN', 'en', 'ja'])
      for (const theme of ['light', 'dark']) {
        await click(window, '[data-settings-language]')
        await click(window, `[data-language-option="${locale}"]`)
        await click(window, '[data-settings-theme]')
        await click(window, `[data-theme-option="${theme}"]`)
        await openReader()
        await select('食べる')
        await capture(`s3-reading-${locale}-${theme}.png`)
      }
    writeFileSync(
      path.join(profile!, 'speech-s3.json'),
      JSON.stringify(
        {
          passed: true,
          attemptId: attempts.attempts[0].id,
          assessmentCalls: calls.filter((c) => c.kind === 'assessment').length,
          calls
        },
        null,
        2
      )
    )
    app.quit()
  } catch (error) {
    console.error(error)
    if (window) {
      writeFileSync(
        path.join(profile!, 'failure-state.json'),
        JSON.stringify(
          {
            calls,
            events: await js('window.__s3Events'),
            body: await js('document.body.innerText')
          },
          null,
          2
        )
      )
      writeFileSync(path.join(profile!, 'failure.txt'), String(error))
      await capture('failure.png')
    }
    app.exit(1)
  }
})
