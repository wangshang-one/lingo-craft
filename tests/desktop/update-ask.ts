import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { childRun, inTemp, redirect, releasesPath, send, serve, until } from '../update-fixture'
import { launchDesktop, runTrial, stageDesktop, trialApp } from './update-desktop-fixture'

// npm exec -- tsx tests/desktop/update-ask.ts
async function inElectron() {
  const settings = JSON.parse(process.env.LINGO_CRAFT_UPDATE_TEST!)
  const app = trialApp(settings)
  const { net, session } = await import('electron')
  await app.whenReady()
  const { ask } = await import('../../src/main/update/ask')
  const origin = settings.origin as string

  const redirectReply = await ask(origin + '/redirect', new AbortController().signal)
  assert.equal(redirectReply.status, 302)
  assert.equal(redirectReply.location, origin + '/redirect-target?sig=local')
  for await (const _ of redirectReply.body) assert.fail('the fixture redirect has no body')
  console.log('B7 Electron ask returns the redirect to its caller')

  // Put a server-issued cookie into the actual Electron session independently of ask.
  await new Promise<void>((resolve, reject) => {
    const request = net.request({ url: origin + '/set-cookie', useSessionCookies: true })
    request.on('error', reject)
    request.on('response', (response) => {
      response.on('data', () => {})
      response.on('error', reject)
      response.on('end', resolve)
    })
    request.end()
  })
  const cookies = await session.defaultSession.cookies.get({ url: origin, name: 'trial' })
  assert.equal(cookies[0]?.value, 'present', 'the Electron session has a matching cookie')
  const cookieReply = await ask(origin + '/probe-cookie', new AbortController().signal)
  assert.equal(cookieReply.status, 200)
  for await (const _ of cookieReply.body) {
    /* drain */
  }
  console.log('B7 Electron ask does not send the session cookie')

  const stop = new AbortController()
  const stalled = await ask(origin + '/stalled', stop.signal)
  assert.equal(stalled.status, 200)
  const reader: AsyncIterator<Uint8Array> = stalled.body[Symbol.asyncIterator]()
  const first = await reader.next()
  assert.ok(!first.done && first.value.length > 0, 'the body began before abort')
  const waiting = (async () => {
    // An abort may still deliver bytes which were already buffered. The server
    // stays open, so reaching EOF or a rejection requires the request to abort.
    try {
      for (let next = await reader.next(); !next.done; next = await reader.next()) {
        // Drain any buffered bytes.
      }
    } catch {
      // A body iterator may report cancellation as a rejection.
    }
  })()
  assert.equal(
    await Promise.race([waiting.then(() => 'ended'), delay(100, 'pending')]),
    'pending',
    'reading is still waiting for bytes immediately before the abort'
  )
  stop.abort()
  await waiting
  console.log('B7 Electron ask aborts a body that is still arriving')

  await assert.rejects(ask(settings.refused, new AbortController().signal))
  console.log('B7 Electron ask rejects a refused connection')
  writeFileSync(settings.completed, '', { flag: 'wx' })
  app.quit()
}

async function withRefusedPort(run: (address: string) => Promise<void>) {
  // Bind exclusively without listening, so connects are refused and the address stays reserved.
  const holder = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
    $ErrorActionPreference = 'Stop'
    $socket = [Net.Sockets.Socket]::new([Net.Sockets.AddressFamily]::InterNetwork,
      [Net.Sockets.SocketType]::Stream, [Net.Sockets.ProtocolType]::Tcp)
    try {
      $socket.ExclusiveAddressUse = $true
      $socket.Bind([Net.IPEndPoint]::new([Net.IPAddress]::Loopback, 0))
      [Console]::WriteLine($socket.LocalEndPoint.Port)
      $null = [Console]::ReadLine()
    } finally { $socket.Dispose() }
  `
    ],
    { stdio: 'pipe', windowsHide: true }
  )
  const process = childRun(holder)
  holder.stdin.on('error', () => {})
  let port: string | undefined
  try {
    await until('the bound, non-listening socket did not report a port', () => {
      assert.ok(process.alive(), process.output())
      port = process
        .stdout()
        .split(/\r?\n/)
        .slice(0, -1)
        .find((line) => /^\d+$/.test(line))
      return port !== undefined
    })
    await run('http://127.0.0.1:' + port + '/closed')
    assert.ok(process.alive(), 'the port remained reserved through the connection attempt')
    holder.stdin.end('\n')
    await until('the port holder did not leave', () => !process.alive())
    await process.success()
  } finally {
    await process.kill()
  }
}

async function runner() {
  await inTemp(async (root) => {
    const entry = await stageDesktop(root, 'update-ask.ts', false)
    const completed = path.join(root, 'completed.txt')
    let probedCookie = false
    let cookieReceived: string | undefined
    await serve(
      (url, response, origin) => {
        if (url === '/redirect') redirect(response, origin + '/redirect-target?sig=local')
        else if (url === '/set-cookie') {
          response.setHeader('set-cookie', 'trial=present; Path=/; HttpOnly')
          send(response, 'seeded')
        } else if (url === '/probe-cookie') {
          probedCookie = true
          cookieReceived = response.req.headers.cookie
          send(response, 'checked')
        } else if (url === '/stalled') {
          response.writeHead(200, { 'content-length': 512 * 1024 })
          response.write(Buffer.alloc(128 * 1024, 65))
        } else send(response, 'following the redirect was forbidden')
      },
      async (feed, requests) => {
        await withRefusedPort(async (refused) => {
          const child = await launchDesktop(path.join(root, 'electron'), entry, {
            origin: feed.slice(0, -releasesPath.length),
            refused,
            completed
          })
          try {
            await child.finish('Electron request probe did not end')
            assert.ok(existsSync(completed), 'Electron ended before the checks: ' + child.output())
            assert.deepEqual(requests, ['/redirect', '/set-cookie', '/probe-cookie', '/stalled'])
            assert.ok(probedCookie)
            assert.equal(cookieReceived, undefined)
            process.stdout.write(child.output())
          } finally {
            await child.dispose()
          }
        })
      }
    )
  })
}

runTrial(inElectron, runner)
