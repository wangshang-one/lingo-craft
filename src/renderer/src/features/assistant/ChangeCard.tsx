import { runnable } from './card-dispatch'
import { useMemo } from 'react'
import { useI18n, type MessageKey } from '@/i18n'
import { Button } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import { Alert } from '@/ui/alert'
import { Badge } from '@/ui/badge'
import { cn } from '@/ui/cn'
import {
  canUndo,
  hasRun,
  partiallyCompleted,
  type ChangeCardState,
  type ChangeKind,
  type ChangeProblem
} from './useChangeCards'
import { lineDiff } from './note-text'
import { useAssistant } from './AssistantProvider'

// 0118: one proposed change (see useChangeCards).

const TITLES: Record<ChangeKind, MessageKey> = {
  'add-words': 'changeTitleAddWords',
  'remove-words': 'changeTitleRemoveWords',
  'edit-note': 'changeTitleEditNote',
  'trash-notes': 'changeTitleTrashNotes',
  'delete-examples': 'changeTitleDeleteExamples'
}
const PROBLEMS: Record<ChangeProblem, MessageKey> = {
  already_saved: 'changeProblemAlreadySaved',
  not_saved: 'changeProblemNotSaved',
  not_found: 'changeProblemNotFound',
  in_trash: 'changeProblemInTrash',
  not_in_dictionary: 'changeProblemNotInDictionary'
}
const ERRORS: Partial<Record<string, MessageKey>> = {
  record_newer: 'recordNewer',
  database_unavailable: 'exampleDatabaseUnavailable',
  missing: 'changeErrorMissing',
  not_found: 'changeProblemNotFound',
  nothing_to_do: 'changeErrorNothing',
  rich_content: 'changeErrorRich',
  read_only: 'changeErrorReadOnly',
  target_missing: 'changeErrorMissing',
  note_not_found: 'noteGone',
  target_editing: 'changeErrorEditing',
  editing: 'changeErrorEditing',
  revision_conflict: 'changeErrorConflict',
  conflict: 'changeErrorConflict',
  too_long: 'changeErrorTooLong',
  undo_changed: 'changeErrorUndoChanged',
  undo_failed: 'changeErrorUndo',
  not_recorded: 'changeErrorNotRecorded'
}

export function ChangeCard({
  card,
  onOpenNote,
  onOpenWord
}: {
  card: ChangeCardState
  onOpenNote(id: string): void
  onOpenWord(id: string): void
}): React.JSX.Element {
  const { t } = useI18n()
  const a = useAssistant().changeCards
  const diff = useMemo(
    () => (card.note ? lineDiff(card.note.before, card.note.after) : []),
    [card.note]
  )
  if (card.phase === 'discarded')
    return (
      <div
        className="rounded-lg border p-3 text-xs text-muted-foreground"
        data-change-card-discarded
      >
        {t('exampleDiscarded')}
      </div>
    )
  const busy = card.phase === 'saving' || card.phase === 'undoing' || card.phase === 'loading'
  const open = card.phase === 'pending' || card.phase === 'failed'
  const title = t(TITLES[card.kind], { title: card.note?.record.title || t('untitledNote') })
  const hasHeldItem = card.items.some(
    (item) => item.failure === 'record_newer' || item.failure === 'note_not_found'
  )
  const canConfirm = card.kind === 'edit-note' || card.items.some(runnable)
  const error = card.error && t(ERRORS[card.error] ?? 'changeErrorFailed')
  const partial = partiallyCompleted(card)
  return (
    <section
      className="space-y-2 rounded-lg border p-3 text-sm"
      data-change-card={card.kind}
      data-change-card-phase={card.phase}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{title}</h3>
        {card.auto && canUndo(card) && (
          <Badge variant="secondary" data-change-card-auto>
            {t('changeAuto')}
          </Badge>
        )}
      </div>
      {card.phase === 'loading' && <p role="status">{t('changeLoading')}</p>}
      {card.items.length > 0 && (
        <ul className="space-y-1">
          {card.items.map((item) => (
            <li
              key={item.key}
              className={cn('flex items-start gap-2', item.undone && 'line-through opacity-60')}
              data-change-card-item={item.key}
            >
              <Checkbox
                checked={item.done ? true : item.selected}
                disabled={
                  !open ||
                  item.failure === 'record_newer' ||
                  item.failure === 'note_not_found' ||
                  !!item.done ||
                  (!!item.problem && item.problem !== 'not_in_dictionary')
                }
                aria-label={item.label}
                onCheckedChange={() => a.toggle(card.id, item.key)}
              />
              <div className="min-w-0 flex-1">
                <span lang={card.kind === 'trash-notes' ? undefined : 'ja'}>{item.label}</span>
                {item.detail && (
                  <span className="block text-xs text-muted-foreground">{item.detail}</span>
                )}
                {[item.failure, item.undoFailure].map(
                  (code, index) =>
                    code && (
                      <span key={index} className="block text-xs text-destructive">
                        {t(ERRORS[code] ?? 'changeErrorFailed')}
                      </span>
                    )
                )}
                {item.problem && (
                  <span className="block text-xs text-muted-foreground">
                    {t(PROBLEMS[item.problem])}
                  </span>
                )}
              </div>
              {item.done && !item.undone && item.entryId && card.kind === 'add-words' && (
                <Button size="xs" variant="link" onClick={() => onOpenWord(item.entryId!)}>
                  {t('changeView')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {card.note && (
        <div className="space-y-1">
          {card.note.title && (
            <p className="text-xs text-muted-foreground">
              {t('changeNewTitle', { title: card.note.title })}
            </p>
          )}
          <div
            className="max-h-64 overflow-y-auto rounded-md border bg-muted/30 p-2 font-mono text-xs whitespace-pre-wrap"
            aria-label={`${t('changeBefore')} / ${t('changeAfter')}`}
            data-change-card-diff
          >
            {diff.map((line, index) => (
              <div
                key={index}
                className={cn(
                  line.kind === 'removed' && 'text-destructive line-through',
                  line.kind === 'added' && 'text-primary'
                )}
                data-diff={line.kind}
              >
                {line.kind === 'removed' ? '− ' : line.kind === 'added' ? '+ ' : '  '}
                {line.text || ' '}
              </div>
            ))}
          </div>
        </div>
      )}
      {error &&
        !card.items.some(
          (item) =>
            item.failure === card.error || (card.error === 'undo_failed' && item.undoFailure)
        ) && (
          <Alert
            variant={card.phase === 'failed' ? 'destructive' : 'default'}
            data-change-card-error={card.error}
          >
            {error}
          </Alert>
        )}
      {(card.phase === 'saved' || partial) && (
        <p className="text-xs text-muted-foreground" role="status" data-change-card-done>
          {t(partial ? 'changePartial' : 'changeDone')}
        </p>
      )}
      {card.phase === 'undone' && (
        <p className="text-xs text-muted-foreground" role="status" data-change-card-undone>
          {t('changeUndone')}
        </p>
      )}
      <div className="flex justify-end gap-2">
        {card.phase === 'saved' && card.kind === 'edit-note' && card.note && (
          <Button size="xs" variant="link" onClick={() => onOpenNote(card.note!.record.noteId)}>
            {t('changeView')}
          </Button>
        )}
        {(open || card.phase === 'blocked') && !hasRun(card) && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => a.discard(card.id)}
            data-change-card-discard
          >
            {t('exampleDiscard')}
          </Button>
        )}
        {(open || card.phase === 'saving') && (canConfirm || !hasHeldItem) && (
          <Button
            size="xs"
            variant={card.kind === 'delete-examples' ? 'destructive' : 'default'}
            disabled={busy || !canConfirm}
            onClick={() => void a.confirm(card.id)}
            data-change-card-confirm
          >
            {t(
              card.phase === 'saving'
                ? 'changeRunning'
                : card.phase === 'failed' && !hasHeldItem
                  ? 'changeRetry'
                  : 'changeConfirm'
            )}
          </Button>
        )}
        {(canUndo(card) || card.phase === 'undoing') && (
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void a.undo(card.id)}
            data-change-card-undo
          >
            {t(card.phase === 'undoing' ? 'changeUndoing' : 'changeUndo')}
          </Button>
        )}
      </div>
    </section>
  )
}
