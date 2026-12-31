import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction
} from '@/ui/alert-dialog'
import { pageSaves } from '../../saving'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { AI_ERROR_KEY, AI_PROVIDER_NAME, useI18n } from '@/i18n'
import {
  AI_ATTACHMENT_LIMITS,
  AI_WEB_SEARCH_TARGETS,
  type AiAttachment,
  type AiAttachProblem,
  type AiAttachResult,
  type AiChatTurn,
  type AiContext,
  type AiErrorCode,
  type AiModel,
  type AiProvider,
  type AiResult,
  type AiPurpose,
  type AiStatusResult,
  type AiReaderPage,
  type AiTarget,
  type AskAssistant,
  type ReadAssistantPage,
  type ShareReaderPage
} from '../../../../shared/contracts/ai'
import {
  chatHistory,
  markMissing,
  fitAttachments,
  emptyAssistant,
  recordProposalStatuses,
  receiveChat,
  clearProposalDispatch,
  recordProposalDispatch,
  omitEarlier,
  storedProposalIds,
  sameRecipient,
  type AssistantMessage,
  type AssistantState,
  type RecordDispatch
} from './state'
import { applyReconciled } from './reconcile'
import { openSavedConversation, writesInFlight, type Opening } from './open-conversation'
import {
  createConversationStore,
  leaveConversation,
  afterSending,
  type ConversationStore,
  type Field
} from './conversation-store'
import { storeDispatch } from './card-dispatch'
import type {
  ChatRetention,
  ChatProposalStatus,
  ChatRecipient,
  SavedChatMessage
} from '../../../../shared/contracts/chats'
import { useExampleCards } from './useExampleCards'
import { useNoteCards } from './useNoteCards'
import { changeProposalStatus, useChangeCards } from './useChangeCards'
import { useMediaQuery } from '@/ui/use-media-query'
import {
  LAYOUT_KEY,
  SIDE_MAX,
  SIDE_MIN,
  dockMax,
  readLayout,
  writeLayout,
  type AssistantLayout,
  type AssistantMode
} from './layout'

// 0116: where an open assistant shows. A window narrower than 900 px uses a
// sheet; otherwise the chosen mode, docked or floating (spec D9, 0133: docking
// is allowed whenever there is room).
export type AssistantPlacement = 'closed' | 'side' | 'float' | 'sheet'
export const NARROW_QUERY = '(max-width: 899px)'

function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    const update = () => setWidth(window.innerWidth)
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  return width
}

function loadLayout(): AssistantLayout {
  try {
    return readLayout(localStorage.getItem(LAYOUT_KEY))
  } catch {
    return readLayout(null)
  }
}

type Ready = Extract<AiStatusResult, { ok: true }>
// 0110: what a finished message keeps in the saved history, and back. Attached
// items keep their text and source only; card state stays in this window.
function toSaved(message: AssistantMessage): SavedChatMessage {
  const {
    id: _id,
    proposalIds: _proposalIds,
    contexts,
    restored: _restored,
    state,
    ...rest
  } = message
  return {
    ...rest,
    state: state === 'streaming' ? 'stopped' : state,
    ...(contexts?.length
      ? {
          contexts: contexts.map(({ kind, text, reading, definition, sourceName, page }) => ({
            kind,
            text,
            ...(reading !== undefined ? { reading } : {}),
            ...(definition !== undefined ? { definition } : {}),
            ...(sourceName !== undefined ? { sourceName } : {}),
            ...(page !== undefined ? { page } : {})
          }))
        }
      : {})
  }
}

function fromSaved(item: SavedChatMessage): AssistantMessage {
  return {
    ...item,
    id: crypto.randomUUID(),
    restored: true,
    contexts: item.contexts?.map((ctx) => ({ ...ctx, id: crypto.randomUUID() }))
  }
}

// Card phases that no longer wait for the user (0118 adds undone).
const SETTLED: readonly string[] = ['saved', 'discarded', 'undone']

export const connectionTarget = (status: Ready): AiTarget | null =>
  status.mode === 'chatgpt'
    ? status.chatgpt.planAvailable
      ? 'chatgpt'
      : null
    : status.api.provider && status.api.providers[status.api.provider].enabled
      ? status.api.provider
      : null
export function connectionModel(
  status: Ready | null,
  models: readonly AiModel[]
): AiModel | undefined {
  if (!status) return undefined
  const target = connectionTarget(status)
  if (!target) return undefined
  const saved = target === 'chatgpt' ? status.chatgpt.model : status.api.providers[target].model
  return saved ? models.find((row) => row.id === saved) : models[0]
}
function connectionRecipient(status: Ready): ChatRecipient | null {
  const target = connectionTarget(status)
  if (!target) return null
  if (target !== 'chatgpt') return { target }
  const registrationId = status.chatgpt.registrationId
  return registrationId ? { target, registrationId } : null
}

interface Retry {
  questionId: string
  answerId: string
}

interface QuestionFiles {
  files: readonly AiAttachment[]
  retry?: Retry
}

interface PendingHistoryTransfer extends QuestionFiles {
  readonly opening: symbol
  readonly recipient: ChatRecipient
  send(connection: Ready, newConversation: boolean): void
}

// A11: how long a card waits for its dispatch record to be stored, and how long
// a reopened conversation waits for its lookups, before going on without them.
const DISPATCH_RECORD_WAIT_MS = 3000
const RECONCILE_WAIT_MS = 5000

function useAssistantState() {
  // A11: set below, once the conversation can be saved.
  const recordDispatch = useRef<RecordDispatch>(async () => false)
  const dispatching: RecordDispatch = (proposalId, writes) =>
    recordDispatch.current(proposalId, writes)
  const dropDispatch = useRef<(proposalId: string) => void>(() => undefined)
  const forgetDispatch = (proposalId: string) => dropDispatch.current(proposalId)
  const exampleCards = useExampleCards({ dispatching, forgetDispatch })
  const noteCards = useNoteCards({ dispatching, forgetDispatch })
  // 0118: further changes; pages are told to read again through the same signals.
  const changeCards = useChangeCards({
    observed: (id, status) => observeProposalStatuses(new Map([[id, status]])),
    dispatching,
    forgetDispatch,
    isEditing: (id) => noteCards.isEditing(id),
    wordsChanged: () => exampleCards.changed(),
    notesChanged: () => noteCards.changed()
  })
  const cardActions = useRef({ exampleCards, noteCards, changeCards })
  cardActions.current = { exampleCards, noteCards, changeCards }
  const { t } = useI18n()
  const [state, setState] = useState<AssistantState>(emptyAssistant)
  const current = useRef(state)
  const change = useCallback((work: (state: AssistantState) => AssistantState) => {
    current.current = work(current.current)
    setState(current.current)
  }, [])
  const [open, setOpenState] = useState(false)
  const openRef = useRef(false)
  // The input takes the focus when the user opens the assistant or switches its
  // mode, not when it only moves because the window was resized (0116).
  const focusInput = useRef(false)
  const setOpen = useCallback((next: boolean) => {
    if (next) focusInput.current = true
    openRef.current = next
    if (!next) setShowHistory(false)
    setOpenState(next)
  }, [])
  // Closed from inside the assistant: the top-right button takes the focus
  // once it is shown again (it reads this flag once).
  const focusBack = useRef(false)
  const closeToButton = useCallback(() => {
    focusBack.current = true
    setOpen(false)
  }, [setOpen])
  const takeFocusBack = useCallback(() => {
    const wanted = focusBack.current
    focusBack.current = false
    return wanted
  }, [])
  // Counts model and effort changes made here, so Settings → AI services reads
  // them again (the same setting, 0116).
  const [modelRevision, setModelRevision] = useState(0)
  // 0116: the last mode and sizes; read once, written only when the user changes them.
  const [layout, setLayout] = useState(loadLayout)
  const layoutRef = useRef(layout)
  const changeLayout = useCallback((change: Partial<AssistantLayout>) => {
    const next = { ...layoutRef.current, ...change }
    layoutRef.current = next
    setLayout(next)
    try {
      localStorage.setItem(LAYOUT_KEY, writeLayout(next))
    } catch {
      /* Kept for this session only if storage is unavailable. */
    }
  }, [])
  const narrow = useMediaQuery(NARROW_QUERY)
  const sideMax = dockMax(useWindowWidth())
  const placement: AssistantPlacement = !open
    ? 'closed'
    : narrow
      ? 'sheet'
      : layout.mode === 'side'
        ? 'side'
        : 'float'
  const [status, setStatus] = useState<Ready | null>(null)
  const [catalog, setCatalog] = useState<{
    recipient: ChatRecipient
    models: readonly AiModel[]
  } | null>(null)
  const recipient = status && connectionRecipient(status)
  const models =
    catalog && recipient && sameRecipient(catalog.recipient, recipient) ? catalog.models : []
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogError, setCatalogError] = useState<AiErrorCode | null>(null)
  const [deletionFailure, setDeletionFailure] = useState<
    'chatRetentionNotSaved' | 'assistantHistoryDeleteFailed' | null
  >(null)
  const [showHistory, setShowHistory] = useState(false)
  const [connectionPickerOpen, setConnectionPickerOpen] = useState(false)
  const [connectionBusy, setConnectionBusy] = useState(false)
  const connectionChange = useRef(false)
  const [modelBusy, setModelBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const field = useRef<Field>({ text: '', typed: 0 })
  const [draft, setDraft] = useState('')
  function put(next: Field) {
    field.current = next
    setDraft(next.text)
  }
  const suggested = useRef(false)
  function edits() {
    const cards = cardActions.current
    const notes = cards.noteCards
      .liveCards()
      .filter(
        (card) =>
          !SETTLED.includes(card.phase) &&
          (card.title !== card.originalTitle ||
            card.sections.some((section, index) => section.text !== card.originalSections[index]))
      )
      .map((card) => [card.id, card.title, card.sections.map((section) => section.text)])
    const examples = cards.exampleCards
      .liveCards()
      .filter(
        (card) =>
          !SETTLED.includes(card.phase) &&
          card.items.some(
            (item) =>
              item.ja !== item.original.ja ||
              item.reading !== item.original.reading ||
              item.zh !== item.original.zh
          )
      )
      .map((card) => [card.id, card.items.map((item) => [item.ja, item.reading, item.zh])])
    return notes.length || examples.length ? JSON.stringify([notes, examples]) : ''
  }
  const [discardCards, setDiscardCards] = useState<((discard: boolean) => void) | null>(null)
  const pendingHistory = useRef<PendingHistoryTransfer | null>(null)
  const historyDecision = useRef(0)
  const openingHistory = useRef<Opening | null>(null)
  const settingsActivity = useCallback((running: boolean) => {
    if (running && (openingHistory.current || connectionChange.current)) return false
    connectionChange.current = running
    setConnectionBusy(running)
    return true
  }, [])
  const [historyReceiverLabel, setHistoryReceiverLabel] = useState<string | null>(null)
  const [acknowledged, setAcknowledged] = useState(() => {
    try {
      // v3 (0110): conversations are now saved on this computer; shown once more.
      // v4 (0117): files the user uploads are sent too; shown once more.
      return localStorage.getItem('lingo-craft.assistant-disclosure-v5') === '1'
    } catch {
      return false
    }
  })
  const nextPurpose = useRef<AiPurpose>('chat')
  // 0110: this conversation's ID in the saved history (a new one per new chat).
  const chatId = useRef<string>(crypto.randomUUID())
  const [historyNotice, setHistoryNotice] = useState<
    { kind: 'not_saved' } | { kind: 'removed'; count: number } | null
  >(null)
  // A14: a card of these messages still waits or writes, so they stay in view.
  const cardBusy = (messageIds?: ReadonlySet<string>) => {
    const cards = cardActions.current
    return (
      [...cards.exampleCards.liveCards(), ...cards.noteCards.liveCards()].some(
        (card) => (!messageIds || messageIds.has(card.messageId)) && !SETTLED.includes(card.phase)
      ) ||
      cards.changeCards
        .liveCards()
        .some(
          (card) =>
            (!messageIds || messageIds.has(card.messageId)) &&
            ['loading', 'pending', 'saving', 'failed', 'undoing'].includes(card.phase)
        )
    )
  }
  // A settled application outcome is retained even while its reply is streaming.
  // A late save still decides which rounds and files survived.
  const [store] = useState<ConversationStore<ReadonlySet<string>>>(() =>
    // The provider keeps the store for its lifetime. Its writer reads live messages and cards.
    createConversationStore(
      async () => {
        const opening = store.opening
        const id = chatId.current
        const messages = current.current.messages.filter(
          (message) =>
            message.state !== 'streaming' ||
            message.proposalStatuses?.some(
              (status) => status !== null && status !== 'awaiting_user_confirmation'
            )
        )
        // Spec A14: a message whose card still waits or writes keeps its round.
        // Store replies index the submitted items, never the live transcript.
        const sent = messages.map(({ id, proposalIds, attachments }) => ({
          id,
          proposalIds,
          fileIds: attachments?.map((file) => file.id)
        }))
        const items = messages.map((message) =>
          cardBusy(new Set([message.id]))
            ? { ...toSaved(message), retain: true as const }
            : toSaved(message)
        )
        const result = await window.chats
          .save({ id, items })
          .catch(() => ({ ok: false as const, code: 'failed' as const }))
        if (store.opening !== opening) return { result: 'failed' }
        if (!result.ok) return { result: result.code === 'full' ? 'full' : 'failed' }
        const missing = result.missing ?? []
        if (missing.length)
          change((value) => ({ ...value, messages: markMissing(value.messages, missing) }))
        const records = storedProposalIds(sent, result.records)
        // Spec A14: the stored copy left out its oldest removable rounds; the
        // transcript follows it and says so (as when the conversation is reopened).
        // When nothing could be left out, the conversation is full.
        if (result.omitted) {
          const dropped = new Set(
            (result.dropped ?? []).flatMap((position) => sent[position]?.id ?? [])
          )
          const next = omitEarlier(current.current, dropped, cardBusy)
          const files = sent
            .filter((message) => dropped.has(message.id))
            .flatMap((message) => message.fileIds ?? [])
          change(() => ({ ...next, messages: markMissing(next.messages, files) }))
          releaseFiles(files)
        } else change((value) => (value.full ? { ...value, full: false } : value))
        setHistoryNotice(result.removed ? { kind: 'removed', count: result.removed } : null)
        return { result: 'stored', saved: records }
      },
      (last) => {
        if (last === 'stored') return
        if (last === 'full') change((value) => ({ ...value, full: true }))
        setHistoryNotice({ kind: 'not_saved' })
      }
    )
  )
  const persist = useCallback(() => {
    store.changed()
    return store.store()
  }, [store])
  function releaseFiles(candidates: readonly string[]) {
    const { messages, files, coming } = current.current
    const unused = new Set(candidates)
    for (const file of files) unused.delete(file.id)
    for (const file of coming) unused.delete(file.id)
    for (const message of messages)
      for (const file of message.attachments ?? []) unused.delete(file.id)
    const ids = [...unused]
    for (let start = 0; start < ids.length; start += 400)
      void window.ai.attachRelease(ids.slice(start, start + 400)).catch(() => undefined)
  }
  function lastQuestion(retry: Retry) {
    const { messages } = current.current
    const question = messages.at(-2)
    return messages.at(-1)?.id === retry.answerId && question?.id === retry.questionId
      ? question
      : undefined
  }
  function mayRegenerate(retry: Retry) {
    const question = lastQuestion(retry)
    if (!question || current.current.active) return false
    if (cardBusy()) {
      setNotice(t('exampleResolveBeforeRegenerate'))
      return false
    }
    return !current.current.full
  }
  function stillPresent({ files, retry }: QuestionFiles) {
    if (retry) return !!lastQuestion(retry)
    return files.every((file) => current.current.files.some((item) => item === file))
  }
  // Take the whole question before replacing its answer or leaving its conversation.
  async function takeQuestion(question: QuestionFiles) {
    if (!stillPresent(question)) return false
    const ids = question.files.map((file) => file.id)
    if (!ids.length) return true
    const opening = store.opening
    const result = await window.ai.attachTake(ids).catch(() => null)
    if (opening !== store.opening || !stillPresent(question)) return false
    if (result?.ok) return true
    if (result?.missing.length)
      change((value) => ({ ...value, messages: markMissing(value.messages, result.missing) }))
    if (question.retry && !mayRegenerate(question.retry)) return false
    setNotice(
      t(result?.code === 'attachment_missing' ? 'aiErrorAttachmentMissing' : 'aiErrorFailed')
    )
    return false
  }
  async function switchChat(action: () => void, carry: QuestionFiles = { files: [] }) {
    if (openingHistory.current || connectionChange.current || current.current.active) return
    const opening = { id: chatId.current, deleted: false }
    openingHistory.current = opening
    try {
      const outcome = await leaveConversation({
        ...leaving,
        cancelled: () => opening.deleted,
        writing: cardsWriting,
        read: async () => ((await takeQuestion(carry)) ? action : null),
        go: (run) => {
          openingHistory.current = null
          if (stillPresent(carry)) run()
        }
      })
      if (outcome === 'writing' && !opening.deleted) setNotice(t('assistantWaitForChanges'))
    } finally {
      if (openingHistory.current === opening) openingHistory.current = null
      if (carry.files.length) releaseFiles(carry.files.map((file) => file.id))
    }
  }
  // A11: the writes' identities are stored with the conversation before they
  // are sent. True only once the save confirms that this proposal's record is
  // in the stored copy; otherwise the card sends nothing and can be retried
  // (the library unavailable, the proposal no longer in this conversation, the
  // conversation full, the save failed or took longer than 3 seconds).
  recordDispatch.current = (proposalId, writes) =>
    storeDispatch(writes, {
      status: () => window.notes.status(),
      apply: (dispatch) => {
        const next = recordProposalDispatch(current.current, proposalId, dispatch)
        if (next === current.current) return false
        change(() => next)
        return true
      },
      persist: async () => {
        const number = store.changed()
        void store.store()
        return (await store.upTo(number))?.has(proposalId) ?? false
      },
      waitMs: DISPATCH_RECORD_WAIT_MS
    })
  dropDispatch.current = (proposalId) => {
    const next = clearProposalDispatch(current.current, proposalId)
    if (next === current.current) return
    change(() => next)
    void persist()
  }
  // A card still recording, sending or undoing writes.
  const cardsWriting = () =>
    writesInFlight([
      ...cardActions.current.exampleCards.liveCards(),
      ...cardActions.current.noteCards.liveCards(),
      ...cardActions.current.changeCards.liveCards()
    ])
  const observeProposalStatuses = useCallback(
    (observed: ReadonlyMap<string, ChatProposalStatus>) => {
      const next = recordProposalStatuses(current.current, observed)
      if (next === current.current) return
      change(() => next)
      void persist()
    },
    [change, persist]
  )
  const syncCards = useCallback(() => {
    const cards = cardActions.current
    const observed = new Map<string, ChatProposalStatus>()
    for (const card of cards.changeCards.liveCards()) {
      const status = changeProposalStatus(card)
      if (status) observed.set(card.proposalId, status)
    }
    for (const card of [...cards.noteCards.liveCards(), ...cards.exampleCards.liveCards()]) {
      if (!card.proposalId) continue
      const status =
        card.phase === 'saving' || card.phase === 'undoing'
          ? 'outcome_unknown'
          : card.phase === 'undone'
            ? 'undone'
            : card.error === 'undo_failed' ||
                (card.phase === 'saved' && card.error === 'record_newer')
              ? 'outcome_unknown'
              : card.phase === 'discarded' && card.operationStatus !== 'outcome_unknown'
                ? 'discarded'
                : card.operationStatus
      if (status) observed.set(card.proposalId, status)
    }
    observeProposalStatuses(observed)
  }, [observeProposalStatuses])
  const leaving = {
    store,
    sync: syncCards,
    cards: edits,
    ask: () => new Promise<boolean>((resolve) => setDiscardCards(() => resolve))
  }
  useLayoutEffect(syncCards, [noteCards.cards, exampleCards.cards, changeCards.cards, syncCards])
  useLayoutEffect(
    () =>
      pageSaves.register(async () => {
        syncCards()
        await store.store()
        for (;;) {
          syncCards()
          const pending = store.pending()
          if (!pending) break
          await pending
        }
        return !store.held() && !edits() && !cardsWriting()
      }),
    [store, syncCards]
  )
  useLayoutEffect(
    () =>
      pageSaves.draft(() => {
        syncCards()
        return (
          (!!field.current.text && !suggested.current) ||
          !!current.current.files.length ||
          !!current.current.coming.length ||
          !!edits() ||
          cardsWriting() ||
          store.held()
        )
      }),
    [store, syncCards]
  )

  // Spec A4: every request starts with search on (shortcuts included) unless
  // the user switched it off in this session.
  const [searchPreference, setSearchPreference] = useState<boolean | null>(null)
  const searchPreferenceRef = useRef(searchPreference)
  const changeWebSearch = useCallback((on: boolean) => {
    searchPreferenceRef.current = on
    setSearchPreference(on)
  }, [])
  // 0118: the reader's current page, read when a question is sent.
  const readerPage = useRef<ReadAssistantPage | null>(null)
  const turnReader = useRef<{ turnId: string; read: ReadAssistantPage } | null>(null)
  const shareReaderPage = useCallback<ShareReaderPage>((read) => {
    readerPage.current = read
    return () => {
      if (readerPage.current === read) readerPage.current = null
    }
  }, [])
  const currentPage = async (read: ReadAssistantPage | null): Promise<AiReaderPage | null> => {
    if (!read) return null
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), 3000)
    })
    try {
      return await Promise.race([read().catch(() => null), late])
    } finally {
      clearTimeout(timer)
    }
  }
  // A turn stopped before it reached the main process (0118: while the page is read).
  const stoppedBeforeStart = useRef<string | null>(null)
  const refreshVersion = useRef(0)
  const refresh = useCallback(async () => {
    const version = ++refreshVersion.current
    const result = await window.ai.status().catch(() => null)
    if (version !== refreshVersion.current) return null
    const ready = result?.ok ? result : null
    setStatus(ready)
    const recipient = ready && connectionRecipient(ready)
    setCatalogError(null)
    if (!recipient) {
      setCatalog(null)
      setCatalogLoading(false)
      return ready
    }
    setCatalogLoading(true)
    // Reopening keeps the catalog for this connection visible during revalidation.
    const list = await window.ai
      .models(recipient.target, recipient.registrationId)
      .catch(() => null)
    if (version !== refreshVersion.current) return null
    if (list?.ok) setCatalog({ recipient, models: list.models })
    else setCatalogError(list?.code ?? 'failed')
    if (
      recipient.target === 'chatgpt' &&
      list &&
      !list.ok &&
      ['unauthorized', 'plan_usage_disabled', 'not_configured', 'client_configuration'].includes(
        list.code
      )
    ) {
      const latest = await window.ai.status().catch(() => null)
      if (version !== refreshVersion.current) return null
      const currentStatus = latest?.ok ? latest : null
      setStatus(currentStatus)
      setCatalogLoading(false)
      setModelRevision((value) => value + 1)
      return currentStatus
    }
    setCatalogLoading(false)
    return ready
  }, [])
  const invalidateCatalog = useCallback(() => {
    refreshVersion.current += 1
    setCatalog(null)
    setCatalogError(null)
    setCatalogLoading(false)
  }, [])
  const connectionChanged = useCallback(() => {
    invalidateCatalog()
    if (openRef.current) void refresh()
    else setStatus(null)
  }, [invalidateCatalog, refresh])

  function openConnectionPicker() {
    setOpen(true)
    setConnectionPickerOpen(true)
  }

  function chooseAccount(id: string) {
    if (id !== status?.chatgpt.registrationId)
      void chooseConnection(() => window.ai.selectChatgpt(id))
  }

  function chooseApiProvider(provider: AiProvider) {
    if (provider !== status?.api.provider)
      void chooseConnection(() => window.ai.useProvider(provider))
  }

  async function chooseConnection(work: () => Promise<AiResult>) {
    if (connectionChange.current || openingHistory.current) return
    connectionChange.current = true
    setConnectionBusy(true)
    invalidateCatalog()
    try {
      const result = await work()
      if (!result.ok) setNotice(t(AI_ERROR_KEY[result.code] ?? 'aiErrorFailed'))
      else {
        setNotice(null)
        setModelRevision((value) => value + 1)
      }
    } catch {
      setNotice(t('aiErrorFailed'))
    } finally {
      await refresh()
      connectionChange.current = false
      setConnectionBusy(false)
    }
  }
  useEffect(() => {
    const unsubscribe = window.ai.onChatEvent((event) => {
      const accepted = current.current.active === event.turnId
      if (event.kind === 'readerPageRequest') {
        const bound = turnReader.current
        if (accepted && bound?.turnId === event.turnId) {
          void bound
            .read(event.page)
            .catch(() => null)
            .then((page) => {
              if (current.current.active === event.turnId && turnReader.current === bound)
                return window.ai.readerPageResponse(event.turnId, event.requestId, page)
            })
            .catch(() => undefined)
        }
        return
      }
      if (
        (event.kind === 'done' || event.kind === 'error') &&
        turnReader.current?.turnId === event.turnId
      )
        turnReader.current = null
      const streamed = accepted
        ? current.current.messages.find((item) => item.id === event.turnId)
        : null
      change((value) => receiveChat(value, event))
      if (accepted && (event.kind === 'done' || event.kind === 'error')) void persist()
      if (
        streamed?.target === 'chatgpt' &&
        event.kind === 'error' &&
        ['unauthorized', 'plan_usage_disabled', 'not_configured', 'client_configuration'].includes(
          event.code
        )
      ) {
        void refresh()
        setModelRevision((value) => value + 1)
      }
      if (!accepted || event.kind !== 'proposal') return
      const index = current.current.messages.findIndex((message) => message.id === event.turnId)
      const message = current.current.messages[index]
      if (!message) return
      const history = current.current.messages.slice(0, index)
      const proposal = event.proposal
      const auto = event.auto === true
      const canApply = () =>
        current.current.active === event.turnId &&
        stoppedBeforeStart.current !== event.turnId &&
        !connectionChange.current
      const run = async () => {
        const cards = cardActions.current
        if (proposal.kind === 'note')
          return cards.noteCards.propose(
            message,
            history,
            proposal.note,
            event.proposalId,
            auto,
            canApply
          )
        if (proposal.kind === 'examples')
          return cards.exampleCards.propose(
            { ...message, examples: proposal.examples },
            history,
            proposal.entryId ? { kind: 'entry', entryId: proposal.entryId } : undefined,
            event.proposalId,
            auto,
            canApply
          )
        return cards.changeCards.propose(message.id, event.proposalId, proposal, auto, canApply)
      }
      void run()
        .catch(() => 'outcome_unknown' as const)
        .then((outcome) => {
          if (auto) {
            observeProposalStatuses(new Map([[event.proposalId, outcome]]))
            return window.ai.proposalResponse(event.turnId, event.proposalId, outcome)
          }
        })
        .catch(() => undefined)
    })
    return () => {
      unsubscribe()
      turnReader.current = null
      const id = current.current.active
      if (id) void window.ai.chatCancel(id)
    }
  }, [change, observeProposalStatuses, persist, refresh])
  useEffect(() => {
    if (open) void refresh()
  }, [open, refresh])

  async function send(
    content: string,
    purpose: AiPurpose = nextPurpose.current,
    contexts: readonly AiContext[] = current.current.pending,
    retry?: Retry,
    // 0109: the switch at the time of sending; a regenerated turn keeps its own.
    search: boolean = searchPreferenceRef.current ?? true,
    // 0117: files with this question (a regenerated turn keeps its own).
    files: readonly AiAttachment[] = current.current.files,
    connection = status,
    historyApproved = false,
    keepDraft = retry !== undefined,
    taken = field.current
  ): Promise<void> {
    if (retry && !mayRegenerate(retry)) return
    if (
      current.current.active ||
      // Spec A14: a full conversation takes no more turns; a new chat goes on.
      current.current.full ||
      (!historyApproved && !keepDraft && current.current.coming.length > 0) ||
      openingHistory.current ||
      !acknowledged ||
      connectionChange.current ||
      pendingHistory.current
    )
      return
    // Files alone may be sent: the question then asks to look at them.
    const question = content.trim() || (files.length ? t('assistantFilesOnly') : '')
    if (!question) return
    const recipient = connection && connectionRecipient(connection)
    if (!recipient) return
    const { target, registrationId } = recipient
    const source = retry
      ? lastQuestion(retry)
      : [...current.current.messages].reverse().find((message) => message.role === 'user')
    // Legacy conversations have no recipient. Confirm again before reusing a
    // history whose recipient cannot be matched to this send.
    if (source && !historyApproved && !sameRecipient(source.recipient, recipient)) {
      pendingHistory.current = {
        opening: store.opening,
        recipient,
        files,
        retry,
        send: (ready, newConversation) =>
          void send(
            content,
            purpose,
            contexts,
            newConversation ? undefined : retry,
            search,
            files,
            ready,
            true,
            keepDraft,
            taken
          )
      }
      const account =
        target === 'chatgpt'
          ? connection?.chatgpt.registrations.find((entry) => entry.id === registrationId)
          : null
      setHistoryReceiverLabel(
        target !== 'chatgpt'
          ? t(AI_PROVIDER_NAME[target])
          : account
            ? [account.email, t('aiChatgptRegistration', { count: account.number })]
                .filter(Boolean)
                .join(' · ')
            : t('aiModeChatgpt')
      )
      return
    }
    if (retry && files.length) {
      const opening = { id: chatId.current, deleted: false }
      openingHistory.current = opening
      try {
        if (!(await takeQuestion({ files, retry })) || opening.deleted || !mayRegenerate(retry)) {
          releaseFiles(files.map((file) => file.id))
          return
        }
      } finally {
        if (openingHistory.current === opening) openingHistory.current = null
      }
    }
    const model = connectionModel(connection, models)
    const webSearch = search && AI_WEB_SEARCH_TARGETS.includes(target) && model?.webSearch !== false
    // Reserve the local slot before waiting on IPC, preventing rapid double send.
    const id = crypto.randomUUID()
    const questionId = crypto.randomUUID()
    const user = {
      role: 'user' as const,
      content: question,
      contexts,
      ...(files.length
        ? { attachments: files.map(({ id, name, type, size }) => ({ id, name, type, size })) }
        : {})
    }
    store.changed()
    change((value) => ({
      ...value,
      pending: keepDraft ? value.pending : value.pending.filter((item) => !contexts.includes(item)),
      files: keepDraft
        ? value.files
        : value.files.filter((file) => !files.some((sent) => sent.id === file.id)),
      active: id,
      messages: [
        ...(retry ? value.messages.slice(0, -2) : value.messages),
        {
          ...user,
          id: questionId,
          purpose,
          recipient,
          state: 'done',
          ...(webSearch ? { webSearch } : {})
        },
        { id, purpose, target, role: 'assistant', content: '', state: 'streaming' }
      ]
    }))
    setNotice(null)
    if (!keepDraft && field.current.typed === taken.typed) {
      suggested.current = false
      put(afterSending(field.current, taken))
      nextPurpose.current = 'chat'
    }
    const read = readerPage.current
    const page = await currentPage(read)
    // Stopped (or a new conversation) while the page was being read: the main
    // process has no turn to stop yet, so nothing is sent.
    const questionNow = lastQuestion({ questionId, answerId: id })
    if (current.current.active !== id || !questionNow || stoppedBeforeStart.current === id) {
      if (current.current.active === id) {
        change((value) => receiveChat(value, { turnId: id, kind: 'done', stopped: true }))
        void persist()
      }
      return
    }
    if (page && read) turnReader.current = { turnId: id, read }
    const history = chatHistory(current.current.messages.slice(0, -2))
    const fitted = fitAttachments([
      ...history.turns,
      {
        role: questionNow.role,
        content: questionNow.content,
        contexts: questionNow.contexts,
        attachments: questionNow.attachments?.filter((file) => !file.missing)
      }
    ])
    if (history.trimmed) change((value) => ({ ...value, truncated: true }))
    if (fitted.leftOut) setNotice(t('assistantFilesLeftOut', { count: fitted.leftOut }))
    const result = await window.ai
      .chatStart({
        turnId: id,
        purpose,
        turns: fitted.turns,
        expectedTarget: target,
        ...(registrationId ? { registrationId } : {}),
        ...(webSearch ? { webSearch } : {}),
        ...(page ? { readerPage: page } : {})
      })
      .catch(() => ({ ok: false, code: 'failed' }) as const)
    if (current.current.active !== id) return
    if (!result.ok && turnReader.current?.turnId === id) turnReader.current = null
    if (!result.ok)
      change((value) => receiveChat(value, { turnId: id, kind: 'error', code: result.code }))
    if (!result.ok) void persist()
  }
  function clearHistoryTransfer() {
    pendingHistory.current = null
    setHistoryReceiverLabel(null)
  }

  async function resolveHistoryTransfer(action: 'continue' | 'new' | 'cancel') {
    const transfer = pendingHistory.current
    if (!transfer) return
    if (action === 'cancel') {
      clearHistoryTransfer()
      return
    }
    const decision = ++historyDecision.current
    const fresh = await window.ai.status().catch(() => null)
    if (
      decision !== historyDecision.current ||
      pendingHistory.current !== transfer ||
      store.opening !== transfer.opening
    )
      return
    clearHistoryTransfer()
    const newConversation = action === 'new'
    if (!newConversation && transfer.retry && !mayRegenerate(transfer.retry)) return
    if (
      !fresh?.ok ||
      !sameRecipient(connectionRecipient(fresh), transfer.recipient) ||
      current.current.active ||
      connectionChange.current ||
      openingHistory.current
    ) {
      setNotice(t('assistantHistoryConnectionChanged'))
      void refresh()
      return
    }
    if (newConversation) syncCards()
    if (newConversation && cardsWriting()) {
      setNotice(t('assistantWaitForChanges'))
      return
    }
    if (newConversation)
      void switchChat(() => newChat(() => transfer.send(fresh, true), !!transfer.retry), transfer)
    else transfer.send(fresh, false)
  }

  const askAssistant: AskAssistant = (purpose, context) => {
    setOpen(true)
    if (
      openingHistory.current ||
      pendingHistory.current ||
      (field.current.text && !suggested.current)
    ) {
      setNotice(t('assistantKeepDraft'))
      return
    }
    const attached = {
      ...context,
      originalLength: Array.from(context.text).length,
      text: Array.from(context.text).slice(0, 2000).join('')
    }
    change((value) => ({
      ...value,
      pending: [...value.pending.filter((item) => item.id !== context.id), attached].slice(-8)
    }))
    const label = t(
      purpose === 'explain'
        ? 'assistantExplain'
        : purpose === 'analyze'
          ? 'assistantAnalyze'
          : 'assistantExamples'
    )
    const prompt = `${label}：${attached.text.slice(0, 120)}`
    nextPurpose.current = purpose
    suggested.current = true
    put({ ...field.current, text: prompt })
    if (current.current.active) {
      setNotice(t('assistantWait'))
      return
    }
    const suggestion = field.current
    const opening = store.opening
    const { pending, files, coming } = current.current
    const unchanged = () =>
      store.opening === opening &&
      field.current === suggestion &&
      current.current.pending === pending &&
      current.current.files === files &&
      current.current.coming === coming &&
      !openingHistory.current
    void window.ai
      .status()
      .then((result) => {
        if (!unchanged()) return
        if (!result.ok || !connectionTarget(result)) {
          setNotice(t('assistantConnect'))
          return
        }
        if (current.current.active) {
          setNotice(t('assistantWait'))
          return
        }
        if (acknowledged)
          void send(prompt, purpose, undefined, undefined, undefined, undefined, result)
      })
      .catch(() => {
        if (unchanged()) setNotice(t('aiErrorFailed'))
      })
  }
  // Spec A13: only the latest reply is answered again; the new answer takes its
  // place (an earlier reply never discards the turns after it).
  async function regenerate(answerId: string): Promise<void> {
    const user = current.current.messages.at(-2)
    if (user?.role !== 'user') return
    const retry = { questionId: user.id, answerId }
    await send(
      user.content,
      user.purpose,
      user.contexts ?? [],
      retry,
      user.webSearch === true,
      user.attachments ?? []
    )
  }
  async function chooseModel(model: string): Promise<void> {
    const target = status && connectionTarget(status)
    if (
      !target ||
      modelBusy ||
      current.current.active ||
      openingHistory.current ||
      connectionChange.current
    )
      return
    connectionChange.current = true
    setModelBusy(true)
    try {
      const choice = models.find((item) => item.id === model)
      const saved = target === 'chatgpt' ? status.chatgpt : status.api.providers[target]
      const effort = choice?.efforts.includes(saved.effort ?? '') ? saved.effort : null
      const id = target === 'chatgpt' ? (status.chatgpt.registrationId ?? undefined) : undefined
      const result = await window.ai.setModel(target, model, effort, id)
      if (!result.ok) setNotice(t(AI_ERROR_KEY[result.code] ?? 'aiErrorFailed'))
      else setModelRevision((value) => value + 1)
      await refresh()
    } finally {
      connectionChange.current = false
      setModelBusy(false)
    }
  }
  // Saving an explicit effort also pins the model it belongs to.
  async function chooseEffort(effort: string | null): Promise<void> {
    const target = status && connectionTarget(status)
    if (
      !target ||
      modelBusy ||
      current.current.active ||
      openingHistory.current ||
      connectionChange.current
    )
      return
    const saved = target === 'chatgpt' ? status.chatgpt : status.api.providers[target]
    const model = saved.model ?? models[0]?.id
    if (!model) return
    connectionChange.current = true
    setModelBusy(true)
    try {
      const id = target === 'chatgpt' ? (status.chatgpt.registrationId ?? undefined) : undefined
      const result = await window.ai.setModel(target, model, effort, id)
      if (!result.ok) setNotice(t(AI_ERROR_KEY[result.code] ?? 'aiErrorFailed'))
      else setModelRevision((value) => value + 1)
      await refresh()
    } finally {
      connectionChange.current = false
      setModelBusy(false)
    }
  }
  function newChat(sendCarried?: () => void, keepDraft = false): void {
    const previous = current.current.messages
    exampleCards.clear()
    noteCards.clear()
    changeCards.clear()
    clearHistoryTransfer()
    if (!keepDraft) {
      nextPurpose.current = 'chat'
      if (suggested.current) put({ ...field.current, text: '' })
      suggested.current = false
    }
    store.replaced()
    const id = current.current.active
    change((value) => ({
      ...emptyAssistant(),
      pending: keepDraft ? value.pending : [],
      files: value.files,
      coming: value.coming
    }))
    setNotice(null)
    setHistoryNotice(null)
    chatId.current = crypto.randomUUID()
    if (id) void window.ai.chatCancel(id)
    sendCarried?.()
    releaseFiles(previous.flatMap((message) => message.attachments?.map((file) => file.id) ?? []))
  }
  // 0117: files for the next question, from the file dialog or dropped/pasted
  // bytes. At most five, and 20 MB together; anything over is let go again.
  const fileProblem = (name: string, code: AiAttachProblem | 'count' | 'total') =>
    t('assistantFileRejected', {
      name,
      reason: t(
        code === 'unsupported'
          ? 'assistantFileUnsupported'
          : code === 'too_large'
            ? 'assistantFileTooLarge'
            : code === 'full'
              ? 'assistantFileFull'
              : code === 'count' || code === 'too_many'
                ? 'assistantFileCount'
                : code === 'total'
                  ? 'assistantFileTotal'
                  : 'assistantFileUnreadable'
      )
    })
  const nextFileOrder = useRef(0)
  function beginFile(name: string, order = nextFileOrder.current++) {
    const id = crypto.randomUUID()
    change((value) => ({ ...value, coming: [...value.coming, { id, name, order }] }))
    return id
  }
  function finishFile(id: string, result: AiAttachResult | null) {
    const waiting = current.current.coming.find((item) => item.id === id)
    if (!waiting) {
      if (result?.ok) releaseFiles(result.added.map((item) => item.id))
      return
    }
    removeFile(id)
    if (!result?.ok) {
      const reason = waiting.name + ' ' + t(result ? AI_ERROR_KEY[result.code] : 'aiErrorFailed')
      setNotice((previous) => [previous, reason].filter(Boolean).join('\n'))
      return
    }
    const problems = result.rejected.map((item) => fileProblem(item.name, item.code))
    const taken = [...current.current.files]
    const refused: string[] = []
    for (const file of result.added) {
      const total = taken.reduce((sum, item) => sum + item.size, 0)
      if (taken.length >= AI_ATTACHMENT_LIMITS.perMessage)
        problems.push(fileProblem(file.name, 'count'))
      else if (total + file.size > AI_ATTACHMENT_LIMITS.requestBytes)
        problems.push(fileProblem(file.name, 'total'))
      else {
        taken.push({ ...file, order: waiting.order })
        continue
      }
      refused.push(file.id)
    }
    taken.sort((a, b) => a.order - b.order)
    change((value) => ({ ...value, files: taken }))
    releaseFiles(refused)
    if (problems.length) setNotice((previous) => [previous, ...problems].filter(Boolean).join('\n'))
  }
  async function pickFiles() {
    if (!current.current.coming.length) setNotice(null)
    // Reserve the dialog's place before any later paste or drop.
    const order = nextFileOrder.current
    nextFileOrder.current += AI_ATTACHMENT_LIMITS.perMessage
    const id = beginFile(t('assistantChoosingFile'), order)
    let chosen: string[] = []
    const result = await window.ai
      .attachPick((file) => {
        if ('names' in file) {
          if (!current.current.coming.some((item) => item.id === id)) return
          removeFile(id)
          chosen = file.names.map((name, index) => beginFile(name, order + index))
        } else finishFile(chosen[file.index], file.result)
      })
      .catch(() => null)
    if (!chosen.length) finishFile(id, result)
    else if (!result?.ok) {
      for (const pending of chosen) finishFile(pending, result)
    }
  }
  async function addFiles(files: readonly File[]) {
    const batch = files.slice(0, AI_ATTACHMENT_LIMITS.perMessage)
    const extra = files
      .slice(batch.length)
      .map((file) => fileProblem(file.name || 'image.png', 'too_many'))
    const reading = current.current.coming.length > 0
    setNotice((previous) => [reading && previous, ...extra].filter(Boolean).join('\n') || null)
    await Promise.all(
      batch.map(async (file) => {
        const name = file.name || 'image.png'
        const id = beginFile(name)
        try {
          if (file.size > AI_ATTACHMENT_LIMITS.pdfBytes) {
            finishFile(id, { ok: true, added: [], rejected: [{ name, code: 'too_large' }] })
            return
          }
          const bytes = new Uint8Array(await file.arrayBuffer())
          if (current.current.coming.some((item) => item.id === id))
            finishFile(id, await window.ai.attachAdd(name, bytes))
        } catch {
          finishFile(id, { ok: true, added: [], rejected: [{ name, code: 'unreadable' }] })
        }
      })
    )
  }
  function removeFile(id: string) {
    const attached = current.current.files.some((file) => file.id === id)
    change((value) => ({
      ...value,
      files: value.files.filter((file) => file.id !== id),
      coming: value.coming.filter((file) => file.id !== id)
    }))
    if (attached) releaseFiles([id])
  }
  // 0110: reopens a saved conversation; asking again continues it.
  async function openChat(id: string): Promise<boolean> {
    let displayed = store.opening
    let held: Opening | null = null
    const outcome = await openSavedConversation(id, {
      busy: () => !!current.current.active || !!openingHistory.current || connectionChange.current,
      writesInFlight: cardsWriting,
      leaving,
      replace: (chat) => {
        newChat()
        displayed = store.opening
        chatId.current = chat.id
        const messages = chat.items.map(fromSaved)
        change((value) => ({
          ...value,
          messages,
          omitted: chat.omitted === true,
          groups: Math.max(0, ...messages.map((message) => message.exampleGroup ?? 0))
        }))
      },
      hold: (opening) => {
        held = opening
        openingHistory.current = opening
      },
      release: () => {
        if (openingHistory.current === held) openingHistory.current = null
      },
      chats: window.chats,
      reconcileApi: { words: window.words, notes: window.notes },
      show: () => {
        const messages = current.current.messages
        if (messages.some((message) => message.attachments?.some((file) => file.missing)))
          setNotice(t('aiErrorAttachmentMissing'))
        return messages
      },
      isCurrent: () => store.opening === displayed,
      applyReconciled: async (reconciled) => {
        change((value) => ({ ...value, messages: applyReconciled(value.messages, reconciled) }))
        await persist()
      },
      reconcileWaitMs: RECONCILE_WAIT_MS
    })
    if (outcome === 'writing' && store.opening === displayed) {
      // The card stays in view so its progress can be followed.
      setShowHistory(false)
      setNotice(t('assistantWaitForChanges'))
    }
    return outcome === 'opened'
  }
  return {
    pendingCards: cardBusy(),
    exampleCards,
    noteCards,
    changeCards,
    state,
    draft,
    setDraft: (value: string) => {
      suggested.current = false
      put({ text: value, typed: field.current.typed + 1 })
    },
    acknowledged,
    acknowledge: () => {
      setAcknowledged(true)
      try {
        localStorage.setItem('lingo-craft.assistant-disclosure-v5', '1')
      } catch {
        /* Shown again next launch if storage is unavailable. */
      }
    },
    open,
    setOpen,
    closeToButton,
    takeFocusBack,
    layout,
    placement,
    // Spec D9: wherever the floating window shows, it can dock.
    canDock: !narrow,
    // The widest the right panel may be now (spec D9).
    sideMax,
    setMode: (mode: AssistantMode) => {
      focusInput.current = true
      changeLayout({ mode })
    },
    // The same bounds as when it is read back.
    setSideWidth: (sideWidth: number) =>
      changeLayout({ sideWidth: Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, sideWidth))) }),
    // Read once by the conversation that takes the focus.
    takeFocus: () => {
      const wanted = focusInput.current
      focusInput.current = false
      return wanted
    },
    modelRevision,
    setFloat: (float: AssistantLayout['float']) => changeLayout({ float }),
    status,
    models,
    catalogLoading,
    catalogError,
    connectionPickerOpen,
    setConnectionPickerOpen,
    settingsActivity,
    connectionBusy,
    openConnectionPicker,
    showHistory,
    setShowHistory,
    currentChatId: chatId.current,
    openHistory: () => {
      setConnectionPickerOpen(false)
      setShowHistory(true)
      setOpen(true)
    },
    chooseAccount,
    chooseApiProvider,
    modelBusy,
    notice,
    setNotice,
    refresh,
    connectionChanged,
    send,
    webSearch: searchPreference ?? true,
    setWebSearch: changeWebSearch,
    askAssistant,
    shareReaderPage,
    regenerate,
    chooseModel,
    chooseEffort,
    // Spec A7: the New chat button waits for the running answer (stop it first).
    // Deleting the open conversation still clears it and cancels the answer.
    // A11: nor while a card is still sending its writes.
    newChat: () => {
      if (current.current.active) return
      syncCards()
      if (cardsWriting()) {
        setNotice(t('assistantWaitForChanges'))
        return
      }
      void switchChat(newChat)
    },
    discardCards,
    decideDiscard: (discard: boolean) => {
      setDiscardCards(null)
      discardCards?.(discard)
    },
    openChat,
    historyNotice,
    historyReceiverLabel,
    resolveHistoryTransfer,
    // Leave at confirmation. A late deletion reply only reports the result.
    deletionFailure,
    closeDeletionFailure: () => setDeletionFailure(null),
    deleteSaved: async (selection: string | readonly string[], retention?: ChatRetention) => {
      const removedIds = typeof selection === 'string' ? [selection] : selection
      const opening = openingHistory.current
      if (opening && (removedIds.includes(opening.id) || removedIds.includes(chatId.current))) {
        opening.deleted = true
        openingHistory.current = null
        setDiscardCards(null)
        discardCards?.(false)
      }
      if (removedIds.includes(chatId.current)) newChat()
      try {
        if (typeof selection === 'string') {
          const result = await window.chats.remove(selection)
          if (result.ok || result.code === 'not_found') return 0
        } else if (retention === undefined) {
          const result = await window.chats.clear(selection)
          if (result.ok) return result.removedIds.length
        } else {
          const result = await window.chats.setRetention(retention, selection)
          if (result.ok) return result.removed
        }
      } catch {
        // A broken connection is reported like a refusal by the store.
      }
      setDeletionFailure(
        retention !== undefined && !removedIds.length
          ? 'chatRetentionNotSaved'
          : 'assistantHistoryDeleteFailed'
      )
      return null
    },
    stop: () => {
      const id = current.current.active
      if (!id) return
      stoppedBeforeStart.current = id
      void window.ai.chatCancel(id)
    },
    pickFiles,
    addFiles,
    removeFile,
    removeContext: (id: string) =>
      change((value) => ({ ...value, pending: value.pending.filter((item) => item.id !== id) }))
  }
}
const Context = createContext<ReturnType<typeof useAssistantState> | null>(null)
export function AssistantProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const value = useAssistantState()
  const { t } = useI18n()
  return (
    <Context.Provider value={value}>
      {children}
      <AlertDialog
        open={!!value.deletionFailure}
        onOpenChange={(open) => {
          if (!open) value.closeDeletionFailure()
        }}
      >
        <AlertDialogContent data-chat-deletion-failed>
          <AlertDialogTitle>{value.deletionFailure && t(value.deletionFailure)}</AlertDialogTitle>
          <AlertDialogFooter>
            <AlertDialogAction>{t('close')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={!!value.discardCards}
        onOpenChange={(open) => {
          if (!open) value.decideDiscard(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>{t('assistantDiscardEdits')}</AlertDialogTitle>
          <AlertDialogDescription>{t('assistantDiscardEditsHint')}</AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => value.decideDiscard(true)}>
              {t('exampleDiscard')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Context.Provider>
  )
}
export function useAssistant() {
  const value = useContext(Context)
  if (!value) throw new Error('AssistantProvider required')
  return value
}
