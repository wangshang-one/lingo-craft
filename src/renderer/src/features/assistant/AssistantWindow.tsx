import { useSavedModelLabel } from './useSavedModelLabel'
import { useEffect, useId, useRef, useState } from 'react'
import {
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  CircleUserRound,
  Copy,
  FileText,
  Globe,
  Image as ImageIcon,
  Paperclip,
  History,
  Move,
  PanelRight,
  PanelRightClose,
  PanelRightOpen,
  PictureInPicture2,
  Plus,
  RotateCcw,
  Square,
  SquarePen,
  X
} from 'lucide-react'
import { ChatHistory } from './ChatHistory'
import {
  AI_ERROR_KEY,
  AI_PROVIDER_NAME,
  EFFORT_KEY,
  aiErrorAction,
  planBlock,
  useI18n,
  type MessageKey
} from '@/i18n'
import type { ChatProposalStatus } from '../../../../shared/contracts/chats'
import { Button, buttonVariants } from '@/ui/button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/ui/alert-dialog'
import { Card } from '@/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/ui/collapsible'
import { cn } from '@/ui/cn'
import { Textarea } from '@/ui/textarea'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/ui/dropdown-menu'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/ui/sheet'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import { ControlTooltip, TooltipProvider } from '@/ui/tooltip'
import { Badge } from '@/ui/badge'
import { ExampleSaveCard } from './ExampleSaveCard'
import { NoteSaveCard } from './NoteSaveCard'
import { ChangeCard } from './ChangeCard'
import { Markdown } from './Markdown'
import { connectionModel, connectionTarget, useAssistant } from './AssistantProvider'
import { replyAgain, replyBody, type AssistantMessage } from './state'
import openaiLogo from './model-icons/openai.svg?no-inline'
import claudeLogo from './model-icons/claude-color.svg?no-inline'
import geminiLogo from './model-icons/gemini-color.svg?no-inline'
import {
  clampFloat,
  moveFloat,
  resizeFloat,
  type FloatBox,
  type ResizeEdge,
  type Viewport
} from './layout'
import {
  AI_PROVIDERS,
  AI_WEB_SEARCH_TARGETS,
  CHATGPT_USAGE_URL,
  type AiProvider,
  type AiAttachment,
  type AiConsultedKind,
  type AiContext,
  type AiWebSource
} from '../../../../shared/contracts/ai'

// 0118: how each kind of looked-up data is named under an answer.
const CONSULTED_LABELS: Record<AiConsultedKind, MessageKey> = {
  word: 'assistantWord',
  note: 'notesTitle',
  dictionary: 'assistantConsultedDictionary',
  analysis: 'assistantConsultedAnalysis',
  review: 'assistantConsultedReview',
  excerpts: 'assistantConsultedExcerpts',
  library: 'assistantConsultedLibrary',
  page: 'assistantConsultedPage'
}

export interface AssistantLinks {
  onSettings(): void
  speak?: (text: string) => React.ReactNode
  onOpenWord(entryId: string): void
  onOpenNote(noteId: string): void
  onOpenPdfPage(assetId: string, page: number, edition?: string): void
}

// Menus and dialogs opened from inside the assistant take Escape first.
const OPEN_MENUS =
  '[data-slot="select-content"], [data-slot="dropdown-menu-content"], [data-slot="context-menu-content"], [data-slot="popover-content"], [role="alertdialog"]'

// The element the top-right button opens, in each place.
const PANEL_ID = {
  closed: undefined,
  side: 'assistant-panel',
  float: 'assistant-float',
  sheet: 'assistant-sheet'
} as const

// 0116: the assistant as a floating window or, in a narrow window, a sheet. In
// the right panel it is shown by the app shell (AssistantSide). It is opened
// from the top-right button only (the round button at the bottom right was
// removed at the user's request).
export function AssistantWindow(links: AssistantLinks): React.JSX.Element {
  const a = useAssistant()
  const { t } = useI18n()
  useEffect(() => {
    if (!a.open) return
    const escape = (event: KeyboardEvent) => {
      // Escape already used by a menu, a field or a page is not for the assistant;
      // nor is one pressed while working elsewhere on the page.
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector(OPEN_MENUS))
        return
      const focused = document.activeElement
      const inside = !!focused?.closest('[data-assistant-panel]')
      if (!inside && focused && focused !== document.body) return
      if (inside) a.closeToButton()
      else a.setOpen(false)
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [a.open, a.setOpen])
  const settings = () => {
    a.setOpen(false)
    links.onSettings()
  }
  return (
    <TooltipProvider>
      <Sheet
        open={a.placement === 'sheet'}
        onOpenChange={(open) => (open ? a.setOpen(true) : a.closeToButton())}
      >
        <SheetContent
          id="assistant-sheet"
          data-assistant-panel
          data-assistant-mode="sheet"
          className="w-full gap-0 sm:max-w-md"
          showCloseButton={false}
          onCloseAutoFocus={(event) => {
            // The top-right button takes the focus itself (closeToButton); when
            // the window only got wider, the focus stays in the assistant.
            event.preventDefault()
          }}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>{t('assistantTitle')}</SheetTitle>
            <SheetDescription>{t('assistantPlaceholder')}</SheetDescription>
          </SheetHeader>
          <Conversation {...links} onSettings={settings} />
        </SheetContent>
      </Sheet>
      {a.placement === 'float' && <FloatingWindow {...links} onSettings={settings} />}
    </TooltipProvider>
  )
}

// The assistant in the right panel (0116). The app shell owns the panel and its
// width handle; this fills it.
export function AssistantSide(links: AssistantLinks): React.JSX.Element {
  const a = useAssistant()
  const { t } = useI18n()
  return (
    <aside
      id="assistant-panel"
      data-assistant-panel
      data-assistant-mode="side"
      aria-label={t('assistantTitle')}
      className="flex h-full min-w-0 flex-col bg-background"
    >
      {/* The right panel is opened and closed only by hand: going to another
          page from it keeps it open (0116). */}
      <Conversation {...links} />
    </aside>
  )
}

// The button at the top right that opens and closes the assistant (0116).
// While the assistant is in the right panel, the panel's own button closes it;
// otherwise this small button at the top right opens and closes it (0116).
export function AssistantToggle(): React.JSX.Element | null {
  const a = useAssistant()
  const { t } = useI18n()
  const button = useRef<HTMLButtonElement>(null)
  const pending =
    a.exampleCards.pendingCount + a.noteCards.pendingCount + a.changeCards.pendingCount
  // Closed from inside the assistant: once this button is shown again, it
  // takes the focus (it may appear only after the panel is gone).
  const { open, takeFocusBack } = a
  useEffect(() => {
    if (!open && takeFocusBack()) button.current?.focus()
  }, [open, takeFocusBack])
  if (a.placement === 'side') return null
  const label = t(a.open ? 'assistantCollapse' : 'assistantExpand')
  return (
    <ControlTooltip label={label}>
      <Button
        ref={button}
        id="assistant-trigger"
        variant="ghost"
        // Closed: "AI" beside the icon says what it opens; open: the icon only.
        size={a.open ? 'icon-sm' : 'sm'}
        // The icon keeps 8 px to the button's right edge, as in icon-sm.
        className={cn('relative', !a.open && 'gap-1.5 px-2 has-[>svg]:px-2')}
        aria-label={label}
        aria-expanded={a.open}
        aria-controls={a.open ? PANEL_ID[a.placement] : undefined}
        onClick={() => a.setOpen(!a.open)}
        data-assistant-trigger
      >
        {!a.open && (
          <span aria-hidden="true" data-assistant-trigger-text>
            AI
          </span>
        )}
        <PanelRightOpen aria-hidden="true" />
        {pending > 0 && (
          <Badge
            className="absolute -top-1.5 -right-1.5 h-4 min-w-4 px-1 text-[10px]"
            variant="destructive"
            aria-label={t('examplePendingCount', { count: pending })}
            data-example-pending-count
          >
            {pending}
          </Badge>
        )}
      </Button>
    </ControlTooltip>
  )
}

function useViewport(): Viewport {
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight
  }))
  useEffect(() => {
    const update = () => setViewport({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  return viewport
}

const RESIZE_HANDLES: readonly { edge: ResizeEdge; className: string }[] = [
  { edge: 'n', className: '-top-1 inset-x-3 h-2 cursor-ns-resize' },
  { edge: 's', className: '-bottom-1 inset-x-3 h-2 cursor-ns-resize' },
  { edge: 'e', className: '-right-1 inset-y-3 w-2 cursor-ew-resize' },
  { edge: 'w', className: '-left-1 inset-y-3 w-2 cursor-ew-resize' },
  { edge: 'nw', className: '-top-1 -left-1 size-3 cursor-nwse-resize' },
  { edge: 'se', className: '-right-1 -bottom-1 size-3 cursor-nwse-resize' },
  { edge: 'ne', className: '-top-1 -right-1 size-3 cursor-nesw-resize' },
  { edge: 'sw', className: '-bottom-1 -left-1 size-3 cursor-nesw-resize' }
]

// Interactive parts of the header that are clicked, not dragged.
const NOT_A_HANDLE = 'button, a, input, textarea, [role="combobox"], [role="menuitem"]'

// The floating window (0116): moved by its header, resized from its edges and
// corners, always kept inside the app window. Where it ends up is remembered
// when the drag ends (not on every move).
function FloatingWindow(links: AssistantLinks): React.JSX.Element {
  const a = useAssistant()
  const { t } = useI18n()
  const viewport = useViewport()
  const [live, setLive] = useState<FloatBox | null>(null)
  const moveHintId = useId()
  const liveRef = useRef<FloatBox | null>(null)
  const gesture = useRef<{
    kind: 'move' | ResizeEdge
    startX: number
    startY: number
    box: FloatBox
  } | null>(null)
  const box = live ?? clampFloat(a.layout.float, viewport)
  const begin = (kind: 'move' | ResizeEdge) => (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    if (kind === 'move' && (event.target as HTMLElement).closest(NOT_A_HANDLE)) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.current = { kind, startX: event.clientX, startY: event.clientY, box }
  }
  const follow = (event: React.PointerEvent<HTMLElement>) => {
    const current = gesture.current
    if (!current) return
    const dx = event.clientX - current.startX
    const dy = event.clientY - current.startY
    const next =
      current.kind === 'move'
        ? moveFloat(current.box, dx, dy, viewport)
        : resizeFloat(current.box, current.kind, dx, dy, viewport)
    liveRef.current = next
    setLive(next)
  }
  const finish = (event: React.PointerEvent<HTMLElement>) => {
    if (!gesture.current) return
    gesture.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId)
    const moved = liveRef.current
    liveRef.current = null
    setLive(null)
    if (moved) a.setFloat(moved)
  }
  const drag = {
    onPointerDown: begin('move'),
    onPointerMove: follow,
    onPointerUp: finish,
    onPointerCancel: finish
  }
  return (
    <div
      className="fixed z-40"
      style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
      data-assistant-float
    >
      <Card
        id="assistant-float"
        data-assistant-panel
        data-assistant-mode="float"
        role="region"
        aria-label={t('assistantTitle')}
        // Spec D9: the page background token in both themes, not the card's.
        className="flex size-full flex-col gap-0 overflow-hidden bg-background py-0 shadow-xl"
      >
        <Conversation {...links} drag={drag} />
      </Card>
      {RESIZE_HANDLES.map((handle) => (
        <div
          key={handle.edge}
          aria-hidden="true"
          className={cn('absolute touch-none', handle.className)}
          data-assistant-resize={handle.edge}
          onPointerDown={begin(handle.edge)}
          onPointerMove={follow}
          onPointerUp={finish}
          onPointerCancel={finish}
        />
      ))}
      {/* Spec D9: arrow keys move the window; Shift and arrow keys resize it. */}
      <Button
        variant="ghost"
        size="icon-xs"
        className="absolute top-2 left-2 z-10 -translate-y-16 focus-visible:translate-y-0"
        aria-label={t('assistantMoveResize')}
        aria-describedby={moveHintId}
        title={t('assistantMoveResizeHint')}
        data-assistant-move-resize
        onKeyDown={(event) => {
          const dx = event.key === 'ArrowRight' ? 16 : event.key === 'ArrowLeft' ? -16 : 0
          const dy = event.key === 'ArrowDown' ? 16 : event.key === 'ArrowUp' ? -16 : 0
          if (!dx && !dy) return
          event.preventDefault()
          a.setFloat(
            event.shiftKey
              ? resizeFloat(box, 'se', dx, dy, viewport)
              : moveFloat(box, dx, dy, viewport)
          )
        }}
      >
        <Move aria-hidden="true" />
      </Button>
      <span id={moveHintId} className="sr-only">
        {t('assistantMoveResizeHint')}
      </span>
    </div>
  )
}

function Conversation({
  onSettings,
  speak,
  onOpenWord,
  onOpenNote,
  onOpenPdfPage,
  drag
}: AssistantLinks & {
  // The floating window is moved by dragging the header.
  drag?: React.HTMLAttributes<HTMLElement>
}): React.JSX.Element {
  const a = useAssistant()
  const { t } = useI18n()
  const { draft, setDraft } = a
  // 0110: the saved conversations list, in place of the messages.
  const { showHistory, setShowHistory } = a
  const messages = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const target = a.status && connectionTarget(a.status)
  const plan = target === 'chatgpt' ? a.status?.chatgpt : null
  const availableProviders = AI_PROVIDERS.filter(
    (provider) => a.status?.api.providers[provider].enabled
  )
  const hasConnectionOptions =
    a.status?.mode === 'chatgpt'
      ? a.status.chatgpt.registrations.some((entry) => entry.enabled)
      : availableProviders.length > 0
  const chosenModel = connectionModel(a.status, a.models)
  const canSendToPlan =
    !plan || (!!chosenModel && (!plan.effort || chosenModel.efforts.includes(plan.effort)))
  // 0109: Gemini's search is not supported yet.
  const searchable =
    !!target && AI_WEB_SEARCH_TARGETS.includes(target) && chosenModel?.webSearch !== false
  const followTail = useRef(true)
  const pendingCards = a.pendingCards
  useEffect(() => {
    if (a.takeFocus()) input.current?.focus()
  }, [])
  useEffect(() => {
    if (a.connectionPickerOpen) setShowHistory(false)
  }, [a.connectionPickerOpen])
  // Spec D11: back from the history list, or another conversation opened, the
  // newest message shows (declared first, so the scroll below sees it).
  useEffect(() => {
    if (!showHistory) followTail.current = true
  }, [showHistory, a.currentChatId])
  useEffect(() => {
    const list = messages.current
    if (!showHistory && list && followTail.current) list.scrollTop = list.scrollHeight
  }, [a.state.messages, a.state.pending, a.notice, showHistory, a.currentChatId])
  useEffect(() => {
    if (a.exampleCards.focusCard)
      document
        .getElementById(`assistant-card-${a.exampleCards.focusCard}`)
        ?.scrollIntoView({ block: 'nearest' })
  }, [a.exampleCards.focusCard, a.exampleCards.cards.length])
  useEffect(() => {
    if (a.noteCards.focusCard)
      document
        .getElementById(`assistant-card-${a.noteCards.focusCard}`)
        ?.scrollIntoView({ block: 'nearest' })
  }, [a.noteCards.focusCard, a.noteCards.cards.length])
  // Opening a word or note: the floating window and the sheet cover the page and
  // are put away; the right panel stays (it is closed only by hand, 0116).
  const leaveFor = () => {
    if (a.placement !== 'side') a.setOpen(false)
  }
  // 0117: files dropped on the input box (or pasted) are attached.
  const [dropping, setDropping] = useState(false)
  const carriesFiles = (event: React.DragEvent) =>
    Array.from(event.dataTransfer.types).includes('Files')
  function submit(): void {
    if (
      !!a.state.coming.length ||
      (!draft.trim() && !a.state.files.length) ||
      a.state.active ||
      a.state.full ||
      !target ||
      !a.acknowledged ||
      !canSendToPlan ||
      a.connectionBusy
    )
      return
    void a.send(draft)
  }
  return (
    <>
      <header
        className={cn(
          // 16 px on the right, as the top bar: the open/close button keeps its place.
          'flex h-12 shrink-0 items-center gap-0.5 pr-4 pl-2',
          // In the right panel the header lines up with the top bar beside it.
          a.placement === 'side' &&
            'h-16 transition-[height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-12',
          drag && 'cursor-grab touch-none select-none active:cursor-grabbing'
        )}
        data-assistant-header
        {...drag}
      >
        <h2 className="sr-only">{t('assistantTitle')}</h2>
        <span className="mr-auto" />
        <ControlTooltip label={t('assistantHistory')} side="bottom" sideOffset={4}>
          <Button
            size="icon-sm"
            variant={showHistory ? 'secondary' : 'ghost'}
            aria-label={t('assistantHistory')}
            aria-pressed={showHistory}
            onClick={() => setShowHistory((shown) => !shown)}
            disabled={!!a.state.active}
            data-assistant-history-toggle
          >
            <History aria-hidden="true" />
          </Button>
        </ControlTooltip>
        <ControlTooltip label={t('assistantNew')} side="bottom" sideOffset={4}>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('assistantNew')}
            // Spec A7: a running answer is finished or stopped before a new chat.
            disabled={!!a.state.active}
            onClick={() => {
              setShowHistory(false)
              a.newChat()
            }}
            data-assistant-new
          >
            <SquarePen aria-hidden="true" />
          </Button>
        </ControlTooltip>
        {(a.placement === 'side' || (a.placement === 'float' && a.canDock)) && (
          <ControlTooltip
            label={t(a.placement === 'side' ? 'assistantPopOut' : 'assistantDock')}
            side="bottom"
            sideOffset={4}
          >
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t(a.placement === 'side' ? 'assistantPopOut' : 'assistantDock')}
              onClick={() => a.setMode(a.placement === 'side' ? 'float' : 'side')}
              data-assistant-mode-toggle={a.placement === 'side' ? 'float' : 'side'}
            >
              {a.placement === 'side' ? (
                <PictureInPicture2 aria-hidden="true" />
              ) : (
                <PanelRight aria-hidden="true" />
              )}
            </Button>
          </ControlTooltip>
        )}
        {/* Closing sits at the far right, after the other buttons. */}
        <ControlTooltip label={t('assistantCollapse')} side="bottom" sideOffset={4}>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('assistantCollapse')}
            aria-expanded
            onClick={a.closeToButton}
            data-assistant-close
          >
            <PanelRightClose aria-hidden="true" />
          </Button>
        </ControlTooltip>
      </header>
      <HistoryTransferDialog onClose={() => input.current?.focus()} />
      {!a.acknowledged && (
        <div
          className="shrink-0 space-y-2 border-b bg-muted/40 p-3 text-xs"
          data-assistant-disclosure
        >
          <p>
            {t('assistantDisclosure', {
              // The service actually selected; none yet: the one the user chooses.
              service:
                target === 'anthropic'
                  ? 'Claude'
                  : target === 'gemini'
                    ? 'Gemini'
                    : target === 'openai'
                      ? 'OpenAI'
                      : target === 'chatgpt'
                        ? 'ChatGPT'
                        : t('assistantDisclosureAnyService')
            })}
          </p>
          <Button size="xs" variant="outline" onClick={a.acknowledge} data-assistant-acknowledge>
            {t('assistantAcknowledge')}
          </Button>
        </div>
      )}
      {showHistory ? (
        <ChatHistory
          currentId={a.currentChatId}
          onBack={() => setShowHistory(false)}
          deleteSaved={a.deleteSaved}
          onOpen={async (id) => {
            const opened = await a.openChat(id)
            if (opened) setShowHistory(false)
            return opened
          }}
        />
      ) : (
        <>
          <div
            ref={messages}
            className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-3"
            data-assistant-messages
            onScroll={(event) => {
              const list = event.currentTarget
              followTail.current = list.scrollHeight - list.scrollTop - list.clientHeight < 32
            }}
          >
            {!target && !hasConnectionOptions && (
              <div className="space-y-2 rounded-lg border p-3 text-sm" data-assistant-disconnected>
                <p>{t('assistantConnect')}</p>
                <Button size="xs" variant="outline" onClick={onSettings}>
                  {t('assistantSettings')}
                </Button>
              </div>
            )}
            {/* Spec A14: the saved conversation kept its newest rounds only. */}
            {a.state.omitted && (
              <p className="text-xs text-muted-foreground" data-assistant-history-omitted>
                {t('assistantHistoryOmitted')}
              </p>
            )}
            {a.state.truncated && (
              <p className="text-xs text-muted-foreground" role="status">
                {t('assistantHistoryTrimmed')}
              </p>
            )}
            {a.state.messages.map((message, index) => (
              <article
                key={message.id}
                data-assistant-message={message.role}
                data-message-state={message.state}
                className={cn(
                  'font-assistant [&_[lang|=ja]]:font-assistant-ja [&_:is(code,kbd,pre,samp)]:font-assistant-mono',
                  message.role === 'user'
                    ? 'ml-auto w-fit max-w-[min(92%,680px)] rounded-lg bg-muted px-3 py-2 [overflow-wrap:anywhere]'
                    : 'mx-auto w-full min-w-0 max-w-[680px] space-y-3'
                )}
              >
                {message.role === 'user' ? (
                  <div className="space-y-2">
                    <p className="whitespace-pre-wrap break-words text-sm">{message.content}</p>
                    {message.webSearch && (
                      <p className="flex items-center gap-1 text-xs text-muted-foreground">
                        <Globe className="size-3" aria-hidden="true" />
                        {t('assistantWebSearchSent')}
                      </p>
                    )}
                    {!!message.attachments?.length && (
                      <div className="flex flex-wrap gap-1" data-assistant-sent-files>
                        {message.attachments.map((file) => (
                          <FileChip key={file.id} file={file} />
                        ))}
                      </div>
                    )}
                    {message.contexts?.map((item) => (
                      <ContextCard key={item.id} item={item} />
                    ))}
                  </div>
                ) : (
                  <>
                    {!!message.content &&
                      (message.purpose !== 'examples' || message.state !== 'streaming') && (
                        <Markdown
                          text={message.content}
                          examples={message.examples}
                          citations={message.webCitations}
                          sources={message.webSources}
                          complete={message.state === 'done'}
                        />
                      )}
                    {message.examples && (
                      <div className="space-y-2" data-assistant-examples>
                        <h3 className="text-sm font-medium">
                          {t('assistantExampleGroup', { group: message.exampleGroup! })}
                        </h3>
                        <ol className="space-y-3">
                          {message.examples.examples.map((example, i) => (
                            <li
                              key={`${message.exampleGroup}-${i + 1}`}
                              className="rounded-md border p-2"
                              data-example-id={`${message.exampleGroup}-${i + 1}`}
                            >
                              <div className="flex items-start gap-2">
                                <span className="text-xs text-muted-foreground">
                                  {message.exampleGroup}-{i + 1}
                                </span>
                                <p className="min-w-0 flex-1 text-sm" lang="ja">
                                  {example.ja}
                                </p>
                                {speak?.(example.ja)}
                              </div>
                              <p className="mt-1 text-xs text-muted-foreground" lang="ja">
                                {example.reading}
                              </p>
                              <p className="mt-1 text-sm" lang="zh-CN">
                                {example.zh}
                              </p>
                            </li>
                          ))}
                        </ol>
                        {message.examples.note && (
                          <p className="text-xs text-muted-foreground">{message.examples.note}</p>
                        )}
                      </div>
                    )}
                    {message.examplesFailed && (
                      <p className="text-xs text-muted-foreground" role="status">
                        {t('assistantExamplesFailed')}
                      </p>
                    )}
                    {message.restored && !!message.proposals?.length && (
                      <RestoredProposals message={message} />
                    )}
                    {message.incomplete && (
                      <p className="text-xs text-muted-foreground" data-assistant-incomplete>
                        {t('assistantIncomplete')}
                      </p>
                    )}
                    {message.toolLimit && (
                      <p className="text-xs text-muted-foreground" data-assistant-tool-limit>
                        {t('assistantToolLimit')}
                      </p>
                    )}
                    {/* Spec A5: in the reply, outside the fold. */}
                    {message.searchIncomplete && (
                      <p className="text-xs text-muted-foreground" data-assistant-search-incomplete>
                        {t('assistantWebSearchIncomplete')}
                      </p>
                    )}
                    {message.state === 'streaming' &&
                      (message.purpose === 'examples' || !message.content) && (
                        <p className="text-sm text-muted-foreground" role="status">
                          {t(
                            message.purpose === 'examples'
                              ? 'assistantGeneratingExamples'
                              : 'assistantThinking'
                          )}
                        </p>
                      )}
                    {message.state === 'stopped' && (
                      <p className="text-xs text-muted-foreground">{t('assistantStopped')}</p>
                    )}
                    {message.state === 'error' && (
                      <div className="space-y-1 text-sm text-destructive" role="alert">
                        <p data-assistant-error={message.code}>
                          {t((message.code && AI_ERROR_KEY[message.code]) || 'aiErrorFailed')}
                        </p>
                        {/* Spec A9: the action of the error kind. */}
                        {message.code &&
                          aiErrorAction(message.code, message.target) === 'usage' && (
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => void window.ai.openSource(CHATGPT_USAGE_URL)}
                              data-assistant-manage-plan-usage
                            >
                              {t('aiManagePlanUsage')}
                            </Button>
                          )}
                        {message.code &&
                          aiErrorAction(message.code, message.target) === 'settings' && (
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={onSettings}
                              data-assistant-error-settings
                            >
                              {t('assistantSettings')}
                            </Button>
                          )}
                      </div>
                    )}
                  </>
                )}
                {a.exampleCards.cards
                  .filter((card) => card.messageId === message.id)
                  .map((card) => (
                    <ExampleSaveCard
                      key={card.id}
                      card={card}
                      onOpenWord={(entryId) => {
                        leaveFor()
                        onOpenWord(entryId)
                      }}
                    />
                  ))}
                {a.noteCards.cards
                  .filter((card) => card.messageId === message.id)
                  .map((card) => (
                    <div key={card.id} id={`assistant-card-${card.id}`}>
                      <NoteSaveCard
                        card={card}
                        onOpenNote={(id) => {
                          leaveFor()
                          onOpenNote(id)
                        }}
                      />
                    </div>
                  ))}
                {a.changeCards.cards
                  .filter((card) => card.messageId === message.id)
                  .map((card) => (
                    <ChangeCard
                      key={card.id}
                      card={card}
                      onOpenNote={(id) => {
                        leaveFor()
                        onOpenNote(id)
                      }}
                      onOpenWord={(entryId) => {
                        leaveFor()
                        onOpenWord(entryId)
                      }}
                    />
                  ))}
                {message.role === 'assistant' && (
                  <>
                    <ReplyDetails
                      message={message}
                      onOpenPdfPage={(assetId, page, edition) => {
                        leaveFor()
                        onOpenPdfPage(assetId, page, edition)
                      }}
                      onOpenWord={(id) => {
                        leaveFor()
                        onOpenWord(id)
                      }}
                      onOpenNote={(id) => {
                        leaveFor()
                        onOpenNote(id)
                      }}
                    />
                    <ReplyActions
                      message={message}
                      index={index}
                      latest={index === a.state.messages.length - 1}
                      canSend={!!target && canSendToPlan && !pendingCards && !a.state.full}
                      pendingCards={pendingCards}
                    />
                  </>
                )}
              </article>
            ))}
            {/* Spec A14: nothing more can be left out of this conversation. */}
            {a.state.full && (
              <div
                className="space-y-2 rounded-lg border p-3 text-sm"
                role="status"
                data-assistant-conversation-full
              >
                <p>{t('assistantConversationFull')}</p>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!!a.state.active}
                  onClick={() => {
                    setShowHistory(false)
                    a.newChat()
                  }}
                  data-assistant-full-new
                >
                  <SquarePen aria-hidden="true" />
                  {t('assistantNew')}
                </Button>
              </div>
            )}
          </div>
          <footer className="shrink-0 space-y-2 px-3 pt-1 pb-2">
            {a.notice && (
              <p
                className="px-1 text-xs whitespace-pre-line text-muted-foreground"
                role="status"
                data-assistant-notice
              >
                {a.notice}
              </p>
            )}
            {a.historyNotice && (
              <p
                className="px-1 text-xs text-muted-foreground"
                role="status"
                data-assistant-history-notice={a.historyNotice.kind}
              >
                {a.historyNotice.kind === 'removed'
                  ? t('assistantHistoryRemoved', { count: a.historyNotice.count })
                  : t('assistantHistoryNotSaved')}
              </p>
            )}
            {/* 0116: one rounded box holding what goes with the question, the
                text, and the controls: "+" on the left, model and send on the right. */}
            <div
              className={cn(
                'relative rounded-2xl border bg-background shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30',
                dropping && 'border-ring ring-[3px] ring-ring/50'
              )}
              data-assistant-composer
              onDragEnter={(event) => {
                if (!carriesFiles(event)) return
                event.preventDefault()
                setDropping(true)
              }}
              onDragOver={(event) => {
                if (!carriesFiles(event)) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'copy'
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                  setDropping(false)
              }}
              onDrop={(event) => {
                if (!carriesFiles(event)) return
                event.preventDefault()
                setDropping(false)
                void a.addFiles(Array.from(event.dataTransfer.files))
              }}
            >
              {dropping && (
                <div
                  className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-background/90 text-sm font-medium"
                  data-assistant-drop
                >
                  {t('assistantDropHere')}
                </div>
              )}
              {a.state.pending.length > 0 && (
                <div
                  className="flex max-h-36 flex-col gap-1 overflow-y-auto p-2 pb-0"
                  data-assistant-attachments
                >
                  {a.state.pending.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-start gap-2 rounded-xl border bg-muted/40 p-2 text-xs"
                      data-assistant-context
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-medium">
                          {item.sourceName ??
                            t(item.kind === 'selection' ? 'assistantSelection' : 'assistantWord')}
                          {item.page && ` · ${t('assistantPage', { page: item.page })}`}
                        </p>
                        <p className="line-clamp-2 break-words" lang="ja">
                          {item.text}
                        </p>
                        {(item.originalLength ?? 0) > 2000 && (
                          <p className="text-muted-foreground">{t('assistantContextTrimmed')}</p>
                        )}
                      </div>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={t('assistantRemoveContext')}
                        onClick={() => a.removeContext(item.id)}
                      >
                        <X aria-hidden="true" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              <Textarea
                ref={input}
                data-assistant-input
                value={draft}
                maxLength={12000}
                className="max-h-40 min-h-14 resize-none rounded-none border-0 bg-transparent px-3 pt-3 shadow-none focus-visible:ring-0 dark:bg-transparent"
                placeholder={t('assistantPlaceholder')}
                aria-label={t('assistantPlaceholder')}
                onChange={(event) => setDraft(event.target.value)}
                // A pasted screenshot (or copied image file) is attached; text
                // copied with a picture (as Word and Excel do) stays text.
                onPaste={(event) => {
                  const files = Array.from(event.clipboardData.files)
                  if (!files.length || event.clipboardData.types.includes('text/plain')) return
                  event.preventDefault()
                  void a.addFiles(files)
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing &&
                    event.keyCode !== 229
                  ) {
                    event.preventDefault()
                    submit()
                  }
                }}
              />
              <div className="flex min-w-0 items-center gap-1 p-2 pt-1">
                <ComposerMenu searchable={searchable} connected={!!target} />
                <DraftFiles focusInput={() => input.current?.focus()} />
                <span className="ml-auto" />
                {a.status?.mode === 'chatgpt' && <AccountMenu onSettings={onSettings} />}
                {a.status?.mode === 'api' && (
                  <ApiProviderMenu providers={availableProviders} onSettings={onSettings} />
                )}
                <ModelMenu onSettings={onSettings} />
                {a.state.active ? (
                  <ControlTooltip label={t('assistantStop')}>
                    <Button
                      size="icon-sm"
                      className="rounded-full"
                      aria-label={t('assistantStop')}
                      data-assistant-stop
                      onClick={a.stop}
                    >
                      <Square className="fill-current" aria-hidden="true" />
                    </Button>
                  </ControlTooltip>
                ) : (
                  <Button
                    size="icon-sm"
                    className="rounded-full"
                    aria-label={t('assistantSend')}
                    title={`${t('assistantSend')} · ${t('assistantInputHint')}`}
                    data-assistant-send
                    disabled={
                      !!a.state.coming.length ||
                      (!draft.trim() && !a.state.files.length) ||
                      a.state.full ||
                      !target ||
                      !a.acknowledged ||
                      !canSendToPlan ||
                      a.connectionBusy
                    }
                    onClick={submit}
                  >
                    <ArrowUp aria-hidden="true" />
                  </Button>
                )}
              </div>
            </div>
          </footer>
        </>
      )}
    </>
  )
}

function DraftFiles({ focusInput }: { focusInput(): void }): React.JSX.Element | null {
  const a = useAssistant()
  const { t } = useI18n()
  const trigger = useRef<HTMLButtonElement>(null)
  const files = a.state.files
  const coming = a.state.coming
  if (!files.length && !coming.length) return null
  const label = t('assistantDraftAttachments', { count: files.length + coming.length })
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          ref={trigger}
          size="icon-xs"
          variant="secondary"
          className="rounded-full"
          aria-label={label}
          title={label}
          data-assistant-draft-attachments={files.length}
          data-assistant-draft-coming={coming.length}
        >
          <Paperclip aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        className="max-w-[calc(100vw-1rem)] space-y-2 p-3"
        aria-label={label}
        onCloseAutoFocus={(event) => {
          if (!trigger.current?.isConnected) {
            event.preventDefault()
            focusInput()
          }
        }}
      >
        <p className="text-sm font-medium">{label}</p>
        <ul className="max-h-56 space-y-1 overflow-y-auto" data-assistant-files>
          {[...coming, ...files]
            .sort((a, b) => a.order - b.order)
            .map((file) =>
              !('type' in file) ? (
                <li
                  key={file.id}
                  data-assistant-file-coming={file.id}
                  className="flex items-center gap-2 text-xs"
                >
                  <span className="truncate">{t('assistantReadingFile', { name: file.name })}</span>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('assistantRemoveFile', { name: file.name })}
                    data-assistant-file-remove={file.id}
                    onClick={() => a.removeFile(file.id)}
                  >
                    <X />
                  </Button>
                </li>
              ) : (
                <li key={file.id}>
                  <FileChip
                    file={file}
                    onRemove={(event) => {
                      const row = event.currentTarget.closest('li')
                      const neighbor = row?.nextElementSibling ?? row?.previousElementSibling
                      neighbor?.querySelector<HTMLButtonElement>('button')?.focus()
                      a.removeFile(file.id)
                    }}
                  />
                </li>
              )
            )}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

// 0117: an attached file: its kind, name and size; removable before sending.
function FileChip({
  file,
  onRemove
}: {
  file: AiAttachment
  onRemove?: (event: React.MouseEvent<HTMLButtonElement>) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const Icon = file.type === 'application/pdf' ? FileText : ImageIcon
  const size =
    file.size >= 1024 * 1024
      ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.max(1, Math.round(file.size / 1024))} KB`
  return (
    <span
      className={cn(
        'flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border bg-muted/40 py-1 pr-1 pl-2 text-xs',
        file.missing && 'text-muted-foreground line-through'
      )}
      title={file.missing ? t('assistantFileMissing') : file.name}
      data-assistant-file={file.id}
      data-missing={file.missing ? 'true' : undefined}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      <span className={cn('min-w-0', onRemove ? 'truncate' : '[overflow-wrap:anywhere]')}>
        {file.name}
      </span>
      <span className="shrink-0 text-muted-foreground">{size}</span>
      {onRemove && (
        <Button
          size="icon-xs"
          variant="ghost"
          className="size-5"
          aria-label={t('assistantRemoveFile', { name: file.name })}
          onClick={onRemove}
          data-assistant-file-remove={file.id}
        >
          <X aria-hidden="true" />
        </Button>
      )}
    </span>
  )
}

// 0116/0117: the "+" menu: upload files, web search, and how to attach.
function ComposerMenu({
  searchable,
  connected
}: {
  searchable: boolean
  connected: boolean
}): React.JSX.Element {
  const a = useAssistant()
  const { t } = useI18n()
  return (
    <DropdownMenu>
      {/* No tooltip here: it reopened when the menu closed (the focus returns
          to this button) and stayed on screen. */}
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          className="rounded-full"
          aria-label={t('assistantMore')}
          data-assistant-plus
        >
          <Plus aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-72">
        <DropdownMenuItem inset onSelect={() => void a.pickFiles()} data-assistant-attach>
          <Paperclip className="absolute left-2" aria-hidden="true" />
          {t('assistantAttachFiles')}
        </DropdownMenuItem>
        <DropdownMenuCheckboxItem
          // Icons line up on the left; the tick shows on the right.
          className="[&>span:first-child]:right-2 [&>span:first-child]:left-auto"
          checked={a.webSearch && searchable}
          disabled={!searchable}
          onCheckedChange={(on) => a.setWebSearch(on === true)}
          data-assistant-web-search
        >
          <Globe className="absolute left-2" aria-hidden="true" />
          {t('assistantWebSearch')}
        </DropdownMenuCheckboxItem>
        {/* Spec D7: why search is off, also when nothing is connected. */}
        {!searchable && (
          <p
            className="px-2 pb-1 pl-8 text-xs text-muted-foreground"
            data-assistant-web-search-unsupported={connected ? 'connection' : 'none'}
          >
            {t(connected ? 'assistantWebSearchUnsupported' : 'assistantWebSearchNoConnection')}
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function HistoryTransferDialog({ onClose }: { onClose(): void }): React.JSX.Element {
  const a = useAssistant()
  const { t } = useI18n()
  const service = a.historyReceiverLabel
  return (
    <AlertDialog
      open={!!service}
      onOpenChange={(open) => {
        if (!open) void a.resolveHistoryTransfer('cancel')
      }}
    >
      <AlertDialogContent
        data-assistant-history-transfer
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onClose()
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t('assistantHistoryTransferTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('assistantHistoryTransferDescription', { service: service ?? '' })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel data-assistant-history-transfer-cancel>
            {t('cancel')}
          </AlertDialogCancel>
          <AlertDialogAction
            className={cn(buttonVariants({ variant: 'outline' }), 'text-foreground')}
            data-assistant-history-transfer-continue
            onClick={(event) => {
              event.preventDefault()
              void a.resolveHistoryTransfer('continue')
            }}
          >
            {t('assistantHistoryTransferContinue')}
          </AlertDialogAction>
          <AlertDialogAction
            data-assistant-history-transfer-new
            onClick={(event) => {
              event.preventDefault()
              void a.resolveHistoryTransfer('new')
            }}
          >
            {t('assistantHistoryTransferNew')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function AccountMenu({ onSettings }: { onSettings(): void }): React.JSX.Element {
  const a = useAssistant()
  const { t } = useI18n()
  const chatgpt = a.status?.chatgpt
  const registrations = chatgpt?.registrations ?? []
  const available = registrations.filter((entry) => entry.enabled && entry.signedIn)
  const repeatedEmail = (entry: (typeof available)[number]) =>
    !!entry.email &&
    registrations.some(
      (other) => other.id !== entry.id && other.email?.toLowerCase() === entry.email?.toLowerCase()
    )
  const localLabel = (entry: (typeof available)[number]) =>
    t('aiChatgptRegistration', { count: entry.number })
  const selected = available.find((entry) => entry.id === chatgpt?.registrationId)
  const name =
    selected && selected.email && !repeatedEmail(selected)
      ? selected.email
      : selected
        ? t('assistantAccountNumber', { count: selected.number })
        : t('assistantAccount')
  const fullName = selected?.email && repeatedEmail(selected) ? `${name} · ${selected.email}` : name
  return (
    <DropdownMenu open={a.connectionPickerOpen} onOpenChange={a.setConnectionPickerOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          size="xs"
          variant="ghost"
          className="rounded-full text-muted-foreground"
          aria-label={selected ? `${t('assistantAccount')}: ${fullName}` : fullName}
          title={fullName}
          disabled={!!a.state.active}
          data-assistant-account
          data-assistant-account-current={selected?.number}
        >
          <CircleUserRound className="size-4" aria-hidden="true" />
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        side="top"
        className="max-h-96 w-64"
        data-assistant-account-menu
      >
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          {t('assistantAccount')}
        </DropdownMenuLabel>
        {available.length > 0 ? (
          <DropdownMenuRadioGroup value={selected?.id ?? ''} onValueChange={a.chooseAccount}>
            {available.map((entry) => (
              <DropdownMenuRadioItem
                key={entry.id}
                value={entry.id}
                disabled={a.connectionBusy}
                data-assistant-account-option={entry.number}
              >
                <span className="min-w-0 break-words">
                  <span className="block">{entry.email || localLabel(entry)}</span>
                  {/* Spec C5: why this account cannot send. */}
                  {!entry.planAvailable && (
                    <span
                      className="block text-xs text-muted-foreground"
                      data-assistant-account-reason={planBlock(entry).reason}
                    >
                      {t(planBlock(entry).reason)}
                    </span>
                  )}
                  {repeatedEmail(entry) && (
                    <span className="block text-xs text-muted-foreground">{localLabel(entry)}</span>
                  )}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        ) : null}
        {(!available.length || (selected && !selected.planAvailable)) && (
          <DropdownMenuItem onSelect={onSettings}>{t('assistantSettings')}</DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ApiProviderMenu({
  providers,
  onSettings
}: {
  providers: readonly AiProvider[]
  onSettings(): void
}): React.JSX.Element {
  const a = useAssistant()
  const { t } = useI18n()
  const selected = a.status?.api.provider ?? null
  const name = t(selected ? AI_PROVIDER_NAME[selected] : 'assistantApiProvider')
  return (
    <DropdownMenu open={a.connectionPickerOpen} onOpenChange={a.setConnectionPickerOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          size="xs"
          variant="ghost"
          className="min-w-0 max-w-36 shrink rounded-full text-muted-foreground"
          title={name}
          disabled={!!a.state.active}
          data-assistant-api-provider
          data-assistant-api-provider-current={selected ?? undefined}
        >
          <span className="truncate">{name}</span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" data-assistant-api-provider-menu>
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          {t('assistantApiProvider')}
        </DropdownMenuLabel>
        {providers.length > 0 ? (
          <DropdownMenuRadioGroup
            value={selected ?? ''}
            onValueChange={(value) => {
              const provider = providers.find((item) => item === value)
              if (provider) a.chooseApiProvider(provider)
            }}
          >
            {providers.map((provider) => (
              <DropdownMenuRadioItem
                key={provider}
                value={provider}
                disabled={a.connectionBusy}
                data-assistant-api-provider-option={provider}
              >
                {t(AI_PROVIDER_NAME[provider])}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        ) : (
          <DropdownMenuItem onSelect={onSettings}>{t('assistantSettings')}</DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const MODEL_LOGOS: Record<AiProvider, string> = {
  openai: openaiLogo,
  anthropic: claudeLogo,
  gemini: geminiLogo
}

// The assistant menu manages the ChatGPT account's model and effort.
// API providers share those preferences with the AI services page.
// Spec D7: always shown, with Refresh models and AI settings.
function ModelMenu({ onSettings }: { onSettings(): void }): React.JSX.Element {
  const a = useAssistant()
  const { t } = useI18n()
  const target = a.status && connectionTarget(a.status)
  const providerDefault = target === 'openai' || target === 'gemini'
  const modelProvider = target === 'chatgpt' ? 'openai' : target
  const choice =
    a.status && target
      ? target === 'chatgpt'
        ? a.status.chatgpt
        : a.status.api.providers[target]
      : null
  const defaultModel = a.models[0]
  const current = choice?.model ? a.models.find((model) => model.id === choice.model) : defaultModel
  const efforts = current?.efforts ?? []
  const effort = choice?.effort ?? current?.defaultEffort ?? null
  const effortName = (level: string) => (EFFORT_KEY[level] ? t(EFFORT_KEY[level]) : level)
  const awaitingCatalog = a.catalogLoading && !a.models.length
  const recipient = target === 'chatgpt' ? a.status?.chatgpt.registrationId : target
  const savedLabel = useSavedModelLabel(recipient ?? null, choice?.model ?? null, current?.name)
  const modelName =
    current?.name ?? (a.models.length ? undefined : savedLabel) ?? choice?.model ?? t('aiModel')
  const label =
    awaitingCatalog && !choice?.model
      ? t('aiLoadingModels')
      : `${modelName}${(efforts.length || awaitingCatalog) && effort ? ` · ${effortName(effort)}` : ''}`
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="xs"
          variant="ghost"
          className="shrink-0 rounded-full text-muted-foreground"
          // Spec D7: open also during the first catalog read, for Refresh
          // models and AI settings.
          disabled={!!a.state.active || a.modelBusy}
          aria-label={`${t('assistantModelMenu')}: ${label}`}
          aria-busy={a.catalogLoading}
          title={label}
          data-assistant-model
        >
          {modelProvider ? (
            <img
              src={MODEL_LOGOS[modelProvider]}
              alt=""
              width={16}
              height={16}
              className={modelProvider === 'openai' ? 'size-4 dark:invert' : 'size-4'}
            />
          ) : (
            <Bot className="size-4" aria-hidden="true" />
          )}
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="max-h-96 w-64">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          {t('aiModel')}
        </DropdownMenuLabel>
        {a.catalogError && (
          <DropdownMenuLabel className="text-xs text-destructive">
            {t(AI_ERROR_KEY[a.catalogError])}
          </DropdownMenuLabel>
        )}
        {awaitingCatalog && (
          <DropdownMenuLabel className="text-xs text-muted-foreground" role="status">
            {t('aiLoadingModels')}
          </DropdownMenuLabel>
        )}
        {!a.catalogLoading && !a.catalogError && !a.models.length && (
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            {t('aiEmptyModels')}
          </DropdownMenuLabel>
        )}
        <DropdownMenuRadioGroup
          value={choice?.model ?? defaultModel?.id ?? ''}
          onValueChange={(model) => void a.chooseModel(model)}
        >
          {a.models.map((model) => (
            <DropdownMenuRadioItem
              key={model.id}
              value={model.id}
              data-assistant-model-option={model.id}
            >
              {model.name}
              {model === defaultModel && (
                <span className="ml-auto text-xs text-muted-foreground">{t('aiDefault')}</span>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {efforts.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              {t('aiEffort')}
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={(providerDefault ? choice?.effort : effort) ?? 'provider-default'}
              onValueChange={(level) =>
                void a.chooseEffort(level === 'provider-default' ? null : level)
              }
            >
              {providerDefault && (
                <DropdownMenuRadioItem
                  value="provider-default"
                  data-assistant-effort="provider-default"
                >
                  {t('aiDefault')}
                </DropdownMenuRadioItem>
              )}
              {efforts.map((level) => (
                <DropdownMenuRadioItem key={level} value={level} data-assistant-effort={level}>
                  {effortName(level)}
                  {!providerDefault && level === current?.defaultEffort && (
                    <span className="ml-auto text-xs text-muted-foreground">{t('aiDefault')}</span>
                  )}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
        <DropdownMenuSeparator />
        {/* Spec D7: a new read replaces the one still running. */}
        <DropdownMenuItem
          disabled={!target}
          onSelect={() => void a.refresh()}
          data-assistant-refresh-models
          data-loading={a.catalogLoading ? 'true' : undefined}
        >
          {t(a.catalogLoading ? 'aiRefreshingModels' : 'aiRefreshModels')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onSettings}>{t('assistantSettings')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const proposalStatusLabels: Record<ChatProposalStatus, MessageKey> = {
  awaiting_user_confirmation: 'assistantProposalAwaiting',
  completed: 'changeDone',
  partially_completed: 'changePartial',
  failed: 'changeErrorFailed',
  outcome_unknown: 'assistantProposalUnknown',
  discarded: 'exampleDiscarded',
  undone: 'changeUndone',
  partially_undone: 'assistantProposalPartiallyUndone'
}

function RestoredProposals({ message }: { message: AssistantMessage }) {
  const { t } = useI18n()
  const labels: Record<NonNullable<AssistantMessage['proposals']>[number]['kind'], MessageKey> = {
    note: 'noteCardSave',
    examples: 'exampleSaveCandidates',
    'add-words': 'changeTitleAddWords',
    'remove-words': 'changeTitleRemoveWords',
    'edit-note': 'changeTitleEditNote',
    'trash-notes': 'changeTitleTrashNotes',
    'delete-examples': 'changeTitleDeleteExamples'
  }
  return (
    <div className="text-xs text-muted-foreground" data-assistant-restored-cards>
      <p>{t('assistantHistoryProposals', { count: message.proposals?.length ?? 0 })}</p>
      {message.proposalStatuses?.some(Boolean) && (
        <ul className="space-y-1">
          {message.proposals?.map((proposal, index) => {
            const status = message.proposalStatuses?.[index]
            if (!status) return null
            const title =
              proposal.kind === 'note'
                ? proposal.note.title
                : proposal.kind === 'edit-note'
                  ? proposal.title
                  : null
            return (
              <li key={index} data-assistant-proposal-status={status}>
                {t(labels[proposal.kind], { title: title || t('untitledNote') })} ·{' '}
                {t(proposalStatusLabels[status])}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

// Spec D1, D2: the footer action row, drawn only when it holds a button. Only
// the latest reply offers Retry or Regenerate (A13).
function ReplyActions({
  message,
  index,
  latest,
  canSend,
  pendingCards
}: {
  message: AssistantMessage
  index: number
  latest: boolean
  canSend: boolean
  pendingCards: boolean
}): React.JSX.Element | null {
  const a = useAssistant()
  const { t } = useI18n()
  const hasText = !!(message.content || message.examples)
  const settled = message.state !== 'streaming'
  const again = latest && settled
  if (!hasText && !again && !message.examples) return null
  return (
    <div
      className="flex flex-wrap items-center gap-1 border-t pt-1 text-xs text-muted-foreground"
      data-assistant-reply-actions
    >
      {hasText && (
        <CopyReplyButton
          text={() =>
            [
              replyBody(message.content, message.examples).text,
              message.examples?.examples
                .map(
                  (item, i) =>
                    `${message.exampleGroup}-${i + 1} ${item.ja}\n${item.reading}\n${item.zh}`
                )
                .join('\n\n')
            ]
              .filter(Boolean)
              .join('\n\n')
          }
        />
      )}
      {again && (
        <Button
          size="xs"
          variant="ghost"
          disabled={!!a.state.active || !canSend}
          title={pendingCards ? t('exampleResolveBeforeRegenerate') : undefined}
          data-assistant-regenerate={replyAgain(message)}
          onClick={() => void a.regenerate(message.id)}
        >
          <RotateCcw aria-hidden="true" />
          {t(replyAgain(message) === 'retry' ? 'assistantRetry' : 'assistantRegenerate')}
        </Button>
      )}
      {message.examples && (
        <Button
          size="xs"
          variant="ghost"
          data-assistant-save-examples
          onClick={() => a.exampleCards.propose(message, a.state.messages.slice(0, index))}
        >
          {t('exampleSaveCandidates')}
        </Button>
      )}
      {settled && hasText && (
        <Button
          size="xs"
          variant="ghost"
          data-assistant-save-note
          onClick={() => a.noteCards.propose(message, a.state.messages.slice(0, index))}
        >
          {t('noteCardSave')}
        </Button>
      )}
    </div>
  )
}

function ReplyDetails({
  message,
  onOpenWord,
  onOpenNote,
  onOpenPdfPage
}: {
  message: AssistantMessage
  onOpenWord(id: string): void
  onOpenNote(id: string): void
  onOpenPdfPage(assetId: string, page: number, edition?: string): void
}): React.JSX.Element | null {
  const { t } = useI18n()
  const sources = [...new Map(message.webSources?.map((source) => [source.url, source])).values()]
  const citedUrls = new Set(sources.map((source) => source.url))
  const links = [
    ...new Map(
      message.webLinks
        ?.filter((source) => !citedUrls.has(source.url))
        .map((source) => [source.url, source])
    ).values()
  ]
  const consulted = [
    ...new Map(message.consulted?.map((source) => [`${source.kind}:${source.id}`, source])).values()
  ]
  const count = sources.length + consulted.length
  // Spec A5: an unfinished search is told in the reply itself, not in the fold.
  const hasSearch = message.webSearches !== undefined
  if (!count && !links.length && !hasSearch && !message.model && !message.providerReplies?.length)
    return null
  return (
    <Collapsible className="min-w-0 text-xs" data-assistant-reply-details>
      <CollapsibleTrigger asChild>
        <Button
          size="xs"
          variant="ghost"
          className="group h-auto px-0 py-1 text-muted-foreground"
          data-assistant-source-toggle
        >
          <ChevronDown aria-hidden="true" className="group-data-[state=open]:rotate-180" />
          {count ? t('assistantSourceCount', { count }) : t('assistantReplyDetails')}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 border-l pl-3">
        {!!consulted.length && (
          <ul
            className="space-y-1.5"
            data-assistant-consulted
            aria-label={t('assistantLocalSources')}
          >
            {consulted.map((source) => {
              const label = t(CONSULTED_LABELS[source.kind])
              const title = source.title ? `${label}「${source.title}」` : label
              const page = source.pdfLocation
              const open =
                source.kind === 'note'
                  ? () => onOpenNote(source.id)
                  : source.kind === 'word'
                    ? () => onOpenWord(source.id)
                    : page
                      ? () => onOpenPdfPage(page.assetId, page.page, page.edition)
                      : undefined
              return (
                <li className="[overflow-wrap:anywhere]" key={`${source.kind}:${source.id}`}>
                  {open ? (
                    <Button
                      size="xs"
                      variant="link"
                      className="h-auto max-w-full justify-start whitespace-normal px-0 text-left"
                      data-assistant-pdf-page={page?.page}
                      onClick={open}
                    >
                      {title}
                    </Button>
                  ) : (
                    title
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {!!sources.length && (
          <WebSourceList heading={t('assistantWebSources')} sources={sources} data="sources" />
        )}
        {!!links.length && (
          <WebSourceList heading={t('assistantWebLinks')} sources={links} data="links" />
        )}
        {hasSearch && message.webSearches !== undefined && (
          <p className="text-muted-foreground" data-assistant-web-searches>
            {message.webSearches
              ? t('assistantWebSearches', { count: message.webSearches })
              : links.length
                ? t('assistantWebSearchesUnreported')
                : t('assistantWebSearchesNone')}
          </p>
        )}
        {message.model && (
          <p className="text-muted-foreground [overflow-wrap:anywhere]">
            {t('assistantRequestedModel', { model: message.model })}
            {message.content &&
              ` · ${t('assistantCharacters', { count: Array.from(message.content).length })}`}
          </p>
        )}
        {message.providerReplies?.map((reply, index) => (
          <p
            key={index}
            className="text-muted-foreground [overflow-wrap:anywhere]"
            data-assistant-provider-reply
          >
            {[
              reply.model && t('assistantReturnedModel', { model: reply.model }),
              reply.finishReason && t('assistantFinishReason', { reason: reply.finishReason }),
              reply.inputTokens !== null && t('assistantInputTokens', { count: reply.inputTokens }),
              reply.outputTokens !== null &&
                t('assistantOutputTokens', { count: reply.outputTokens })
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        ))}
      </CollapsibleContent>
    </Collapsible>
  )
}

// Web pages under an answer: confirmed citations, or links taken from its text.
// Each opens only in the system browser (the main process checks it again).
function WebSourceList({
  heading,
  sources,
  data
}: {
  heading: string
  sources: readonly AiWebSource[]
  data: 'sources' | 'links'
}): React.JSX.Element {
  return (
    <div className="min-w-0 space-y-1" data-assistant-web-sources={data}>
      <p className="text-xs font-medium">{heading}</p>
      <ol className="space-y-1.5 text-xs">
        {sources.map((source, index) => (
          <li key={source.url} className="min-w-0 [overflow-wrap:anywhere]">
            <Button
              variant="link"
              size="xs"
              className="h-auto min-w-0 max-w-full justify-start whitespace-normal px-0 text-left"
              title={source.url}
              onClick={() => void window.ai.openSource(source.url)}
              data-assistant-web-source={source.url}
            >
              <span className="block min-w-0 [overflow-wrap:anywhere]">
                {data === 'sources' && `[${index + 1}] `}
                {source.title}
              </span>
            </Button>
            <p className="text-muted-foreground">{hostOf(source.url)}</p>
          </li>
        ))}
      </ol>
    </div>
  )
}

// The site of a source, shown next to its title.
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

function ContextCard({ item }: { item: AiContext }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="rounded-md border p-2 text-xs" data-assistant-sent-context>
      <p className="font-medium">
        {item.sourceName ?? t(item.kind === 'selection' ? 'assistantSelection' : 'assistantWord')}
        {item.page && ` · ${t('assistantPage', { page: item.page })}`}
      </p>
      <p className="line-clamp-3 break-words" lang="ja">
        {item.text}
      </p>
      {(item.originalLength ?? 0) > 2000 && (
        <p className="text-muted-foreground">{t('assistantContextTrimmed')}</p>
      )}
    </div>
  )
}

// Spec D2: a labelled Copy button whose result is shown in place.
function CopyReplyButton({ text }: { text(): string }): React.JSX.Element {
  const { t } = useI18n()
  const [result, setResult] = useState<'copied' | 'failed' | null>(null)
  useEffect(() => {
    if (!result) return
    const timer = window.setTimeout(() => setResult(null), 2000)
    return () => window.clearTimeout(timer)
  }, [result])
  return (
    <Button
      size="xs"
      variant="ghost"
      data-assistant-copy={result ?? undefined}
      onClick={() =>
        void navigator.clipboard.writeText(text()).then(
          () => setResult('copied'),
          () => setResult('failed')
        )
      }
    >
      {result === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      <span role="status">
        {t(
          result === 'copied'
            ? 'assistantCopied'
            : result === 'failed'
              ? 'assistantCopyFailed'
              : 'assistantCopy'
        )}
      </span>
    </Button>
  )
}
