import { app, type BrowserWindow } from 'electron'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startDesktop } from '../../src/main/bootstrap'
import { click, closeFolderTip, hearPages, recordClosingQuestions } from './ui'
import { createFakeOpenAi } from './fake-openai'
import { verifyAssistant } from './assistant'
import { verifyWebSearch } from './web-search'
import { verifyChatHistory } from './chat-history'
import { openChatFiles } from '../../src/main/chats/chat-files'
import { chatToSave } from '../../src/main/use-cases/chats'
import { installExampleIpcProbe } from './example-ipc'
import { verifyReadingLookup } from './reading-lookup'
import { verifyAttachments } from './attachments'

// 0117: what the assistant's file dialog returns next (a test stand-in).
const aiPicker = { next: [] as string[] }

// Words and excerpts smoke (0086): save a word from the dictionary page, select
// it in a PDF and save it with where it was met, keep another selection as an
// excerpt, then open the word list and go back to the source. Then read-aloud
// (0088): set up a key on the settings page and play a word, with a fake service.
const target = process.env.LINGO_CRAFT_TEST_DATA
const source = process.env.LINGO_CRAFT_TEST_PACK
if (!target || !source) throw new Error('Words smoke requires isolated userData and a pack source')
app.disableHardwareAcceleration()
// 0089: Chromium's fake microphone plays a test tone; no real device is used.
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
app.setPath('userData', target)
recordClosingQuestions(target)
app.getPreferredSystemLanguages = () => ['zh-CN']

const js = (window: BrowserWindow, code: string) =>
  window.webContents.executeJavaScript(code).catch((error: unknown) => {
    throw new Error(`Renderer script failed (${String(error)}): ${code}`)
  })

async function waitFor(window: BrowserWindow, condition: string, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await js(window, condition)) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out: ${condition}`)
}

// A real, silent MP3 (MPEG-1 Layer III, 128 kbit/s, 44.1 kHz, mono): 40 frames.
const frame = Buffer.alloc(417)
frame.set([0xff, 0xfb, 0x90, 0xc4])
const SILENT_MP3 = Buffer.concat(Array.from({ length: 40 }, () => frame))
const TEST_KEY = 'AIzaDesktopTestKey-0000'
const AZURE_TEST_KEY = 'azure-desktop-test-key-0000'
const ASSESSMENT = {
  RecognitionStatus: 'Success',
  NBest: [
    {
      Display: '食べる。',
      PronunciationAssessment: {
        AccuracyScore: 78,
        FluencyScore: 88,
        CompletenessScore: 100,
        PronScore: 84
      },
      Words: [
        { Word: '食べ', PronunciationAssessment: { AccuracyScore: 92, ErrorType: 'None' } },
        {
          Word: 'る',
          PronunciationAssessment: { AccuracyScore: 45, ErrorType: 'Mispronunciation' }
        }
      ]
    }
  ]
}
const speechCalls: string[] = []
// 0091: a stand-in for OpenAI and the browser.
const openai = createFakeOpenAi()
const exampleProbe = installExampleIpcProbe()
let testWindow: BrowserWindow | null = null
const consoleErrors: string[] = []

const text = (selector: string) => `document.querySelector('${selector}')?.innerText ?? ''`
// Select a text-layer span on page 3 the way a mouse would, then end the selection.
const select = (window: BrowserWindow, word: string) =>
  js(
    window,
    `(() => {
      const span = Array.from(document.querySelectorAll('.page[data-page-number="3"] .textLayer span'))
        .find((item) => item.textContent.trim() === ${JSON.stringify(word)})
      if (!span) return false
      const range = document.createRange()
      range.selectNodeContents(span)
      const selection = getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      document.querySelector('[data-pdf-container]').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      return true
    })()`
  )

async function screenshot(window: BrowserWindow, name: string): Promise<void> {
  await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
  await new Promise((resolve) => setTimeout(resolve, 200))
  const image = await window.webContents.capturePage(undefined, {
    stayHidden: true,
    stayAwake: true
  })
  writeFileSync(path.join(target!, name), image.toPNG())
}

app
  .whenReady()
  .then(async () => {
    // 0110: a conversation last used 10 days ago, so that a shorter retention
    // has something to delete (and must ask first).
    const seeded = await openChatFiles(path.join(target!, 'assistant'), {
      now: () => Date.now() - 10 * 24 * 60 * 60 * 1000
    })
    const old = chatToSave({
      id: 'seeded-old',
      items: [{ role: 'user', content: '十天前的旧对话', purpose: 'chat', state: 'done' }]
    })
    if (old.kind === 'ok') seeded.save(old.chat)
    seeded.close()
    hearPages((event) => {
      if (event.level === 'error' || event.level === 'warning')
        consoleErrors.push(event.message.slice(0, 300))
    })
    const window = await startDesktop({
      show: false,
      fetchPack: async () => {
        const body = readFileSync(source)
        return new Response(body, { headers: { 'content-length': String(body.length) } })
      },
      // Stands in for Google, and later for Azure's pronunciation assessment.
      fetchAi: openai.fetch,
      pickAiFiles: async () => aiPicker.next.splice(0),
      openExternal: openai.openExternal,
      fetchSpeech: async (request) => {
        speechCalls.push(request.url)
        if (request.url.includes('.stt.speech.microsoft.com/'))
          return request.headers['Ocp-Apim-Subscription-Key'] === AZURE_TEST_KEY &&
            request.body instanceof Uint8Array &&
            request.body.byteLength > 16_000
            ? new Response(JSON.stringify(ASSESSMENT))
            : new Response('{}', { status: 401 })
        if (request.headers['X-Goog-Api-Key'] !== TEST_KEY)
          return new Response('{"reason":"API_KEY_INVALID"}', { status: 400 })
        return new Response(JSON.stringify({ audioContent: SILENT_MP3.toString('base64') }))
      }
    })
    window.webContents.setBackgroundThrottling(false)
    await closeFolderTip(window)
    // Hidden-window captures must wait on layout, not an unpainted transition.
    await window.webContents.insertCSS(
      '*, *::before, *::after { animation-duration: 0s !important; transition-duration: 0s !important; caret-color: transparent !important; }'
    )
    testWindow = window
    exampleProbe.restore()
    const result: Record<string, unknown> = {}

    // 1. Base pack, then "Save word" on the dictionary page.
    await waitFor(window, `!!document.querySelector('[data-dictionary-navigation]')`)
    await click(window, '[data-dictionary-navigation]')
    await waitFor(window, `!!document.querySelector('[data-dictionary-install-button]')`)
    await click(window, '[data-dictionary-install-button]')
    await waitFor(window, `!!document.querySelector('[data-dictionary-search]')`)
    await js(
      window,
      `(() => { const input = document.querySelector('[data-dictionary-search]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, 'たべる'); input.dispatchEvent(new Event('input', { bubbles: true })) })()`
    )
    await waitFor(window, `!!document.querySelector('[data-save-word="1358280"]')`)
    await click(window, '[data-save-word="1358280"]')
    await waitFor(
      window,
      `document.querySelector('[data-save-word="1358280"]').getAttribute('aria-pressed') === 'true'`
    )

    // 2. Register and open the PDF, go to page 3.
    await click(window, '[data-library-navigation-page]')
    await waitFor(window, `!!document.querySelector('[data-register-all]')`)
    await click(window, '[data-register-all]')
    await waitFor(window, `!!document.querySelector('[data-open-resource="第一课/课本.pdf"]')`)
    await click(window, '[data-open-resource="第一课/课本.pdf"]')
    // Wait until the PDF is loaded (the reader ignores page jumps before that).
    await waitFor(
      window,
      "(document.querySelector('[data-page-total]')?.innerText ?? '').includes('3')"
    )
    await js(
      window,
      `(() => { const input = document.querySelector('[data-page-input]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, '3'); input.dispatchEvent(new Event('input', { bubbles: true })); input.form.requestSubmit() })()`
    )
    await waitFor(
      window,
      `(document.querySelector('.page[data-page-number="3"] .textLayer')?.textContent ?? '').includes('食べる')`
    )

    // 3. Select 食べる, look it up, save it with where it was met.
    if (!(await select(window, '食べる'))) throw new Error('食べる not in the text layer')
    await waitFor(window, `!!document.querySelector('[data-selection-tools]')`)
    await click(window, '[data-selection-add-word]')
    await waitFor(window, `!!document.querySelector('[data-selection-save="1358280"]')`)
    result.lookup = await js(window, text('[data-selection-results]'))
    await screenshot(window, 'words-selection.png')
    await click(window, '[data-selection-save="1358280"]')
    await waitFor(window, `!!document.querySelector('[data-selection-notice]')`)
    result.wordNotice = await js(window, text('[data-selection-notice]'))

    // 4. Keep こんにちは as an excerpt only.
    await click(window, '[data-pdf-container]')
    if (!(await select(window, 'こんにちは'))) throw new Error('こんにちは not in the text layer')
    await waitFor(
      window,
      `!!document.querySelector('[data-selection-excerpt]') && !document.querySelector('[data-selection-notice]')`
    )
    await click(window, '[data-selection-excerpt]')
    await waitFor(window, `!!document.querySelector('[data-selection-notice]')`)
    result.excerptNotice = await js(window, text('[data-selection-notice]'))

    // 5. The word list, the encounter, and back to the source.
    await click(window, '[data-study-page="japanese/vocabulary"]')
    await waitFor(window, `!!document.querySelector('[data-word="食べる"]')`)
    result.list = await js(window, text('[data-word-list]'))
    await click(window, '[data-word="食べる"]')
    await waitFor(window, `!!document.querySelector('[data-encounter]')`)
    result.detail = await js(window, text('[data-word-detail]'))
    await click(window, '[data-encounter] [data-open-source]')
    await waitFor(window, `document.querySelector('[data-page-input]')?.value === '3'`)
    await waitFor(window, `!!document.querySelector('[data-reader-highlight="3"]')`)
    result.highlights = await js(
      window,
      `document.querySelectorAll('[data-reader-highlight="3"]').length`
    )
    await screenshot(window, 'words-source.png')

    // 6. Excerpts tab lists both kept selections.
    await click(window, '[data-study-page="japanese/vocabulary"]')
    await waitFor(window, `!!document.querySelector('[data-words-tab="excerpts"]')`)
    await click(window, '[data-words-tab="excerpts"]')
    await waitFor(window, `document.querySelectorAll('[data-excerpt]').length === 2`)
    result.excerpts = await js(window, text('[data-excerpt-list]'))

    // 7. Review (0087): the saved word is a new card; only the button records an answer.
    await click(window, '[data-words-tab="review"]')
    await waitFor(window, `!!document.querySelector('[data-review-start]:not(:disabled)')`)
    await click(window, '[data-review-start]')
    await waitFor(window, `!!document.querySelector('[data-review-headword]')`)
    result.reviewCounts = await js(window, text('[data-review-counts]'))
    result.reviewHeadword = await js(window, text('[data-review-headword]'))
    await click(window, '[data-review-reveal]')
    await waitFor(window, `!!document.querySelector('[data-review-answer]')`)
    result.reviewAnswer = await js(window, text('[data-review-answer]'))
    result.reviewContext = await js(window, text('[data-review-example]'))
    result.reviewGood = await js(window, text('[data-review-rate="3"]'))
    await screenshot(window, 'words-review.png')
    await click(window, '[data-review-rate="3"]')
    await waitFor(window, `!!document.querySelector('[data-review-empty]')`)
    result.reviewAfter = await js(window, text('[data-review]'))

    // 8. Read-aloud (0088): before a key, the button explains what is missing.
    await click(window, '[data-dictionary-navigation]')
    await waitFor(window, `!!document.querySelector('[data-dictionary-search]')`)
    await js(
      window,
      `(() => { const input = document.querySelector('[data-dictionary-search]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, 'たべる'); input.dispatchEvent(new Event('input', { bubbles: true })) })()`
    )
    await waitFor(
      window,
      `!!document.querySelector('[data-dictionary-entry="1358280"] [data-speak-button]')`
    )
    await click(window, '[data-dictionary-entry="1358280"] [data-speak-button]')
    await waitFor(window, `!!document.querySelector('[data-speak-error]')`)
    result.speakMissing = await js(window, text('[data-speak-error]'))

    // 9. Settings → Voice services: a wrong key is refused by the test, the right one plays.
    await click(window, '[data-settings-speech]')
    await waitFor(
      window,
      `!!document.querySelector('[data-speech-provider="google"] [data-speech-key]')`
    )
    const typeKey = (key: string) =>
      js(
        window,
        `(() => { const input = document.querySelector('[data-speech-provider="google"] [data-speech-key]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, ${JSON.stringify(key)}); input.dispatchEvent(new Event('input', { bubbles: true })) })()`
      )
    await typeKey('AIzaWrongKey-123456789')
    await click(window, '[data-speech-provider="google"] [data-speech-save]')
    await waitFor(
      window,
      `document.querySelector('[data-speech-provider="google"]').dataset.configured === 'true'`
    )
    await click(window, '[data-speech-provider="google"] [data-speech-test="ja-JP"]')
    await waitFor(
      window,
      `document.querySelector('[data-speech-provider="google"] [data-speech-message]')?.dataset.speechMessage === 'error'`
    )
    result.speechWrongKey = await js(
      window,
      text('[data-speech-provider="google"] [data-speech-message]')
    )
    await typeKey(TEST_KEY)
    await click(window, '[data-speech-provider="google"] [data-speech-save]')
    await waitFor(
      window,
      `document.querySelector('[data-speech-provider="google"] [data-speech-message]')?.innerText.includes('已保存')`
    )
    result.speechKeyField = await js(
      window,
      `document.querySelector('[data-speech-provider="google"] [data-speech-key]').value`
    )
    await click(window, '[data-speech-provider="google"] [data-speech-test="ja-JP"]')
    await waitFor(
      window,
      `document.querySelector('[data-speech-provider="google"] [data-speech-message]')?.dataset.speechMessage === 'ok'`
    )
    result.speechTest = await js(window, text('[data-speech-provider="google"]'))
    await screenshot(window, 'speech-settings.png')
    result.pageHasKey = await js(
      window,
      `document.documentElement.outerHTML.includes(${JSON.stringify(TEST_KEY)})`
    )

    // 10. Play 食べる twice: one call; Azure (not set up) explains itself.
    await click(window, '[data-dictionary-navigation]')
    await waitFor(window, `!!document.querySelector('[data-dictionary-search]')`)
    await js(
      window,
      `(() => { const input = document.querySelector('[data-dictionary-search]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, 'たべる'); input.dispatchEvent(new Event('input', { bubbles: true })) })()`
    )
    const speak = '[data-dictionary-entry="1358280"] [data-speak-button]'
    await waitFor(window, `!!document.querySelector('${speak}')`)
    const before = speechCalls.length
    await click(window, speak)
    await waitFor(window, `!!document.querySelector('[data-speak-source="google"]')`)
    await waitFor(
      window,
      `document.querySelector('[data-dictionary-entry="1358280"] [data-speak]').dataset.speak === 'done'`,
      10_000
    )
    await click(window, speak)
    await waitFor(
      window,
      `document.querySelector('[data-dictionary-entry="1358280"] [data-speak]').dataset.speak === 'done'`,
      10_000
    )
    result.speakCalls = speechCalls.length - before
    result.speakSource = await js(window, text('[data-dictionary-entry="1358280"] [data-speak]'))
    await click(window, '[data-dictionary-entry="1358280"] [data-speak-other="azure"]')
    await waitFor(
      window,
      `!!document.querySelector('[data-dictionary-entry="1358280"] [data-speak-error]')`
    )
    result.speakAzure = await js(
      window,
      text('[data-dictionary-entry="1358280"] [data-speak-error]')
    )
    await screenshot(window, 'speech-dictionary.png')
    result.credentials = readFileSync(path.join(target, 'speech', 'credentials.json'), 'utf8')

    // 11. Speaking practice (0089). Without pressing Record the page gets no microphone.
    result.micWithoutRecord = await js(
      window,
      `navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => { stream.getTracks().forEach((t) => t.stop()); return 'allowed' }, (error) => error.name)`
    )
    await click(window, '[data-settings-speech]')
    await waitFor(
      window,
      `!!document.querySelector('[data-speech-provider="azure"] [data-speech-key]')`
    )
    await js(
      window,
      `(() => { const input = document.querySelector('[data-speech-provider="azure"] [data-speech-key]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, ${JSON.stringify(AZURE_TEST_KEY)}); input.dispatchEvent(new Event('input', { bubbles: true })) })()`
    )
    await click(window, '[data-speech-provider="azure"] [data-speech-save]')
    await waitFor(
      window,
      `document.querySelector('[data-speech-provider="azure"]').dataset.configured === 'true'`
    )
    await click(window, '[data-dictionary-navigation]')
    await waitFor(window, `!!document.querySelector('[data-dictionary-search]')`)
    await js(
      window,
      `(() => { const input = document.querySelector('[data-dictionary-search]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, 'たべる'); input.dispatchEvent(new Event('input', { bubbles: true })) })()`
    )
    await waitFor(
      window,
      `!!document.querySelector('[data-dictionary-entry="1358280"] [data-speaking-open]')`
    )
    await click(window, '[data-dictionary-entry="1358280"] [data-speaking-open]')
    await waitFor(window, `!!document.querySelector('[data-speaking-record]')`)
    // Let the panel finish sliding in before clicking inside it.
    await waitFor(
      window,
      `document.querySelector('[data-speaking-panel]')?.getAnimations().every((a) => a.playState === 'finished') ?? false`
    )
    await new Promise((resolve) => setTimeout(resolve, 200))
    const callsBefore = speechCalls.length
    await click(window, '[data-speaking-record]')
    await waitFor(
      window,
      `!!document.querySelector('[data-speaking-finish]') || !!document.querySelector('[data-speaking-notice]')`,
      10_000
    )
    const startNotice = await js(window, text('[data-speaking-notice]'))
    if (startNotice)
      throw new Error(`Recording did not start: ${startNotice} ${JSON.stringify(consoleErrors)}`)
    await new Promise((resolve) => setTimeout(resolve, 1800))
    await screenshot(window, 'speaking-recording.png')
    await click(window, '[data-speaking-finish]')
    await waitFor(
      window,
      `!!document.querySelector('[data-speaking-result]') || !!document.querySelector('[data-speaking-notice]')`,
      15_000
    )
    result.speakingNotice = await js(window, text('[data-speaking-notice]'))
    result.speakingResult = await js(window, text('[data-speaking-latest]'))
    result.assessCalls = speechCalls
      .slice(callsBefore)
      .filter((url) => url.includes('.stt.')).length
    await click(window, '[data-speaking-play]')
    await new Promise((resolve) => setTimeout(resolve, 300))
    await screenshot(window, 'speaking-result.png')
    // The microphone is closed again after the recording.
    result.micAfter = await js(
      window,
      `navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => { stream.getTracks().forEach((t) => t.stop()); return 'allowed' }, (error) => error.name)`
    )
    const { root: folder, library } = JSON.parse(
      readFileSync(path.join(target, 'folder.json'), 'utf8')
    )
    const folders = [path.join(target, 'data', 'speech', library, 'recordings')]
    if (folder) folders.push(path.join(folder, 'Lingo Craft', library, 'recordings'))
    // Check the waiting directory first: a pass can leave the same unkept WAV in
    // both places during transfer. A library without a folder only has the local copy.
    const names = new Set<string>()
    for (const directory of folders) {
      try {
        for (const file of readdirSync(directory, { withFileTypes: true }))
          if (file.isFile() && file.name.endsWith('.wav')) names.add(file.name)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    result.recordings = [...names]

    // AI services manages login and availability. The assistant chooses one enabled account.
    await click(window, '[data-speaking-panel] > button[aria-label]')
    await waitFor(window, `!document.querySelector('[data-speaking-panel]')`)
    await click(window, '[data-settings-ai]')
    await waitFor(window, `!!document.querySelector('[data-ai-sign-in="new"]')`)
    result.aiBefore = await js(window, text('[data-ai-settings-page]'))
    await click(window, '[data-ai-sign-in="new"]')
    await waitFor(
      window,
      `!!document.querySelector('[data-ai-account-row="1"][data-signed-in="true"]')`
    )
    result.aiAccountHasModelControls = await js(
      window,
      `!!document.querySelector('[data-ai-chatgpt]')?.querySelector('[data-ai-model], [data-ai-effort], [data-ai-refresh], [data-ai-test], [data-ai-check]')`
    )
    result.aiChatgpt = await js(window, text('[data-ai-chatgpt]'))
    result.aiAccountHasSignOut = await js(
      window,
      `!!document.querySelector('[data-ai-sign-out="1"]')`
    )
    await screenshot(window, 'ai-account-single.png')
    const firstRegistration = await js(
      window,
      'window.ai.status().then((s) => s.chatgpt.registrationId)'
    )
    openai.registerNext('oaiapp_desk_other')
    await click(window, '[data-ai-add-account]')
    await waitFor(
      window,
      `document.querySelector('[data-ai-account-enabled="2"]')?.getAttribute('aria-checked') === 'true'`
    )
    if (
      (await js(window, 'window.ai.status().then((s) => s.chatgpt.registrationId)')) !==
      firstRegistration
    )
      throw Error('Adding an account changed the current assistant account')
    result.aiAccountRows = await js(window, text('[data-ai-chatgpt]'))
    await screenshot(window, 'ai-account-rows.png')

    await click(window, '[data-ai-open-account-picker]')
    await waitFor(
      window,
      `document.querySelectorAll('[data-assistant-account-option]').length === 2`
    )
    await screenshot(window, 'ai-assistant-account-picker.png')
    await click(window, '[data-assistant-account-option="2"]')
    await waitFor(
      window,
      `!!document.querySelector('[data-assistant-account-current="2"]') &&
      !document.querySelector('[data-assistant-account-menu]')`
    )
    await click(window, '[data-ai-account-enabled="2"]')
    await waitFor(
      window,
      `document.querySelector('[data-ai-account-enabled="2"]')?.getAttribute('aria-checked') === 'false' &&
      !!document.querySelector('[data-ai-account-row="2"][data-signed-in="true"]') &&
      !!document.querySelector('[data-assistant-account]:not([data-assistant-account-current])')`
    )
    await screenshot(window, 'ai-account-off.png')
    await click(window, '[data-assistant-account]')
    await waitFor(window, `!!document.querySelector('[data-assistant-account-option="1"]')`)
    if (await js(window, `!!document.querySelector('[data-assistant-account-option="2"]')`))
      throw Error('Disabled account is still available for the assistant')
    await click(window, '[data-assistant-account-option="1"]')
    await waitFor(window, `!!document.querySelector('[data-assistant-account-current="1"]')`)
    await click(window, '[data-ai-account-enabled="2"]')
    await waitFor(
      window,
      `document.querySelector('[data-ai-account-enabled="2"]')?.getAttribute('aria-checked') === 'true' &&
      !!document.querySelector('[data-assistant-account-current="1"]')`
    )
    result.aiRegistrationSwitch = true

    await click(window, '[data-ai-sign-out="2"]')
    await waitFor(window, `!!document.querySelector('[data-ai-confirm-account-action]')`)
    await click(window, '[data-ai-confirm-account-action]')
    // Sign-out and Forget share a dialog. Wait for the exit animation and focus restoration.
    await waitFor(
      window,
      `!document.querySelector('[data-ai-confirm-account-action]') &&
      document.activeElement.matches('[data-ai-sign-in="2"], [data-ai-chatgpt] h2') &&
      !!document.querySelector('[data-ai-sign-in="2"]:not(:disabled)') &&
      !!document.querySelector('[data-ai-account-row="1"][data-signed-in="true"]') &&
      !!document.querySelector('[data-assistant-account-current="1"]')`
    )
    await click(window, '[data-ai-forget-registration="2"]')
    await waitFor(window, `document.activeElement.matches('[data-ai-cancel-account-action]')`)
    await click(window, '[data-ai-cancel-account-action]')
    await waitFor(
      window,
      `document.activeElement?.dataset.aiForgetRegistration === '2' &&
      !document.querySelector('[data-ai-cancel-account-action]')`
    )
    openai.holdNextBrowserCallback()
    await click(window, '[data-ai-sign-in="2"]')
    await waitFor(
      window,
      `!!document.querySelector('[data-ai-cancel]:not(:disabled)') &&
      document.querySelector('[data-ai-mode]').disabled`
    )
    await click(window, '[data-ai-cancel]')
    await waitFor(
      window,
      `!!document.querySelector('[data-ai-sign-in="2"]:not(:disabled)') &&
      !!document.querySelector('[data-assistant-account-current="1"]')`
    )
    result.aiAccountCancelPreservesCurrent =
      (await js(window, 'window.ai.status().then((s) => s.chatgpt.registrationId)')) ===
      firstRegistration
    await click(window, '[data-ai-sign-in="2"]')
    await waitFor(
      window,
      `!!document.querySelector('[data-ai-account-row="2"][data-signed-in="true"]') &&
      !!document.querySelector('[data-assistant-account-current="1"]')`
    )
    await click(window, '[data-assistant-close]')
    await waitFor(window, `!document.querySelector('[data-assistant-panel]')`)

    // The selector, cards and editor availability use the same mode.
    const chooseMode = async (mode: 'chatgpt' | 'api') => {
      await waitFor(window, `!!document.querySelector('[data-ai-mode]:not(:disabled)')`)
      await click(window, '[data-ai-mode]')
      await click(window, `[data-ai-mode-option="${mode}"]`)
      const card = mode === 'chatgpt' ? 'chatgpt' : 'api'
      await waitFor(
        window,
        `!!document.querySelector('[data-ai-${card}][data-ai-mode-active="true"] [data-ai-current-mode]') &&
        document.querySelectorAll('[data-ai-current-mode]').length === 1 &&
        !document.querySelector('[data-slot="select-content"]') &&
        !document.querySelector('[data-ai-mode]').disabled &&
        document.querySelector('[data-ai-mode]').textContent.trim() === '${mode === 'chatgpt' ? 'ChatGPT 账户' : 'API 密钥'}'`
      )
    }
    await waitFor(
      window,
      `!!document.querySelector('[data-ai-chatgpt][data-ai-mode-active="true"] [data-ai-current-mode]') &&
      [...document.querySelectorAll('[data-ai-api] :is(input, button)')].every((control) => control.disabled)`
    )
    await screenshot(window, 'ai-mode-chatgpt.png')
    await chooseMode('api')
    await waitFor(
      window,
      `[...document.querySelectorAll('[data-ai-chatgpt] button')].every((control) => control.disabled) &&
      !!document.querySelector('[data-ai-key="gemini"]:not(:disabled)')`
    )

    // API rows: saved keys, enablement, and the assistant's separate provider choice.
    await waitFor(
      window,
      `document.querySelectorAll('[data-ai-api-row]').length === 3 &&
      document.querySelectorAll('[data-ai-api-row] input[type=password]').length === 3 &&
      !document.querySelector('[data-ai-api-row] [aria-expanded]') &&
      [...document.querySelectorAll('[data-ai-api-enabled]')].every((row) =>
        row.disabled && row.getAttribute('aria-checked') === 'false') &&
      [...document.querySelectorAll('[data-ai-check]')].every((button) => button.disabled)`
    )
    await screenshot(window, 'ai-api-inline-empty.png')
    const enterApiKey = (provider: 'openai' | 'gemini', value: string) =>
      js(
        window,
        `(() => {
          const input = document.querySelector('[data-ai-key="${provider}"]')
          const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
          set.call(input, ${JSON.stringify(value)})
          input.dispatchEvent(new Event('input', { bubbles: true }))
        })()`
      )
    await enterApiKey('gemini', 'AQ.DesktopTestAuthorizationKey0123456789')
    await waitFor(
      window,
      `!!document.querySelector('[data-ai-save="gemini"]:not(:disabled)') &&
      document.querySelector('[data-ai-check="gemini"]').disabled &&
      document.querySelector('[data-ai-key="gemini"]').type === 'password' &&
      !!document.querySelector('[data-ai-api-row="gemini"][data-configured="false"]')`
    )
    await click(window, '[data-ai-save="gemini"]')
    await waitFor(
      window,
      `document.querySelector('[data-ai-key="gemini"]')?.placeholder === '****' &&
      document.querySelector('[data-ai-key="gemini"]').value === '' &&
      !!document.querySelector('[data-ai-check="gemini"]:not(:disabled)')`
    )
    const beforeKeyCheck = openai.requests.length
    const geminiCatalogCalls = () =>
      openai.calls.filter((url) =>
        url.startsWith('https://generativelanguage.googleapis.com/v1beta/models?')
      ).length
    const beforeGeminiCatalog = geminiCatalogCalls()
    await click(window, '[data-ai-check="gemini"]')
    await waitFor(
      window,
      `document.querySelector('[data-ai-api-row="gemini"] [data-ai-message="ok"]')
        ?.textContent === '密钥已通过模型目录验证。'`,
      15_000
    )
    if (
      openai.requests.length !== beforeKeyCheck ||
      geminiCatalogCalls() !== beforeGeminiCatalog + 1
    )
      throw Error('Checking an API key must only read the catalog once')
    await waitFor(
      window,
      `(() => {
        const input = document.querySelector('[data-ai-key="gemini"]')
        const save = document.querySelector('[data-ai-save="gemini"]')
        const check = document.querySelector('[data-ai-check="gemini"]')
        const toggle = document.querySelector('[data-ai-api-enabled="gemini"]')
        const center = (control) => {
          const rect = control.getBoundingClientRect()
          return rect.y + rect.height / 2
        }
        return [save, check, toggle].every((control) => Math.abs(center(input) - center(control)) < 2)
      })()`
    )
    result.aiGeminiCheck = await js(window, text('[data-ai-api-row="gemini"]'))
    await screenshot(window, 'ai-api.png')
    openai.catalogs.geminiEmpty = true
    await click(window, '[data-ai-check="gemini"]')
    await waitFor(
      window,
      `!!document.querySelector('[data-ai-api-row="gemini"] [data-ai-message="error"]')`
    )
    if (openai.requests.length !== beforeKeyCheck)
      throw Error('Empty catalog handling sent a generation request')
    openai.catalogs.geminiEmpty = false
    await waitFor(window, `!!document.querySelector('[data-ai-check="gemini"]:not(:disabled)')`)
    let releaseCatalog!: () => void
    openai.catalogs.geminiWait = new Promise<void>((resolve) => (releaseCatalog = resolve))
    try {
      await click(window, '[data-ai-check="gemini"]')
      await waitFor(window, `document.querySelector('[data-ai-mode]').disabled`)
      await click(window, '[data-settings-language]')
      await waitFor(window, `!document.querySelector('[data-ai-settings-page]')`)
      await click(window, '[data-settings-ai]')
      await waitFor(
        window,
        `!!document.querySelector('[data-ai-mode]:disabled') &&
        !!document.querySelector('[data-ai-api] [data-ai-current-mode]')`
      )
    } finally {
      releaseCatalog()
      delete openai.catalogs.geminiWait
    }
    await waitFor(window, `!!document.querySelector('[data-ai-mode]:not(:disabled)')`)
    const replacement = 'AIzaDesktopReplacement0123456789abcdef'
    await enterApiKey('gemini', replacement)
    await waitFor(
      window,
      `!!document.querySelector('[data-ai-api-row="gemini"][data-configured="true"]') &&
      !!document.querySelector('[data-ai-save="gemini"]:not(:disabled)') &&
      document.querySelector('[data-ai-check="gemini"]').disabled`
    )
    await chooseMode('chatgpt')
    await waitFor(
      window,
      `!!document.querySelector('[data-ai-key="gemini"]:disabled') &&
      document.querySelector('[data-ai-key="gemini"]').value === '' &&
      document.querySelector('[data-ai-key="gemini"]').placeholder === '****' &&
      document.querySelector('[data-ai-api-enabled="gemini"]').getAttribute('aria-checked') === 'true' &&
      document.querySelector('[data-ai-api-enabled="gemini"]').disabled &&
      !!document.querySelector('[data-ai-sign-out="1"]:not(:disabled)')`
    )
    await chooseMode('api')
    await waitFor(
      window,
      `document.querySelector('[data-ai-key="gemini"]').value === ${JSON.stringify(replacement)} &&
      !!document.querySelector('[data-ai-save="gemini"]:not(:disabled)')`
    )
    await enterApiKey('gemini', '')
    await click(window, '[data-ai-key="openai"]')
    await window.webContents.insertText('sk-test-01234567890123456789')
    await waitFor(window, `!!document.querySelector('[data-ai-save="openai"]:not(:disabled)')`)
    await click(window, '[data-ai-save="openai"]')
    await waitFor(
      window,
      `document.querySelectorAll('[data-ai-api-enabled][aria-checked="true"]').length === 2`
    )
    await waitFor(
      window,
      `!!document.querySelector('[data-ai-open-provider-picker]:not(:disabled)')`
    )
    await screenshot(window, 'ai-api-key-rows.png')
    await screenshot(window, 'ai-mode-api.png')
    await click(window, '[data-ai-open-provider-picker]')
    await waitFor(
      window,
      `document.querySelectorAll('[data-assistant-api-provider-option]').length === 2 &&
      !!document.querySelector('[data-assistant-api-provider-current="gemini"]')`
    )
    await screenshot(window, 'ai-api-provider-picker.png')
    await click(window, '[data-assistant-api-provider-option="openai"]')
    await waitFor(
      window,
      `!!document.querySelector('[data-assistant-api-provider-current="openai"]') &&
      !document.querySelector('[data-assistant-api-provider-menu]')`
    )
    await click(window, '[data-ai-api-enabled="openai"]')
    await waitFor(
      window,
      `!!document.querySelector('[data-ai-api-row="openai"][data-configured="true"]') &&
      document.querySelector('[data-ai-api-enabled="openai"]')?.getAttribute('aria-checked') === 'false' &&
      !!document.querySelector('[data-assistant-api-provider]:not([data-assistant-api-provider-current])')`
    )
    await screenshot(window, 'ai-api-provider-off.png')
    await click(window, '[data-assistant-api-provider]')
    await waitFor(
      window,
      `document.querySelectorAll('[data-assistant-api-provider-option]').length === 1 &&
      !!document.querySelector('[data-assistant-api-provider-option="gemini"]')`
    )
    await click(window, '[data-assistant-api-provider-option="gemini"]')
    await waitFor(
      window,
      `!!document.querySelector('[data-assistant-api-provider-current="gemini"]')`
    )
    await click(window, '[data-ai-api-enabled="openai"]')
    await waitFor(
      window,
      `document.querySelector('[data-ai-api-enabled="openai"]')?.getAttribute('aria-checked') === 'true' &&
      !!document.querySelector('[data-assistant-api-provider-current="gemini"]')`
    )
    await click(window, '[data-ai-remove="openai"]')
    await waitFor(
      window,
      `document.activeElement === document.querySelector('[data-ai-cancel-remove-key="openai"]') &&
      !!document.querySelector('[data-ai-api-row="openai"][data-configured="true"]') &&
      document.querySelector('[role="alertdialog"]')?.textContent.includes('ChatGPT API')`
    )
    await screenshot(window, 'ai-api-remove-key-confirm.png')
    await click(window, '[data-ai-cancel-remove-key="openai"]')
    await waitFor(
      window,
      `!document.querySelector('[data-ai-confirm-remove-key="openai"]') &&
      document.activeElement === document.querySelector('[data-ai-remove="openai"]') &&
      document.querySelector('[data-ai-key="openai"]')?.placeholder === '****' &&
      document.querySelector('[data-ai-api-enabled="openai"]')?.getAttribute('aria-checked') === 'true'`
    )
    if (
      !(await js(
        window,
        'window.ai.status().then((s) => s.ok && s.api.providers.openai.configured)'
      ))
    )
      throw Error('Cancelling removal deleted the saved key')
    await click(window, '[data-ai-remove="openai"]')
    await waitFor(window, `!!document.querySelector('[data-ai-confirm-remove-key="openai"]')`)
    await click(window, '[data-ai-confirm-remove-key="openai"]')
    await waitFor(
      window,
      `!!document.querySelector('[data-ai-api-row="openai"][data-configured="false"]') &&
      document.activeElement === document.querySelector('[data-ai-key="openai"]') &&
      !document.querySelector('[data-ai-key="openai"]').placeholder &&
      document.querySelector('[data-ai-check="openai"]').disabled &&
      document.querySelector('[data-ai-key="gemini"]')?.placeholder === '****' &&
      !!document.querySelector('[data-assistant-api-provider-current="gemini"]')`
    )
    result.aiApiAvailability = true
    await click(window, '[data-assistant-close]')
    await waitFor(window, `!document.querySelector('[data-assistant-panel]')`)

    await verifyAssistant(
      window,
      (name) => screenshot(window, name),
      openai,
      (word) => select(window, word),
      exampleProbe.control
    )
    result.assistant = 'conversation, streaming, Markdown, model, stop, page change, clear'
    result.webSearch = await verifyWebSearch(window, (name) => screenshot(window, name), openai)
    result.chatHistory = await verifyChatHistory(window, (name) => screenshot(window, name))
    // 0117: small fixture files of each kind, plus one the assistant refuses.
    const aiFiles = {
      png: path.join(target!, 'shot.png'),
      pdf: path.join(target!, 'page.pdf'),
      text: path.join(target!, 'notes.txt')
    }
    writeFileSync(aiFiles.png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1]))
    writeFileSync(aiFiles.pdf, '%PDF-1.4 fixture')
    writeFileSync(aiFiles.text, 'plain text')
    result.attachments = await verifyAttachments(
      window,
      (name) => screenshot(window, name),
      openai,
      aiFiles,
      aiPicker
    )
    await verifyReadingLookup(
      window,
      (name) => screenshot(window, name),
      (word) => select(window, word),
      exampleProbe.control.dictionary
    )
    result.aiCalls = openai.calls
    result.aiCredentials = readFileSync(path.join(target, 'ai', 'credentials.json'), 'utf8')
    result.consoleErrors = consoleErrors
    writeFileSync(path.join(target, 'words.json'), JSON.stringify(result, null, 2))
    app.quit()
  })
  .catch(async (error) => {
    if (testWindow && !testWindow.isDestroyed()) {
      writeFileSync(
        path.join(target, 'failure.json'),
        JSON.stringify(
          {
            calls: openai.calls,
            consoleErrors,
            assistantText: await js(
              testWindow,
              "document.querySelector('[data-assistant-panel]')?.textContent ?? document.body.textContent"
            ),
            status: await js(testWindow, 'window.ai.status()'),
            notices: await js(
              testWindow,
              "Array.from(document.querySelectorAll('[data-ai-message], [role=alert]')).map(e=>e.textContent)"
            )
          },
          null,
          2
        )
      )
      await screenshot(testWindow, 'failure.png')
    }
    console.error(error)
    app.exit(1)
  })
