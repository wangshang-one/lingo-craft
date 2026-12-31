import { pageSaves } from '../../saving'
import type { FolderApi } from '../../../../shared/contracts/folder'
export function listenForSaves(api: FolderApi) {
  let composing: EventTarget | null = null
  const start = (event: CompositionEvent) => {
    composing = event.target
  }
  const end = () => {
    composing = null
  }
  document.addEventListener('compositionstart', start, true)
  document.addEventListener('compositionend', end, true)
  const disconnect = pageSaves.connect(api, async (locked) => {
    // Blur commits an IME candidate. Give the editor's DOM observer a turn
    // to deliver its final transaction before reading the session.
    if (locked && document.activeElement instanceof HTMLElement) document.activeElement.blur()
    document.body.inert = locked
    if (locked) await new Promise((resolve) => setTimeout(resolve, 0))
    return !composing || !(composing instanceof Node && composing.isConnected)
  })
  return () => {
    disconnect()
    document.removeEventListener('compositionstart', start, true)
    document.removeEventListener('compositionend', end, true)
  }
}
