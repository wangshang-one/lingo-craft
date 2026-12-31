import type { JapaneseToken } from '../../../shared/contracts/dictionary'

export interface MorphToken {
  surface_form: string
  basic_form: string
  reading?: string
  pos: string
  pos_detail_1: string
  word_type: string
}
export const validAnalysisText = (text: unknown): text is string =>
  typeof text === 'string' &&
  text.trim().length > 0 &&
  text.length <= 4000 &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)

// Kuromoji counts code points in word_position. Match its actual surfaces back
// to the unmodified input instead, including repeated words and surrogate pairs.
export function analysisUnits(text: string, raw: readonly MorphToken[]): JapaneseToken[] {
  let cursor = 0
  const morphemes = raw.map((token) => {
    const start = text.indexOf(token.surface_form, cursor)
    if (start < cursor || !token.surface_form) throw new Error('Tokenizer surface mismatch')
    cursor = start + token.surface_form.length
    return { ...token, start, end: cursor }
  })
  const result: JapaneseToken[] = []
  for (let i = 0; i < morphemes.length; i++) {
    const first = morphemes[i]
    if (!/[\p{L}\p{N}]/u.test(first.surface_form)) continue
    let base = first.basic_form && first.basic_form !== '*' ? first.basic_form : first.surface_form
    const forms = [base]
    let end = first.end
    let reading = first.reading ?? null
    let verb = first.pos === '動詞' || first.pos === '形容詞'
    let next = morphemes[i + 1]
    if (
      first.pos === '名詞' &&
      first.pos_detail_1 === 'サ変接続' &&
      next?.basic_form === 'する' &&
      next.start === end
    ) {
      base = first.surface_form + 'する'
      forms.unshift(base)
      verb = true
      end = next.end
      reading = reading && next.reading ? reading + next.reading : null
      i++
    }
    while (
      verb &&
      (next = morphemes[i + 1]) &&
      next.start === end &&
      (next.pos === '助動詞' ||
        (next.pos === '助詞' && ['て', 'で'].includes(next.surface_form)) ||
        (next.pos === '動詞' && ['非自立', '接尾'].includes(next.pos_detail_1)))
    ) {
      end = next.end
      reading = reading && next.reading ? reading + next.reading : null
      i++
    }
    result.push({
      text: text.slice(first.start, end),
      base,
      reading,
      pos: first.pos,
      start: first.start,
      end,
      known: first.word_type === 'KNOWN',
      forms: [...new Set(forms)]
    })
  }
  return result
}
export function lookupForms(text: string, tokens: readonly JapaneseToken[]): string[] {
  const forms = new Set<string>()
  // A phrase remains selectable by units in the reader. Lookup does not pretend
  // that a first token is the dictionary form of the entire sentence.
  if (tokens.length === 1 && tokens[0].start === 0 && tokens[0].end === text.length)
    for (const form of tokens[0].forms) if (form !== text && form.length <= 64) forms.add(form)
  return [...forms].slice(0, 4)
}
