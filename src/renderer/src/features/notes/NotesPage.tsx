import { VersionNotice } from './VersionNotice'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { NotebookPen, Plus, RotateCcw, Trash2 } from 'lucide-react'
import type {
  NoteBrowseResult,
  NoteDetailsResult,
  NoteLifeRequest,
  NoteRecord,
  NotesStatus
} from '../../../../shared/contracts/notes'
import { useI18n } from '@/i18n'
import { Alert } from '@/ui/alert'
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
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/ui/context-menu'
import { Card } from '@/ui/card'
import { Input } from '@/ui/input'
import { cn } from '@/ui/cn'
import { EmptyState, Page, PageHeader } from '@/ui/page'
import { NoteEditor } from './NoteEditor'

interface Opened {
  readonly key: string
  readonly note: NoteRecord | null
  readonly editable: boolean
  readonly deleted?: boolean
}
export function NotesPage({
  visible = true,
  keepMounted,
  navigationKey,
  initialNoteId,
  revision = 0,
  onCommitted,
  onEditing,
  onOpenSource
}: {
  visible?: boolean
  keepMounted?(keep: boolean): void
  navigationKey?: string
  initialNoteId?: string
  revision?: number
  onCommitted?(): void
  onEditing?(noteId: string | null): void
  onOpenSource?(
    assetId: string,
    anchor: import('../../../../shared/contracts/reader').ReaderAnchor
  ): void
}): React.JSX.Element {
  const { t, locale } = useI18n()
  const [status, setStatus] = useState<NotesStatus | null>(null),
    [list, setList] = useState<NoteBrowseResult | null>(null)
  const [opened, setOpened] = useState<Opened | null>(null),
    [activeId, setActiveId] = useState<string | null>(null)
  const [details, setDetails] = useState<NoteDetailsResult | null>(null),
    [readFailed, setReadFailed] = useState(false)
  const [query, setQuery] = useState(''),
    [trash, setTrash] = useState(false),
    [blocked, setBlocked] = useState<boolean | 'record_newer' | 'note_not_found'>(false),
    [restoring, setRestoring] = useState(false),
    [navigating, setNavigating] = useState(false),
    // 0114: a sync brought changes; the open note changed on another computer.
    [synced, setSynced] = useState(0),
    [changedElsewhere, setChangedElsewhere] = useState(false)
  const idle = useRef<(() => boolean) | null>(null)
  const remove = useRef<(() => Promise<void>) | null>(null)
  const [purgeTarget, setPurgeTarget] = useState<{
    noteId: string
    title: string
    revision: string
  } | null>(null)
  const [heldAction, setHeldAction] = useState(false)
  const [actionFailed, setActionFailed] = useState(false)
  const guard = useRef<(() => Promise<boolean | 'record_newer' | 'note_not_found'>) | null>(null),
    generation = useRef(0),
    listGeneration = useRef(0),
    alive = useRef(true)
  const restoreRequest = useRef<NoteLifeRequest | null>(null)
  const format = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }),
    [locale]
  )
  const beforeLeave = async (): Promise<boolean> => {
    const saved = await (guard.current?.() ?? Promise.resolve(true))
    if (alive.current) setBlocked(typeof saved === 'string' ? saved : !saved)
    return saved === true
  }
  useEffect(() => {
    let cancelled = false
    if (visible) keepMounted?.(true)
    else
      void beforeLeave().then((ok) => {
        if (!cancelled && ok) keepMounted?.(false)
      })
    return () => {
      cancelled = true
    }
  }, [visible, keepMounted])
  const refresh = useCallback(async () => {
    const g = ++listGeneration.current
    try {
      const result = await window.notes.browse({ query, trash })
      if (alive.current && g === listGeneration.current) setList(result)
    } catch {
      if (alive.current && g === listGeneration.current)
        setList({ kind: 'unresolved', reason: 'connection' })
    }
  }, [query, trash])
  useEffect(() => {
    alive.current = true
    window.notes
      .status()
      .catch((): NotesStatus => ({ available: false, reason: 'database_unavailable' }))
      .then((s) => {
        if (alive.current) setStatus(s)
      })
    return () => {
      alive.current = false
      generation.current++
      listGeneration.current++
    }
  }, [])
  useEffect(() => {
    const timer = setTimeout(() => void refresh(), 150)
    return () => clearTimeout(timer)
  }, [refresh, revision, synced])
  const updateDetails = async (id: string) => {
    const result = await window.notes
      .details(id)
      .catch((): NoteDetailsResult => ({ kind: 'unresolved' }))
    if (alive.current && currentId.current === id) setDetails(result)
  }
  const currentId = useRef<string | null>(null)
  // `fromSync`: replacing the open note with its newer version (0114); it happens
  // only if the editor is still idle once the new version has been read.
  const open = async (
    noteId: string,
    libraryId?: string,
    discardConflict = false,
    fromSync = false
  ) => {
    if (libraryId && status?.available && libraryId !== status.libraryId) {
      setReadFailed(true)
      return
    }
    const g = ++generation.current
    const automatic = fromSync && discardConflict
    const canReplace = () => !guard.current || !!idle.current?.()
    if (!automatic) setNavigating(true)
    try {
      if (!discardConflict && !(await beforeLeave())) return
      if (!alive.current || g !== generation.current) return
      setReadFailed(false)
      const info = await window.notes.details(noteId)
      if (!alive.current || g !== generation.current) return
      if (automatic && !canReplace()) {
        setChangedElsewhere(true)
        return
      }
      if (fromSync && info.kind === 'missing') {
        closeOpened()
        return
      }
      if (info.kind !== 'found') throw new Error(info.kind)
      let editable = false
      if (!info.deleted) {
        const result = await window.notes.read(noteId)
        if (!alive.current || g !== generation.current) return
        if (fromSync && result.kind === 'missing') {
          if (!automatic || canReplace()) closeOpened()
          else setChangedElsewhere(true)
          return
        }
        if (result.kind !== 'found') throw new Error(result.kind)
        editable = result.editable
        if (automatic && !canReplace()) {
          setChangedElsewhere(true)
          return
        }
        // A changing note is opened from a single coherent read, not stale details.
        setOpened({ key: `${noteId}:${result.note.revision}:${g}`, note: result.note, editable })
      } else
        setOpened({
          key: `${noteId}:${info.note.revision}:${g}`,
          note: info.note,
          editable: false,
          deleted: true
        })
      currentId.current = noteId
      restoreRequest.current = null
      setChangedElsewhere(false)
      setHeldAction(false)
      setActionFailed(false)
      setActiveId(noteId)
      setDetails(info)
    } catch {
      if (alive.current && g === generation.current) setReadFailed(true)
    } finally {
      if (alive.current && g === generation.current) setNavigating(false)
    }
  }
  const opening = useRef(false)
  opening.current = navigating
  const openRef = useRef(open)
  openRef.current = open
  // 0114: changes from another computer. The list is read again; the open note is
  // replaced by its newer version only when nothing typed is pending and the cursor
  // is elsewhere, otherwise a notice offers to reopen it.
  useEffect(
    () =>
      window.folder.onChanged((changes) => {
        if (!alive.current) return
        if (!changes.notes.length && !changes.copies.length) return
        setSynced((count) => count + 1)
        const id = currentId.current
        if (!id) return
        if (
          !changes.notes.includes(id) &&
          !changes.copies.some((pair) => pair.noteId === id || pair.copyId === id)
        )
          return
        void updateDetails(id)
        if ((idle.current?.() || !guard.current) && !opening.current)
          void openRef.current(id, undefined, true, true)
        else setChangedElsewhere(true)
      }),
    []
  )
  useEffect(() => {
    if (initialNoteId) void openRef.current(initialNoteId)
  }, [initialNoteId, navigationKey])
  const create = async () => {
    const g = ++generation.current
    setNavigating(true)
    try {
      if (!(await beforeLeave()) || !alive.current || g !== generation.current) return
      setReadFailed(false)
      setChangedElsewhere(false)
      setActiveId(null)
      currentId.current = null
      setDetails(null)
      setOpened({ key: `new:${crypto.randomUUID()}`, note: null, editable: true })
    } finally {
      if (alive.current && g === generation.current) setNavigating(false)
    }
  }
  const more = async () => {
    if (list?.kind !== 'found' || !list.next) return
    const g = ++listGeneration.current,
      previous = list
    try {
      const next = await window.notes.browse({ query, trash, cursor: list.next })
      if (alive.current && g === listGeneration.current && next.kind === 'found')
        setList({
          ...next,
          notes: [
            ...previous.notes,
            ...next.notes.filter((n) => !previous.notes.some((old) => old.noteId === n.noteId))
          ]
        })
    } catch {
      /* Keep the loaded rows; the user can retry. */
    }
  }
  const restore = async () => {
    if (!opened?.note || !opened.deleted) return
    setRestoring(true)
    setBlocked(false)
    try {
      restoreRequest.current ??= {
        requestId: crypto.randomUUID(),
        noteId: opened.note.noteId,
        revision: opened.note.revision,
        deleted: false
      }
      const result = await window.notes.life(restoreRequest.current)
      if (!result.ok) {
        if (result.code !== 'storage_error') restoreRequest.current = null
        throw new Error(result.code)
      }
      setTrash(false)
      await refresh()
      onCommitted?.()
      await open(opened.note.noteId)
    } catch (error) {
      if (alive.current) {
        setHeldAction(error instanceof Error && error.message === 'record_newer')
        setBlocked(true)
      }
    } finally {
      if (alive.current) setRestoring(false)
    }
  }
  // 0115: the list's right-click menu. Failures show one notice; nothing is lost.
  const trashNote = async (noteId: string) => {
    setHeldAction(false)
    setActionFailed(false)
    try {
      if (noteId === currentId.current && remove.current) {
        await remove.current()
        return
      }
      const latest = await window.notes.read(noteId)
      if (latest.kind !== 'found') throw new Error(latest.kind)
      const result = await window.notes.life({
        requestId: crypto.randomUUID(),
        noteId,
        revision: latest.note.revision,
        deleted: true
      })
      if (!result.ok) throw new Error(result.code)
      // Open but not editable here (e.g. a newer format): it leaves the view too.
      if (noteId === currentId.current) closeOpened()
      await refresh()
      onCommitted?.()
    } catch (error) {
      if (alive.current) {
        setHeldAction(error instanceof Error && error.message === 'record_newer')
        setActionFailed(true)
      }
    }
  }
  const closeOpened = () => {
    generation.current++
    setNavigating(false)
    guard.current = null
    currentId.current = null
    setChangedElsewhere(false)
    setOpened(null)
    setDetails(null)
    setActiveId(null)
  }
  const restoreNote = async (noteId: string) => {
    setHeldAction(false)
    setActionFailed(false)
    try {
      const info = await window.notes.details(noteId)
      if (info.kind !== 'found' || !info.deleted) throw new Error('missing')
      const result = await window.notes.life({
        requestId: crypto.randomUUID(),
        noteId,
        revision: info.note.revision,
        deleted: false
      })
      if (!result.ok) throw new Error(result.code)
      await refresh()
      onCommitted?.()
      if (noteId === currentId.current) await open(noteId, undefined, true)
    } catch (error) {
      if (alive.current) {
        setHeldAction(error instanceof Error && error.message === 'record_newer')
        setActionFailed(true)
      }
    }
  }
  // The version the user saw when choosing it: a change meanwhile (e.g. by sync)
  // makes the deletion fail instead of removing something not seen.
  const purgeNote = async (noteId: string, revision: string) => {
    setHeldAction(false)
    setActionFailed(false)
    try {
      const result = await window.notes.purge({
        requestId: crypto.randomUUID(),
        noteId,
        revision
      })
      if (!result.ok) throw new Error(result.code)
      if (noteId === currentId.current) closeOpened()
      await refresh()
      onCommitted?.()
    } catch (error) {
      if (alive.current) {
        setHeldAction(error instanceof Error && error.message === 'record_newer')
        setActionFailed(true)
      }
    }
  }
  const notes = list?.kind === 'found' ? list.notes : []
  return (
    <Page aria-labelledby="notes-heading" data-notes-page>
      <PageHeader
        headingId="notes-heading"
        title={t('notesTitle')}
        icon={<NotebookPen aria-hidden="true" />}
        actions={
          status?.available && (
            <Button onClick={() => void create()} data-new-note>
              <Plus aria-hidden="true" />
              {t('newNote')}
            </Button>
          )
        }
      />
      {status && !status.available ? (
        <Card className="py-0">
          <EmptyState
            icon={<NotebookPen aria-hidden="true" />}
            title={t('notesUnavailable')}
            data-notes-unavailable
          >
            {t('notesUnavailableHint')}
          </EmptyState>
        </Card>
      ) : (
        <>
          <VersionNotice revision={synced + revision} open={(id) => void open(id)} />
          {blocked && (
            <Alert variant="destructive" data-note-navigation-blocked>
              {t(
                blocked === 'note_not_found'
                  ? 'noteGone'
                  : heldAction || blocked === 'record_newer'
                    ? 'recordNewer'
                    : 'n2LeaveBlocked'
              )}
            </Alert>
          )}
          <div className="grid min-w-0 gap-4 @3xl:grid-cols-[16rem_minmax(0,1fr)]">
            <Card className="gap-2 py-3" aria-label={t('notesListLabel')} role="region">
              <div className="space-y-2 px-3">
                <Input
                  aria-label={t('n2Search')}
                  placeholder={t('n2Search')}
                  data-notes-search
                  maxLength={200}
                  value={query}
                  onChange={(e) => {
                    listGeneration.current++
                    setQuery(e.target.value)
                  }}
                />
                <div className="flex flex-wrap gap-1">
                  <Button
                    size="sm"
                    variant={!trash ? 'secondary' : 'ghost'}
                    aria-pressed={!trash}
                    data-notes-active
                    onClick={() => {
                      listGeneration.current++
                      setTrash(false)
                    }}
                  >
                    {t('n2Active')}
                  </Button>
                  <Button
                    size="sm"
                    variant={trash ? 'secondary' : 'ghost'}
                    aria-pressed={trash}
                    data-notes-trash
                    onClick={() => {
                      listGeneration.current++
                      setTrash(true)
                    }}
                  >
                    {t('n2Trash')}
                  </Button>
                </div>
              </div>
              {list && list.kind !== 'found' && (
                <Alert variant="destructive" className="mx-3">
                  {t('notesListFailed')}
                </Alert>
              )}
              {list?.kind === 'found' && !notes.length && (
                <p className="px-4 py-6 text-sm text-muted-foreground">
                  {query ? t('n2NoResults') : trash ? t('n2TrashEmpty') : t('notesEmpty')}
                </p>
              )}
              <ul className="flex flex-col gap-0.5 px-2" data-notes-list>
                {notes.map((n) => (
                  <li key={n.noteId}>
                    <ContextMenu>
                      <ContextMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          data-note-id={n.noteId}
                          aria-current={activeId === n.noteId ? 'true' : undefined}
                          onClick={() => void open(n.noteId)}
                          className={cn(
                            'h-auto w-full flex-col items-start gap-0.5 px-3 py-2 text-left font-normal whitespace-normal',
                            activeId === n.noteId && 'bg-accent text-accent-foreground'
                          )}
                        >
                          <span className="w-full truncate text-sm font-medium">
                            {n.title || t('untitledNote')}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {format.format(new Date(n.updatedAt))}
                          </span>
                          {!!n.conflicts && (
                            <span className="text-xs text-primary" data-note-conflict>
                              {t('n2ConflictNotice')}
                            </span>
                          )}
                        </Button>
                      </ContextMenuTrigger>
                      <ContextMenuContent data-note-menu={n.noteId}>
                        {trash ? (
                          <>
                            <ContextMenuItem
                              onSelect={() => void restoreNote(n.noteId)}
                              data-note-menu-restore
                            >
                              <RotateCcw aria-hidden="true" />
                              {t('n2RestoreShort')}
                            </ContextMenuItem>
                            <ContextMenuSeparator />
                            <ContextMenuItem
                              variant="destructive"
                              onSelect={() =>
                                setPurgeTarget({
                                  noteId: n.noteId,
                                  title: n.title,
                                  revision: n.revision
                                })
                              }
                              data-note-menu-purge
                            >
                              <Trash2 aria-hidden="true" />
                              {t('n2Purge')}
                            </ContextMenuItem>
                          </>
                        ) : (
                          <ContextMenuItem
                            onSelect={() => void trashNote(n.noteId)}
                            data-note-menu-trash
                          >
                            <Trash2 aria-hidden="true" />
                            {t('n2Delete')}
                          </ContextMenuItem>
                        )}
                      </ContextMenuContent>
                    </ContextMenu>
                  </li>
                ))}
              </ul>
              {list?.kind === 'found' && list.next && (
                <Button variant="ghost" size="sm" data-notes-more onClick={() => void more()}>
                  {t('n2More')}
                </Button>
              )}
            </Card>
            <Card className="min-w-0 px-6">
              {readFailed && <Alert variant="destructive">{t('n2TargetMissing')}</Alert>}
              {actionFailed && (
                <Alert variant="destructive" data-note-action-failed>
                  {t(heldAction ? 'recordNewer' : 'n2LifeFailed')}
                </Alert>
              )}
              <AlertDialog
                open={!!purgeTarget}
                onOpenChange={(open) => {
                  if (!open) setPurgeTarget(null)
                }}
              >
                <AlertDialogContent data-note-purge-dialog>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      {t('n2PurgeTitle', { title: purgeTarget?.title || t('untitledNote') })}
                    </AlertDialogTitle>
                    <AlertDialogDescription>{t('n2PurgeBody')}</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
                    <AlertDialogAction
                      className={buttonVariants({ variant: 'destructive' })}
                      onClick={() => {
                        const target = purgeTarget
                        setPurgeTarget(null)
                        if (target) void purgeNote(target.noteId, target.revision)
                      }}
                      data-note-purge-confirm
                    >
                      {t('n2Purge')}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
              {changedElsewhere && activeId && (
                <Alert data-note-changed-elsewhere>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>{t('noteChangedElsewhere')}</span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        currentId.current && void open(currentId.current, undefined, false, true)
                      }
                      data-note-reopen
                      data-folder-reopen
                    >
                      {t('noteReopen')}
                    </Button>
                  </div>
                </Alert>
              )}
              {!opened ? (
                <EmptyState
                  icon={<NotebookPen aria-hidden="true" />}
                  title={notes.length ? t('noteSelectTitle') : t('notesEmpty')}
                >
                  {notes.length ? t('noteSelectHint') : t('notesEmptyHint')}
                </EmptyState>
              ) : !opened.editable ? (
                <div className="space-y-3">
                  <h2 className="text-lg font-semibold">
                    {opened.note?.title || t('untitledNote')}
                  </h2>
                  <Alert>{t(opened.deleted ? 'n2DeletedNote' : 'noteReadOnly')}</Alert>
                  {opened.deleted && (
                    <Button data-restore-note disabled={restoring} onClick={() => void restore()}>
                      {t('n2Restore')}
                    </Button>
                  )}
                </div>
              ) : (
                status?.available && (
                  <NoteEditor
                    key={opened.key}
                    note={opened.note}
                    libraryId={status.libraryId}
                    navigating={navigating}
                    registerGuard={(fn) => {
                      guard.current = fn
                    }}
                    registerIdle={(fn) => {
                      idle.current = fn
                    }}
                    registerRemove={(fn) => {
                      remove.current = fn
                    }}
                    onOpenNote={(id, lib) => void open(id, lib)}
                    onDeleted={() => {
                      generation.current++
                      guard.current = null
                      currentId.current = null
                      setChangedElsewhere(false)
                      setOpened(null)
                      setDetails(null)
                      setActiveId(null)
                      void refresh()
                      onCommitted?.()
                    }}
                    onCommitted={(id) => {
                      currentId.current = id
                      setActiveId(id)
                      void refresh()
                      void updateDetails(id)
                      onCommitted?.()
                    }}
                    onEditing={onEditing}
                    onOpenSource={onOpenSource}
                    onReload={(id) => void open(id, undefined, true)}
                  />
                )
              )}
              {details?.kind === 'found' && (
                <div className="space-y-4 border-t pt-4 text-sm" data-note-relations>
                  <div>
                    <h3 className="mb-1 font-medium">{t('n2Backlinks')}</h3>
                    {!details.backlinks.length && (
                      <p className="text-muted-foreground">{t('n2NoBacklinks')}</p>
                    )}
                    {details.backlinks.map((n) => (
                      <Button
                        key={n.noteId}
                        data-backlink={n.noteId}
                        variant="ghost"
                        size="sm"
                        onClick={() => void open(n.noteId)}
                      >
                        {n.title || t('untitledNote')}
                      </Button>
                    ))}
                  </div>
                  {!!details.conflicts.length && (
                    <Alert data-conflict-copies>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {details.conflicts.map((c) => (
                          <div key={c.id} className="flex gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              data-conflict-copy={c.copyId}
                              onClick={() => void open(activeId === c.copyId ? c.noteId : c.copyId)}
                            >
                              {t(activeId === c.copyId ? 'n2OpenOriginal' : 'n2OpenCopy')}
                              {c.unread ? ' ●' : ''}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              data-conflict-seen={c.id}
                              onClick={() => {
                                if (activeId)
                                  void window.notes.seen(c.id).then(() => {
                                    setSynced((value) => value + 1)
                                    void refresh()
                                    void updateDetails(activeId)
                                  })
                              }}
                            >
                              {t('n2MarkRead')}
                            </Button>
                          </div>
                        ))}
                      </div>
                    </Alert>
                  )}
                </div>
              )}
            </Card>
          </div>
        </>
      )}
    </Page>
  )
}
