import assert from 'node:assert/strict'
import { execFile, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rmdir,
  unlink,
  writeFile
} from 'node:fs/promises'
import { createServer, get, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { Reply } from '../src/main/update'
import githubRecording from './github-release-answers.json'

export const running = '1.9.0'
export const newest = '1.10.0'
export const executable = 'Lingo Craft Trial.exe'
export const packageName = 'Lingo-Craft-Trial'
export const originalFiles = {
  [executable]: 'running executable',
  'resources/app.asar': 'running resources'
}
export const updatedFiles = {
  [executable]: 'new executable',
  'resources/app.asar': 'new resources'
}
const recordedFile = 'SHASUMS256.txt'
const recordedTag = 'v45.8.3'
const [latestRedirect, assetRedirect, assetResponse] = githubRecording.answers
export const releasesPath = new URL(githubRecording.request).pathname.split('/latest/download/')[0]
export const latestPath = releasesPath + '/latest/download/latest.json'
export const tagged = (tag: string, file: string) => releasesPath + '/download/' + tag + '/' + file
export const packageFile = (version: string) => packageName + '-' + version + '.zip'

export function systemTar(): string {
  assert.ok(process.env.SystemRoot, 'Windows SystemRoot is required')
  return path.join(process.env.SystemRoot, 'System32', 'tar.exe')
}

export function holdWindowsPath(file: string, access: number, share: number) {
  const koffi: typeof import('koffi') = require('koffi')
  const kernel = koffi.load('kernel32.dll')
  const open = kernel.func(
    'uintptr_t __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *security, uint32_t disposition, uint32_t flags, uintptr_t template)'
  )
  const close = kernel.func('bool __stdcall CloseHandle(uintptr_t handle)')
  const openExisting = 3
  const backupSemantics = 0x02000000 // Also permits opening a directory.
  const handle = open(file, access, share, null, openExisting, backupSemantics, 0)
  assert.ok(
    ![0xffffffffn, 0xffffffffffffffffn].includes(BigInt(handle)),
    'the Windows handle opened'
  )
  return () => assert.ok(close(handle), 'the Windows handle closed')
}

type Files = Readonly<Record<string, string | Buffer>>

export async function putFiles(root: string, files: Files) {
  for (const [name, contents] of Object.entries(files)) {
    const file = path.join(root, name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, contents)
  }
}

export async function installedIn(root: string, version = running) {
  const program = path.join(root, 'program')
  await putFiles(program, { 'Update.exe': 'Squirrel marker', [executable]: 'starter' })
  await putFiles(path.join(program, 'app-' + version), originalFiles)
  return program
}

export async function zipIn(root: string, files: Files = updatedFiles, store = false) {
  const source = path.join(root, 'package-source')
  const archive = path.join(root, 'test.zip')
  await putFiles(source, files)
  await promisify(execFile)(
    systemTar(),
    [
      '-a',
      '-c',
      '-f',
      archive,
      ...(store ? ['--options', 'zip:compression=store'] : []),
      '-C',
      source,
      '--',
      ...Object.keys(files)
    ],
    { windowsHide: true, timeout: 15_000 }
  )
  return readFile(archive)
}

// Unlink junctions before removing the fixture, even if a regression moved them.
async function removeTree(file: string, linksOnly: boolean): Promise<void> {
  const entry = await lstat(file)
  if (!entry.isDirectory() || entry.isSymbolicLink()) {
    if (entry.isSymbolicLink() || !linksOnly) await unlink(file)
    return
  }
  for (const name of await readdir(file)) await removeTree(path.join(file, name), linksOnly)
  if (!linksOnly) await rmdir(file)
}

export async function inTemp(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'lingo-craft-update-'))
  try {
    await run(root)
  } finally {
    await removeTree(root, true)
    await removeTree(root, false)
  }
}

export const digest = (bytes: Uint8Array) => createHash('sha512').update(bytes).digest('hex')

export async function inventory(root: string) {
  const entries = new Map<string, string>()
  async function visit(directory: string) {
    for (const name of (await readdir(directory)).sort()) {
      const file = path.join(directory, name)
      const key = path.relative(root, file).split(path.sep).join('/')
      const entry = await lstat(file)
      if (entry.isSymbolicLink()) entries.set(key, 'link:' + (await readlink(file)))
      else if (entry.isDirectory()) {
        entries.set(key, 'directory')
        await visit(file)
      } else {
        entries.set(key, 'file:' + digest(await readFile(file)))
      }
    }
  }
  await visit(root)
  return entries
}

export function redirect(response: ServerResponse, location: string) {
  response.writeHead(latestRedirect.status, { ...latestRedirect.headers, location }).end()
}

export function send(response: ServerResponse, body: string | Buffer) {
  response
    .writeHead(assetResponse.status, {
      ...assetResponse.headers,
      'content-length': Buffer.byteLength(body)
    })
    .end(body)
}

export function beginPackage(response: ServerResponse, bytes: Buffer) {
  response.writeHead(200, { 'content-length': bytes.length })
  response.write(bytes.subarray(0, Math.floor(bytes.length / 2)))
}

export async function hasPartialPackage(folder: string, bytes: Buffer): Promise<boolean> {
  try {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name)
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        if (await hasPartialPackage(file, bytes)) return true
      } else if (entry.isFile()) {
        const saved = await readFile(file)
        if (
          saved.length >= 64 &&
          saved.length < bytes.length &&
          saved.equals(bytes.subarray(0, saved.length))
        )
          return true
      }
    }
    return false
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export type Route = (url: string, response: ServerResponse, origin: string) => void
function recordedTarget(location: string): string {
  return location.slice(new URL(location).origin.length)
}

export const assetAddress = (file: string) =>
  recordedTarget(assetRedirect.headers.location!).replaceAll(recordedFile, () =>
    encodeURIComponent(file)
  )

function redirectToAsset(response: ServerResponse, origin: string, file: string) {
  response
    .writeHead(assetRedirect.status, {
      ...assetRedirect.headers,
      location: origin + assetAddress(file)
    })
    .end()
}

export function githubRelease(
  bytes: Buffer,
  options: {
    version?: string
    tag?: string
    list?: string
    packageAtTag?: (response: ServerResponse) => void
  } = {}
): Route {
  const version = options.version ?? newest
  const tag = options.tag ?? 'v' + version
  const zip = packageFile(version)
  const list =
    options.list ?? JSON.stringify({ version, size: bytes.length, sha512: digest(bytes) })
  return (url, response, origin) => {
    if (url === latestPath) {
      const target = recordedTarget(latestRedirect.headers.location!)
        .replace(recordedTag, () => tag)
        .replace(recordedFile, 'latest.json')
      redirect(response, origin + target)
    } else if (url === tagged(tag, 'latest.json')) {
      redirectToAsset(response, origin, 'latest.json')
    } else if (url === assetAddress('latest.json')) send(response, list)
    else if (url === tagged(tag, zip)) {
      if (options.packageAtTag) options.packageAtTag(response)
      else redirectToAsset(response, origin, zip)
    } else if (url === assetAddress(zip)) send(response, bytes)
    else response.writeHead(404).end()
  }
}

export async function serve(
  route: Route,
  run: (feed: string, requests: string[]) => Promise<void>
) {
  const requests: string[] = []
  const server = createServer((request, response) => {
    const url = request.url ?? ''
    requests.push(url)
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    route(url, response, 'http://127.0.0.1:' + address.port)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    await run('http://127.0.0.1:' + address.port + releasesPath, requests)
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
      server.closeAllConnections()
    })
  }
}

// One HTTP request. In particular a redirect never goes anywhere by itself.
export function ask(address: string, signal: AbortSignal): Promise<Reply> {
  return new Promise((resolve, reject) => {
    get(address, { signal, agent: false }, (response: IncomingMessage) => {
      // A redirect body's stream can go unread. Keep aborts observable by readers,
      // and prevent an unhandled error when there is no reader.
      response.on('error', () => {})
      const status = response.statusCode ?? 0
      if (status < 200 || status >= 300) response.resume()
      resolve({ status, location: response.headers.location ?? null, body: response })
    }).on('error', reject)
  })
}

export const partsFor = (program: string, feed: string, version = running) => ({
  program,
  feed,
  version,
  executable,
  name: packageName,
  ask,
  silence: 30_000
})

export function childRun(child: ChildProcess) {
  let output = ''
  let stdout = ''
  child.stdout?.setEncoding('utf8').on('data', (data: string) => {
    output += data
    stdout += data
  })
  child.stderr?.on('data', (data: Buffer) => {
    output += data.toString()
  })
  let failure: Error | undefined
  child.on('error', (error) => {
    failure = error
  })
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once('close', (code, signal) => resolve({ code, signal }))
  )
  return {
    output: () => output,
    stdout: () => stdout,
    async success() {
      const { code } = await closed
      assert.ifError(failure)
      assert.equal(code, 0, output)
    },
    async kill() {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        assert.ok(child.kill('SIGKILL'), 'the owned child can be ended')
      }
      return closed
    },
    alive: () => child.pid !== undefined && child.exitCode === null && child.signalCode === null
  }
}

export async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
  timeout = 15_000
) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(25)
  }
  assert.fail(what)
}
