import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import {
  createUpdater,
  mayAsk,
  unpackWithTar,
  type LookAnswer,
  type UpdateParts
} from '../src/main/update'
import {
  ask,
  digest,
  githubRelease,
  installedIn,
  inTemp,
  inventory,
  latestPath,
  newest,
  packageFile,
  partsFor,
  redirect,
  running,
  send,
  serve,
  tagged,
  zipIn,
  type Route
} from './update-fixture'

const nextTag = 'v' + newest
const nextPackage = packageFile(newest)
const failed = (reason: Extract<LookAnswer, { kind: 'failed' }>['reason']): LookAnswer => ({
  kind: 'failed',
  reason
})

const releaseList = (bytes: Buffer) => ({
  version: newest,
  size: bytes.length,
  sha512: digest(bytes)
})
const withList = (bytes: Buffer, fields: object) =>
  githubRelease(bytes, { list: JSON.stringify({ ...releaseList(bytes), ...fields }) })

async function visibleProgram(program: string) {
  const entries = await inventory(program)
  return new Map([...entries].filter(([name]) => name !== 'update' && !name.startsWith('update/')))
}

async function refused(
  routeFor: (bytes: Buffer) => Route,
  result: LookAnswer | LookAnswer[],
  checkRequests?: (requests: string[]) => void
) {
  await inTemp(async (root) => {
    const program = await installedIn(root)
    const bytes = await zipIn(root)
    const before = await visibleProgram(program)
    await serve(routeFor(bytes), async (feed, requests) => {
      const unpacked: string[] = []
      const unpack: NonNullable<UpdateParts['unpack']> = (
        archive: string,
        folder: string,
        signal: AbortSignal
      ) => {
        unpacked.push(archive)
        return unpackWithTar(archive, folder, signal)
      }
      const updater = createUpdater({ ...partsFor(program, feed), unpack })
      try {
        const answer = await updater.look()
        assert.ok(
          [result].flat().some((wanted) => isDeepStrictEqual(wanted, answer)),
          'unexpected result: ' + JSON.stringify(answer)
        )
        assert.deepEqual(unpacked, [], 'no package was passed to the extractor')
        assert.equal(updater.ready(), null, 'there is no new program to start')
        assert.deepEqual(
          await visibleProgram(program),
          before,
          'the starter, running program and visible versions are unchanged'
        )
        checkRequests?.(requests)
      } finally {
        updater.stop()
      }
    })
  })
}

function requestedPackage(requests: string[]) {
  assert.ok(requests.includes(tagged(nextTag, nextPackage)), 'the advertised package was requested')
}

test('U3 a package of the stated size with the wrong SHA-512 is never unpacked', () =>
  refused(
    (bytes) => withList(bytes, { sha512: digest(Buffer.from('different package')) }),
    failed('damaged'),
    requestedPackage
  ))

test('U3 a package with the right SHA-512 and the wrong size is never unpacked', () =>
  refused(
    (bytes) => withList(bytes, { size: bytes.length + 1 }),
    failed('damaged'),
    requestedPackage
  ))

test('U3 a download cut off before its Content-Length is never unpacked', () =>
  refused(
    (bytes) =>
      githubRelease(bytes, {
        packageAtTag(response) {
          response.writeHead(200, { 'content-length': bytes.length, connection: 'close' })
          response.end(bytes.subarray(0, bytes.length - 1))
        }
      }),
    [failed('no-answer'), failed('damaged')],
    requestedPackage
  ))

test('U3 a ZIP under another product name is no substitute for our package', () =>
  refused(
    (bytes) => {
      const other = tagged(nextTag, 'Other-Trial-' + newest + '.zip')
      const release = githubRelease(bytes, {
        packageAtTag: (response) => response.writeHead(404).end()
      })
      return (url, response, origin) =>
        url === other ? send(response, bytes) : release(url, response, origin)
    },
    failed('no-answer'),
    requestedPackage
  ))

test('U3 a path in the tag is refused before its list is asked for', () =>
  refused(
    (bytes) => githubRelease(bytes, { tag: 'v..%5Cx' }),
    failed('not-ours'),
    (requests) => assert.deepEqual(requests, [latestPath])
  ))

test('U3 a valid tag with a path as the list version is refused', () =>
  refused(
    (bytes) => withList(bytes, { version: '..\\x' }),
    failed('not-ours'),
    (requests) => {
      assert.ok(requests.includes(tagged(nextTag, 'latest.json')))
      assert.ok(!requests.some((url) => url.includes('.zip')))
    }
  ))

test('U3 a first redirect to a different repository on the same origin is not requested', () =>
  refused(
    (bytes) => {
      const other = '/other/usable/releases/download/' + nextTag
      const list = JSON.stringify(releaseList(bytes))
      return (url, response, origin) => {
        if (url === latestPath) redirect(response, origin + other + '/latest.json')
        else if (url === other + '/latest.json') send(response, list)
        else if (url === other + '/' + nextPackage) send(response, bytes)
        else response.writeHead(404).end()
      }
    },
    failed('not-ours'),
    (requests) => assert.deepEqual(requests, [latestPath])
  ))

test('U3 a list returned without the first redirect is refused', () =>
  refused(
    (bytes) => {
      const release = githubRelease(bytes)
      return (url, response, origin) => {
        if (url === latestPath) send(response, JSON.stringify(releaseList(bytes)))
        else release(url, response, origin)
      }
    },
    failed('not-ours'),
    (requests) => assert.deepEqual(requests, [latestPath])
  ))

for (const version of ['1.8.99', running]) {
  test('U3 release ' + version + ' does not replace ' + running, () =>
    refused(
      (bytes) => githubRelease(bytes, { version }),
      { kind: 'current' },
      (requests) => {
        assert.ok(requests.includes(latestPath), 'the latest release was checked')
        assert.ok(!requests.some((url) => url.endsWith('.zip')), 'no old package was requested')
      }
    )
  )
}

const invalidLists: Record<string, (bytes: Buffer) => string> = {
  'invalid JSON': () => '<html>Server error</html>',
  'missing SHA-512': (bytes) => JSON.stringify({ version: newest, size: bytes.length }),
  'string size': (bytes) => JSON.stringify({ ...releaseList(bytes), size: String(bytes.length) }),
  'uppercase SHA-512': (bytes) => JSON.stringify({ ...releaseList(bytes), sha512: 'A'.repeat(128) })
}
for (const [defect, list] of Object.entries(invalidLists)) {
  test('U3 latest.json with ' + defect + ' supplies no package', () =>
    refused((bytes) => githubRelease(bytes, { list: list(bytes) }), failed('not-ours'))
  )
}

test('U3 a new tag cannot offer the list of a different, older release', () =>
  refused((bytes) => {
    const staleVersion = '1.9.1'
    const release = withList(bytes, { version: staleVersion })
    return (url, response, origin) => {
      if (url === tagged('v' + staleVersion, packageFile(staleVersion))) send(response, bytes)
      else release(url, response, origin)
    }
  }, failed('not-ours')))

test('U3 the real GitHub feed permits HTTPS on GitHub and its asset subdomains only', () => {
  const feed = 'https://github.com/trial/lingo-craft/releases'
  assert.equal(mayAsk(feed, feed + '/latest/download/latest.json'), true)
  assert.equal(mayAsk(feed, 'https://release-assets.githubusercontent.com/release/asset'), true)
  for (const address of [
    'http://github.com/trial/lingo-craft/releases/latest/download/latest.json',
    'http://release-assets.githubusercontent.com/release/asset',
    'https://github.com.example.test/release/asset',
    'https://fakegithubusercontent.com/release/asset',
    'https://release-assets.githubusercontent.com.example.test/release/asset',
    'https://someone@github.com/release/asset',
    'https://github.com:444/release/asset',
    'https://example.test/release/asset'
  ])
    assert.equal(mayAsk(feed, address), false, address)
  assert.equal(
    mayAsk(feed.replace('https:', 'http:'), feed + '/latest/download/latest.json'),
    false
  )
})

test('U3 a loopback feed may request only its own origin', () => {
  const feed = 'http://127.0.0.1:17392/trial/releases'
  assert.equal(mayAsk(feed, 'http://127.0.0.1:17392/assets/latest.json'), true)
  assert.equal(mayAsk(feed, 'http://127.0.0.1:17393/assets/latest.json'), false)
  assert.equal(mayAsk(feed, 'https://127.0.0.1:17392/assets/latest.json'), false)
  assert.equal(mayAsk(feed, 'http://localhost:17392/assets/latest.json'), false)
})

for (const asset of ['list', 'package']) {
  test('U3 an off-origin redirect for the ' + asset + ' is never requested', () =>
    inTemp(async (root) => {
      const program = await installedIn(root)
      const bytes = await zipIn(root)
      const before = await visibleProgram(program)
      await serve(
        (_url, response) => send(response, bytes),
        async (otherFeed, otherRequests) => {
          const away = new URL('/unexpected', otherFeed).href
          const release = githubRelease(bytes, {
            packageAtTag: (response) => redirect(response, away)
          })
          await serve(
            (url, response, origin) => {
              if (asset === 'list' && url === tagged(nextTag, 'latest.json'))
                redirect(response, away)
              else release(url, response, origin)
            },
            async (feed, requests) => {
              let unpacks = 0
              const updater = createUpdater({
                ...partsFor(program, feed),
                ask,
                unpack: (archive: string, folder: string, signal: AbortSignal) => {
                  unpacks++
                  return unpackWithTar(archive, folder, signal)
                }
              })
              try {
                assert.deepEqual(await updater.look(), failed('not-ours'))
                assert.deepEqual(otherRequests, [], 'the other origin received no request')
                assert.ok(
                  requests.includes(tagged(nextTag, asset === 'list' ? 'latest.json' : nextPackage))
                )
                assert.equal(unpacks, 0)
                assert.equal(updater.ready(), null)
                assert.deepEqual(
                  await visibleProgram(program),
                  before,
                  'no visible program was added or changed'
                )
              } finally {
                updater.stop()
              }
            }
          )
        }
      )
    })
  )
}
