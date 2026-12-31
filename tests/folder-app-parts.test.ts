import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import type { DatabaseClient } from '../src/main/database'
import { createAttachments } from '../src/main/attachments/service'
import { createSpeechHost } from '../src/main/speech/api'
import { createSpeechStore } from '../src/main/speech/store'
import { put } from './folder-support'
import { ownOf } from './folder-app-support'
import { PNG, commandsOf, imagesOf } from './folder-app-images'
import { wav } from './folder-app-wav'
import {
  LIMIT,
  breathe,
  namesIn,
  digestOf,
  query,
  say,
  until,
  watch,
  withLibrary,
  within,
  type Program
} from './folder-app-support'

// One folder (0136), package 1b, decision 8 step 1 and F6: handed over is not yet saved. Where a
// service first writes to the disk or asks something before the database gets the record, the
// closing waits for that part, within the 5 seconds of the pages, but never for an answer from
// the network. The services, the database thread and the disk are the real ones. Stand-ins are
// the slow disk (a step that waits until the test lets it go on), the service in the network,
// and the main process, which asks both services beside the pages.

// Without `settle` nobody waits for a part: that is the program as it was, and the tests then
// show what is lost.
const settle = (service: object) =>
  (service as { settle?: () => Promise<boolean> }).settle?.() ?? Promise.resolve(true)

class Gate {
  private open: () => void = () => {}
  private closed: Promise<void> | null = null
  waiting = 0
  shut() {
    this.closed = new Promise((resolve) => (this.open = resolve))
  }
  readonly release = () => {
    this.closed = null
    this.open()
  }
  async pass() {
    if (!this.closed) return
    this.waiting++
    await this.closed
  }
}
const before = (client: DatabaseClient, command: string, gate: Gate) =>
  commandsOf(client, undefined, async (sent) => {
    if (sent === command) await gate.pass()
  }).client

const TEXT = '食べる'
const digest = (bytes: Uint8Array) =>
  `${bytes.length}:${createHash('sha256').update(bytes).digest('hex')}`
interface Part {
  readonly service: object
  readonly gate: Gate
  // Hands the part over. The answer of the service: whether the page has to try again.
  hand(): Promise<{ readonly ok: boolean }>
  // Whether the answer comes without the network.
  readonly local: boolean
  // How often the service in the network was asked.
  asked(): number
  // Everything of it that lies in the profile, read when the program has ended or beside it: the
  // records, and each file by its length and hash.
  kept(): Promise<unknown>
  readonly whole: unknown
  // The next start of the program goes on with it, without the original.
  goesOn(): Promise<void>
  // The disk or the database refuses it, for real. Returns what ends that.
  refuse(): Promise<() => Promise<unknown>>
  // The end of the test: the network fails, so that every answer comes.
  end(): void
}
// A refusal of the real database: a trigger that another connection lays on the table.
async function refuseRows(program: Program, table: string) {
  const change = (sql: string) => {
    const db = new DatabaseSync(program.client!.status.file)
    try {
      db.exec(sql)
    } finally {
      db.close()
    }
  }
  change(`CREATE TRIGGER refused BEFORE INSERT ON ${table}
          BEGIN SELECT RAISE(ABORT, 'refused (test)'); END`)
  return async () => change('DROP TRIGGER refused')
}
// A refusal of the real disk: a file lies where the folder has to be.
async function refuseFolder(folder: string) {
  const away = `${folder}.away`
  if (existsSync(folder)) await rename(folder, away)
  await put(folder, 'not a folder')
  return async () => {
    await rm(folder)
    if (existsSync(away)) await rename(away, folder)
  }
}

async function speaking(program: Program, at: 'recording' | 'question'): Promise<Part> {
  const gate = new Gate()
  const library = program.db.status.libraryId
  const recordings = path.join(program.userData, 'data', 'speech', library, 'recordings')
  const root = (await program.app.status()).root
  assert.ok(root)
  const store = createSpeechStore(path.join(program.userData, 'speech'), {
    available: async () => true,
    encrypt: async (text) => Buffer.from(text),
    decrypt: async (data) => data.toString()
  })
  await store.saveCredentials('azure', '0123456789abcdef0123456789abcdef', 'japaneast')
  let asked = 0
  let fail!: (error: Error) => void
  const network = new Promise<never>((_, reject) => (fail = reject))
  network.catch(() => undefined)
  const service = createSpeechHost({
    store: {
      ...store,
      recordings: {
        ...store.recordings,
        async write(name, audio) {
          if (at === 'recording') await gate.pass()
          return store.recordings.write(name, audio)
        }
      }
    },
    database: Promise.resolve(
      at === 'question' ? before(program.db, 'speaking.held', gate) : program.db
    ),
    // The service in the network never answers.
    fetch: () => {
      asked++
      return network
    }
  })
  const id = randomUUID()
  const waiting = path.join(recordings, `${id}.wav`)
  const published = ownOf(root, library, `recordings/${id}.wav`)
  const file = program.databaseOf(library)
  return {
    service,
    gate,
    local: false,
    asked: () => asked,
    end: () => fail(new Error('The test is over')),
    hand: () => service.api.assess({ requestId: id, text: TEXT, language: 'ja-JP', audio: wav() }),
    whole: {
      rows: [
        {
          id,
          text: TEXT,
          language: 'ja-JP',
          status: 'pending',
          duration: 1000,
          recording: `${id}.wav`
        }
      ],
      recording: digest(wav())
    },
    async kept() {
      const local = await digestOf(waiting)
      // Closing and switching run a final pass for waiting files. This fixture's folder
      // is writable then, so the recording must now be whole there and no longer waiting.
      if (program.ended) assert.equal(local, null, 'the last pass brought the waiting recording')
      return {
        rows: await query(
          file,
          `SELECT id,target_text text,language,status,duration_ms duration,recording
           FROM speaking_attempts`
        ),
        recording: program.ended ? await digestOf(published) : local
      }
    },
    async goesOn() {
      const attempt = await program.db.call('speaking.get', { id })
      assert.deepEqual([attempt?.status, attempt?.recording], ['pending', `${id}.wav`])
    },
    refuse: () =>
      at === 'recording' ? refuseFolder(recordings) : refuseRows(program, 'speaking_attempts')
  }
}

const RECORD = {
  revision: createHash('sha256').update(PNG).digest('hex'),
  mime: 'image/png',
  size: PNG.length,
  width: 1,
  height: 1,
  name: 'clipboard'
}
async function image(program: Program, at: 'record' | 'file'): Promise<Part> {
  const gate = new Gate()
  const client = program.db
  const gated = before(client, 'attachments.register', gate)
  const { service, root } = imagesOf(program, {
    // The first thing that the service waits for is the database.
    get database() {
      return at === 'file' ? gate.pass().then(() => client) : Promise.resolve(gated)
    }
  } as Partial<Parameters<typeof createAttachments>[0]>)
  await mkdir(root, { recursive: true })
  let id = randomUUID()
  if (at === 'record') assert.ok((await service.api.prepare(id, PNG)).ok)
  const file = program.databaseOf(client.status.libraryId)
  return {
    service,
    gate,
    local: true,
    asked: () => 0,
    end: () => undefined,
    async hand() {
      if (at === 'record') return service.api.adopt(id)
      // The page tries again with a new number.
      return service.api.prepare((id = randomUUID()), PNG)
    },
    whole: { rows: at === 'record' ? [RECORD] : [], file: digest(PNG) },
    kept: async () => ({
      rows: await query(file, `SELECT ${Object.keys(RECORD).join()} FROM managed_assets`),
      file:
        (
          await Promise.all(
            (await namesIn(path.join(root, 'objects')))
              .filter((name) => name.startsWith(RECORD.revision + '.'))
              .map((name) => digestOf(path.join(root, 'objects', name)))
          )
        ).find((value) => value === digest(PNG)) ??
        (at === 'record'
          ? await digestOf(
              ownOf(
                path.join(program.directory, 'A'),
                client.status.libraryId,
                'images/' + RECORD.revision + '.png'
              )
            )
          : null)
    }),
    // The page has the number of the image only.
    async goesOn() {
      const { service: next } = imagesOf(program)
      const taken = await next.api.adopt(id)
      assert.ok(taken.ok, `the image can be taken into a note: ${say(taken)}`)
      assert.deepEqual(await query(file, 'SELECT id,revision FROM managed_assets'), [
        { id: taken.reference.assetId, revision: RECORD.revision }
      ])
      const shown = await next.serve(new Request(taken.url))
      assert.equal(digest(new Uint8Array(await shown.arrayBuffer())), digest(PNG), 'and is shown')
    },
    refuse: () =>
      at === 'record'
        ? refuseRows(program, 'managed_assets')
        : refuseFolder(path.join(root, 'objects'))
  }
}

const PARTS: Record<string, Make> = {
  'an attempt at speaking whose recording is on its way to the disk': (program) =>
    speaking(program, 'recording'),
  'an attempt at speaking that waits for an answer before its recording': (program) =>
    speaking(program, 'question'),
  'an image for a note on its way to the database': (program) => image(program, 'record'),
  'an image for a note on its way to the disk': (program) => image(program, 'file')
}

type Make = (program: Program) => Promise<Part>
// Whatever a test finds, nothing of the part goes on after it: that would write into a profile
// that is just being removed.
async function withPart(program: Program, make: Make, run: (part: Part) => Promise<void>) {
  const made = await make(program)
  const answers: Promise<unknown>[] = []
  const hand = () => {
    const answer = made.hand()
    answers.push(answer)
    return answer
  }
  program.save = () => settle(made.service)
  try {
    await run({ ...made, hand })
  } finally {
    made.gate.release()
    made.end()
    await Promise.allSettled(answers)
  }
}
const withHandedOver = (
  program: Program,
  make: Make,
  run: (part: Part, answer: ReturnType<Part['hand']>) => Promise<void>
) =>
  withPart(program, make, async (part) => {
    part.gate.shut()
    const answer = part.hand()
    await until('the part is on its way', () => part.gate.waiting === 1)
    await run(part, answer)
  })
async function inUse(program: Program, library: string) {
  assert.equal(program.ended, false, 'the library stays open')
  assert.equal(program.db.status.libraryId, library)
  await program.note('danach', 'es geht weiter')
}

for (const [what, make] of Object.entries(PARTS)) {
  test(`F6 ${what} when the closing begins is waited for and kept`, () =>
    withLibrary(async (program) => {
      await withHandedOver(program, make, async (part, answer) => {
        const mark = program.clock.mark()
        const closing = watch(program.app.close())
        await program.clock.limitSince(mark, 'the answer of the pages')
        await breathe(20)
        await program.clock.pass(LIMIT - 1)
        await breathe(20)
        const waited = !closing.done && !program.ended
        part.gate.release()
        assert.equal(await within('The program closes', closing.promise), 'closed')
        await program.stopped()
        if (part.local) await within('the service answers', answer)
        assert.deepEqual(await part.kept(), part.whole, 'what was handed over is kept')
        assert.ok(waited, 'the closing has waited for it')
        assert.equal(program.resumed, 0, 'and the pages took no typing meanwhile')
        await program.open()
        await part.goesOn()
      })
    }))

  test(`F6 ${what} before a change of the folder is waited for and kept`, () =>
    withLibrary(async (program, a) => {
      const b = await program.folder('B')
      const offer = await program.offered(b, 'start-or-wait')
      await withHandedOver(program, make, async (part, answer) => {
        const mark = program.clock.mark()
        const change = watch(program.app.choose(offer, 'start'))
        await program.clock.limitSince(mark, 'the answer of the pages')
        await breathe(20)
        const waited = !change.done && !program.ended
        part.gate.release()
        assert.equal(await within('The change ends', change.promise), 'done')
        await program.stopped()
        if (part.local) await within('the service answers', answer)
        assert.deepEqual(await part.kept(), part.whole, 'what was handed over is kept')
        assert.ok(waited, 'the change has waited for it')
        await program.start()
        await program.choose(a)
        await part.goesOn()
      })
    }))

  test(`F6 ${what}, refused while the program closes, stops the closing; tried again it is kept`, () =>
    withLibrary(async (program, _, library) => {
      await withHandedOver(program, make, async (part, answer) => {
        const allow = await part.refuse()
        const closing = watch(program.app.close())
        await until('the pages are asked', () => program.asked === 2)
        await breathe(20)
        part.gate.release()
        const said = await within('The closing ends', closing.promise)
        assert.equal(said, 'not-saved', 'the closing says that something is not saved')
        const told = await within('the service answers', answer)
        assert.equal(told.ok, false, `the page hears of it: ${say(told)}`)
        assert.equal(program.resumed, 1, 'the pages take typing again')
        await inUse(program, library)
        assert.equal(part.asked(), 0, 'nothing was sent for it')

        await allow()
        const again = part.hand()
        await until('it is there', async () => {
          return say(await part.kept()) === say(part.whole)
        })
        if (part.local) assert.ok((await again).ok)
        assert.equal(await within('It closes', program.app.close()), 'closed')
        await program.stopped()
        assert.deepEqual(await part.kept(), part.whole)
        await program.open()
        await part.goesOn()
      })
    }))

  test(`F6 ${what}, longer than 5 seconds, stops the closing; what comes late is kept`, () =>
    withLibrary(async (program, _, library) => {
      await withHandedOver(program, make, async (part, answer) => {
        const mark = program.clock.mark()
        const closing = watch(program.app.close())
        await program.clock.limitSince(mark, 'the answer of the pages')
        await breathe(20)
        await program.clock.pass(LIMIT)
        const said = await within('The closing ends', closing.promise)
        assert.equal(said, 'not-saved', 'the closing says that something is not saved')
        assert.equal(program.resumed, 1, 'the pages take typing again')
        part.gate.release()
        if (part.local) assert.ok((await within('the service answers', answer)).ok)
        await until('what comes late is kept', async () => {
          return say(await part.kept()) === say(part.whole)
        })
        await program.clock.pass(LIMIT * 3)
        await inUse(program, library)
        assert.equal(program.resumed, 1, 'nothing of the ended closing goes on')

        assert.equal(await within('It closes', program.app.close()), 'closed')
        await program.stopped()
        assert.deepEqual(await part.kept(), part.whole)
        await program.open()
        await part.goesOn()
      })
    }))
}

// "An attempt that is saved and only waits for its assessment stops nothing", and "nothing is sent
// to a paid service" by a closing or a change of the folder.
for (const what of ['the closing', 'a change of the folder'])
  test(`F6 an attempt that is saved and waits for the service in the network does not stop ${what}, which sends nothing`, () =>
    withLibrary(async (program, a) => {
      const offer = await program.offered(await program.folder('B'), 'start-or-wait')
      await withPart(
        program,
        (it) => speaking(it, 'recording'),
        async (part) => {
          void part.hand()
          await until('the service is asked', () => part.asked() === 1)
          const end = async () => {
            if (what === 'the closing')
              assert.equal(await within('It closes', program.app.close(), 10_000), 'closed')
            else {
              const change = program.app.choose(offer, 'start')
              assert.equal(await within('It changes', change, 10_000), 'done')
            }
            await program.stopped()
          }
          await end()
          assert.deepEqual(await part.kept(), part.whole, 'the attempt waits for its assessment')
          // The next program finds it, and closes in the same way.
          await program.start()
          if (what !== 'the closing') await program.choose(a)
          await part.goesOn()
          assert.equal(await within('It closes', program.app.close(), 10_000), 'closed')
          await program.stopped()
          assert.deepEqual(await part.kept(), part.whole)
          assert.equal(part.asked(), 1, 'the service was asked once, before the end')
        }
      )
    }))
