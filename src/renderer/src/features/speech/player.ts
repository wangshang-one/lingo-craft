// One player for all read-aloud buttons (0021: playback never overlaps). Starting
// a new sound stops the previous one; the button that was playing hears about it
// through onSpeechChange (its own promise is simply left unsettled).

let audio: HTMLAudioElement | null = null
let current = 0
const listeners = new Set<() => void>()
let readerAudio: HTMLAudioElement | null = null
export function stopSpeech(id?: number): void {
  if (id !== undefined && current !== id) return
  audio?.pause()
  if (audio) {
    audio.removeAttribute('src')
    audio.load()
  }
  current++
  for (const listener of listeners) listener()
}
export function stopAllAudio(): void {
  readerAudio?.pause()
  stopSpeech()
}
export function registerReaderAudio(element: HTMLAudioElement): () => void {
  const play = () => {
    stopSpeech()
    if (readerAudio && readerAudio !== element) readerAudio.pause()
    readerAudio = element
  }
  element.addEventListener('play', play)
  return () => {
    element.removeEventListener('play', play)
    element.pause()
    if (readerAudio === element) readerAudio = null
  }
}

export function playSpeech(url: string): { id: number; done: Promise<void> } {
  readerAudio?.pause()
  audio ??= new Audio()
  const element = audio
  element.pause()
  const id = ++current
  for (const listener of listeners) listener()
  element.src = url
  element.dataset.speechAudio = url
  const done = new Promise<void>((resolve, reject) => {
    const settle = (ok: boolean) => () => {
      element.removeEventListener('ended', onEnded)
      element.removeEventListener('error', onError)
      if (current !== id) return
      if (ok) resolve()
      else reject(new Error('playback'))
    }
    const onEnded = settle(true)
    const onError = settle(false)
    element.addEventListener('ended', onEnded)
    element.addEventListener('error', onError)
    element.play().catch((error: unknown) => {
      // Replaced by a newer sound before it started: not a failure.
      if (!(error instanceof DOMException && error.name === 'AbortError')) onError()
    })
  })
  return { id, done }
}

export const playingId = () => current

// Lets a button know another one took over the player.
export function onSpeechChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
