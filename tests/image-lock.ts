import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
// Windows: the other process really denies sharing. Opening the same file proves the lock.
// A POSIX descriptor cannot deny other opens, so these cases run on Windows.
export async function locked(file: string, run: () => Promise<void>) {
  assert.ok(existsSync(file))
  const child = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$stream=[System.IO.File]::Open($env:TEST_LOCK_IMAGE,'Open','Read','None'); try { [Console]::WriteLine('held'); [Console]::ReadLine() } finally { $stream.Dispose() }"
    ],
    { windowsHide: true, env: { ...process.env, TEST_LOCK_IMAGE: file } }
  )
  let said = ''
  child.stdout.on('data', (s) => (said += String(s)))
  child.stderr.on('data', (s) => (said += String(s)))
  const ended = new Promise<void>((resolve) => child.once('close', () => resolve()))
  try {
    const end = Date.now() + 15000
    while (!said.includes('held') && child.exitCode === null && Date.now() < end) await wait(30)
    assert.ok(said.includes('held'), said)
    await assert.rejects(readFile(file), /EBUSY|EACCES|EPERM/)
    await run()
  } finally {
    child.stdin.end('release\n')
    await ended
  }
}
