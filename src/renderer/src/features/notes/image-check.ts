export function decodeNoteImage(
  url: string,
  signal: AbortSignal
): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./image-check.worker.ts', import.meta.url), {
      type: 'module'
    })
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      worker.terminate()
    }
    const abort = () => {
      done()
      reject(new Error('cancelled'))
    }
    const timer = setTimeout(() => {
      done()
      reject(new Error('decode'))
    }, 20000)
    if (signal.aborted) return abort()
    signal.addEventListener('abort', abort, { once: true })
    worker.onmessage = (event) => {
      done()
      if (event.data.ok) resolve(event.data)
      else reject(new Error('decode'))
    }
    worker.onerror = () => {
      done()
      reject(new Error('decode'))
    }
    worker.postMessage({ url })
  })
}
