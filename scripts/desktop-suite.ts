import type { ChildProcess } from 'node:child_process'
import { availableParallelism, freemem } from 'node:os'

export function defaultDesktopJobs(
  threads = availableParallelism(),
  freeBytes = freemem()
): number {
  return Math.max(1, Math.min(Math.floor(threads / 8), Math.floor(freeBytes / (2 * 1024 ** 3))))
}

export function selectDesktopGroups(
  args: readonly string[],
  groups: Readonly<Record<string, { seconds: number }>>,
  focused = false
): { names: string[]; direct: boolean; jobs: number | undefined } {
  const names = Object.keys(groups).sort((a, b) => groups[b].seconds - groups[a].seconds)
  const selectors: string[] = []
  let jobs: number | undefined
  for (const arg of args) {
    if (!arg.startsWith('--jobs=')) {
      selectors.push(arg)
      continue
    }
    if (jobs !== undefined) throw new Error('Use --jobs only once')
    const value = arg.slice('--jobs='.length)
    jobs = Number(value)
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(jobs) || jobs < 1)
      throw new Error('--jobs requires a positive integer')
  }
  const selected = /^--([a-z0-9-]+)-only$/.exec(selectors[0] ?? '')?.[1]
  const direct = selected !== undefined && Object.hasOwn(groups, selected)
  if (selectors.length === 1 && direct) {
    if (jobs !== undefined) throw new Error('--jobs cannot be used with a single desktop group')
    return { names: [selected], direct, jobs }
  }

  const matches = selected ? names.filter((name) => name.startsWith(`${selected}-`)) : []
  if (selectors.length === 0 && !focused) return { names, direct, jobs }
  if (selectors.length === 1 && matches.length) return { names: matches, direct, jobs }

  const choices = new Set(names)
  for (const name of names) {
    for (const [index, character] of [...name].entries()) {
      if (character === '-') choices.add(name.slice(0, index))
    }
  }
  throw new Error(
    'Choose one desktop group: ' + [...choices].map((name) => `--${name}-only`).join(', ')
  )
}

type DesktopResult = {
  name: string
  code: number | null
  signal: NodeJS.Signals | null
  error: string | null
  seconds: number
}

function passed(result: DesktopResult | undefined): boolean {
  return result?.code === 0 && result.signal === null && result.error === null
}

async function runGroup(
  name: string,
  start: (name: string) => ChildProcess,
  log: (line: string) => void
): Promise<DesktopResult> {
  log(`START desktop ${name}`)
  const began = performance.now()
  let output = ''
  let code: number | null = null
  let signal: NodeJS.Signals | null = null
  let error: string | null = null
  try {
    const child = start(name)
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding('utf8').on('data', (chunk: string) => (output += chunk))
    }
    // Close comes after the streams have drained, including when spawn reports an error.
    const ended = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        child.on('error', (failure) => (error = failure.message))
        child.once('close', (code, signal) => resolve({ code, signal }))
      }
    )
    code = ended.code
    signal = ended.signal
  } catch (failure) {
    error = failure instanceof Error ? failure.message : String(failure)
  }
  const result = { name, code, signal, error, seconds: (performance.now() - began) / 1000 }
  if (output) log(output.replace(/\r?\n$/, ''))
  const status = passed(result) ? 'passed' : `FAILED (${error ?? signal ?? `exit ${code}`})`
  log(`END desktop ${name} ${status} in ${result.seconds.toFixed(1)} s`)
  return result
}

export async function runDesktopSuite(
  names: readonly string[],
  jobs: number,
  start: (name: string) => ChildProcess,
  log = console.log
): Promise<{ results: DesktopResult[]; exitCode: 0 | 1 }> {
  if (!Number.isSafeInteger(jobs) || jobs < 1) throw new Error('jobs must be a positive integer')
  const began = performance.now()
  const completed: (DesktopResult | undefined)[] = new Array(names.length)
  let next = 0
  async function worker() {
    while (next < names.length) {
      const index = next++
      completed[index] = await runGroup(names[index], start, log)
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs, names.length) }, worker))

  const results = completed.filter((result) => result !== undefined)
  const failed = names.filter((_name, index) => !passed(completed[index]))
  const width = Math.max('Group'.length, ...names.map((name) => name.length))
  const table = names.map((name, index) => {
    const result = completed[index]
    const status = passed(result) ? 'passed' : 'FAILED'
    return `${name.padEnd(width)}  ${status}  ${result?.seconds.toFixed(1) ?? '-'}`
  })
  log(['', 'Desktop groups', `${'Group'.padEnd(width)}  Status  Seconds`, ...table].join('\n'))
  if (results.length !== names.length) log(`Results received: ${results.length} of ${names.length}`)
  if (failed.length) log(`Failed groups: ${failed.join(', ')}`)
  log(`Total desktop suite time: ${((performance.now() - began) / 1000).toFixed(1)} s`)
  return { results, exitCode: results.length === names.length && failed.length === 0 ? 0 : 1 }
}
