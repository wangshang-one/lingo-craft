import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { bodyOf, put } from './folder-support'
import { answered, bytes, type DesktopTask, type Said } from './folder-app-desktop'
import { hash } from '../src/main/attachments/files'
import { PNG, imagesOf } from './folder-app-images'
import {
  namesIn,
  printOfFolder,
  query,
  say,
  watch,
  withLibrary,
  withProgram,
  within,
  type Program
} from './folder-app-support'
import { dictionariesOf } from './folder-app-dictionaries'
import { wav } from './folder-app-wav'

// One folder (0136), package 1b: what only the main process puts together, seen from outside in
// a process of its own (folder-app-desktop.ts): that the closing asks the services too (decision
// 8 step 1), that no path
// goes to what writes while the first choice waits (decisions 5 and 13).

async function desktop(program: Program, task: Omit<DesktopTask, 'userData'>, bound = 40_000) {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', path.join('tests', 'folder-app-desktop.ts')],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
  )
  child.stdin.end(JSON.stringify({ userData: program.userData, ...task }))
  let out = ''
  let errors = ''
  child.stdout.on('data', (data) => (out += String(data)))
  child.stderr.on('data', (data) => (errors += String(data)))
  const over = watch(new Promise<void>((resolve) => child.once('close', () => resolve())))
  try {
    await within('The program ends', over.promise, bound)
  } catch (error) {
    throw new Error(`${String(error)}\n${out}\n${errors}`)
  } finally {
    child.kill('SIGKILL')
    await over.promise
  }
  const said = out
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Said)
  assert.ok(said.length, errors)
  if (task.recordingWriteDelay !== undefined)
    assert.equal(
      said.filter((event) => 'at' in event && event.at === 'the recording is ready to be written')
        .length,
      1,
      'the test delayed the write of the recording'
    )
  return {
    events: said,
    // How often the service in the network was asked.
    sent: said.filter((one) => 'at' in one && one.at === 'the service in the network').length,
    ended: said.some((one) => 'at' in one && one.at === 'the end'),
    asked: said.some((one) => 'at' in one && one.at === 'the question'),
    said: (what: string) => said.some((one) => 'at' in one && one.at === what),
    // How many passes over the folder have come to their end.
    passes: said.filter((one) => 'at' in one && one.at === 'the end of a pass').length,
    // When it was said, in milliseconds: an answer by its channel, all else by its name.
    times: (what: string) =>
      said.flatMap((one) => (('at' in one ? one.at : one.answer) === what ? [one.ms!] : [])),
    answer: (channel: string) =>
      said.flatMap((one) => ('answer' in one && one.answer === channel ? [one.value] : []))[0] as
        Record<string, unknown> | undefined
  }
}
const call = (channel: string, ...args: unknown[]) => ({ channel, args, wait: true })
const without = (channel: string, ...args: unknown[]) => ({ channel, args, wait: false })
const AZURE = call('speech:save-credentials', 'azure', {
  key: '0123456789abcdef0123456789abcdef',
  region: 'japaneast'
})

// --- a part that was handed over ----------------------------------------------------------------

const TEXT = '食べる'
const attempt = (id: string) =>
  without('speech:assess', {
    requestId: id,
    text: TEXT,
    language: 'ja-JP',
    audio: bytes(wav())
  })
const attempts = (program: Program, library: string) =>
  query(program.databaseOf(library), 'SELECT id,status FROM speaking_attempts')

test('F6 the program is closed while a recording is on its way to the disk: the attempt is kept', () =>
  withLibrary(async (program, _, library) => {
    await program.close()
    const id = randomUUID()
    const { ended, asked } = await desktop(program, {
      calls: [AZURE, attempt(id)],
      recordingWriteDelay: 1500
    })
    const kept = await attempts(program, library)
    assert.deepEqual(kept, [{ id, status: 'pending' }], 'the attempt is in the database')
    assert.deepEqual([ended, asked], [true, false], 'and the program has ended by itself')
  }))

test('F6 the program is closed while an image for a note is on its way: it is kept', () =>
  withLibrary(async (program, _, library) => {
    await program.close()
    const id = randomUUID()
    const { ended, asked } = await desktop(program, {
      calls: [call('attachments:prepare', id, bytes(PNG)), without('attachments:adopt', id)],
      slow: { 'attachments.register': 1500 }
    })
    const rows = await query(program.databaseOf(library), 'SELECT revision FROM managed_assets')
    assert.deepEqual(rows, [{ revision: hash(PNG) }], 'the image is in the database')
    assert.deepEqual([ended, asked], [true, false])
  }))

test('F6 a recording that needs longer than 5 seconds: the user is asked before the program closes', () =>
  withLibrary(async (program) => {
    await program.close()
    const { ended, asked } = await desktop(program, {
      calls: [AZURE, attempt(randomUUID())],
      recordingWriteDelay: 9000
    })
    assert.deepEqual([ended, asked], [false, true], 'it does not simply end')
  }))

test('F6 an attempt that waits for the service in the network stops no closing, and no closing sends it', () =>
  withLibrary(async (program, _, library) => {
    await program.close()
    const id = randomUUID()
    const first = await desktop(program, { calls: [AZURE, attempt(id)], runFor: 1500 })
    const pending = [{ id, status: 'pending' }]
    assert.deepEqual([first.ended, first.asked, first.sent], [true, false, 1])
    assert.deepEqual(await attempts(program, library), pending)
    // The next program finds it, runs a while and is closed.
    const next = await desktop(program, { calls: [], every: 300, runFor: 1000 })
    assert.deepEqual([next.ended, next.asked, next.sent], [true, false, 0], 'nothing is sent')
    assert.deepEqual(await attempts(program, library), pending)
  }))

// The real database refuses the record of the part, whichever program opens it, and only while
// the closing or the change of the folder waits: what the page handed over takes 1.5 seconds.
interface Refused {
  readonly table: string
  readonly calls: (id: string) => DesktopTask['calls']
  readonly timing: Pick<DesktopTask, 'slow' | 'recordingWriteDelay'>
  readonly channel: string
  readonly rows: (program: Program, library: string) => Promise<unknown[]>
}
const REFUSED: Record<string, Refused> = {
  'an attempt at speaking': {
    table: 'speaking_attempts',
    calls: (id) => [attempt(id)],
    timing: { recordingWriteDelay: 1500 },
    channel: 'speech:assess',
    rows: attempts
  },
  'an image for a note': {
    table: 'managed_assets',
    calls: (id) => [call('attachments:prepare', id, bytes(PNG)), without('attachments:adopt', id)],
    timing: { slow: { 'attachments.register': 1500 } },
    channel: 'attachments:adopt',
    rows: (program, library) => query(program.databaseOf(library), 'SELECT id FROM managed_assets')
  }
}
const newNote = (library: string) =>
  without('notes:save', {
    contractVersion: 1,
    libraryId: library,
    requestId: randomUUID(),
    useCase: 'notes.create',
    useCaseVersion: 1,
    input: { contractVersion: 1, libraryId: library, title: 'danach', bodyJson: bodyOf('weiter') }
  })
for (const [what, { table, calls, timing, channel, rows }] of Object.entries(REFUSED))
  for (const end of ['the closing', 'the change of the folder'] as const)
    test(`F6 ${what} that the database refuses stops ${end}, and the library stays in use`, () =>
      withLibrary(async (program, _, library) => {
        const b = await program.folder('B')
        await program.close()
        const db = new DatabaseSync(program.databaseOf(library))
        db.exec(`CREATE TRIGGER refused BEFORE INSERT ON ${table}
                 BEGIN SELECT RAISE(ABORT, 'refused (test)'); END`)
        db.close()
        const record = await readFile(program.recordFile, 'utf8')
        const id = randomUUID()
        const goOn = [call('folder:status'), { ...newNote(library), wait: true }]
        const { answer, asked, ended, sent } = await desktop(program, {
          library: b,
          ...timing,
          ...(end === 'the closing'
            ? { calls: [AZURE, ...calls(id)], later: goOn }
            : {
                calls: [
                  AZURE,
                  call('folder:look'),
                  ...calls(id),
                  call('folder:choose', answered('folder:look'), 'start'),
                  ...goOn
                ]
              })
        })
        if (end === 'the closing') assert.equal(asked, true, 'the user is asked')
        else assert.equal(answer('folder:choose'), 'not-saved', 'the page hears that it stopped')
        assert.equal(answer(channel)?.ok, false, 'the page keeps what was refused')
        assert.equal(answer('folder:status')?.library, library, 'the library is still open')
        assert.equal(answer('notes:save')?.kind, 'committed', 'and takes the next note')
        assert.equal(sent, 0, 'nothing was sent for it')
        assert.equal(ended, true, 'nothing is left that would stop the next closing')
        assert.equal(await readFile(program.recordFile, 'utf8'), record, 'the choice is the same')
        assert.deepEqual(await rows(program, library), [])
        const notes = await query(program.databaseOf(library), 'SELECT title FROM notes')
        assert.deepEqual(notes, [{ title: 'danach' }])
      }))

// Decision 8.1: "From the beginning of a closing or a change of the folder until it has ended no
// attempt is sent at all, also one whose recording reaches the disk only then: its answer would be
// lost and paid for twice. It is saved and waits; when the closing has stopped, it is sent." A note
// whose record takes its time keeps the closing open beyond the recording, which needs 1.5 seconds.
const both = (id: string, library: string) => [attempt(id), newNote(library)]
// The closing or the change has stopped when the pages take typing again: nothing is sent before
// that, and exactly one request after it.
function sentAfterTheStop(times: (what: string) => number[]) {
  const [resumed] = times('the pages take typing again')
  assert.ok(resumed, 'it has stopped')
  const after = times('the service in the network').map((service) => service - resumed)
  assert.deepEqual(
    [after.filter((ms) => ms <= 0).length, after.filter((ms) => ms > 0).length],
    [0, 1],
    `ms after the pages take typing again: ${after.join(', ') || 'never'}`
  )
}
const pendingOf = (id: string) => [{ id, status: 'pending' }]

test('F6 a recording that reaches the disk during the closing is saved and not sent', () =>
  withLibrary(async (program, _, library) => {
    await program.close()
    const id = randomUUID()
    const { ended, asked, sent } = await desktop(program, {
      calls: [AZURE, ...both(id, library)],
      recordingWriteDelay: 1500,
      slow: { 'notes.submit': 3500 }
    })
    assert.deepEqual([ended, asked], [true, false], 'the closing waits for both')
    assert.deepEqual(await attempts(program, library), pendingOf(id), 'the attempt is saved')
    assert.equal(sent, 0, 'an answer that nobody would hear is not paid for')
  }))

for (const keep of [true, false])
  test(`4a a saved recording stays unsent through the closing question, then the user chooses ${keep ? 'keep editing' : 'discard'}`, () =>
    withLibrary(async (program, _, library) => {
      await program.close()
      const id = randomUUID()
      const { ended, times } = await desktop(program, {
        calls: [AZURE, ...both(id, library)],
        recordingWriteDelay: 1500,
        slow: { 'notes.submit': 7000 },
        questionChoice: { waitMs: 750, response: keep ? 0 : 1 },
        later: keep ? [{ ...newNote(library), wait: true }] : undefined
      })
      assert.equal(ended, true)
      const questions = times('the question')
      const answers = times('the user answers')
      assert.equal(questions.length, 1, 'one closing question')
      assert.equal(answers.length, 1, 'one user answer')
      assert.ok(
        answers[0] - questions[0] >= 700,
        'the question stood open with the recording waiting'
      )
      assert.deepEqual(await attempts(program, library), pendingOf(id), 'the recording was saved')

      const requests = times('the service in the network')
      assert.deepEqual(
        requests.filter((at) => at < answers[0]),
        [],
        `no provider request before the answer (ms relative to the question: ${requests.map((at) => Math.round(at - questions[0])).join(', ')})`
      )
      assert.equal(requests.length, keep ? 1 : 0)
    }))

test('F6 a recording that reaches the disk during a change of the folder is saved and not sent', () =>
  withLibrary(async (program, _, library) => {
    const b = await program.folder('B')
    await program.close()
    const id = randomUUID()
    const { answer, ended, sent } = await desktop(program, {
      library: b,
      recordingWriteDelay: 1500,
      slow: { 'notes.submit': 3500 },
      calls: [
        AZURE,
        call('folder:look'),
        ...both(id, library),
        call('folder:choose', answered('folder:look'), 'start')
      ]
    })
    assert.deepEqual([answer('folder:choose'), ended], ['done', true])
    assert.deepEqual(
      await attempts(program, library),
      pendingOf(id),
      'in the library it was made in'
    )
    assert.equal(sent, 0)
  }))

test('F6 a recording that reaches the disk during a change of the folder that stops: sent once, after it has stopped', () =>
  withLibrary(async (program, _, library) => {
    const b = await program.folder('B')
    await program.close()
    const id = randomUUID()
    const { answer, times } = await desktop(program, {
      library: b,
      recordingWriteDelay: 1500,
      slow: { 'notes.submit': 7000 },
      calls: [
        AZURE,
        call('folder:look'),
        ...both(id, library),
        call('folder:choose', answered('folder:look'), 'start')
      ],
      runFor: 3500
    })
    assert.equal(answer('folder:choose'), 'not-saved', 'the note needs longer than 5 seconds')
    assert.deepEqual(await attempts(program, library), pendingOf(id))
    sentAfterTheStop(times)
  }))

// Decision 7 ends both kinds of full copy. A database snapshot is still due at startup.
test('I10 the main process makes only the database copy and keeps old copies', () =>
  withLibrary(async (p, _, lib) => {
    const { service } = imagesOf(p)
    const id = randomUUID()
    assert.ok((await service.api.prepare(id, PNG)).ok)
    assert.ok((await service.api.adopt(id)).ok)
    await p.close()
    const home = path.dirname(p.databaseOf(lib))
    const old = path.join(
      home,
      'image-backups',
      'lingo-full-20250101T000000Z-12345678',
      'manifest.json'
    )
    await put(old, 'existing copy')
    const result = await desktop(p, { calls: [], every: 300, runFor: 1200 })
    assert.ok(result.ended)
    assert.ok(result.passes >= 1)
    assert.equal(await readFile(old, 'utf8'), 'existing copy')
    assert.equal((await namesIn(path.join(home, 'image-backups'))).length, 1)
    assert.ok(
      (await namesIn(path.join(home, 'backups'))).some((name) =>
        /^(?!before-).*\.sqlite$/.test(name)
      )
    )
  }))

// --- the first choice waits --------------------------------------------------------------------------

test('F8 while the first choice waits the main process shows the material and gives no path to what writes', () =>
  withProgram(async (program) => {
    const a = await program.folder('A')
    await program.start()
    assert.equal(
      await program.app.choose(await program.offered(a, 'start-or-wait'), 'wait'),
      'done'
    )
    await program.again()
    await program.close()
    const file = path.join(program.directory, 'Downloads', '教科書.pdf')
    await put(file, '%PDF-1.7 from outside')
    const there = await printOfFolder(a)
    const { ended, answer } = await desktop(program, {
      file,
      every: 300,
      runFor: 1000,
      calls: [
        call('library:current'),
        call('library:refresh'),
        call('resources:import'),
        call('resources:register', ['講義.pdf']),
        call('dictionary:propose-import')
      ]
    })
    assert.ok(ended)
    assert.match(say(answer('library:current')), /講義\.pdf/, 'the material is seen')
    for (const channel of ['resources:import', 'resources:register'])
      assert.equal(answer(channel)?.ok, false, channel)
    assert.deepEqual(await printOfFolder(a), there, 'nothing is written')
    assert.ok(!existsSync(path.join(program.userData, 'data', 'libraries')), 'and no library made')
  }))

test('I10 neither API offers a manual or a scheduled copy with images', () =>
  withLibrary(async (p) => {
    const { service } = imagesOf(p)
    for (const key of ['backupPlan', 'backup', 'cancelBackup'])
      assert.ok(!(key in service.api), key)
    assert.ok(!('automatic' in service))
  }))

test('I12 the real focus pass closes an open dictionary before the next query', () =>
  withLibrary(async (p, root) => {
    const d = await dictionariesOf(p)
    const id = await d.import()
    await p.sent()
    const css = (await d.files(root)).find((file) => file.endsWith('.css'))
    assert.ok(css)
    await d.stop()
    await p.close()
    const { events: said } = await desktop(p, {
      calls: [
        call('pause', 750),
        call('dictionary:lookup', '甲'),
        call('lose companion', path.join(root, css)),
        call('pause', 2500)
      ]
    })
    const events = said.filter((item) => 'at' in item)
    const opened = events.findIndex(
      (e) => e.at === 'dictionary opened' && 'dictionary' in e && e.dictionary === id
    )
    const missing = events.findIndex((e) => e.at === 'dictionary missing')
    const closed = events.findIndex(
      (e) => e.at === 'dictionary released' && 'dictionary' in e && e.dictionary === id
    )
    const pass = events.findIndex((e) => e.at === 'pass after loss')
    const closing = events.findIndex((e) => e.at === 'the window is closed')
    assert.ok(
      opened >= 0 && opened < missing && missing < pass && pass < closing,
      JSON.stringify(said)
    )
    assert.ok(closed > missing && closed < closing, JSON.stringify(said))
  }))
