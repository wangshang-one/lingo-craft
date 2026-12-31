import { useEffect, useRef } from 'react'
import { useTheme } from '@/theme'
import {
  dictionaryResourceBase,
  type DictionaryStyle
} from '../../../../shared/contracts/dictionary'
import { frameStyle } from './frame-style'

// One imported dictionary entry (0085), shown in an isolated frame:
// - sandbox without "allow-scripts": nothing in the entry can run, submit forms or
//   open windows; the app's own interfaces are out of reach;
// - "allow-same-origin" only so that this page can measure the height and handle
//   clicks; the frame itself still has no script;
// - relative addresses resolve to this dictionary's own files (its CSS and MDD).
// Clicks: entry://word looks the word up here, sound://file plays from the
// dictionary, in-page #anchors scroll; every other link does nothing.

const escapeAttribute = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

function frameDocument(
  html: string,
  dictionaryId: string,
  styles: readonly string[],
  adjusted: { loadOriginal: boolean; css: string }
): string {
  const base = dictionaryResourceBase(dictionaryId)
  const links = adjusted.loadOriginal
    ? styles
        .map(
          (name) => `<link rel="stylesheet" href="${escapeAttribute(encodeURIComponent(name))}">`
        )
        .join('')
    : ''
  // Dictionary styles assume a light page (0058 "原始样式"); the user's style
  // (0108) comes after the dictionary's own CSS, so it wins where it says so.
  const user = adjusted.css ? `<style data-user-style>${adjusted.css}</style>` : ''
  return `<!doctype html><html><head><meta charset="utf-8"><base href="${escapeAttribute(base)}"><style>html,body{margin:0;background:#fff;color:#111}body{padding:12px 16px;font:15px/1.6 system-ui,sans-serif;overflow:hidden}img{max-width:100%;height:auto}</style>${links}${user}</head><body>${html}</body></html>`
}

export function DictionaryFrame({
  dictionaryId,
  entryKey,
  html,
  styles,
  style,
  onLookup
}: {
  dictionaryId: string
  entryKey: string
  html: string
  styles: readonly string[]
  // The dictionary's saved display style (0108); null or absent: as it is.
  style?: DictionaryStyle | null
  onLookup(word: string): void
}): React.JSX.Element {
  const { dark } = useTheme()
  const adjusted = frameStyle(style, dark)
  const source = frameDocument(html, dictionaryId, styles, adjusted)
  const frame = useRef<HTMLIFrameElement>(null)
  const lookup = useRef(onLookup)
  lookup.current = onLookup
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(pending.current), [])

  // Attached through onLoad of a frame made for this entry. Until then the frame
  // takes no clicks (its body can show before images finish loading), so a link
  // never acts before its handler exists.
  function attach(): void {
    const element = frame.current
    const inner = element?.contentDocument
    if (!element || !inner?.body) return
    element.style.pointerEvents = ''
    element.dataset.ready = 'true'
    // The height changes when the entry loads, when an image or stylesheet in it
    // loads, and when the frame's width changes; it is measured then.
    const fit = () => {
      clearTimeout(pending.current)
      pending.current = setTimeout(() => {
        const height = `${Math.max(40, inner.documentElement.scrollHeight)}px`
        if (element.style.height !== height) element.style.height = height
      })
    }
    fit()
    inner.addEventListener('load', fit, true)
    inner.defaultView?.addEventListener('resize', fit)
    inner.addEventListener('click', (event) => {
      const link = (event.target as Element | null)?.closest?.('a[href]')
      if (!link) return
      const href = link.getAttribute('href') ?? ''
      if (href.startsWith('#')) return
      event.preventDefault()
      const entry = /^(?:entry|bword):\/\/(.+)$/i.exec(href)
      if (entry) {
        let word = entry[1]
        try {
          word = decodeURIComponent(word)
        } catch {
          // Keep the text as written.
        }
        lookup.current(word.replace(/\/$/, '').replace(/^#/, ''))
        return
      }
      const sound = /^sound:\/\/(.+)$/i.exec(href)
      if (sound) {
        const audio = new Audio(
          new URL(sound[1].replace(/\\/g, '/'), dictionaryResourceBase(dictionaryId)).href
        )
        void audio.play().catch(() => undefined)
      }
    })
  }

  return (
    <iframe
      key={source}
      ref={frame}
      onLoad={attach}
      className="block w-full border-0"
      style={{ height: 40, pointerEvents: 'none' }}
      title={entryKey}
      sandbox="allow-same-origin"
      srcDoc={source}
      data-dictionary-frame={dictionaryId}
    />
  )
}
