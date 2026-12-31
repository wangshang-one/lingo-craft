import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'
import { defaultDesktopJobs, runDesktopSuite, selectDesktopGroups } from '../scripts/desktop-suite'

const groups = {
  library: { seconds: 48 },
  'folder-pages-texts': { seconds: 65 },
  'folder-pages-review': { seconds: 57 },
  'folder-drive': { seconds: 163 },
  words: { seconds: 167 }
}

function node(source: string, ipc = false): ChildProcess {
  return spawn(process.execPath, ['-e', source], {
    stdio: ipc ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  })
}

test('R1: nonzero codes fail the suite and the remaining groups still run', async () => {
  const codes = { first: 0, failed: 1, otherCode: 7, last: 0 } as const
  const output: string[] = []
  const { exitCode, results } = await runDesktopSuite(
    Object.keys(codes),
    1,
    (name) => node(`process.exit(${codes[name as keyof typeof codes]})`),
    (line) => output.push(line)
  )
  assert.equal(exitCode, 1)
  assert.deepEqual(
    results.map(({ name, code }) => [name, code]),
    Object.entries(codes)
  )
  assert.match(output.join('\n'), /Failed groups: failed, otherCode/)
})

test('R2: an unstartable or signalled program fails the suite', async () => {
  const { exitCode, results } = await runDesktopSuite(
    ['missing', 'signalled'],
    2,
    (name) => {
      if (name === 'missing')
        return spawn(`${process.execPath}.missing-desktop-suite-test`, [], { windowsHide: true })
      const child = node(
        process.platform === 'win32' ? 'setInterval(() => {}, 100)' : 'process.kill(process.pid)'
      )
      if (process.platform === 'win32') child.once('spawn', () => child.kill())
      return child
    },
    () => {}
  )
  assert.equal(exitCode, 1)
  assert.match(results[0].error ?? '', /ENOENT/)
  assert.equal(results[1].code, null)
  assert.equal(results[1].signal, 'SIGTERM')
})

test('R2: a synchronous start error also fails the suite', async () => {
  const { exitCode, results } = await runDesktopSuite(
    ['bad-start'],
    1,
    () => {
      throw new Error('start failed')
    },
    () => {}
  )
  assert.equal(exitCode, 1)
  assert.equal(results[0].error, 'start failed')
})

test('R3 and R4: all table keys start once and fill the available slots', async () => {
  const table = { ...groups, added: { seconds: 80 } }
  const { names, jobs } = selectDesktopGroups(['--jobs=2'], table)
  const started: string[] = []
  let active = 0
  let peak = 0
  const { exitCode, results } = await runDesktopSuite(
    names,
    jobs!,
    (name) => {
      started.push(name)
      peak = Math.max(peak, ++active)
      const child = node('')
      child.once('close', () => active--)
      return child
    },
    () => {}
  )
  assert.equal(exitCode, 0)
  assert.deepEqual(started, names)
  assert.deepEqual([...started].sort(), Object.keys(table).sort())
  assert.deepEqual(
    results.map(({ name }) => name),
    names
  )
  assert.equal(peak, 2)
  assert.equal(active, 0)
})

test(
  'R5: alternating writes from two programs are printed in whole groups',
  { timeout: 5000 },
  async (t) => {
    const children: ChildProcess[] = []
    t.after(() => {
      for (const child of children) if (child.exitCode === null) child.kill()
    })
    const output: string[] = []
    const run = runDesktopSuite(
      ['a', 'b'],
      2,
      (name) => {
        const child = node(
          `process.on('message', (step) => {
          if (step === 'end') process.disconnect()
          else process[step === 1 ? 'stdout' : 'stderr'].write('${name}' + step + '\\n')
        })`,
          true
        )
        children.push(child)
        return child
      },
      (line) => output.push(line)
    )
    try {
      assert.equal(children.length, 2)
      for (const step of [1, 2]) {
        for (const child of children) {
          const written = once((step === 1 ? child.stdout : child.stderr)!, 'data')
          child.send(step)
          await written
        }
      }
      assert.ok(!output.some((line) => /[ab][12]/.test(line)))
    } finally {
      for (const child of children) if (child.connected) child.send('end')
    }
    assert.equal((await run).exitCode, 0)
    assert.deepEqual(output.filter((line) => /[ab][12]/.test(line)).sort(), ['a1\na2', 'b1\nb2'])
  }
)

test('R5: all output is kept when a group exits with 1 or is terminated', async () => {
  const repeatedLine = 'output before failure\n'
  const lineCount = 65_536
  const lastLine = 'last line before exit'
  const beforeSignal = 'first line before signal\nlast line before signal'
  const output: string[] = []
  const { exitCode, results } = await runDesktopSuite(
    ['failed', 'signalled'],
    2,
    (name) => {
      if (name === 'failed')
        return node(`
          process.stdout.write(${JSON.stringify(repeatedLine)}.repeat(${lineCount}) + '${lastLine}\\n')
          process.exitCode = 1
        `)
      const child = node(`
        require('node:fs').writeSync(2, ${JSON.stringify(beforeSignal + '\n')})
        setTimeout(() => process.exit(9), 5000)
      `)
      child.stderr!.once('data', () => child.kill())
      return child
    },
    (line) => output.push(line)
  )
  assert.equal(exitCode, 1)
  assert.equal(results[0].code, 1)
  assert.equal(results[1].signal, 'SIGTERM')
  assert.ok(output.includes(repeatedLine.repeat(lineCount) + lastLine), 'complete failure output')
  assert.ok(output.includes(beforeSignal), 'complete output before the signal')
})

test('R6: select the suite, one group or a prefix and reject invalid choices', () => {
  assert.deepEqual(selectDesktopGroups([], groups), {
    names: ['words', 'folder-drive', 'folder-pages-texts', 'folder-pages-review', 'library'],
    direct: false,
    jobs: undefined
  })
  assert.deepEqual(selectDesktopGroups(['--library-only'], groups), {
    names: ['library'],
    direct: true,
    jobs: undefined
  })
  assert.deepEqual(
    selectDesktopGroups(['--folder-pages-texts-only'], {
      ...groups,
      'folder-pages-texts-extra': { seconds: 30 }
    }).names,
    ['folder-pages-texts']
  )
  assert.deepEqual(selectDesktopGroups(['--folder-pages-only', '--jobs=2'], groups), {
    names: ['folder-pages-texts', 'folder-pages-review'],
    direct: false,
    jobs: 2
  })
  assert.deepEqual(selectDesktopGroups(['--folder-only'], groups).names, [
    'folder-drive',
    'folder-pages-texts',
    'folder-pages-review'
  ])
  assert.throws(() => selectDesktopGroups(['--fol-only'], groups), /Choose one desktop group/)
  assert.throws(() => selectDesktopGroups(['--folder-drive-only', '--words-only'], groups), {
    message: /Choose one desktop group: .*--folder-only.*--folder-pages-only/
  })
  assert.throws(() => selectDesktopGroups([], groups, true), /Choose one desktop group/)
  assert.throws(
    () => selectDesktopGroups(['--library-only', '--jobs=2'], groups),
    /--jobs cannot be used with a single desktop group/
  )
  for (const jobs of ['0', '-1', '1.5', 'Infinity', '9007199254740992', ''])
    assert.throws(() => selectDesktopGroups([`--jobs=${jobs}`], groups), /positive integer/)
  assert.throws(() => selectDesktopGroups(['--jobs=1', '--jobs=2'], groups), /once/)
})

test('default jobs are limited by free memory and available threads', () => {
  const gib = 1024 ** 3
  assert.equal(defaultDesktopJobs(64, 5 * gib), 2)
  assert.equal(defaultDesktopJobs(23, 32 * gib), 2)
  assert.equal(defaultDesktopJobs(4, gib), 1)
})
