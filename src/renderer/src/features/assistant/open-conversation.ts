import { createConversationStore, leaveConversation, type Leaving } from './conversation-store'
import type { ChatsApi, SavedChat } from '../../../../shared/contracts/chats'
import { reconcileDispatches, type ReconcileApi, type ReconciledProposal } from './reconcile'
import type { AssistantMessage } from './state'
import { within } from './card-dispatch'

// 0110 / A11: reopening a saved conversation. Nothing else may replace the open
// conversation while a card is still sending (its later items would go out
// unseen), and nothing can be sent until the unsettled writes of the reopened
// conversation have been looked up, so the next question carries their receipts.

// Card phases in which writes are being recorded, sent or undone.
export const WRITING_PHASES: readonly string[] = ['saving', 'undoing']
export const writesInFlight = (cards: readonly { readonly phase: string }[]): boolean =>
  cards.some((card) => WRITING_PHASES.includes(card.phase))

export interface Opening {
  readonly id: string
  deleted: boolean
}

export interface OpenConversationDeps {
  // A turn is running or another conversation is being opened.
  busy(): boolean
  writesInFlight(): boolean
  leaving?: Pick<Leaving<SavedChat>, 'store' | 'sync' | 'cards' | 'ask'>
  replace?(chat: SavedChat): void
  // While held, questions are not sent and nothing else replaces the conversation.
  hold(opening: Opening): void
  release(): void
  readonly chats: Pick<ChatsApi, 'open'>
  readonly reconcileApi: ReconcileApi
  // Switches the page to the conversation; returns what it now shows.
  show(chat: SavedChat): readonly AssistantMessage[]
  isCurrent(chatId: string): boolean
  // Stores the decided receipts with the conversation.
  applyReconciled(reconciled: readonly ReconciledProposal[]): Promise<unknown>
  readonly reconcileWaitMs: number
}

export type OpenConversationResult = 'opened' | 'busy' | 'writing' | 'failed'

export async function openSavedConversation(
  id: string,
  deps: OpenConversationDeps
): Promise<OpenConversationResult> {
  if (deps.busy()) return 'busy'
  if (deps.writesInFlight()) return 'writing'
  const opening: Opening = { id, deleted: false }
  let opened: SavedChat | undefined
  deps.hold(opening)
  try {
    // A caller with no open conversation has nothing to save or discard.
    const outcome = await leaveConversation<SavedChat>({
      ...(deps.leaving ?? {
        store: createConversationStore(
          async () => ({ result: 'stored' }),
          () => {}
        ),
        cards: () => '',
        ask: async () => false
      }),
      cancelled: () => opening.deleted,
      writing: deps.writesInFlight,
      read: async () => {
        const result = await deps.chats.open(id).catch(() => null)
        return result?.ok && !opening.deleted ? result.chat : null
      },
      go: (chat) => {
        deps.replace?.(chat)
        opened = chat
      }
    })
    if (outcome !== 'gone') return outcome === 'writing' ? 'writing' : 'failed'
    if (!opened || opening.deleted) return 'failed'
    const chat: SavedChat = opened
    const messages = deps.show(chat)
    const reconciled = await within(
      reconcileDispatches(messages, deps.reconcileApi),
      deps.reconcileWaitMs,
      [] as ReconciledProposal[]
    )
    if (reconciled.length && deps.isCurrent(chat.id) && !opening.deleted)
      await deps.applyReconciled(reconciled)
    return opening.deleted ? 'failed' : 'opened'
  } finally {
    deps.release()
  }
}
