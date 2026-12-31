import { net } from 'electron'
import type { Readable } from 'node:stream'
import type { UpdateParts } from './index'

async function* nothing(): AsyncGenerator<Uint8Array> {}

// One request with Electron's net, because it uses the proxy of the system.
export const ask: UpdateParts['ask'] = (address, signal) =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const request = net.request({
      url: address,
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store'
    })
    // Chromium's own headers name the languages and the Windows of the user.
    request.setHeader('Accept-Language', 'en')
    request.setHeader('User-Agent', 'Lingo-Craft')
    let body: Readable | undefined
    const over = () => signal.removeEventListener('abort', end)
    function end() {
      over()
      const error = new Error('The request was ended')
      reject(error)
      body?.destroy(error)
      request.abort()
    }
    signal.addEventListener('abort', end)
    // It stays for the whole request: an error without a listener would end the program.
    request.on('error', (error) => {
      over()
      reject(error)
    })
    request.on('redirect', (status, _method, location) => {
      over()
      resolve({ status, location, body: nothing() })
      request.abort()
    })
    request.on('response', (response) => {
      // A Readable, which its type does not say. Read piece by piece, it holds the network back.
      body = response as unknown as Readable
      body.on('error', () => undefined) // whoever reads gets it, and perhaps nobody reads
      body.on('end', over)
      resolve({ status: response.statusCode, location: null, body })
    })
    request.end()
  })
