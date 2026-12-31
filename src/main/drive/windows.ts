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
      return { name: name || null }
    },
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
