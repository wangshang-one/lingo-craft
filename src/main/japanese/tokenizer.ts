/// <reference path="./kuromoji.d.ts" />
import { builder } from 'kuromoji'
import { analysisUnits, validAnalysisText, type MorphToken } from '../modules/japanese'
import type { JapaneseAnalysis } from '../../shared/contracts/dictionary'

// The only runtime import of Kuromoji. Called inside the analysis worker.
export function createJapaneseTokenizer(dictionaryPath: string) {
  let ready: Promise<{ tokenize(text: string): MorphToken[] }> | null = null
  return async (text: string): Promise<JapaneseAnalysis> => {
    if (!validAnalysisText(text)) return { ok: false, code: 'invalid_text' }
    ready ??= new Promise((resolve, reject) =>
      builder({ dicPath: dictionaryPath }).build((error, tokenizer) =>
        error ? reject(error) : resolve(tokenizer)
      )
    )
    try {
      const tokenizer = await ready
      return { ok: true, text, tokens: analysisUnits(text, tokenizer.tokenize(text)) }
    } catch {
      ready = null
      return { ok: false, code: 'unavailable' }
    }
  }
}
