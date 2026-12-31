import type { BrowserWindow } from 'electron'
import type { UiLocale } from '../shared/contracts/preferences'

export interface EndReason {
  set(text: string): boolean // false: Windows does not show it
  clear(): void
}
type Phase = 'saving' | 'notSaved'
// The files that a cloud drive has not confirmed; its name, if it has one.
type Waiting = { readonly drive: string | null }
const TEXT: Record<UiLocale, Record<Phase, string> & { drive(name: string | null): string }> = {
  'zh-CN': {
    saving: '正在保存你的编辑',
    notSaved: '有内容还没有保存，请回到 Lingo Craft',
    drive: (name) => `${name ?? '网盘'} 还没有确认全部文件`
  },
  en: {
    saving: 'Saving your edits',
    notSaved: 'Some work is not saved. Go back to Lingo Craft',
    drive: (name) => `${name ?? 'The cloud drive'} has not confirmed all files yet`
  },
  ja: {
    saving: '編集内容を保存しています',
    notSaved: '保存されていない内容があります。Lingo Craft に戻ってください',
    drive: (name) => `${name ?? 'クラウドドライブ'} がまだすべてのファイルを確認していません`
  }
}

// Windows asks the window before it ends (0136, package 4a). Without an answer it ends the
// process within milliseconds, and nothing of the app's own closing runs.
export function createWindowsEnd(options: {
  window: BrowserWindow
  close: (forced: boolean) => Promise<unknown> // starts the closing or joins it
  reason: EndReason
  language?: () => UiLocale
}) {
  const { window, close, reason, language = () => 'zh-CN' } = options
  let phase: Phase | Waiting = 'saving'
  let asked = false
  let over = false
  function show() {
    const text = TEXT[language()]
    return reason.set(typeof phase === 'string' ? text[phase] : text.drive(phase.drive))
  }
  window.on('query-session-end', (event) => {
    // Nobody can look at the program while Windows ends; the log of the preview keeps this.
    console.info(`Windows asks to end: ${event.reasons.join(', ')}`)
    if (over) return
    // Windows gives no time then: the end is not held, and nobody can be asked.
    const forced = event.reasons.includes('critical')
    if (!forced) {
      event.preventDefault()
      asked = true
      show()
    }
    void close(forced)
  })
  function clear() {
    phase = 'saving'
    if (asked) reason.clear()
    asked = false
  }
  return {
    // What the user has to know while the closing is under way.
    tell(next: Phase | Waiting) {
      phase = next
      if (asked) show()
    },
    // The closing has stopped and the window stays.
    clear,
    // Everything is stored: Windows may end the program from now on.
    end() {
      over = true
      clear()
    }
  }
}
