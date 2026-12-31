import type { AiChatTurn, AiExample, AiProposalStatus } from '../../../../shared/contracts/ai'
import type {
  ExampleSaveRequest,
  ExampleSaveResult,
  ExampleTarget,
  ExampleTargetResult
} from '../../../../shared/contracts/words'

export interface ExampleCardItem {
  original: AiExample
  ja: string
  reading: string
  zh: string
  selected: boolean
  selectionTouched: boolean
  keepReading: boolean
  keepZh: boolean
}
export interface ExampleCardState {
  id: string
  messageId: string
  proposalId?: string
  model: string
  items: ExampleCardItem[]
  target: ExampleTarget | null
  targetInfo: ExampleTargetResult | null
  targetVersion: number
  loading: boolean
  addToWords: boolean
  phase: 'pending' | 'saving' | 'saved' | 'failed' | 'discarded' | 'undoing' | 'undone'
  operationStatus?: AiProposalStatus
  submitted?: ExampleSaveRequest
  result?: Extract<ExampleSaveResult, { ok: true }>
  // A11: 'not_recorded' / 'stopped': nothing was sent; the save can be retried.
  error?:
    Extract<ExampleSaveResult, { ok: false }>['code'] | 'undo_failed' | 'not_recorded' | 'stopped'
  // 0118: saved without asking (the setting is on); such a card can be undone.
  auto?: boolean
  undoResults?: {
    ja: string | null
    result: 'recordNewer' | 'changeErrorUndo' | 'exampleRemoved' | 'exampleGone'
  }[]
  // The word was added to the list by this save (undone with it).
  addedWord?: boolean
}
export const sameJapanese = (a: string, b: string) =>
  a.normalize('NFC').trim() === b.normalize('NFC').trim()
export const duplicateExample = (card: ExampleCardState, ja: string) =>
  card.targetInfo?.ok === true && card.targetInfo.examples.some((item) => sameJapanese(item.ja, ja))
export function defaultExampleTarget(turns: readonly AiChatTurn[]): ExampleTarget | null {
  const contexts =
    [...turns].reverse().find((turn) => turn.role === 'user' && turn.contexts?.length)?.contexts ??
    []
  if (contexts.some((ctx) => ctx.kind === 'selection')) return null
  const targets = contexts.flatMap((ctx) => (ctx.wordTarget ? [ctx.wordTarget] : []))
  return targets.length === 1 ? targets[0] : null
}
export function selectedExampleItems(card: ExampleCardState): ExampleCardItem[] {
  return card.items.filter((item) => item.selected && !duplicateExample(card, item.ja))
}
export function exampleCardRequest(card: ExampleCardState): ExampleSaveRequest | null {
  if (card.submitted) return card.submitted
  if (!card.target || !card.targetInfo?.ok || card.loading) return null
  const selected = selectedExampleItems(card)
  if (
    !selected.length ||
    selected.some(
      (item) =>
        !item.ja.trim() ||
        item.ja.length > 2000 ||
        (item.keepReading && (!item.reading.trim() || item.reading.length > 2000)) ||
        (item.keepZh && (!item.zh.trim() || item.zh.length > 2000))
    )
  )
    return null
  return {
    requestId: card.id,
    target: card.target,
    addToWords: !card.targetInfo.saved && card.addToWords,
    model: card.model,
    examples: selected.map((item) => ({
      ja: item.ja,
      reading: item.keepReading ? item.reading : null,
      zh: item.keepZh ? item.zh : null,
      edited:
        item.ja !== item.original.ja ||
        item.reading !== item.original.reading ||
        item.zh !== item.original.zh
    }))
  }
}
