import { useEffect, useState } from 'react'
import { useI18n } from '@/i18n'
import { Button } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import { Input } from '@/ui/input'
import { Textarea } from '@/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/ui/select'
import { Alert } from '@/ui/alert'
import { Badge } from '@/ui/badge'
import type { NoteSummary } from '../../../../shared/contracts/notes'
import type { NoteCardState } from './useNoteCards'
import { useAssistant } from './AssistantProvider'

export function NoteSaveCard({
  card,
  onOpenNote
}: {
  card: NoteCardState
  onOpenNote(id: string): void
}): React.JSX.Element {
  const { t } = useI18n()
  const a = useAssistant().noteCards
  const [notes, setNotes] = useState<readonly NoteSummary[]>([])
  useEffect(() => {
    let live = true
    void window.notes
      .list()
      .then((result) => {
        if (live && result.kind === 'found') setNotes(result.notes)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [a.revision])
  if (card.phase === 'discarded')
    return (
      <div className="rounded-lg border p-3 text-xs text-muted-foreground" data-note-card-discarded>
        {t('exampleDiscarded')}
      </div>
    )
  if (card.phase === 'undone')
    return (
      <div className="rounded-lg border p-3 text-xs text-muted-foreground" data-note-card-undone>
        {t('changeUndone')}
      </div>
    )
  if (card.phase === 'saved' || card.phase === 'undoing')
    return (
      <div className="space-y-2 rounded-lg border p-3 text-sm" data-note-card-saved>
        {card.auto && (
          <Badge variant="secondary" data-note-card-auto>
            {t('changeAuto')}
          </Badge>
        )}
        <p>{t('noteCardSaved', { title: card.target?.title ?? card.title })}</p>
        {card.error && (
          <p className="text-xs text-destructive">
            {t(
              card.error === 'note_not_found'
                ? 'noteGone'
                : card.error === 'record_newer'
                  ? 'recordNewer'
                  : card.error === 'undo_changed'
                    ? 'changeErrorUndoChanged'
                    : card.error === 'target_editing'
                      ? 'changeErrorEditing'
                      : 'changeErrorUndo'
            )}
          </p>
        )}
        {card.auto && card.error !== 'record_newer' && card.error !== 'note_not_found' && (
          <Button
            size="xs"
            variant="outline"
            disabled={card.phase === 'undoing'}
            onClick={() => void a.undo(card.id)}
            data-note-card-undo
          >
            {t(card.phase === 'undoing' ? 'changeUndoing' : 'changeUndo')}
          </Button>
        )}
        <Button
          size="xs"
          variant="link"
          onClick={() => onOpenNote(card.result!.noteId)}
          data-note-card-view
        >
          {t('exampleView')}
        </Button>
      </div>
    )
  const locked = !!card.submitted || card.phase === 'saving'
  const editing = card.targetId !== null && card.targetId === a.editingId
  const count = card.sections.filter((section) => section.selected && section.text.trim()).length
  const tooLong =
    card.sections
      .filter((section) => section.selected)
      .map((section) => section.text)
      .join('\n\n').length > 100_000
  return (
    <section
      className="space-y-3 rounded-lg border p-3 text-sm"
      data-note-card={card.id}
      data-note-card-phase={card.phase}
    >
      <h3 className="font-medium">{t('noteCardTitle')}</h3>
      <Select
        value={card.targetId ?? 'new'}
        onValueChange={(value) => void a.target(card.id, value === 'new' ? null : value)}
        disabled={locked}
      >
        <SelectTrigger
          className="w-full"
          aria-label={t('noteCardDestination')}
          data-note-card-target
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="new">{t('noteCardNew')}</SelectItem>
          {card.targetId && !notes.some((note) => note.noteId === card.targetId) && (
            <SelectItem value={card.targetId}>{card.target?.title ?? card.targetId}</SelectItem>
          )}
          {notes.map((note) => (
            <SelectItem key={note.noteId} value={note.noteId}>
              {t('noteCardAppend', { title: note.title || t('untitledNote') })}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!card.targetId && (
        <Input
          value={card.title}
          maxLength={200}
          readOnly={locked}
          aria-label={t('noteTitlePlaceholder')}
          data-note-card-title
          onChange={(event) => a.patchDraft(card.id, (c) => ({ ...c, title: event.target.value }))}
        />
      )}
      {(editing || card.error === 'target_editing') && (
        <Alert data-note-card-editing>
          {t('noteCardEditing', { title: card.target?.title ?? '' })}
        </Alert>
      )}
      {card.loading && <p role="status">{t('noteCardLoading')}</p>}
      {card.sections.map((section, index) => (
        <div key={index} className="flex items-start gap-2" data-note-card-section>
          <Checkbox
            checked={section.selected}
            disabled={locked}
            aria-label={t('noteCardSelect', { count: index + 1 })}
            onCheckedChange={(checked) =>
              a.patchDraft(card.id, (c) => ({
                ...c,
                sections: c.sections.map((s, i) =>
                  i === index ? { ...s, selected: checked === true } : s
                )
              }))
            }
          />
          <Textarea
            value={section.text}
            maxLength={100000}
            readOnly={locked}
            className="min-h-24"
            aria-label={t('noteCardSection', { count: index + 1 })}
            onChange={(event) =>
              a.patchDraft(card.id, (c) => ({
                ...c,
                sections: c.sections.map((s, i) =>
                  i === index ? { ...s, text: event.target.value } : s
                )
              }))
            }
          />
        </div>
      ))}
      {card.phase === 'changed' ? (
        <Alert data-note-card-changed>
          <p>{t('noteCardChanged')}</p>
          <Button
            size="xs"
            variant="outline"
            onClick={() => void a.target(card.id, card.targetId, true)}
            data-note-card-reload
          >
            {t('noteCardReload')}
          </Button>
        </Alert>
      ) : (
        card.error &&
        card.error !== 'target_editing' && (
          <Alert variant="destructive" data-note-card-failed>
            {t(
              card.error === 'note_not_found'
                ? 'noteGone'
                : card.error === 'record_newer'
                  ? 'folderUpdate'
                  : card.error === 'not_recorded'
                    ? 'changeErrorNotRecorded'
                    : 'noteCardFailed'
            )}
          </Alert>
        )
      )}
      <p className="text-xs text-muted-foreground">
        {t(card.targetId ? 'noteCardAppendSummary' : 'noteCardNewSummary', {
          title: card.target?.title ?? card.title,
          count
        })}
      </p>
      {tooLong && <Alert>{t('noteCardTooLong')}</Alert>}
      <div className="flex justify-end gap-2">
        <Button
          size="xs"
          variant="ghost"
          disabled={card.phase === 'saving'}
          onClick={() => a.discard(card.id)}
          data-note-card-discard
        >
          {t('exampleDiscard')}
        </Button>
        {card.error !== 'record_newer' && card.error !== 'note_not_found' && (
          <Button
            size="xs"
            disabled={
              card.phase === 'saving' ||
              card.phase === 'changed' ||
              card.loading ||
              editing ||
              !count ||
              tooLong ||
              (!card.targetId && !card.title.trim()) ||
              (!!card.targetId && !card.target)
            }
            onClick={() => void a.confirm(card.id)}
            data-note-card-confirm
          >
            {t(
              card.phase === 'saving'
                ? 'exampleSaving'
                : card.phase === 'failed'
                  ? 'exampleRetrySave'
                  : 'exampleSaveSelected'
            )}
          </Button>
        )}
      </div>
    </section>
  )
}
