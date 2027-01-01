import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { look } from '../src/main/drive/look'
import { judge, windowsDrive } from '../src/main/drive/windows'
import { registerTestDrive, TEST_DRIVE_NAME } from './fixtures/drive-cloud-root'

for (const [inSync, modified, expected] of [
  [true, 0n, 'confirmed'],
  [true, 3n, 'unconfirmed'],
  [false, 0n, 'unconfirmed'],
  [false, 3n, 'unconfirmed']
] as const) {
  test('7: judge with inSync=' + inSync + ' and modified=' + modified, () => {
    assert.equal(judge(inSync, modified), expected)
  })
}

test('7, 10: an unavailable Windows binding has no drive system', () => {
  let attempts = 0
  assert.equal(
    windowsDrive(() => {
      attempts++
      throw new Error('fixture: cldapi.dll did not load')
    }),
    null
  )
  assert.equal(attempts, process.platform === 'win32' ? 1 : 0)
})

test(
  'M19 a registered Windows root with an empty display name keeps its identity',
  {
    skip: process.platform !== 'win32'
  },
  () => {
    const { dev, ino } = statSync(__dirname, { bigint: true })
    // Supply the native replies so the provider's empty name is independent of registration rights.
    const load = () =>
      ({
        load: () => ({
          func: (signature: string) => {
            if (signature.includes('CfGetSyncRootInfoByPath'))
              return (file: string, kind: number, buffer: Buffer) => {
                assert.equal(file, __dirname)
                if (kind === 0) buffer.writeBigUInt64LE(ino)
                else assert.equal(kind, 2) // A successful, zero-filled provider-name reply.
                return 0
              }
            return () => assert.fail('unexpected native call: ' + signature)
          }
        })
      }) as unknown as ReturnType<NonNullable<Parameters<typeof windowsDrive>[0]>>
    const system = windowsDrive(load)
    assert.ok(system)
    assert.deepEqual(system.drive(__dirname), { name: null, place: dev + ':' + ino })
  }
)

test(
  '7: Windows access denied is unknown both for a file and for the whole look',
  {
    skip: process.platform !== 'win32' && 'SKIP: a Windows file ACL is required'
  },
  async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'lingo-drive-denied-'))
    const library = randomUUID()
    const directory = path.join(root, 'Lingo Craft')
    const marker = path.join(directory, 'vault.json')
    const records = path.join(directory, 'learning', 'words')
    const file = path.join(records, `2026-12.${randomUUID()}.jsonl`)
    const options = { encoding: 'utf8', windowsHide: true, timeout: 10_000 } as const
    let registered: Awaited<ReturnType<typeof registerTestDrive>> | undefined
    try {
      mkdirSync(records, { recursive: true })
      writeFileSync(marker, JSON.stringify({ layout: 2, library }))
      writeFileSync(file, '')
      registered = await registerTestDrive(root)
      registered.mark(marker)
      registered.mark(file)
      const system = windowsDrive()
      assert.ok(system)
      const found = look(system, root, library)
      assert.ok(found && found !== 'again')
      assert.equal(found.name, TEST_DRIVE_NAME)
      assert.deepEqual(found.files, [])
      const sid = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], options).match(
        /S-\d+(?:-\d+)+/i
      )?.[0]
      assert.ok(sid, 'the ACL applies only to the current account on our fixture')
      const account = '*' + sid
      let deniedParent = false
      try {
        execFileSync('icacls.exe', [file, '/deny', account + ':(RA)'], options)
        if (registered.canReadAttributes(file)) {
          // The containing directory can still allow a metadata query.
          deniedParent = true
          execFileSync('icacls.exe', [records, '/deny', account + ':(RD,RA)'], options)
        }
        // A content read can succeed with this narrow denial. Ask the kernel
        // for a FILE_READ_ATTRIBUTES handle to check that the failure is real.
        assert.equal(registered.canReadAttributes(file), false)
        assert.equal(system.ask(file), 'unknown', 'an existing inaccessible file has not gone')
        assert.equal(
          look(system, root, library),
          null,
          'an incomplete look cannot confirm the root'
        )
      } finally {
        try {
          if (deniedParent) execFileSync('icacls.exe', [records, '/remove:d', account], options)
        } finally {
          execFileSync('icacls.exe', [file, '/remove:d', account], options)
        }
      }
      assert.equal(registered.canReadAttributes(file), true)
      assert.equal(system.ask(file), 'confirmed', 'removing the test denial restores the same mark')
    } finally {
      try {
        registered?.dispose()
      } finally {
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      }
    }
  }
)

test(
  '7, 12: real Cloud Files marks in a registered temporary root',
  {
    skip: process.platform !== 'win32' && 'SKIP: Windows Cloud Files is required'
  },
  async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'lingo-drive-cf-'))
    const inside = path.join(root, 'provider')
    const other = path.join(root, 'other-provider')
    // The parent stays unregistered for the negative case.
    let registered: Awaited<ReturnType<typeof registerTestDrive>> | undefined
    let otherRegistration: Awaited<ReturnType<typeof registerTestDrive>> | undefined
    try {
      const deep = path.join(inside, 'level-one', 'level-two', 'level-three')
      const otherDeep = path.join(other, 'level-one', 'level-two', 'level-three')
      mkdirSync(deep, { recursive: true })
      mkdirSync(otherDeep, { recursive: true })
      const system = windowsDrive()
      assert.ok(system, 'the real Koffi binding loads on Windows')
      assert.equal(system.drive(root), null)
      registered = await registerTestDrive(inside)
      otherRegistration = await registerTestDrive(other)
      const place = (directory: string) => {
        const { dev, ino } = statSync(directory, { bigint: true })
        return dev + ':' + ino
      }
      const first = { name: TEST_DRIVE_NAME, place: place(inside) }
      const second = { name: TEST_DRIVE_NAME, place: place(other) }
      assert.notEqual(first.place, second.place)
      assert.deepEqual(system.drive(inside), first)
      assert.deepEqual(system.drive(deep), first)
      assert.deepEqual(system.drive(other), second)
      assert.deepEqual(system.drive(otherDeep), second)
      assert.ok(system.online, 'the real Windows binding exposes online status')
      assert.equal(system.ask(path.join(inside, 'gone')), 'gone')
      for (const change of ['append', 'overwrite', 'replace'] as const) {
        const file = path.join(inside, change)
        writeFileSync(file, 'first text')
        assert.equal(system.ask(file), 'unconfirmed', 'a new file has no placeholder mark')
        assert.equal(system.online(file), false, 'the ordinary file has local content')
        registered.mark(file)
        // This fixture converts an existing file and leaves its content resident.
        assert.equal(system.online(file), false, 'the resident placeholder has local content')
        const before = statSync(file, { bigint: true })
        assert.equal(system.ask(file), 'confirmed')
        const after = statSync(file, { bigint: true })
        for (const key of ['size', 'atimeNs', 'mtimeNs', 'ctimeNs', 'birthtimeNs', 'mode'] as const)
          assert.equal(after[key], before[key], key)
        assert.equal(readFileSync(file, 'utf8'), 'first text')
        if (change === 'replace') {
          const replacement = path.join(inside, 'temporary')
          writeFileSync(replacement, 'second text')
          renameSync(replacement, file)
          assert.equal(system.ask(file), 'unconfirmed', 'replacement cannot inherit the mark')
        } else {
          const descriptor = openSync(file, change === 'append' ? 'a' : 'r+')
          try {
            writeFileSync(descriptor, 'NEW')
            fsyncSync(descriptor)
            if (change === 'append') {
              const observed: { inSync: boolean; modified: bigint } = registered.state(file)
              assert.equal(observed.inSync, true, 'the append-only handle leaves the sync mark')
              assert.ok(observed.modified > 0n, 'changed bytes prevent confirmation')
            } else registered.rawMark(file, false)
            assert.equal(system.ask(file), 'unconfirmed', 'the mark is gone even before close')
          } finally {
            closeSync(descriptor)
          }
          assert.equal(system.ask(file), 'unconfirmed')
        }
      }
    } finally {
      try {
        try {
          otherRegistration?.dispose()
        } finally {
          registered?.dispose()
        }
      } finally {
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      }
    }
  }
)
