import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

// The notes of a release (docs/architecture/release.md, "Packing and a release", 9): their command
// never starts the setup where anything is called LingoCraftProgram, because Squirrel can empty a
// folder of that name before anything of ours runs. The command is run for real, in a folder of
// the test, with a harmless program under the name of the setup and with a folder of the test as
// LOCALAPPDATA: the real one is never handed to it.

const run = promisify(execFile)
const script = pathToFileURL(path.resolve('scripts/release/notes.mjs')).href
const version = '0.2.0'
const setup = `Lingo-Craft-Setup-${version}.exe`
const programName = 'LingoCraftProgram'

const windows = process.env.SystemRoot ?? ''
const compiler = path.join(windows, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
const icacls = path.join(windows, 'System32/icacls.exe')

// PowerShell 7 is no part of Windows, so it is taken where it is there.
function newerShell(): string | null {
  const found = spawnSync(
    'pwsh.exe',
    ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'],
    { encoding: 'utf8', windowsHide: true, timeout: 60_000 }
  )
  return found.status === 0 && Number(found.stdout.trim()) >= 7 ? 'pwsh.exe' : null
}
const shells: [string, string | null][] = [
  ['Windows PowerShell 5.1', path.join(windows, 'System32/WindowsPowerShell/v1.0/powershell.exe')],
  ['PowerShell 7', process.platform === 'win32' ? newerShell() : null]
]

async function textOf(): Promise<string> {
  const { notes } = await import(script)
  assert.equal(typeof notes, 'function')
  const text = notes(version)
  assert.equal(typeof text, 'string')
  return text
}

function blockOf(text: string): string {
  const blocks = [...text.matchAll(/^```powershell[ \t]*\r?\n([^]*?)\r?\n```[ \t]*$/gm)]
  assert.equal(blocks.length, 1, 'exactly one block of PowerShell')
  return blocks[0][1]
}

test('the notes hold one command, which names the setup of the version, and no other way to start it', async () => {
  const text = await textOf()
  const block = blockOf(text)
  assert.ok(block.includes(setup), 'the command names ' + setup)
  const versions = [...text.matchAll(/Lingo-Craft-Setup-([^\s`"')]+)\.exe/g)]
  assert.ok(
    versions.every(([, of]) => of === version),
    'no setup of another version'
  )
  assert.equal(text.split('```').length, 3, 'no other block of code, whatever its language')
})

test('the notes say that Lingo Craft is closed first, and that the setup is not signed', async () => {
  const text = await textOf()
  assert.match(text, /\bclosed?\b/i)
  assert.match(text, /\b(not signed|unsigned)\b/i)
})

// A setup that does nothing but leave a mark beside itself. Without a window, as the real one it is
// no program of the console, and PowerShell does not wait for it by itself.
const harmless = `
using System;
using System.IO;
static class Program {
  static void Main() {
    File.AppendAllText(
      Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "started.txt"), "started\\n");
  }
}
`

// Runs the command in two ways: as a whole, and as a console takes what is pasted into it, where
// each statement runs as soon as its last line is there and one that has failed does not hold up the
// next. It ends after every setup that was started, so that the mark is there or never comes.
const driver = `
param([string] $TestWay)
$testBlock = [IO.File]::ReadAllText($env:LINGO_CRAFT_TEST_BLOCK)
$testLines = if ($TestWay -eq 'whole') { $testBlock } else { $testBlock -split '\\r?\\n' }
$testPending = ''
try {
  foreach ($testLine in $testLines) {
    $testPending += $testLine + "\`n"
    $testTokens = $null
    $testErrors = $null
    $null = [Management.Automation.Language.Parser]::ParseInput(
      $testPending, [ref] $testTokens, [ref] $testErrors)
    if (@($testErrors | Where-Object { $_.IncompleteInput }).Count -gt 0) { continue }
    $testPiece = $testPending
    $testPending = ''
    try { . ([scriptblock]::Create($testPiece)) | Out-Default } catch { Write-Host "$_" }
  }
  if ($testPending) { Write-Host 'THE COMMAND IS NOT COMPLETE' }
  Write-Host 'THE WINDOW IS STILL OPEN'
} finally {
  while (Get-Process -Name $env:LINGO_CRAFT_TEST_SETUP -ErrorAction SilentlyContinue) {
    Start-Sleep -Milliseconds 50
  }
}
`
const stillOpen = 'THE WINDOW IS STILL OPEN'

interface Place {
  root: string // of this case
  local: string // LOCALAPPDATA
}
interface Case {
  name: string
  starts: boolean
  says?: RegExp
  folder?: string // the name of the folder that is LOCALAPPDATA
  prepare(place: Place): Promise<unknown>
  unset?: boolean // LOCALAPPDATA has no value
  after?(place: Place): Promise<unknown> // always, also when the case has failed
}

const programIn = ({ local }: Place) => path.join(local, programName)
async function hide(file: string) {
  await run(path.join(windows, 'System32/attrib.exe'), ['+h', file], { windowsHide: true })
}

const cases: Case[] = [
  { name: 'nothing is there', starts: true, prepare: async () => {} },
  {
    name: 'only others with a similar name are there',
    starts: true,
    async prepare({ local }) {
      await mkdir(path.join(local, programName + '2'))
      await mkdir(path.join(local, 'Lingo Craft', programName), { recursive: true })
      await writeFile(path.join(local, programName + '.txt'), 'a neighbour')
    }
  },
  {
    name: 'a folder with a file is there',
    starts: false,
    async prepare(place) {
      await mkdir(programIn(place))
      await writeFile(path.join(programIn(place), 'only copy.txt'), 'of the user')
    }
  },
  {
    name: 'an empty folder is there',
    starts: false,
    prepare: (place) => mkdir(programIn(place))
  },
  {
    name: 'a folder in other letters is there',
    starts: false,
    prepare: ({ local }) => mkdir(path.join(local, programName.toLowerCase()))
  },
  {
    name: 'a hidden folder is there',
    starts: false,
    async prepare(place) {
      await mkdir(programIn(place))
      await hide(programIn(place))
    }
  },
  {
    name: 'a file is there',
    starts: false,
    prepare: (place) => writeFile(programIn(place), 'of the user')
  },
  {
    name: 'a hidden file is there',
    starts: false,
    async prepare(place) {
      await writeFile(programIn(place), 'of the user')
      await hide(programIn(place))
    }
  },
  {
    name: 'a link that leads nowhere is there',
    starts: false,
    async prepare(place) {
      await symlink(path.join(place.root, 'nowhere'), programIn(place), 'junction')
      assert.ok((await lstat(programIn(place))).isSymbolicLink())
      assert.ok(!existsSync(programIn(place)), 'it leads nowhere')
    }
  },
  {
    name: 'a folder is there and LOCALAPPDATA has brackets in its name',
    starts: false,
    folder: 'Local [1]',
    prepare: (place) => mkdir(programIn(place))
  },
  {
    name: 'LOCALAPPDATA is not there',
    starts: false,
    says: /\S/,
    prepare: ({ local }) => rm(local, { recursive: true }),
    async after({ local }) {
      assert.ok(!existsSync(local), 'it was not there to the end')
    }
  },
  {
    name: 'LOCALAPPDATA has no value',
    starts: false,
    says: /\S/,
    unset: true,
    prepare: async () => {}
  },
  {
    name: 'a folder is there and LOCALAPPDATA cannot be listed',
    starts: false,
    says: /\S/,
    async prepare(place) {
      await mkdir(programIn(place))
      // Everyone, by its number, because its name is another one in each language of Windows.
      await run(icacls, [place.local, '/deny', '*S-1-1-0:(RD)'], { windowsHide: true })
      await assert.rejects(readdir(place.local), 'Windows refuses the list')
    },
    after: ({ local }) => run(icacls, [local, '/reset'], { windowsHide: true })
  }
]

const missing =
  (process.platform !== 'win32' && 'the setup is for Windows') ||
  (!existsSync(compiler) && 'the C# compiler of Windows is not here')

test('the command of the notes, run for real', { skip: missing, concurrency: 4 }, async (t) => {
  const block = blockOf(await textOf())
  const top = await mkdtemp(path.join(tmpdir(), 'lingo-craft-release-notes-'))
  try {
    await writeFile(path.join(top, 'setup.cs'), harmless)
    await run(
      compiler,
      ['/nologo', '/target:winexe', '/platform:x64', '/out:setup.exe', 'setup.cs'],
      { cwd: top, windowsHide: true, timeout: 60_000 }
    )
    await writeFile(path.join(top, 'block.txt'), block)
    await writeFile(path.join(top, 'driver.ps1'), driver)

    async function check(shell: string, way: string, one: Case) {
      const root = await mkdtemp(path.join(top, 'case-'))
      const place = { root, local: path.join(root, one.folder ?? 'Local') }
      const downloads = path.join(root, 'the downloads')
      await mkdir(place.local)
      await mkdir(downloads)
      await copyFile(path.join(top, 'setup.exe'), path.join(downloads, setup))
      try {
        await one.prepare(place)
        // PSModulePath is that of the shell above, whose modules the other version cannot load.
        const given = Object.entries(process.env).filter(
          ([name]) => !['LOCALAPPDATA', 'PSMODULEPATH'].includes(name.toUpperCase())
        )
        const { stdout, stderr } = await run(
          shell,
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            path.join(top, 'driver.ps1'),
            way
          ],
          {
            cwd: downloads,
            windowsHide: true,
            timeout: 120_000,
            env: {
              ...Object.fromEntries(given),
              ...(one.unset ? {} : { LOCALAPPDATA: place.local }),
              PSModuleAnalysisCachePath: path.join(root, 'modules'),
              LINGO_CRAFT_TEST_BLOCK: path.join(top, 'block.txt'),
              LINGO_CRAFT_TEST_SETUP: path.parse(setup).name
            }
          }
        )
        const said = stdout + stderr
        const mark = path.join(downloads, 'started.txt')
        const started = existsSync(mark) ? await readFile(mark, 'utf8') : ''
        assert.equal(started, one.starts ? 'started\n' : '', said)
        assert.ok(!said.includes('THE COMMAND IS NOT COMPLETE'), said)
        if (!one.starts) {
          assert.ok(said.includes(stillOpen), 'the reason can be read: ' + said)
          assert.match(said.replace(stillOpen, ''), one.says ?? /LingoCraftProgram/i, 'it says why')
        }
      } finally {
        await one.after?.(place)
      }
    }

    const all: Promise<void>[] = []
    for (const [name, shell] of shells) {
      const skip = !shell && name + ' is not here'
      for (const way of ['whole', 'line by line']) {
        for (const one of cases) {
          const what = `${name}, ${way}: ${one.name}: ${one.starts ? 'started' : 'not started'}`
          all.push(t.test(what, { skip }, () => check(shell!, way, one)))
        }
      }
    }
    await Promise.all(all)
  } finally {
    // An ended program can be held by a scanner for a moment. A link goes without its target.
    await rm(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
})
