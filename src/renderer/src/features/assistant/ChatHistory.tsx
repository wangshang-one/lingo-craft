import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Trash2 } from 'lucide-react'
import { useDeleteConfirmation } from '@/ui/delete-confirmation'
import { useI18n } from '@/i18n'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from '@/ui/alert-dialog'
import { Button, buttonVariants } from '@/ui/button'
import { cn } from '@/ui/cn'
import type { ChatSummary } from '../../../../shared/contracts/chats'

// Saved conversations on this computer (0110): open one to read and continue it,
// delete one, or clear them all. Nothing here is synced.
export function ChatHistory({
  currentId,
  onOpen,
  onBack,
  deleteSaved
}: {
  currentId: string
  onOpen(id: string): Promise<boolean>
  onBack(): void
  deleteSaved(selection: string | readonly string[]): Promise<number | null>
}): React.JSX.Element {
  const { t, locale } = useI18n()
  const [chats, setChats] = useState<readonly ChatSummary[] | null>(null)
  const [problem, setProblem] = useState(false)
  const deletion = useDeleteConfirmation(t('cancel'))
  const clearButton = useRef<HTMLButtonElement>(null)
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)

  async function run(operation: () => Promise<unknown>): Promise<void> {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      await operation()
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  async function load(): Promise<void> {
    const result = await window.chats.list().catch(() => null)
    setProblem(!result?.ok)
    if (result?.ok) setChats(result.chats)
  }
  useEffect(() => {
    void load()
  }, [])

  async function remove(id: string): Promise<void> {
    await deleteSaved(id)
    await load()
  }
  async function clear(): Promise<void> {
    const ids = (chats ?? []).map((chat) => chat.id)
    await deleteSaved(ids)
    await load()
  }
  const when = (iso: string) =>
    new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })

  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-busy={busy} data-assistant-history>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2">
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={onBack}
          data-assistant-history-back
        >
          <ArrowLeft aria-hidden="true" />
          {t('assistantHistoryBack')}
        </Button>
        {!!chats?.length && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                className="text-destructive"
                ref={clearButton}
                data-assistant-history-clear
              >
                {t('assistantHistoryClear')}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent
              onCloseAutoFocus={(event) => {
                if (!clearButton.current || clearButton.current.disabled) {
                  event.preventDefault()
                  deletion.heading.current?.focus()
                }
              }}
            >
              <AlertDialogHeader>
                <AlertDialogTitle>{t('assistantHistoryClearTitle')}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t('assistantHistoryClearBody', { count: chats.length })}{' '}
                  {t(
                    chats.some((chat) => chat.id === currentId)
                      ? 'chatCurrentIncluded'
                      : 'chatCurrentExcluded'
                  )}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel data-delete-cancel>{t('cancel')}</AlertDialogCancel>
                <AlertDialogAction
                  className={buttonVariants({ variant: 'destructive' })}
                  disabled={busy}
                  onClick={() => void run(clear)}
                  data-delete-confirm
                  data-assistant-history-clear-confirm
                >
                  {t('assistantHistoryClear')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {deletion.dialog}
        <h2 ref={deletion.heading} tabIndex={-1} className="mb-2 text-xs text-muted-foreground">
          {t('assistantHistoryLocal')}
        </h2>
        {problem && (
          <p className="text-sm text-destructive" role="alert">
            {t('assistantHistoryUnavailable')}
          </p>
        )}
        {chats && !chats.length && !problem && (
          <p className="text-sm text-muted-foreground" data-assistant-history-empty>
            {t('assistantHistoryEmpty')}
          </p>
        )}
        <ul className="space-y-1">
          {chats?.map((chat) => (
            <li
              key={chat.id}
              // Spec D10: the conversation open in the assistant is highlighted.
              className={cn(
                'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1 rounded-md border',
                chat.id === currentId && 'border-primary/40 bg-accent'
              )}
              aria-current={chat.id === currentId ? 'true' : undefined}
              data-assistant-history-item={chat.id}
              data-assistant-history-current={chat.id === currentId || undefined}
            >
              <Button
                variant="ghost"
                className="h-auto min-w-0 max-w-full shrink flex-col items-start gap-0.5 overflow-hidden px-3 py-2 text-left"
                disabled={busy}
                onClick={() => void run(() => onOpen(chat.id))}
                data-assistant-history-open
              >
                <span className="block w-full truncate text-sm font-medium">{chat.title}</span>
                <span className="text-xs font-normal text-muted-foreground">
                  {when(chat.updatedAt)} · {t('assistantHistoryMessages', { count: chat.messages })}
                </span>
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('assistantHistoryDelete', { title: chat.title })}
                title={t('assistantHistoryDelete', { title: chat.title })}
                disabled={busy}
                onClick={(event) =>
                  deletion.ask({
                    trigger: event.currentTarget,
                    title: t('assistantHistoryDeleteTitle', { title: chat.title }),
                    description: t('assistantHistoryDeleteBody'),
                    action: t('assistantHistoryDeleteAction'),
                    confirm: () => void run(() => remove(chat.id))
                  })
                }
                data-assistant-history-delete
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
