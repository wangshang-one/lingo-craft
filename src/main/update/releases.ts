import { Failure } from './failure'
import { isVersion } from './folders'
import type { Reply, UpdateParts } from './index'

const LARGEST_LIST = 64 * 1024
const MOST_REDIRECTIONS = 5

function addressOf(text: string): URL | null {
  try {
    return new URL(text)
  } catch {
    return null
  }
}
export function mayAsk(feed: string, address: string): boolean {
  const from = addressOf(feed)
  const to = addressOf(address)
  if (!from || !to || to.username || to.password) return false
  if (from.origin === 'https://github.com')
    return (
      to.protocol === 'https:' &&
      to.port === '' &&
      (to.hostname === 'github.com' || to.hostname.endsWith('.githubusercontent.com'))
    )
  return from.protocol === 'http:' && from.hostname === '127.0.0.1' && to.origin === from.origin
}

const redirection = ({ status, location }: Reply) =>
  [301, 302, 303, 307, 308].includes(status) ? location : null

// What the feed says and gives. Everything rejects with a Failure.
export function createReleases(
  { feed, name, ask, silence = 30_000 }: UpdateParts,
  ended: AbortSignal
) {
  // One request. It ends with the program, after too long a silence, and with `end`.
  async function request(address: string) {
    ended.throwIfAborted()
    if (!mayAsk(feed, address)) throw new Failure('not-ours')
    const own = new AbortController()
    const end = () => {
      ended.removeEventListener('abort', end)
      own.abort()
    }
    ended.addEventListener('abort', end)
    async function heard<T>(work: () => Promise<T>): Promise<T> {
      const timer = setTimeout(end, silence)
      try {
        return await work()
      } catch (error) {
        end()
        throw new Failure('no-answer', error)
      } finally {
        clearTimeout(timer)
      }
    }
    const reply = await heard(() => ask(address, own.signal))
    async function* pieces() {
      const body = reply.body[Symbol.asyncIterator]()
      for (;;) {
        const next = await heard(() => body.next())
        if (next.done) return
        yield next.value
      }
    }
    return { reply, pieces, end }
  }
  async function get(address: string) {
    for (let count = 0; count <= MOST_REDIRECTIONS; count++) {
      const answer = await request(address)
      if (answer.reply.status === 200) return answer
      answer.end()
      const next = redirection(answer.reply)
      if (next === null) break
      address = next
    }
    throw new Failure('no-answer')
  }
  return {
    // The first redirection alone says which release is the newest.
    async newest(): Promise<string> {
      const { reply, end } = await request(feed + '/latest/download/latest.json')
      end()
      const to = redirection(reply)
      if (to === null)
        throw new Failure(reply.status >= 200 && reply.status < 300 ? 'not-ours' : 'no-answer')
      const [before, after] = [feed + '/download/v', '/latest.json']
      const version =
        to.startsWith(before) && to.endsWith(after) ? to.slice(before.length, -after.length) : ''
      if (!isVersion(version)) throw new Failure('not-ours')
      return version
    },
    async list(version: string): Promise<{ size: number; sha512: string }> {
      const { pieces, end } = await get(`${feed}/download/v${version}/latest.json`)
      const read: Uint8Array[] = []
      let length = 0
      try {
        for await (const piece of pieces()) {
          length += piece.length
          if (length > LARGEST_LIST) throw new Failure('not-ours')
          read.push(piece)
        }
      } finally {
        end()
      }
      let list
      try {
        list = JSON.parse(Buffer.concat(read).toString('utf8'))
      } catch (error) {
        throw new Failure('not-ours', error)
      }
      const size: unknown = list?.size
      const sha512: unknown = list?.sha512
      if (
        list?.version !== version ||
        typeof size !== 'number' ||
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        typeof sha512 !== 'string' ||
        !/^[0-9a-f]{128}$/.test(sha512)
      )
        throw new Failure('not-ours')
      return { size, sha512 }
    },
    package: (version: string) => get(`${feed}/download/v${version}/${name}-${version}.zip`)
  }
}
