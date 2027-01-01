import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Answer, System } from './look'

type Koffi = Pick<typeof import('koffi'), 'load'>

const PROVIDER = 2 // CF_SYNC_ROOT_INFO_PROVIDER: a status of 4 bytes, then the name
const NAME_AT = 4
const NAME_BYTES = 512
const STANDARD = 1 // CF_PLACEHOLDER_INFO_STANDARD
const MODIFIED_AT = 16
const IN_SYNC_AT = 36
const FILE_ID_AT = 40
const NOT_IN_SYNC = 0
const WRITE_DATA = 2 // Windows asks it of whoever changes the mark.
const READ_ATTRIBUTES = 0x80
const SHARE_ALL = 7
const OPEN_EXISTING = 3
// Directories too, the entry itself, and no download.
const FLAGS = 0x02000000 | 0x00200000 | 0x00100000
const NO_PLACEHOLDER = 0x80070178 | 0

// "In sync" with changed bytes: something was appended after the drive had sent the file.
export const judge = (inSync: boolean, modified: bigint): Answer =>
  inSync && modified === 0n ? 'confirmed' : 'unconfirmed'

const loadKoffi = (): Koffi => createRequire(__filename)('koffi')

// The only file of the drive that loads Koffi. Null: not on Windows, or its calls are missing.
function callsOf(load: () => Koffi) {
  if (process.platform !== 'win32') return null
  try {
    const koffi = load()
    const kernel = koffi.load('kernel32.dll')
    const cloud = koffi.load('cldapi.dll')
    return {
      open: kernel.func(
        'intptr_t __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *security, uint32_t disposition, uint32_t flags, void *templateFile)'
      ),
      close: kernel.func('bool __stdcall CloseHandle(intptr_t handle)'),
      root: cloud.func(
        'int32_t __stdcall CfGetSyncRootInfoByPath(str16 path, int kind, _Out_ uint8_t *buffer, uint32_t length, _Out_ uint32_t *returned)'
      ),
      file: cloud.func(
        'int32_t __stdcall CfGetPlaceholderInfo(intptr_t handle, int kind, _Out_ uint8_t *buffer, uint32_t length, _Out_ uint32_t *returned)'
      ),
      mark: cloud.func(
        'int32_t __stdcall CfSetInSyncState(intptr_t handle, int state, uint32_t flags, void *usn)'
      )
    }
  } catch (error) {
    console.error('The state of the cloud drive is not available', error)
    return null
  }
}

export function windowsDrive(load: () => Koffi = loadKoffi): System | null {
  const calls = callsOf(load)
  if (!calls) return null
  const { open, close, root: rootInfo, file: fileInfo } = calls
  const buffer = Buffer.alloc(8192)
  return {
    drive(root) {
      buffer.fill(0)
      if (rootInfo(root, PROVIDER, buffer, buffer.length, [0]) !== 0) return null
      const name = buffer
        .toString('utf16le', NAME_AT, NAME_AT + NAME_BYTES)
        .split('\0')[0]!
        .trim()
      // CF_SYNC_ROOT_INFO_BASIC begins with the sync root's file id.
      const place =
        rootInfo(root, 0, buffer, buffer.length, [0]) === 0
          ? lstatSync(root, { bigint: true }).dev + ':' + buffer.readBigUInt64LE()
          : undefined
      return { name: name || null, place }
    },
    online: onlineOnly,
    ask(file) {
      const handle = open(
        path.toNamespacedPath(file),
        READ_ATTRIBUTES,
        SHARE_ALL,
        null,
        OPEN_EXISTING,
        FLAGS,
        null
      )
      if (Number(handle) === -1) {
        try {
          lstatSync(file)
          return 'unknown'
        } catch (error) {
          return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : 'unknown'
        }
      }
      try {
        const result = fileInfo(handle, STANDARD, buffer, buffer.length, [0])
        if (result === NO_PLACEHOLDER) return 'unconfirmed'
        if (result !== 0) return 'unknown'
        return judge(buffer.readInt32LE(IN_SYNC_AT) !== 0, buffer.readBigInt64LE(MODIFIED_AT))
      } finally {
        close(handle)
      }
    }
  }
}

// Tells Windows, after an append that is flushed, that the file is not in sync: a handle that
// may only append leaves the mark and only counts the changed bytes. No byte, length or time
// changes. A failure leaves the file "unconfirmed" and is no failure of the append.
export function markChanged(load: () => Koffi = loadKoffi) {
  let calls: ReturnType<typeof callsOf> | undefined
  // In threads of Koffi: a drive that does not answer must not hold this one.
  const run = (call: { async: unknown }, ...values: unknown[]) =>
    new Promise<number>((resolve, reject) =>
      (call.async as (...values: unknown[]) => void)(...values, (error: unknown, value: number) =>
        error ? reject(error) : resolve(value)
      )
    )
  return async (file: string, id: bigint): Promise<void> => {
    if (calls === undefined) calls = callsOf(load)
    if (!calls) return
    try {
      const handle = await run(
        calls.open,
        path.toNamespacedPath(file),
        READ_ATTRIBUTES | WRITE_DATA,
        SHARE_ALL,
        null,
        OPEN_EXISTING,
        FLAGS,
        null
      )
      if (Number(handle) === -1) return
      try {
        const buffer = Buffer.alloc(8192)
        if (
          (await run(calls.file, handle, STANDARD, buffer, buffer.length, [0])) === 0 &&
          buffer.readBigUInt64LE(FILE_ID_AT) === id &&
          buffer.readInt32LE(IN_SYNC_AT) !== 0 &&
          buffer.readBigInt64LE(MODIFIED_AT) > 0n
        )
          await run(calls.mark, handle, NOT_IN_SYNC, 0, null)
      } finally {
        await run(calls.close, handle)
      }
    } catch (error) {
      console.error('Windows was not told of an append', error)
    }
  }
}

// The handle denies both writing and replacement until the decision takes effect.
function fileCalls() {
  const kernel = loadKoffi().load('kernel32.dll')
  return {
    open: kernel.func(
      'intptr_t __stdcall CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)'
    ),
    close: kernel.func('bool __stdcall CloseHandle(intptr_t)'),
    read: kernel.func(
      'bool __stdcall ReadFile(intptr_t, _Out_ uint8_t *, uint32_t, _Out_ uint32_t *, void *)'
    ),
    info: kernel.func('bool __stdcall GetFileInformationByHandle(intptr_t, _Out_ uint8_t *)'),
    basic: kernel.func(
      'bool __stdcall GetFileInformationByHandleEx(intptr_t, int, _Out_ uint8_t *, uint32_t)'
    ),
    seek: kernel.func('bool __stdcall SetFilePointerEx(intptr_t, int64_t, void *, uint32_t)'),
    attributes: kernel.func('uint32_t __stdcall GetFileAttributesW(str16)'),
    lastError: kernel.func('uint32_t __stdcall GetLastError()'),
    move: kernel.func('bool __stdcall MoveFileExW(str16, str16, uint32_t)'),
    noAccessTime: kernel.func('bool __stdcall SetFileTime(intptr_t, void *, uint8_t *, void *)'),
    setInfo: kernel.func(
      'bool __stdcall SetFileInformationByHandle(intptr_t, int, uint8_t *, uint32_t)'
    )
  }
}
let nativeFiles: ReturnType<typeof fileCalls> | undefined
export function onlineOnly(file: string) {
  const attributes = (nativeFiles ??= fileCalls()).attributes(path.toNamespacedPath(file))
  return attributes !== 0xffffffff && !!(attributes & (0x1000 | 0x40000 | 0x400000))
}
export function moveNew(source: string, target: string): number {
  if (process.platform !== 'win32') return 50
  const calls = (nativeFiles ??= fileCalls())
  return calls.move(path.toNamespacedPath(source), path.toNamespacedPath(target), 0)
    ? 0
    : calls.lastError() || 1
}
// Publication denies both writes and deletion. A response allows the drive to replace
// the name while continuing to read the old file through this handle.
export function materialHandle(file: string, publish: boolean) {
  const calls = (nativeFiles ??= fileCalls())
  const handle = calls.open(
    path.toNamespacedPath(file),
    publish ? 0x80010000 : 0x80000000,
    publish ? 1 : 5,
    null,
    OPEN_EXISTING,
    0,
    null
  )
  if (Number(handle) === -1) throw Error('Material busy')
  let closed = false
  let reading = false
  function close() {
    if (closed) return
    closed = true
    if (!reading) calls.close(handle)
  }
  return {
    close,
    stat() {
      const id = Buffer.alloc(52)
      const times = Buffer.alloc(40)
      if (
        !calls.info(handle, id) ||
        !calls.basic(handle, 0, times, times.length) ||
        id.readUInt32LE(0) & 0x10
      )
        throw Error('No material file')
      const pair = (at: number) =>
        BigInt(id.readUInt32LE(at)) * 0x100000000n + BigInt(id.readUInt32LE(at + 4))
      const nanos = (at: number) => (times.readBigInt64LE(at) - 116444736000000000n) * 100n
      return {
        dev: BigInt(id.readUInt32LE(28)),
        ino: pair(44),
        size: pair(32),
        mtimeNs: nanos(16),
        ctimeNs: nanos(24)
      }
    },
    rename(target: string) {
      // FILE_RENAME_INFO starts with zero flags and a null, aligned RootDirectory.
      const offset = process.arch === 'ia32' ? 8 : 16
      const name = Buffer.from(path.toNamespacedPath(target), 'utf16le')
      const data = Buffer.alloc(offset + 4 + name.length + 2)
      data.writeUInt32LE(name.length, offset)
      name.copy(data, offset + 4)
      if (!publish || !calls.setInfo(handle, 3, data, data.length))
        throw Error('Material rename failed')
    },
    remove() {
      if (!publish || closed || !calls.setInfo(handle, 4, Buffer.from([1]), 1))
        throw Error('File removal refused')
    },
    seek(start: number) {
      if (start && !calls.seek(handle, start, null, 0)) throw Error('Seek failed')
    },
    async read(length: number) {
      if (closed || reading) throw Error('Reader unavailable')
      const data = Buffer.allocUnsafeSlow(Math.min(256 * 1024, length))
      const count = [0]
      reading = true
      try {
        const ok = await new Promise<boolean>((resolve, reject) => {
          calls.read.async(
            handle,
            data,
            data.length,
            count,
            null,
            (error: Error | null, success: boolean) => (error ? reject(error) : resolve(success))
          )
        })
        if (!ok || !count[0]) throw Error('Short read')
        return data.subarray(0, count[0])
      } finally {
        reading = false
        if (closed) calls.close(handle)
      }
    }
  }
}
// Keep a compared destination stable until the source handle has closed.
// GENERIC_READ, FILE_SHARE_READ, OPEN_REPARSE_POINT, as for takeFile below.
export function holdProof(file: string): (() => void) | null {
  if (process.platform !== 'win32') return null
  const calls = (nativeFiles ??= fileCalls())
  const handle = calls.open(
    path.toNamespacedPath(file),
    0x80000000,
    1,
    null,
    OPEN_EXISTING,
    0x00200000,
    null
  )
  if (Number(handle) === -1) return null
  return () => {
    calls.close(handle)
  }
}
export async function takeFile(
  file: string,
  may: (bytes: Uint8Array | { readonly sha256: string; readonly size: number }) => boolean
): Promise<'removed' | 'kept' | 'busy' | 'gone'> {
  if (process.platform !== 'win32') return 'busy'
  try {
    if (!lstatSync(file).isFile()) return 'busy'
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : 'busy'
  }
  try {
    nativeFiles ??= fileCalls()
  } catch {
    return 'busy'
  }
  const calls = nativeFiles
  // GENERIC_READ | DELETE, FILE_SHARE_READ, OPEN_REPARSE_POINT.
  const handle = calls.open(
    path.toNamespacedPath(file),
    0x80010000,
    1,
    null,
    OPEN_EXISTING,
    0x00200000,
    null
  )
  if (Number(handle) === -1) return 'busy'
  try {
    const info = Buffer.alloc(52)
    if (!calls.info(handle, info) || info.readUInt32LE(0) & 0x10 || !lstatSync(file).isFile())
      return 'busy'
    const size = info.readUInt32LE(32) * 2 ** 32 + info.readUInt32LE(36)
    if (!Number.isSafeInteger(size)) return 'busy'
    const large = size > 64 * 1024 * 1024
    const buffer = Buffer.alloc(large ? 1024 * 1024 : size)
    const hash = createHash('sha256')
    let offset = 0
    while (offset < size) {
      const count = [0]
      const chunk = large ? buffer : buffer.subarray(offset)
      if (
        !calls.read(handle, chunk, Math.min(chunk.length, size - offset), count, null) ||
        !count[0]
      )
        return 'busy'
      if (large) hash.update(chunk.subarray(0, count[0]))
      offset += count[0]
    }
    if (!may(large ? { sha256: hash.digest('hex'), size } : buffer)) return 'kept'
    // FileDispositionInfo
    return calls.setInfo(handle, 4, Buffer.from([1]), 1) ? 'removed' : 'busy'
  } finally {
    calls.close(handle)
  }
}

// Suppress automatic last-access updates on this handle only. Never restore
// timestamps by path, which would change the metadata of a replacement.
export function readMarker(file: string) {
  const calls = (nativeFiles ??= fileCalls())
  const handle = calls.open(
    path.toNamespacedPath(file),
    0x80000100,
    SHARE_ALL,
    null,
    OPEN_EXISTING,
    0x00200000,
    null
  )
  if (Number(handle) === -1) throw Error('Marker unavailable')
  try {
    if (!calls.noAccessTime(handle, null, Buffer.alloc(8, 255), null))
      throw Error('Cannot suppress access time')
    const buffer = Buffer.alloc(4096)
    const count = [0]
    if (!calls.read(handle, buffer, buffer.length, count, null) || count[0] === buffer.length)
      throw Error('Incomplete marker')
    return buffer.subarray(0, count[0]).toString()
  } finally {
    calls.close(handle)
  }
}
