import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { click, ready } from './ui'
import type { createFakeOpenAi } from './fake-openai'

// 0109: the assistant's web search switch, with the fake ChatGPT account (and a
// fake Gemini key for the "not supported" state). Nothing leaves the computer.
export async function verifyWebSearch(
  window: BrowserWindow,
  capture: (name: string) => Promise<void>,
  fake: ReturnType<typeof createFakeOpenAi>
): Promise<Record<string, unknown>> {
  const js = (code: string) => window.webContents.executeJavaScript(code)
  const text = (selector: string) =>
    js(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`) as Promise<string>
  const lastDone = () =>
    ready(
      window,
      "['done','error'].includes(Array.from(document.querySelectorAll('[data-assistant-message=assistant]')).at(-1)?.dataset.messageState)"
    )
  const ask = async (question: string) => {
    await js(
      `(() => { const el=document.querySelector('[data-assistant-input]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(question)}); el.dispatchEvent(new Event('input',{bubbles:true})) })()`
    )
    await click(window, '[data-assistant-send]')
    await lastDone()
  }
  const lastBody = () => JSON.parse(fake.requests.at(-1)!.body) as Record<string, unknown>
  const searchTool = (body: Record<string, unknown>) =>
    ((body.tools ?? []) as { type?: string }[]).some((tool) => tool.type === 'web_search')
  const result: Record<string, unknown> = {}
  // 0116: the switch is in the "+" menu below the input.
  const openMenu = async () => {
    await click(window, '[data-assistant-plus]')
    await ready(window, "!!document.querySelector('[data-assistant-web-search]')")
  }
  const switchSearch = async () => {
    await openMenu()
    await click(window, '[data-assistant-web-search]')
    await ready(window, "!document.querySelector('[data-slot=dropdown-menu-content]')")
  }

  await js("window.ai.setMode('chatgpt')")
  await click(window, '#assistant-trigger')
  await ready(window, "!!document.querySelector('[data-assistant-plus]')")
  await click(window, '[data-assistant-new]')
  // The menu owns the only search control and starts checked.
  await openMenu()
  await ready(
    window,
    "document.querySelector('[data-assistant-web-search]')?.dataset.state === 'checked'"
  )
  const placement = await js(`(() => {
    const search = document.querySelector('[data-assistant-web-search]')
    const upload = document.querySelector('[data-assistant-attach]')
    const item = search.getBoundingClientRect()
    const globe = search.querySelector('.lucide-globe').getBoundingClientRect()
    const paperclip = upload.querySelector('.lucide-paperclip').getBoundingClientRect()
    const tick = search.querySelector('.lucide-check').getBoundingClientRect()
    return { aligned: Math.abs(globe.left - paperclip.left) < 1, markOnRight: tick.left > item.left + item.width / 2 }
  })()`)
  assert.deepEqual(placement, { aligned: true, markOnRight: true })
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
  await ready(window, "!document.querySelector('[data-slot=dropdown-menu-content]')")
  const composerHasGlobe = () =>
    js(
      "!!document.querySelector('[data-assistant-input]').parentElement.querySelector('.lucide-globe')"
    )
  assert.equal(await composerHasGlobe(), false)
  // The "+" button shows no tooltip once its menu has closed.
  assert.equal(await js("!!document.querySelector('[data-slot=tooltip-content]')"), false)

  fake.chat.webSearch = 'answer'
  try {
    await ask('给食べる找真实新闻里的例句')
  } finally {
    fake.chat.webSearch = undefined
  }
  const searched = lastBody()
  assert.ok(searchTool(searched), 'the search tool is sent')
  assert.equal(searched.max_tool_calls, undefined, 'not on the ChatGPT plan route')
  const sourcesToggle =
    '[data-assistant-message=assistant]:last-of-type [data-assistant-source-toggle]'
  await ready(window, `!!document.querySelector('${sourcesToggle}')`)
  assert.equal(
    await js(`document.querySelector('${sourcesToggle}').getAttribute('aria-expanded')`),
    'false'
  )
  assert.equal(await js("!!document.querySelector('[data-assistant-web-source]')"), false)
  await ready(window, "!!document.querySelector('[data-assistant-citation]')")
  assert.equal(await js("document.querySelector('[data-assistant-citation]').textContent"), '[1]')
  assert.equal(
    await js(
      "document.querySelector('a[href=\"https://example.org/ordinary\"]')?.nextElementSibling?.getAttribute('data-assistant-citation')"
    ),
    'https://news.example.jp/eat'
  )
  await click(window, sourcesToggle)
  await ready(window, "!!document.querySelector('[data-assistant-web-sources]')")
  result.sources = await js(
    "Array.from(document.querySelectorAll('[data-assistant-web-source]')).map((b) => b.dataset.assistantWebSource)"
  )
  assert.deepEqual(result.sources, ['https://news.example.jp/eat'], 'unsafe addresses never shown')
  // The long title wraps inside the panel without sideways scrolling.
  result.overflow = await js(
    "(() => { const list = document.querySelector('[data-assistant-messages]'); return list.scrollWidth - list.clientWidth })()"
  )
  assert.ok(Number(result.overflow) <= 1, `the panel must not scroll sideways: ${result.overflow}`)
  result.searches = await text('[data-assistant-web-searches]')
  assert.match(String(result.searches), /搜索网页 1 次/)
  result.userBadge = await text('[data-assistant-message=user]:last-of-type')
  await capture('assistant-web-search.png')
  // A source opens in the system browser, never inside the app.
  const href = await js('location.href')
  await click(window, '[data-assistant-citation]')
  const deadline = Date.now() + 5000
  while (!fake.opened.includes('https://news.example.jp/eat') && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 25))
  assert.ok(fake.opened.includes('https://news.example.jp/eat'), 'opened outside the app')
  assert.equal(await js('location.href'), href)

  // Refused for this account: a plain message, and no second request.
  fake.chat.webSearch = 'refuse'
  const before = fake.requests.length
  await ask('再找一句')
  assert.equal(fake.requests.length, before + 1)
  result.refused = await text("[data-assistant-message=assistant]:last-of-type [role='alert']")
  assert.match(String(result.refused), /不能联网搜索/)
  fake.chat.webSearch = undefined

  // Turning search off in the plus menu affects the next request.
  await switchSearch()
  assert.equal(await composerHasGlobe(), false)
  await ask('只用你自己的知识解释')
  assert.ok(!searchTool(lastBody()), 'off means no search tool')

  // Dark theme screenshot of the searched answer.
  await click(window, '[data-assistant-new]')
  await switchSearch()
  fake.chat.webSearch = 'answer'
  try {
    await ask('给食べる找真实新闻里的例句')
  } finally {
    fake.chat.webSearch = undefined
  }
  await window.webContents.insertCSS(
    '*,*::before,*::after { transition-duration:0s!important;animation-duration:0s!important }'
  )
  await js("document.documentElement.classList.add('dark')")
  await capture('assistant-web-search-dark.png')
  await js("document.documentElement.classList.remove('dark')")

  // Gemini cannot search yet: the switch is off and disabled.
  await js("window.ai.saveKey('gemini', 'AIzaDesktopTest0123456789abcdefgh')")
  await js("window.ai.useProvider('gemini')")
  await js("window.ai.setMode('api')")
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
  await ready(window, "!document.querySelector('[data-assistant-panel]')")
  await click(window, '#assistant-trigger')
  await ready(window, "!!document.querySelector('[data-assistant-plus]')")
  await openMenu()
  await ready(
    window,
    "document.querySelector('[data-assistant-web-search]')?.hasAttribute('data-disabled') && document.querySelector('[data-assistant-web-search]')?.dataset.state === 'unchecked'"
  )
  result.geminiTitle = await text('[data-assistant-web-search-unsupported]')
  assert.equal(result.geminiTitle, '当前连接或模型暂不支持联网搜索')
  // Escape closes the menu first, then the assistant.
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
  await ready(window, "!document.querySelector('[data-slot=dropdown-menu-content]')")
  assert.equal(await js("!!document.querySelector('[data-assistant-panel]')"), true)
  // Spec D7: with nothing connected the "+" menu still says why search is off.
  const reopenAssistant = async () => {
    await js(
      "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"
    )
    await ready(window, "!document.querySelector('[data-assistant-panel]')")
    await click(window, '#assistant-trigger')
    await ready(window, "!!document.querySelector('[data-assistant-plus]')")
  }
  await js("window.ai.setApiEnabled('gemini', false)")
  await reopenAssistant()
  await openMenu()
  await ready(
    window,
    "document.querySelector('[data-assistant-web-search-unsupported]')?.dataset.assistantWebSearchUnsupported === 'none'"
  )
  result.noConnection = await text('[data-assistant-web-search-unsupported]')
  assert.equal(result.noConnection, '连接 AI 服务后才能联网搜索')
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
  await ready(window, "!document.querySelector('[data-slot=dropdown-menu-content]')")
  await js("window.ai.setApiEnabled('gemini', true)")
  await js("window.ai.useProvider('gemini')")
  await reopenAssistant()
  const geminiEffort = async () => (await js('window.ai.status()')).api.providers.gemini.effort
  const openModel = async () => {
    await ready(window, "!document.querySelector('[data-slot=dropdown-menu-content]')")
    await ready(window, "document.querySelector('[data-assistant-model]')?.disabled === false")
    await click(window, '[data-assistant-model]')
  }
  await openModel()
  await click(window, '[data-assistant-model-option="gemini-3.1-pro-preview"]')
  await openModel()
  await ready(
    window,
    "document.querySelector('[data-assistant-effort=provider-default]')?.getAttribute('aria-checked') === 'true'"
  )
  await js("document.querySelector('[data-assistant-effort=low]').click()")
  await ready(
    window,
    "(async () => (await window.ai.status()).api.providers.gemini.effort === 'low')()"
  )
  assert.equal(await geminiEffort(), 'low')
  await click(window, '[data-assistant-close]')
  await ready(window, "!document.querySelector('[data-assistant-panel]')")
  await click(window, '#assistant-trigger')
  await openModel()
  await ready(
    window,
    "document.querySelector('[data-assistant-effort=low]')?.getAttribute('aria-checked') === 'true'"
  )
  await js("document.querySelector('[data-assistant-effort=provider-default]').click()")
  await openModel()
  await ready(
    window,
    "document.querySelector('[data-assistant-effort=provider-default]')?.getAttribute('aria-checked') === 'true'"
  )
  assert.equal(await geminiEffort(), null)
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
  await ready(window, "!document.querySelector('[data-slot=dropdown-menu-content]')")
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
  await ready(window, "!document.querySelector('[data-assistant-panel]')")
  await js("window.ai.setMode('chatgpt')")
  await click(window, '#assistant-trigger')
  await openMenu()
  await ready(
    window,
    "document.querySelector('[data-assistant-web-search]')?.dataset.state === 'checked'"
  )
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
  await ready(window, "!document.querySelector('[data-slot=dropdown-menu-content]')")
  await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
  await ready(window, "!document.querySelector('[data-assistant-panel]')")
  await js("window.ai.clearKey('gemini')")
  return result
}
