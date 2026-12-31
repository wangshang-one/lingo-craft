import assert from 'node:assert/strict'

// What a sentence of the program has to say, whatever its words: each pattern matches only the
// sentence that is meant, in the three languages of the program. Shown in
// tests/desktop-helpers.test.ts. Test-only.
export type Locale = 'zh-CN' | 'en' | 'ja'
export const LOCALES: readonly Locale[] = ['zh-CN', 'en', 'ja']

export const driveWords = (locale: Locale, name: string | null, count: number, saved = true) => {
  const drive = name ?? { 'zh-CN': '网盘', en: 'the cloud drive', ja: 'クラウドドライブ' }[locale]
  const first = name ?? (locale === 'en' ? 'The cloud drive' : drive)
  return {
    'zh-CN': {
      confirmed: `${drive} 已确认全部文件`,
      pending: `${drive} 还有 ${count} 个文件未确认`,
      saved: '所有内容都已保存在这台电脑上。',
      waiting: `请让电脑开着，好让 ${drive} 继续同步。${drive} 确认全部文件后，或者无法再查看时，程序会自己关闭。`,
      button: '立即关闭',
      reason: `${drive} 还没有确认全部文件`
    },
    en: {
      confirmed: `${first} has confirmed all files`,
      pending: `${count} ${count === 1 ? 'file' : 'files'} not yet confirmed by ${drive}`,
      saved: 'Everything is saved on this computer.',
      waiting: `${saved ? 'Keep it on' : 'Keep the computer on'} so that ${drive} can go on syncing. Lingo Craft closes by itself once ${drive} has confirmed all files, or when it can no longer check.`,
      button: 'Close now',
      reason: `${first} has not confirmed all files yet`
    },
    ja: {
      confirmed: `${drive} がすべてのファイルを確認しました`,
      pending: `${drive} が未確認のファイル: ${count} 件`,
      saved: 'すべてこのパソコンに保存されています。',
      waiting: `${drive} が同期を続けられるように、パソコンの電源を切らないでください。${drive} がすべてのファイルを確認するか、確認できなくなると、Lingo Craft は自動で閉じます。`,
      button: '今すぐ閉じる',
      reason: `${drive} がまだすべてのファイルを確認していません`
    }
  }[locale]
}

export const WINDOWS_END_REASON = {
  'zh-CN': { saving: '正在保存你的编辑', notSaved: '有内容还没有保存，请回到 Lingo Craft' },
  en: { saving: 'Saving your edits', notSaved: 'Some work is not saved. Go back to Lingo Craft' },
  ja: {
    saving: '編集内容を保存しています',
    notSaved: '保存されていない内容があります。Lingo Craft に戻ってください'
  }
} satisfies Record<Locale, { saving: string; notSaved: string }>

interface Meaning {
  // All of them.
  readonly says: RegExp | readonly RegExp[]
  // A sentence with this says something else.
  readonly not?: RegExp
}
export const means = ({ says, not }: Meaning, sentence: string) =>
  [says].flat().every((part) => part.test(sentence)) && !not?.test(sentence)
// One of the sentences says it by itself: words of two sentences together prove nothing.
export const saidIn = (meaning: Meaning, text: string) =>
  text.split(/[\r\n。．！？]|[.!?](?=\s|$)/).some((sentence) => means(meaning, sentence))

// --- the question at the closing (decision 8.1) ------------------------------------------

export const NOT_SAVED: Record<Locale, Meaning> = {
  'zh-CN': {
    says: /(未能|没能|没有|无法|尚未|还没有?|未)被?(确认)?保存|保存(失败|不了)/,
    not: /(没有|不存在)(任何)?(未|没有?)保存|没有(任何)?(内容|编辑|东西)(未|没)/
  },
  en: {
    says: /\bunsaved\b|\b(not|cannot)\b( yet)?( been| be)? saved?\b|\b(could|can|did|was|were|is|are|has|have)n['’]t( yet)?( been| be)? saved?\b|\bfailed to save\b/i,
    not: /\b(nothing|no (edits?|changes?|text))\b[^,;]*\bunsaved\b|\bno unsaved\b/i
  },
  ja: {
    says: /保存(が|は)?(できません|できなかった|できていません|されていません|されません|していません|に失敗)|未保存/,
    not: /未保存の[^、]*は(何も)?(ありません|ない)/
  }
}
export const WOULD_BE_LOST: Record<Locale, Meaning> = {
  'zh-CN': {
    says: /丢失|丢弃|放弃/,
    not: /不会(被)?(丢失|丢弃)|没有(任何)?(内容|东西|文字|编辑|数据)(会)?(被)?(丢失|丢弃)/
  },
  en: {
    says: /\b(lose|loses|lost|discard|discards|discarded)\b/i,
    not: /(\b(not|never)|n['’]t)( be)? (los[et]|discard(ed)?)\b|\b(nothing|no (edits?|changes?|text))\b[^,;]*\b(los[et]|discarded)\b|\b(lose|loses|discards?) nothing\b|\bwithout (losing|discarding)\b/i
  },
  ja: {
    says: /失われ|消え|破棄/,
    not: /(失われ|消え|破棄され)(ません|ない)|(失われる|消える|破棄される)[^、]{1,6}は(ありません|ない)/
  }
}
const STAY: Record<Locale, Meaning> = {
  'zh-CN': { says: /继续|返回|取消/, not: /退出|关闭|放弃/ },
  en: {
    says: /\b(keep|continue|go on|go back|back|stay|cancel)\b/i,
    not: /\b(discard|quit|exit|leave|close)\b/i
  },
  ja: { says: /続け|戻る|キャンセル/, not: /終了|閉じ|破棄/ }
}
const LEAVE: Record<Locale, Meaning> = {
  'zh-CN': { says: /退出|关闭|放弃/, not: /不(退出|关闭|放弃)/ },
  en: { says: /\b(discard|quit|exit|leave|close)\b/i, not: /\b(don['’]t|not)\b/i },
  ja: { says: /終了|閉じ|破棄/, not: /(終了|閉じ|破棄し)ない/ }
}
const SCRIPT: Record<Locale, Meaning> = {
  'zh-CN': { says: /[\u4e00-\u9fff]/, not: /[\u3040-\u30ff]/ },
  en: { says: /[a-z]/i, not: /[\u3040-\u30ff\u4e00-\u9fff]/ },
  ja: { says: /[\u3040-\u30ff]/ }
}
export function closingQuestion(locale: Locale, message: string, buttons: readonly string[]) {
  assert.ok(means(SCRIPT[locale], message), `in ${locale}: ${message}`)
  assert.ok(saidIn(NOT_SAVED[locale], message), `it says that something is not saved: ${message}`)
  assert.ok(saidIn(WOULD_BE_LOST[locale], message), `it says that this would be lost: ${message}`)
  assert.equal(buttons.length, 2, buttons.join(' | '))
  for (const [button, meaning] of [
    [buttons[0], STAY],
    [buttons[1], LEAVE]
  ] as const) {
    assert.ok(means(SCRIPT[locale], button) || locale === 'ja', `in ${locale}: ${button}`)
    assert.ok(means(meaning[locale], button), `the button does what its place says: ${button}`)
  }
}

// "The question at the closing names what is held": here a recording whose source is gone.
export const RECORDING: Record<Locale, Meaning> = {
  'zh-CN': { says: /录音/ },
  en: { says: /\brecordings?\b/i },
  ja: { says: /録音/ }
}

// --- the preview without its launcher (decision 14) ----------------------------------------

// The user has to start the program again. That it does so by itself says the opposite.
export const START_BY_HAND: Record<Locale, Meaning> = {
  'zh-CN': {
    says: /(手动|自行|自己|请|需要|需)[^，,；;]{0,8}(启动|打开|运行)/,
    not: /自动|会(重新|再次)|将(重新|再次)|正在(重新|再次)?(启动|打开)|(不必|不用|无需|不需要)[^，,；;]{0,8}(启动|打开|运行)|(等待|等到|等候|稍候|稍等|等)[^，,；;后再]{0,8}(启动|打开|运行)/
  },
  en: {
    says: /\b(please|you (must|need to|have to)|manually|yourself|by hand)\b.*\b(re)?(start|open|run|launch)|\b(re)?(start|open|run|launch)\b.*\b(manually|yourself|by hand|again)\b/i,
    not: /\b(automatically|will|is|are)( be)? (now )?(re)?(start|open|launch)|\bby itself\b|\bautomatically\b|\b(no need|need not|do(es)? not|don['’]t|wait (for|until|till|while))\b/i
  },
  ja: {
    says: /(手動|自分|ご自身|もう一度|再度|改めて)[^、]{0,10}(起動|開|再起動|実行)|(起動|再起動|実行)し(直)?して?ください|開い(て|直して)ください/,
    not: /自動|再起動します|起動しています|必要は(ありません|ない)|起動[^、]{0,8}(待ち|待っ|待つ)/
  }
}

// --- the results of one entry of a card (decision 11, W11) -----------------------------------

const NEWER = '更新程序'
const DONE = /已(被)?(撤销|撤回|删除|移除|取消保存)/
export const RESULT = {
  // "This record was written by a newer version. Please update."
  held: { says: new RegExp(`新版.*${NEWER}`, 's'), not: DONE },
  // That it has failed, and why or what is there now: "it failed" alone is no reason.
  refused: {
    says: [
      /失败|未能|无法|没有|没能|不能/,
      /还在|仍在|仍然|保留|(没有|没|未)(改变|改动|变|删)|数据库|写入|磁盘|空间|出错|错误|重试|再试|稍后|因为|由于|原因/
    ],
    not: new RegExp(`${NEWER}|${DONE.source}`)
  },
  removed: { says: DONE, not: new RegExp(`${NEWER}|失败|未能|无法|没有|没能|不能`) }
} satisfies Record<string, Meaning>

// --- a page that says why (decisions 5 and 8.1) ------------------------------------------------

// The material waits for the library, that comes with the other computer's data, and can be opened
// then: one sentence names both.
export const OPENS_LATER: Record<Locale, Meaning> = {
  'zh-CN': {
    says: [/打开|阅读/, /资料库|数据|内容/, /才|[之以]?前|[之以]?后|等|待|直到|时/],
    not: /(可以|能)(打开|阅读)了|(不必|不用|无需|不需要)[^，,]{0,2}(等|待)/
  },
  en: {
    says: [
      /\b(open|opened|read)\b/i,
      /\b(library|data)\b/i,
      /\b(once|when|after|until|before|as soon as|wait(s|ing)?|yet)\b/i
    ],
    not: /\b(no need|need not|without|do(es)? not (need|have)|don['’]t (need|have))\b[^,;]*\bwait/i
  },
  ja: {
    says: [/開(け|く|い|か)|読(め|む)/, /ライブラリ|データ/, /まで|から|後|たら|待|次第/],
    not: /待た(ずに|なく)|待つ必要は(ありません|ない)/
  }
}
export const AGAIN = /重试|再试|再次尝试|重新保存/
export const DELETED = /(已|被|经)(被|经)?(永久)?(删除|移除)|已不(在|存在)|不存在/
