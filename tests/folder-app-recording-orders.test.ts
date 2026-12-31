import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rm } from 'node:fs/promises'
import type { SpeakingAttempt } from '../src/shared/contracts/speech'
import { killedAt, namesIn, ownOf, withLibrary, type Program } from './folder-app-support'
import { DAY, pick, randomFrom, shuffled, type FoundLine } from './folder-support'
import {
  assessed,
  configure,
  copyBytes,
  deliver,
  inDrive,
  initial,
  line,
  placement,
  sample,
  sha,
  speechOf,
  waiting,
  whole,
  wish,
  withPeer
} from './recording-support'

type Take = ReturnType<typeof sample>
type Wish = { line: FoundLine; kept: boolean }
type Side = {
  program: Program
  root: string
  records: Map<Take, 'pending' | 'assessed'>
  wishes: Map<Take, Wish>
  earlierPlain: Set<string>
  observed: Map<string, string[]>
  local: Set<Take>
  copies: Map<string, Take>
  permitted: { name: string; reason: string }[]
  latestTime: number
}

const side = (program: Program, root: string): Side => ({
  program,
  root,
  records: new Map(),
  wishes: new Map(),
  earlierPlain: new Set(),
  observed: new Map(),
  local: new Set(),
  copies: new Map(),
  permitted: [],
  latestTime: program.board.time
})
const here = (at: Side, file: string) => inDrive(at.program, at.root, file)
const name = (take: Take, wish?: Wish) =>
  wish ? placement(take.requestId, wish.line.change, wish.kept) : initial(take.requestId)

function remove(at: Side, file: string, reason: string) {
  assert.ok(at.copies.delete(file), 'unexpected removal in the ledger of ' + file)
  at.permitted.push({ name: file, reason })
}

function registeredWish(at: Side, take: Take, value: Wish) {
  at.wishes.set(take, value)
  if (!value.kept) at.earlierPlain.add(name(take, value))
}

// The schedule supplies only whole bytes, complete passes and completed local orders at
// these observation points. Earlier paths receive their own calendar, independent of the
// record's dates and of deliveries, and no observation is inferred from production counters.
function observe(at: Side) {
  at.latestTime = Math.max(at.latestTime, at.program.board.time)
  const date = at.program.clock.now().toISOString().slice(0, 10)
  for (const [file, take] of at.copies) {
    if (file.includes('/kept/') || !at.records.has(take)) continue
    if (file !== initial(take.requestId) && !at.earlierPlain.has(file)) continue
    const dates = at.observed.get(file) ?? []
    if (dates.length && dates.at(-1)! >= date) continue
    const current = name(take, at.wishes.get(take))
    if (dates.length >= 30 && at.records.get(take) === 'assessed' && at.copies.has(current)) {
      remove(at, file, 'thirty observed dates and a whole current copy')
    } else {
      dates.push(date)
      at.observed.set(file, dates)
    }
  }
}

async function checkDisk(
  at: Side,
  all: Take[],
  caption: string,
  library = at.program.db.status.libraryId
) {
  const room = (file: string) => ownOf(at.root, library, file)
  const real = (await namesIn(room('recordings')))
    .filter((file) => file.endsWith('.wav'))
    .map((file) => 'recordings/' + file)
  assert.deepEqual(
    real,
    [...at.copies.keys()].sort(),
    caption + ', authorised removals: ' + JSON.stringify(at.permitted)
  )
  for (const [file, take] of at.copies) await whole(room(file), take.audio)
  for (const take of all) {
    const local = at.program.userData + '/data/speech/' + library + '/' + initial(take.requestId)
    await whole(local, at.local.has(take) ? take.audio : null)
  }
}

async function look(at: Side, all: Take[], caption: string) {
  await checkDisk(at, all, caption)
  const speech = speechOf(at.program)
  const history = await speech.api.attempts('食べる。', 'ja-JP')
  assert.ok(history.ok)
  assert.deepEqual(
    history.attempts.map(({ id }) => id).sort(),
    [...at.records.keys()].map(({ requestId }) => requestId).sort(),
    caption
  )
  for (const [take, status] of at.records) {
    const attempt: SpeakingAttempt = history.attempts.find(({ id }) => id === take.requestId)!
    const want = at.wishes.get(take)
    assert.equal(attempt.status, status, caption)
    assert.equal(attempt.keepChange, want?.line.change ?? null, caption)
    assert.equal(
      attempt.keep,
      want?.kept ? (at.copies.has(name(take, want)) ? 'yes' : 'copying') : 'no',
      caption
    )
    if (status === 'assessed') assert.equal(attempt.result?.pronunciation, 86.3, caption)
  }
  assert.equal(speech.calls.length, 0)
}

for (const seed of [20261230, 1520136, 301730]) {
  test('A19 recording ledger with interleaved arrivals, wishes, dates and ends, seed ' + seed, () =>
    withLibrary(async (a, root, library) =>
      withPeer(a, async (b, other) => {
        const random = randomFrom(seed)
        const sides = [side(a, root), side(b, other)]
        const all = [sample(81), sample(82), sample(83)]
        const [dated, kept, pending] = all
        const [author, peer] = shuffled(random, sides)
        const speech = speechOf(author.program)
        const check = async (caption: string) => {
          for (const at of sides) await look(at, all, caption)
        }
        const pass = async (at: Side, why: string) => {
          await at.program.pass()
          observe(at)
          await check(why)
        }
        const day = async (at: Side) => {
          at.program.clock.tick(pick(random, [DAY, DAY, 3 * 365 * DAY, -DAY]))
          await pass(at, 'date on ' + at.root)
        }
        const restart = async (at: Side) => {
          await at.program.restart()
          observe(at)
          await check('end and start on ' + at.root)
        }

        await assessed(speech, pending)
        author.records.set(pending, 'pending')
        author.local.add(pending)
        await check('pending assessment saved')
        await configure(speech)
        for (const take of shuffled(random, [dated, kept])) {
          await assessed(speech, take)
          author.records.set(take, 'assessed')
          author.local.add(take)
          await check('scored assessment saved')
        }
        await author.program.sent()
        for (const take of all) {
          author.copies.set(name(take), take)
          author.local.delete(take)
          author.permitted.push({
            name: name(take),
            reason: 'waiting unlink after verified placement'
          })
        }
        await pass(author, 'first complete observation after publishing')

        const arrivals = all.flatMap((take) => [
          async () => {
            await deliver(peer.program, peer.root, await line(author.root, take.requestId))
            peer.records.set(take, author.records.get(take)!)
            await pass(peer, 'record arrived')
          },
          async () => {
            await copyBytes(here(author, name(take)), here(peer, name(take)))
            peer.copies.set(name(take), take)
            await pass(peer, 'bytes arrived')
          }
        ])
        for (const step of shuffled(random, [
          ...arrivals,
          () => day(author),
          () => day(peer),
          () => restart(pick(random, sides))
        ]))
          await step()

        let late: { reader: Side; file: string } | undefined
        async function deliverRemoval() {
          if (!late) return
          const { reader, file } = late
          await rm(here(reader, file))
          remove(reader, file, 'drive delivered the earlier kept unlink')
          await check('the exact late removal arrived')
          late = undefined
        }

        const crashAt = pick(random, [0, 1])
        const restartAt = pick(random, [0, 1, 2])
        for (const [step, wanted] of [true, false, true].entries()) {
          const editor = pick(random, sides)
          const reader = sides.find((value) => value !== editor)!
          const prior = editor.wishes.get(kept)
          // A click follows the earlier received wish, even on a clock that jumped back.
          if (prior)
            editor.program.board.time = Math.max(
              editor.program.board.time,
              Date.parse(prior.line.time)
            )
          if (step === crashAt) {
            await editor.program.close()
            await killedAt({
              do: 'recording-wish',
              userData: editor.program.userData,
              time: editor.program.board.time,
              request: kept.requestId,
              prior: prior?.line.change ?? null,
              stopAt: 'after wish commit'
            })
            await checkDisk(editor, all, 'the wish is committed and its pass has not run', library)
            await editor.program.open()
          } else await wish(editor.program, kept.requestId, wanted, prior?.line.change ?? null)
          await editor.program.sent()
          const made = {
            line: await line(editor.root, kept.requestId, 'recording-keep'),
            kept: wanted
          }
          registeredWish(editor, kept, made)
          editor.copies.set(name(kept, made), kept)
          if (!wanted) remove(editor, name(kept, prior), 'local take-back after verified placement')
          await pass(editor, 'local wish applied')

          const steps = [() => day(editor), () => day(reader)]
          if (step === restartAt) steps.push(() => restart(pick(random, sides)))
          for (const next of shuffled(random, steps)) await next()
          await deliver(reader.program, reader.root, made.line)
          registeredWish(reader, kept, made)
          if (!wanted)
            await copyBytes(here(editor, name(kept, made)), here(reader, name(kept, made)))
          reader.copies.set(name(kept, made), kept)
          await pass(reader, 'remote wish applied')
          if (prior && !wanted) {
            late = { reader, file: name(kept, prior) }
            if (random() < 0.5) await deliverRemoval()
          }
        }
        await deliverRemoval()

        const [expiring, deleting] = shuffled(random, sides)
        // Let one side reach its due date while the other continues seeing a shorter
        // history. Its later removal still requires an explicit confirmation.
        let shorter = 4
        while (expiring.copies.has(name(dated))) {
          const at = shorter && random() < 0.3 ? deleting : expiring
          if (at === deleting) shorter--
          at.program.board.time = at.latestTime + DAY
          await pass(at, 'another later date')
        }
        assert.ok(expiring.permitted.some(({ name: removed }) => removed === name(dated)))
        const confirmation = { digest: sha(dated.audio), change: null }
        assert.ok((await speechOf(deleting.program).space.remove(dated.requestId, confirmation)).ok)
        remove(deleting, name(dated), 'explicit confirmed deletion')
        await check('confirmed Delete')
      })
    )
  )
}
