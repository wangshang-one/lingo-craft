import { execFile, type ChildProcess } from 'node:child_process'

// Ends what a test has started, and nothing else. Windows gives the number of a program that has
// ended to the next one, and that may be a program of the user: so a number alone ends nothing.
// `mark` is a path of this one run, which stands in the command line of its programs. Test-only.
export type Ended = 'ended' | 'gone' | 'stranger'

const run = (file: string, args: readonly string[], env: NodeJS.ProcessEnv = {}) =>
  new Promise<string>((resolve, reject) =>
    execFile(
      file,
      args,
      { windowsHide: true, timeout: 30_000, env: { ...process.env, ...env } },
      (error, out) => (error ? reject(error) : resolve(String(out).trim()))
    )
  )
// The open handle keeps the number from being given away between the look and the end.
const WINDOWS = `$ErrorActionPreference = 'Stop'
try { $p = [Diagnostics.Process]::GetProcessById([int]$env:LINGO_CRAFT_TEST_PID); $null = $p.Handle } catch { 'gone'; exit }
if ($p.HasExited) { 'gone'; exit }
$line = (Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)").CommandLine
if (-not $line -or $line.Replace('/', '\\').IndexOf($env:LINGO_CRAFT_TEST_MARK.Replace('/', '\\'), [StringComparison]::OrdinalIgnoreCase) -lt 0) { if ($p.HasExited) { 'gone' } else { 'stranger' }; exit }
try { $p.Kill() } catch { if (-not $p.HasExited) { throw } }
if (-not $p.WaitForExit(10000)) { throw 'It does not end' }
'ended'`

export async function endOwn(pid: number, mark: string): Promise<Ended> {
  if (!mark) throw new Error('The command line has to be compared with something')
  if (process.platform === 'win32')
    return (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS], {
      LINGO_CRAFT_TEST_PID: String(pid),
      LINGO_CRAFT_TEST_MARK: mark
    })) as Ended
  const line = await run('ps', ['-o', 'command=', '-p', String(pid)]).catch(() => '')
  if (!line) return 'gone'
  if (!line.includes(mark)) return 'stranger'
  process.kill(pid, 'SIGKILL')
  return 'ended'
}

// A child that has not ended is still ours: Node holds it, not its number.
export async function endChild(child: ChildProcess): Promise<Ended> {
  if (child.exitCode !== null || child.signalCode !== null) return 'gone'
  const over = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  child.kill('SIGKILL')
  await over
  return 'ended'
}

// The programs of this run that a program has started, and those that they have started.
const BELOW = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine
$found = @(); $from = @([int]$env:LINGO_CRAFT_TEST_PID)
while ($from.Count) {
  $next = @($all | Where-Object { $from -contains $_.ParentProcessId -and $found -notcontains $_.ProcessId -and $_.CommandLine -and $_.CommandLine.Replace('/', '\\').IndexOf($env:LINGO_CRAFT_TEST_MARK.Replace('/', '\\'), [StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { [int]$_.ProcessId })
  $found += $next; $from = $next
}
$found -join ' '`
export async function ownBelow(pid: number, mark: string): Promise<number[]> {
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', BELOW], {
    LINGO_CRAFT_TEST_PID: String(pid),
    LINGO_CRAFT_TEST_MARK: mark
  })
  return out.split(' ').filter(Boolean).map(Number)
}
