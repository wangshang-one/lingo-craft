import { get, type IncomingMessage } from 'node:http'
import { json } from 'node:stream/consumers'
import { setTimeout as delay } from 'node:timers/promises'

export async function poll<T>(
  read: () => Promise<T> | T,
  label: string,
  timeout = 20_000
): Promise<T> {
  const deadline = Date.now() + timeout
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      const value = await read()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await delay(100)
  }
  throw new Error(`Timed out: ${label}`, { cause: lastError })
}

export interface PageTarget {
  id: string
  type: string
  url: string
  webSocketDebuggerUrl: string
}

// Not fetch: Node 24.15 ends without a word (0xC0000409) in about one of ten programs that ask a
// port again and again on which nothing listens; none of 60 did with 24.19 (measured 2026-12-31).
function ask(url: string, limit: number): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    get(url, { agent: false, signal: AbortSignal.timeout(limit) }, resolve).once('error', reject)
  })
}

/** Fulfilled as soon as a server begins to answer. */
export async function answers(url: string): Promise<void> {
  ;(await ask(url, 500)).on('error', () => {}).destroy()
}

export async function targets(port: number): Promise<PageTarget[]> {
  return (await json(await ask(`http://127.0.0.1:${port}/json/list`, 800))) as PageTarget[]
}

// CDP is enabled only by the isolated test CLI, never by the user's launcher.
export async function connect(target: PageTarget) {
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let nextId = 0
  const errors: string[] = []
  const pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >()
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error')
      errors.push(message.params.entry.text)
    if (message.method === 'Runtime.exceptionThrown')
      errors.push(JSON.stringify(message.params.exceptionDetails))
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    clearTimeout(request.timer)
    if (message.error) request.reject(new Error(JSON.stringify(message.error)))
    else request.resolve(message.result)
  })
  socket.addEventListener('close', () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer)
      request.reject(new Error('Isolated preview connection closed'))
    }
    pending.clear()
  })
  async function send(method: string, params: object = {}): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = ++nextId
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`CDP timeout: ${method}`))
      }, 5000)
      pending.set(id, { resolve, reject, timer })
      socket.send(JSON.stringify({ id, method, params }))
    })
  }
  await send('Runtime.enable')
  await send('Log.enable')
  return {
    errors,
    async evaluate<T = unknown>(expression: string): Promise<T> {
      const result = await send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true
      })
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
      return result.result.value as T
    },
    closeWindow(native = true) {
      if (socket.readyState !== WebSocket.OPEN) throw new Error('Preview target already closed')
      // The isolated host maps this finite test signal to BrowserWindow.close().
      // It never exists in the real application. Also cover renderer close below.
      socket.send(
        JSON.stringify({
          id: ++nextId,
          method: 'Runtime.evaluate',
          params: {
            expression: native ? 'console.info("__lingo-craft_preview_close__")' : 'window.close()'
          }
        })
      )
    },
    close() {
      socket.close()
    }
  }
}
