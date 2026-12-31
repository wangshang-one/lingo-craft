import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { endChild, endOwn } from './desktop/own-processes'
import {
  LOCALES,
  OPENS_LATER,
  RECORDING,
  RESULT,
  START_BY_HAND,
  closingQuestion,
  means,
  saidIn
} from './desktop/patterns'

// What the desktop groups rely on (tests/desktop): their patterns match the sentence that is
// meant and no other, and their clean-up ends only programs of their own run.

test('the question at the closing: the meaning in each language, and nothing that only looks like it', () => {
  const right = {
    'zh-CN': ['最后的编辑未能保存。仍然退出将丢失这些内容。', ['继续编辑', '放弃并退出']],
    en: [
      'The last edits could not be saved. If you quit anyway, they will be lost.',
      ['Keep editing', 'Discard and quit']
    ],
    ja: [
      '最後の編集を保存できませんでした。このまま終了すると失われます。',
      ['編集を続ける', '破棄して終了']
    ]
  } as const
  for (const locale of LOCALES) {
    const [message, buttons] = right[locale]
    closingQuestion(locale, message, buttons)
    const wrong: [string, readonly string[]][] = [
      [message, [...buttons].reverse()],
      [message, [buttons[0], buttons[0]]],
      ...LOCALES.filter((other) => other !== locale).map(
        (other) => [...right[other]] as [string, readonly string[]]
      )
    ]
    for (const [said, names] of wrong)
      assert.throws(() => closingQuestion(locale, said, names), `${locale}: ${said} ${names}`)
  }
  for (const message of [
    'Close the program?',
    'Some edits are unsaved. Close anyway?',
    'Some edits are unsaved. Nothing will be lost.',
    'The last edits could not be saved. They won’t be lost.',
    'Nothing is unsaved. The edits would be lost.',
    'The last edits were saved. Nothing will be lost.',
    'Closing now would lose nothing.'
  ])
    assert.throws(() => closingQuestion('en', message, right.en[1]), message)
  for (const message of [
    '終了しますか。',
    '保存しました。失われるものはありません。',
    '編集を保存できませんでした。失われる内容はありません。'
  ])
    assert.throws(() => closingQuestion('ja', message, right.ja[1]), message)
  for (const message of [
    '最后的编辑未能保存。没有内容会丢失。',
    '最后的编辑未能保存。退出后不会丢失。',
    '没有未保存的内容。仍然退出将丢失编辑。'
  ])
    assert.throws(() => closingQuestion('zh-CN', message, right['zh-CN'][1]), message)
  // Words that a refusal of the opposite must not refuse as well.
  closingQuestion('zh-CN', '没有保存的内容将丢失。', right['zh-CN'][1])
  closingQuestion('en', 'Edits that were not saved will be lost.', right.en[1])
  closingQuestion('ja', '保存できなかった内容は失われます。', right.ja[1])
})

test('the question that names a recording: not the one about the last edits', () => {
  const said = {
    'zh-CN': '一段录音未能保存，来源已被删除。仍然退出将丢失它。',
    en: 'A recording could not be saved. If you quit anyway, it will be lost.',
    ja: '録音を保存できませんでした。このまま終了すると失われます。'
  }
  const wrong = {
    'zh-CN': '最后的编辑未能保存。仍然退出将丢失这些内容。',
    en: 'The last edits could not be saved. If you quit anyway, they will be lost.',
    ja: '最後の編集を保存できませんでした。このまま終了すると失われます。'
  }
  for (const locale of LOCALES) {
    assert.ok(means(RECORDING[locale], said[locale]), said[locale])
    assert.ok(!means(RECORDING[locale], wrong[locale]), wrong[locale])
  }
})

test('to be started by hand: not the sentence that it starts by itself', () => {
  const right = {
    'zh-CN': ['请重新启动程序。', '文件夹已更改，请手动重新打开程序', '需要自行启动预览'],
    en: ['Please start the program again.', 'Restart it manually.', 'You need to open it again.'],
    ja: ['プログラムをもう一度起動してください。', '手動で再起動してください']
  }
  const wrong = {
    'zh-CN': [
      '程序会重新启动。',
      '程序将自动重新启动',
      '正在重新启动…',
      '启动后打开第一条笔记',
      '无需手动启动',
      '请等待程序重新启动。',
      '选择文件夹后重新开始'
    ],
    en: [
      'The program will restart automatically.',
      'It is restarting.',
      'No need to start it yourself.',
      'Please wait for the program to restart.',
      'Please wait until the program is open again.',
      'The program starts again by itself.'
    ],
    ja: [
      'プログラムは自動で再起動します。',
      '再起動しています',
      '手動で起動する必要はありません',
      'もう一度起動するまでお待ちください。'
    ]
  }
  for (const locale of LOCALES) {
    for (const said of right[locale]) assert.ok(saidIn(START_BY_HAND[locale], said), said)
    for (const said of wrong[locale]) assert.ok(!saidIn(START_BY_HAND[locale], said), said)
  }
})

test('three results of one card: each is known by its own words', () => {
  const said = {
    held: ['这条记录由新版程序写入。请更新程序。'],
    refused: ['撤回失败，例句还在。', '未能撤销，内容没有改变', '数据库出错，无法删除这条例句'],
    removed: ['已撤回', '已撤销', '这条例句已删除']
  }
  for (const [result, sentences] of Object.entries(said))
    for (const sentence of sentences)
      for (const [other, meaning] of Object.entries(RESULT))
        assert.equal(means(meaning, sentence), other === result, `${other}: ${sentence}`)
  // "It failed" alone gives no reason.
  for (const sentence of ['', '毎朝パンを食べる。', '已保存', '撤回失败。', '无法删除这条例句'])
    for (const meaning of Object.values(RESULT)) assert.equal(means(meaning, sentence), false)
})

test('the material is opened later: not that the data has come or is waited for', () => {
  for (const [locale, right] of [
    ['zh-CN', '另一台电脑的数据到达后才能打开这些资料。'],
    ['zh-CN', '资料库就绪之前，暂时不能打开文件'],
    ['en', 'These files can be opened once the library has arrived.'],
    ['en', 'You cannot open them before the data of the other computer is here.'],
    ['ja', 'ライブラリが届くまで開けません。'],
    ['ja', '別のパソコンのデータが届いたら開けるようになります。']
  ] as const)
    assert.ok(saidIn(OPENS_LATER[locale], right), right)
  for (const [locale, wrong] of [
    ['zh-CN', '正在等待另一台电脑的数据。'],
    ['zh-CN', '无法打开。'],
    ['zh-CN', '暂时不能打开这些文件。'],
    ['zh-CN', '数据已到，可以打开了。'],
    ['zh-CN', '不用等另一台电脑的数据，也能打开。'],
    ['en', 'Waiting for the data of another computer.'],
    ['en', 'You cannot open them yet.'],
    ['en', 'The data has arrived. You can open it now.'],
    ['en', 'You can open them without waiting for the library.'],
    ['ja', '開けません。'],
    ['ja', 'データを待たずに開けます。'],
    ['ja', '別のパソコンのデータを待っています。']
  ] as const)
    assert.ok(!saidIn(OPENS_LATER[locale], wrong), wrong)
})

test('the clean-up ends a program of the run, and none that has only its number', async () => {
  const mark = path.join('lingo-craft-run', randomUUID())
  const waits = ['-e', 'console.log(1);setInterval(() => {}, 1000)', '--']
  const start = async (...args: string[]) => {
    const child = spawn(process.execPath, [...waits, ...args], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    await once(child.stdout!, 'data')
    return child
  }
  const children = [await start(path.join(mark, 'main.js')), await start('of the user')]
  const [own, stranger] = children
  try {
    const over = once(own, 'exit')
    assert.equal(await endOwn(stranger.pid!, mark), 'stranger')
    assert.equal(stranger.exitCode ?? stranger.signalCode, null, 'it goes on')
    assert.equal(await endOwn(own.pid!, mark), 'ended')
    await over
    assert.equal(await endOwn(own.pid!, mark), 'gone')
    assert.equal(await endChild(own), 'gone')
    assert.equal(await endChild(stranger), 'ended', 'the live child is known without a mark')
  } finally {
    for (const child of children) await endChild(child)
  }
})
