import { useEffect, useState } from 'react'
import { useI18n } from '@/i18n'
import type { MessageKey } from '@/i18n/messages'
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
import { Card, CardContent } from '@/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/ui/collapsible'
import { Label } from '@/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/ui/select'
import { CHAT_RETENTION_PRESETS, type ChatRetention } from '../../../../shared/contracts/chats'

// Radix Select items cannot be empty or null; this stands for "keep for good".
const FOREVER = 'forever'
const LABELS: Record<string, MessageKey> = {
  '1': 'chatRetentionDay',
  '7': 'chatRetentionWeek',
  '30': 'chatRetentionMonth',
  '182': 'chatRetentionHalfYear',
  '365': 'chatRetentionYear',
  [FOREVER]: 'chatRetentionForever'
}
const toValue = (retention: ChatRetention) => (retention === null ? FOREVER : String(retention))
const fromValue = (value: string): ChatRetention =>
  value === FOREVER ? null : (Number(value) as ChatRetention)

// Saved assistant conversations (0110): how long they are kept on this computer,
// and clearing them. A shorter period that would delete conversations asks first.
export type DeleteHistory = (
  ids: readonly string[],
  retention?: ChatRetention
) => Promise<number | null>

export function ChatHistorySettings({
  deleteHistory,
  currentId,
  onOpenHistory,
  answering
}: {
  currentId: string
  answering: boolean
  onOpenHistory(): void
  deleteHistory: DeleteHistory
}): React.JSX.Element {
  const { t } = useI18n()
  const [clearOpen, setClearOpen] = useState(false)
  const [clearPreview, setClearPreview] = useState<readonly string[] | null>(null)
  useEffect(() => {
    if (!clearOpen) return
    let active = true
    setClearPreview(null)
    void window.chats
      .list()
      .catch(() => null)
      .then((result) => {
        if (!active) return
        if (result?.ok) setClearPreview(result.chats.map((chat) => chat.id))
        else {
          setClearOpen(false)
          setNote({ text: t('chatHistoryUnavailable'), error: true })
        }
      })
    return () => {
      active = false
    }
  }, [clearOpen, t])
  const [retention, setRetention] = useState<ChatRetention | undefined>(undefined)
  const [pending, setPending] = useState<{
    retention: ChatRetention
    ids: readonly string[]
  } | null>(null)
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null)

  useEffect(() => {
    void window.chats
      .settings()
      .catch(() => null)
      .then((result) => {
        if (result?.ok) setRetention(result.retention)
        else setNote({ text: t('chatHistoryUnavailable'), error: true })
      })
  }, [t])

  async function apply(next: ChatRetention, ids: readonly string[]): Promise<void> {
    setNote(null)
    const removed = await deleteHistory(ids, next)
    setPending(null)
    if (removed === null) return
    setRetention(next)
    setNote({
      text: removed ? t('chatRetentionSavedRemoved', { count: removed }) : t('chatRetentionSaved'),
      error: false
    })
  }

  async function choose(value: string): Promise<void> {
    const next = fromValue(value)
    const preview = await window.chats.previewRetention(next).catch(() => null)
    if (!preview?.ok) {
      setNote({ text: t('chatHistoryUnavailable'), error: true })
      return
    }
    if (preview.ids.length) setPending({ retention: next, ids: preview.ids })
    else await apply(next, preview.ids)
  }

  async function clear(): Promise<void> {
    if (!clearPreview) return
    setNote(null)
    if ((await deleteHistory(clearPreview)) !== null)
      setNote({ text: t('chatHistoryCleared'), error: false })
  }

  return (
    <Card data-chat-history-settings>
      <CardContent className="space-y-3">
        <h2 className="text-base font-semibold">{t('chatHistoryTitle')}</h2>
        <Collapsible className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={answering} onClick={onOpenHistory}>
              {t('chatViewList')}
            </Button>
            <CollapsibleTrigger asChild>
              <Button variant="outline" data-chat-manage-history>
                {t('chatManageHistory')}
              </Button>
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent className="space-y-3">
            <p className="text-xs leading-5 text-muted-foreground">{t('chatHistoryHint')}</p>
            <div className="grid gap-2 sm:grid-cols-[7rem_1fr] sm:items-center">
              <Label htmlFor="chat-retention" className="text-muted-foreground">
                {t('chatRetention')}
              </Label>
              <div className="flex flex-wrap gap-2">
                <Select
                  value={retention === undefined ? undefined : toValue(retention)}
                  onValueChange={(value) => void choose(value)}
                  disabled={retention === undefined}
                >
                  <SelectTrigger id="chat-retention" className="min-w-0 flex-1" data-chat-retention>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[...CHAT_RETENTION_PRESETS.map(String), FOREVER].map((value) => (
                      <SelectItem key={value} value={value} data-chat-retention-option={value}>
                        {t(LABELS[value])}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <AlertDialog
                  open={clearOpen}
                  onOpenChange={(open) => {
                    setClearPreview(null)
                    setClearOpen(open)
                  }}
                >
                  <AlertDialogTrigger asChild>
                    <Button variant="outline" className="text-destructive" data-chat-history-clear>
                      {t('chatHistoryClear')}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>{t('chatHistoryClearTitle')}</AlertDialogTitle>
                      <AlertDialogDescription>
                        {clearPreview ? (
                          <>
                            {t('assistantHistoryClearBody', { count: clearPreview.length })}{' '}
                            {t(
                              clearPreview.includes(currentId)
                                ? 'chatCurrentIncluded'
                                : 'chatCurrentExcluded'
                            )}
                          </>
                        ) : (
                          t('readerLoading')
                        )}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
                      <AlertDialogAction
                        className={buttonVariants({ variant: 'destructive' })}
                        disabled={!clearPreview}
                        onClick={() => void clear()}
                        data-chat-history-clear-confirm
                      >
                        {t('chatHistoryClear')}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
        {note && (
          <p
            role="status"
            className={'text-sm ' + (note.error ? 'text-destructive' : 'text-muted-foreground')}
            data-chat-history-note={note.error ? 'error' : 'ok'}
          >
            {note.text}
          </p>
        )}
        {/* A shorter period that would delete conversations now asks first. */}
        <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
          <AlertDialogContent data-chat-retention-confirm>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('chatRetentionConfirmTitle')}</AlertDialogTitle>
              <AlertDialogDescription>
                {t('chatRetentionConfirmBody', { count: pending?.ids.length ?? 0 })}{' '}
                {t(
                  pending?.ids.includes(currentId) ? 'chatCurrentIncluded' : 'chatCurrentExcluded'
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
              <AlertDialogAction
                className={buttonVariants({ variant: 'destructive' })}
                onClick={() => pending && void apply(pending.retention, pending.ids)}
                data-chat-retention-confirm-apply
              >
                {t('chatRetentionConfirmApply')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  )
}
