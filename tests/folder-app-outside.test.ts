import { test } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import { DAY, PART, put, treeOf } from './folder-support'
import { MOMENTS, say, until, withLibrary } from './folder-app-support'
import { wav } from './folder-app-wav'
import { sha } from './recording-support'

// One folder (0136), package 1b, F9: notes and records go nowhere in the user's folder but below
// `Lingo Craft/`, and what belongs to this computer goes nowhere at all. (Every test of
// folder-app-*.test.ts checks at its end that nothing beside `Lingo Craft/` was made, changed or
// removed. The material: folder-app-material.test.ts. That the built program asks no server of
// the old sync belongs to the desktop test; here only the module of the folder is watched.)

const SIGNS = {
  'ai/credentials.json': 'sign-of-a-key-4711',
  'ai/settings.json': 'sign-of-the-assistant-4712',
  'assistant/chat-1.json': 'sign-of-a-chat-4713',
  'speech/credentials.json': 'sign-of-a-speech-key-4714',
  'cloud/session.json': 'sign-of-a-sign-in-4715'
}

test('F9 after full use over some days: no key, chat, sign-in or path of the computer, nothing beside Lingo Craft/', () =>
  withLibrary(async (program, a) => {
    for (const [file, sign] of Object.entries(SIGNS))
      await put(path.join(program.userData, file), say({ sign }))
    const { connect } = net.Socket.prototype
    let connected = 0
    net.Socket.prototype.connect = function (this: net.Socket, ...args: never[]) {
      connected++
      return Reflect.apply(connect, this, args)
    } as never
    try {
      const id = await program.note('題', 'sign-of-a-note-4716')
      await program.word('sign-of-a-word-4717')
      const spoken = await program.db.call('speaking.begin', {
        id: '00000000-0000-4000-a000-000000004718',
        text: 'sign-of-speech-4718',
        language: 'ja-JP',
        durationMs: 900,
        digest: sha(wav())
      })
      assert.equal(spoken.kind, 'created', say(spoken))
      await program.sent()
      const deleted = await program.note('weg', 'wird gelöscht')
      await program.sent()
      await program.purge(deleted)
      for (let day = 0; day < 3; day++) {
        program.clock.tick(DAY)
        await program.clock.pass(MOMENTS)
        await program.edit(id, `sign-of-a-note-4716, day ${day}`)
        await program.sent()
        await program.restart()
      }
      const b = await program.folder('B')
      await program.choose(b, 'start')
      await program.note('B', 'sign-of-B-4719')
      await program.sent()
      await program.choose(a)
      await program.close()

      const bytes = async (root: string) =>
        Buffer.concat([...(await treeOf(path.join(root, PART)))].map(([, file]) => file.bytes))
          .toString('utf8')
          .toLowerCase()
      const [inA, inB] = [await bytes(a), await bytes(b)]
      for (const sign of ['sign-of-a-note-4716, day 2', 'sign-of-a-word-4717', 'sign-of-speech'])
        assert.ok(inA.includes(sign), `the search finds what may be there: ${sign}`)
      assert.ok(inB.includes('sign-of-b-4719'))
      const { directory, userData } = program
      const paths = [directory, userData, a].flatMap((file) => [
        file,
        file.replaceAll('\\', '/'),
        file.replaceAll('\\', '\\\\')
      ])
      for (const secret of [...Object.values(SIGNS), ...paths])
        for (const [name, text] of [
          ['A', inA],
          ['B', inB]
        ])
          assert.ok(!text.includes(secret.toLowerCase()), `in ${name} lies: ${secret}`)
      for (const file of [...(await treeOf(a)).keys()].filter((name) => name.startsWith(PART)))
        assert.match(
          file,
          /^Lingo Craft\/(vault\.json|notes\/[^/]+\/[^/]+\.json|(?:learning\/(?:words|exercises|reading|speaking)|settings|(?:notes|images|dictionaries|files)\/index)\/\d{4}-\d\d\.[\da-f-]{36}\.jsonl)$/,
          'only what the design names lies there'
        )
      assert.equal(connected, 0, 'no connection is made')
    } finally {
      net.Socket.prototype.connect = connect
    }
  }))

test('F9 no copy of the database goes into the user’s folder', () =>
  withLibrary(async (program, a) => {
    await program.note('題', 'etwas')
    await program.sent()
    program.clock.tick(2 * DAY)
    await program.clock.pass(MOMENTS)
    await until('the passes of these days end', async () => {
      return !(await program.app.status()).running
    })
    await program.restart()
    const beside = [...(await treeOf(a)).keys()].filter((file) => /sqlite|lingo-full/.test(file))
    assert.deepEqual(
      beside,
      ['.lingo-craft/backups/old/lingo-craft-20261101T000000Z-0a1b2c3d.sqlite'],
      'only the old copy, which stays'
    )
  }))
