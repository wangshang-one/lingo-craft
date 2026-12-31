import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import path from 'node:path'

export const TEST_DRIVE_NAME = 'Lingo Craft Drive Test'

// Only callers that own a disposable Windows directory use this fixture.
export async function registerTestDrive(root: string) {
  // The setup is independent of windowsDrive. These calls, policy numbers and the
  // STANDARD_INFO offsets were exercised in the lead's own-root.ps1 and koffi-state.cjs.
  const { array, load, pointer, struct, sizeof } = await import('koffi')
  const cloud = load('cldapi.dll')
  const kernel = load('kernel32.dll')
  const registration = struct({
    size: 'uint32_t',
    provider: 'str16',
    version: 'str16',
    rootIdentity: 'void *',
    rootIdentityLength: 'uint32_t',
    fileIdentity: 'void *',
    fileIdentityLength: 'uint32_t',
    providerId: array('uint8_t', 16)
  })
  const policies = struct({
    size: 'uint32_t',
    hydration: 'uint16_t',
    hydrationModifier: 'uint16_t',
    population: 'uint16_t',
    populationModifier: 'uint16_t',
    inSync: 'uint32_t',
    hardLink: 'uint32_t',
    placeholderManagement: 'uint32_t'
  })
  const register = cloud.func('__stdcall', 'CfRegisterSyncRoot', 'int32_t', [
    'str16',
    pointer(registration),
    pointer(policies),
    'uint32_t'
  ])
  const unregister = cloud.func('int32_t __stdcall CfUnregisterSyncRoot(str16 root)')
  const convert = cloud.func(
    'int32_t __stdcall CfConvertToPlaceholder(intptr_t handle, const uint8_t *identity, uint32_t length, uint32_t flags, void *usn, void *overlapped)'
  )
  const info = cloud.func(
    'int32_t __stdcall CfGetPlaceholderInfo(intptr_t handle, int kind, _Out_ uint8_t *buffer, uint32_t length, _Out_ uint32_t *returned)'
  )
  const syncState = cloud.func(
    'int32_t __stdcall CfSetInSyncState(intptr_t h, int state, uint32_t flags, void *usn)'
  )
  const open = kernel.func(
    'intptr_t __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *security, uint32_t disposition, uint32_t flags, void *templateFile)'
  )
  const close = kernel.func('bool __stdcall CloseHandle(intptr_t handle)')
  function handle(
    file: string,
    access: number,
    flags: number,
    use: (value: number | bigint) => void
  ) {
    const value = open(path.toNamespacedPath(file), access, 7, null, 3, flags, null) as
      number | bigint
    assert.notEqual(Number(value), -1)
    try {
      use(value)
    } finally {
      assert.equal(close(value), true)
    }
  }
  function state(file: string): { inSync: boolean; modified: bigint } {
    let found: { inSync: boolean; modified: bigint } | undefined
    handle(file, 0x80, 0x02300000, (value) => {
      const buffer = Buffer.alloc(8192)
      assert.equal(info(value, 1, buffer, buffer.length, [0]), 0)
      found = { inSync: buffer.readInt32LE(36) !== 0, modified: buffer.readBigInt64LE(16) }
    })
    return found!
  }
  function rawMark(file: string, inSync: boolean) {
    const observed = state(file)
    assert.equal(observed.inSync, inSync)
    if (inSync) assert.equal(observed.modified, 0n)
  }
  function mark(file: string) {
    handle(file, 0xc0000000, 0x02000000, (value) => {
      assert.equal(convert(value, Buffer.from([1]), 1, 1, null, null), 0)
    })
    rawMark(file, true)
  }
  const hr = register(
    root,
    {
      size: sizeof(registration),
      provider: TEST_DRIVE_NAME,
      version: '1',
      rootIdentity: null,
      rootIdentityLength: 0,
      fileIdentity: null,
      fileIdentityLength: 0,
      providerId: randomBytes(16)
    },
    {
      size: sizeof(policies),
      hydration: 1,
      hydrationModifier: 8,
      population: 3,
      populationModifier: 0,
      inSync: 0,
      hardLink: 1,
      placeholderManagement: 0
    },
    0
  )
  assert.equal(hr, 0, 'CfRegisterSyncRoot: 0x' + (hr >>> 0).toString(16))
  return {
    mark,
    rawMark,
    state,
    confirm(file: string) {
      handle(file, 0xc0000000, 0x02000000, (value) => {
        assert.equal(syncState(value, 1, 0, null), 0)
      })
      rawMark(file, true)
    },
    canReadAttributes(file: string) {
      const value = open(path.toNamespacedPath(file), 0x80, 7, null, 3, 0x02300000, null) as
        number | bigint
      if (Number(value) === -1) return false
      assert.equal(close(value), true)
      return true
    },
    dispose() {
      assert.equal(unregister(root), 0, 'CfUnregisterSyncRoot')
    }
  }
}
