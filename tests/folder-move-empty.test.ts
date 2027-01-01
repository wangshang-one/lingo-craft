import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { appendFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { mark, partOf } from './folder-app-support'
import { assertFileBytes, copyFolder, put, World } from './folder-support'
import { digest } from './library-files-support'
import { mp3 } from './read-aloud-fixture'
import {
  assertMoveWhole,
  capture,
  processFor,
  readChoice,
  withMove,
  writeChoice,
  type AppState,
  type Running
} from './folder-move-support'

// Case 5: ordered removals, restart at each removal (including the note-before-remove gap),
// bad listings/markers, standing release, returned files and a returned journal with a new line.
const audioBytes = mp3(17)
const audio = 'read-aloud/' + 'a'.repeat(64) + '.' + digest(audioBytes) + '.mp3'
const marker = 'vault.json'
const suffix = (file: string) => '/' + file.replaceAll('.', '\\.') + '$'
type Report = AppState['status']
type Fixture = Parameters<Parameters<typeof withMove>[1]>[0]

async function formerContent({ directory, move, library }: Fixture) {
  const world = new World(directory, 711)
  const peer = await world.computer('Peer', { root: move.from, library })
  try {
    peer.saveWord('移る')
    await peer.pass({ full: true })
    await put(partOf(move.from, audio), audioBytes)
    const inventory = await capture(move.from)
    const log = [...inventory.keys()].find(
      (file) => file.startsWith('learning/words/') && file.endsWith('.jsonl')
    )
    assert.ok(log)
    return { inventory, log }
  } finally {
    peer.close()
  }
}

async function place(fixture: Fixture, release: boolean) {
  const { directory, move, library } = fixture
  const content = await formerContent(fixture)
  await copyFolder(partOf(move.from), partOf(move.to))
  await writeChoice(directory, {
    format: 2,
    root: move.to,
    library,
    former: [{ root: move.from, library, moved: 'copy', ...(release ? { release: true } : {}) }]
  })
  return content
}

async function drain(child: Running, finished: () => boolean) {
  for (let pass = 0; pass < 5 && !finished(); pass++) await child.call('ordinary-pass')
  assert.ok(finished(), 'former place should be emptied after whole passes')
}

for (const provider of [false, true]) {
  test(
    'M1 startup and timers alone empty the former place, provider=' + provider,
    {
      timeout: 26_000
    },
    () =>
      withMove(
        provider ? 'rename' : 'copy',
        async (fixture) => {
          const { directory, move, library } = fixture
          const { inventory } = await formerContent(fixture)
          if (provider) {
            // An actual move out of a drive, followed by that drive delivering the old
            // files again. The new location supplies the confirmation of those files.
            const drive = [{ root: move.from, name: 'Old drive', place: 'old-account' }]
            await processFor({ directory, mode: 'app', drive }, async (child) => {
              await child.event('ready')
              const opening = child.call('start')
              void opening.catch(() => {})
              assert.equal(
                (await child.call<AppState>('wait-state', 'ask')).status.move?.ask?.what,
                'answer'
              )
              await child.call('answer', 'out')
              await opening
              await child.call('close')
              await child.exit()
            })
            await copyFolder(partOf(move.to), partOf(move.from))
          }
          const passDrive = provider ? { root: move.to, name: 'New drive' } : undefined
          await processFor({ directory, mode: 'app', passDrive }, async (child) => {
            await child.event('ready')
            await child.call('open')
            assert.equal((await readChoice(directory)).root, move.to)
            const removedAudioAtStartup = !existsSync(partOf(move.from, audio))
            for (let i = 0; i < 5 && existsSync(partOf(move.from)); i++)
              await child.call('timer-pass')
            assert.ok(removedAudioAtStartup, 'the startup pass must remove confirmed old audio')
            assert.equal(
              existsSync(partOf(move.from)),
              false,
              'startup and timer must remove audio, marker, journals and directories'
            )
            if (!provider) {
              const world = new World(directory, 727)
              const peer = await world.computer('Late-Arrival', { library })
              try {
                peer.saveWord('遅着')
                await peer.pass({ full: true })
                const late = [...(await capture(peer.root))].find(([name]) =>
                  name.startsWith('learning/words/')
                )
                assert.ok(late)
                await put(partOf(move.from, late[0]), late[1].bytes)
                await child.call('timer-pass')
                assert.ok((await child.call<string[]>('headwords')).includes('遅着'))
                await assertFileBytes(partOf(move.from, late[0]), null)
              } finally {
                peer.close()
              }
            }
            await child.call('close')
            await child.exit()
          })
          await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
        },
        { leaves: provider ? 'Old drive' : null, release: !provider }
      )
  )
}

for (const part of ['audio', 'marker', 'rest', 'before-remove'] as const) {
  test('empty former place: kill ' + part, { timeout: 24_000 }, () =>
    withMove('rename', async (fixture) => {
      const { directory, move } = fixture
      const { inventory, log } = await place(fixture, true)
      const name = part === 'audio' ? audio : part === 'marker' ? marker : log
      const when = part === 'before-remove' ? 'permitted' : 'after'
      const file = '/from/Lingo Craft' + suffix(name)
      await processFor({ directory, mode: 'app' }, async (child) => {
        await child.event('ready')
        await child.call('pause-take', { file, when })
        const passing = child
          .call('open')
          .then(() => drain(child, () => !existsSync(partOf(move.from))))
        void passing.catch(() => {})
        await child.call('reached-take', { file, when })
        const old = [
          existsSync(partOf(move.from, audio)),
          existsSync(partOf(move.from, marker)),
          existsSync(partOf(move.from, log))
        ]
        assert.deepEqual(
          old,
          part === 'audio'
            ? [false, true, true]
            : part === 'marker' || part === 'before-remove'
              ? [false, false, true]
              : [false, false, false]
        )
        await child.kill()
        await passing.catch(() => {})
      })
      await processFor({ directory, mode: 'app' }, async (child) => {
        await child.event('ready')
        await child.call('open')
        if (part === 'before-remove') {
          const report = await child.call<Report>('ordinary-pass')
          await assertFileBytes(partOf(move.from, log), inventory.get(log)!.bytes)
          assert.ok(
            report.former?.some((p) => p.waiting > 0),
            'stop after noting a removal asks again'
          )
          await child.call('release', report.report)
        }
        await drain(child, () => !existsSync(partOf(move.from)))
        await child.call('close')
        await child.exit()
      })
      await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
    })
  )
}

for (const reason of ['listing', 'missing', 'unconfirmed', 'foreign'] as const) {
  test('a former marker is held when current proof is ' + reason, { timeout: 20_000 }, () =>
    withMove('rename', async (fixture) => {
      const { directory, move } = fixture
      const { inventory, log } = await place(fixture, true)
      const passDrive =
        reason === 'unconfirmed'
          ? { root: move.to, name: 'Dropbox', unconfirmed: marker }
          : undefined
      await processFor({ directory, mode: 'app', passDrive }, async (child) => {
        await child.event('ready')
        if (reason === 'listing')
          await child.call('guard', { file: '/from/Lingo Craft/read-aloud$', code: 'EACCES' })
        let lostProof = true
        if (reason === 'missing' || reason === 'foreign') {
          const file = '/from/Lingo Craft' + suffix(audio)
          await child.call('pause-take', { file, when: 'after' })
          const running = child.call('open').then(() => child.call('ordinary-pass'))
          void running.catch(() => {})
          await child.call('reached-take', { file, when: 'after' })
          await assertFileBytes(partOf(move.from, audio), null)
          await assertFileBytes(partOf(move.from, marker), inventory.get(marker)!.bytes)
          // A whole pass has read the current library and begun removing from the former.
          const change =
            reason === 'missing' ? rm(partOf(move.to, marker)) : mark(move.to, randomUUID())
          lostProof = await change.then(
            () => true,
            async (error: NodeJS.ErrnoException) => {
              assert.match(error.code ?? '', /EBUSY|EACCES|EPERM/)
              await assertFileBytes(partOf(move.to, marker), inventory.get(marker)!.bytes)
              return false // An existing handle may keep the proof stable through the pass.
            }
          )
          await child.call('unblock')
          await running
        } else {
          await child.call('open')
          await child.call('ordinary-pass')
        }
        if (lostProof) {
          await assertFileBytes(partOf(move.from, marker), inventory.get(marker)!.bytes)
          await assertFileBytes(partOf(move.from, log), inventory.get(log)!.bytes)
        }
        if (reason === 'listing') await assertFileBytes(partOf(move.from, audio), audioBytes)
        await child.call('close')
        await child.exit()
      })
      await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
    })
  )
}

for (const release of [false, true]) {
  test('late audio and other content when release=' + release, { timeout: 20_000 }, () =>
    withMove('rename', async (fixture) => {
      const { directory, move, library } = fixture
      const { inventory } = await place(fixture, release)
      const world = new World(directory, 472)
      const peer = await world.computer('Peer-Late', { root: move.from, library })
      const lateBytes = mp3(18)
      const lateAudio = 'read-aloud/' + 'b'.repeat(64) + '.' + digest(lateBytes) + '.mp3'
      try {
        peer.saveWord('遅れて')
        await peer.pass({ full: true })
        await put(partOf(move.from, lateAudio), lateBytes)
        const lateLog = [...(await capture(move.from)).keys()].find(
          (file) => file.startsWith('learning/words/') && !inventory.has(file)
        )
        assert.ok(lateLog)
        await processFor({ directory, mode: 'app' }, async (child) => {
          await child.event('ready')
          await child.call('open')
          for (let i = 0; i < 4; i++) await child.call('ordinary-pass')
          assert.equal(existsSync(partOf(move.from, lateLog)), !release)
          assert.equal(existsSync(partOf(move.from, lateAudio)), !release)
          assert.ok((await child.call<string[]>('headwords')).includes('遅れて'))
          if (release) {
            await put(partOf(move.from, lateAudio), lateBytes)
            const report = await child.call<Report>('ordinary-pass')
            await assertFileBytes(partOf(move.from, lateAudio), lateBytes)
            assert.ok(
              report.former?.some((p) => p.left > 0),
              'audio after the marker is gone is named'
            )
          }
          await child.call('close')
          await child.exit()
        })
      } finally {
        peer.close()
      }
      await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
    })
  )
}

for (const phase of ['before', 'during', 'after'] as const) {
  for (const provider of [false, true]) {
    for (const all of [false, true]) {
      test(
        (all ? 'all' : 'one') +
          ' former files returned ' +
          phase +
          ' the rest, provider=' +
          provider,
        { timeout: 23_000 },
        () =>
          withMove('rename', async (fixture) => {
            const { directory, move } = fixture
            const { inventory, log } = await place(fixture, !provider)
            const passDrive = provider ? { root: move.to, name: 'Dropbox' } : undefined
            await processFor({ directory, mode: 'app', passDrive }, async (child) => {
              await child.event('ready')
              const restore = async (names: string[]) => {
                for (const name of names)
                  await put(partOf(move.from, name), inventory.get(name)!.bytes)
              }
              if (phase === 'after') {
                await child.call('open')
                await drain(child, () => !existsSync(partOf(move.from)))
                await restore(all ? [audio, marker, log] : [log])
              } else {
                const blocked = '/from/Lingo Craft' + suffix(phase === 'before' ? marker : log)
                await child.call('pause-take', { file: blocked, when: 'before' })
                const passing = (async () => {
                  await child.call('open')
                  for (let i = 0; i < 3; i++) await child.call('ordinary-pass')
                })()
                void passing.catch(() => {})
                await child.call('reached-take', { file: blocked, when: 'before' })
                await restore(all ? [audio, marker, log] : [audio])
                await child.call('unblock')
                await passing
              }
              const report = await child.call<Report>('ordinary-pass')
              if (all || phase !== 'after')
                await assertFileBytes(partOf(move.from, audio), audioBytes)
              if (all && phase !== 'before')
                await assertFileBytes(partOf(move.from, marker), inventory.get(marker)!.bytes)
              if (phase === 'after')
                await assertFileBytes(partOf(move.from, log), inventory.get(log)!.bytes)
              assert.ok(
                report.former?.some((p) => (phase === 'after' ? p.waiting : p.left) > 0),
                'returned files demand another word'
              )
              // Keeping them calls no mutator. The later explicit one-pass order may clear them.
              if (phase === 'after' && provider) {
                await child.call('drive', { ...passDrive, unconfirmed: log })
                await child.call('release', report.report)
                await assertFileBytes(partOf(move.from, log), inventory.get(log)!.bytes)
              } else if (phase === 'after' && !all) {
                await child.call('release', report.report)
                await assertFileBytes(partOf(move.from, log), null)
              }
              await child.call('close')
              await child.exit()
            })
            await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
          })
      )
    }
  }
}

test(
  'a returned old journal adds its new line before waiting for another delete order',
  {
    timeout: 22_000
  },
  () =>
    withMove('rename', async (fixture) => {
      const { directory, move, library } = fixture
      const { inventory, log } = await place(fixture, true)
      const world = new World(directory, 789)
      const peer = await world.computer('Late-Peer', { library })
      try {
        peer.saveWord('あとから')
        await peer.pass({ full: true })
        const peerLog = [...(await capture(peer.root))].find(([file]) =>
          file.startsWith('learning/words/')
        )
        assert.ok(peerLog)
        await processFor({ directory, mode: 'app' }, async (child) => {
          await child.event('ready')
          await child.call('open')
          await drain(child, () => !existsSync(partOf(move.from)))
          await put(partOf(move.from, log), inventory.get(log)!.bytes)
          await appendFile(partOf(move.from, log), peerLog[1].bytes)
          const report = await child.call<Report>('ordinary-pass')
          assert.ok((await child.call<string[]>('headwords')).includes('あとから'))
          const wanted = Buffer.concat([inventory.get(log)!.bytes, peerLog[1].bytes])
          await assertFileBytes(partOf(move.from, log), wanted)
          assert.ok(report.former?.some((p) => p.waiting > 0))
          await child.call('close')
          await child.exit()
        })
        await assertMoveWhole(directory, inventory, { roots: [move.from, move.to] })
      } finally {
        peer.close()
      }
    })
)

test(
  'a standing order belongs to one former place, including a marker-only place',
  {
    timeout: 23_000
  },
  () =>
    withMove('rename', async (fixture) => {
      const { directory, move, library } = fixture
      const { inventory, log } = await place(fixture, true)
      const other = path.join(directory, 'earlier-former')
      await copyFolder(partOf(move.from), partOf(other))
      const current = await readChoice(directory)
      await writeChoice(directory, {
        ...current,
        former: [...current.former, { root: other, library, moved: 'copy' }]
      })
      // The standing order must suffice even when the only remaining file is the marker.
      await rm(partOf(move.from, audio))
      await rm(partOf(move.from, log))
      await processFor({ directory, mode: 'app' }, async (child) => {
        await child.event('ready')
        await child.call('open')
        await drain(child, () => !existsSync(partOf(move.from)))
        for (const [file, entry] of inventory)
          await assertFileBytes(partOf(other, file), entry.bytes)
        await child.call('close')
        await child.exit()
      })
      await assertMoveWhole(directory, inventory, { roots: [move.from, move.to, other] })
    })
)
