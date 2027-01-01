import { pageSaves } from '../../saving'
import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from '@tiptap/core'
import {
  Bold,
  Code,
  Heading2,
  Italic,
  List,
  ListOrdered,
  Quote,
  Redo2,
  Table,
  Undo2
} from 'lucide-react'
import type { NoteRecord, NoteLifeRequest } from '../../../../shared/contracts/notes'
import { useI18n, type MessageKey } from '@/i18n'
import { Alert } from '@/ui/alert'
import { Button } from '@/ui/button'
import { Input } from '@/ui/input'
import { ControlTooltip } from '@/ui/tooltip'
import { createNoteEditor, bodyFromEditor } from './editor'
import { NoteSession, type SaveState } from './session'
import { NoteInsertions } from './NoteInsertions'

const AUTOSAVE_DELAY_MS = 700

const stateLabels: Record<SaveState, MessageKey> = {
  saved: 'noteSaved',
  unsaved: 'noteUnsaved',
  saving: 'noteSaving',
  checking: 'noteChecking',
  failed: 'noteSaveFailed',
  conflict: 'noteConflict'
}

export function NoteEditor({
  note,
  libraryId,
  onCommitted,
  onReload,
  onEditing,
  onOpenSource,
  onOpenNote,
  registerGuard,
  registerIdle,
  registerRemove,
  onDeleted,
  navigating = false
}: {
  note: NoteRecord | null
  libraryId: string
  onCommitted(noteId: string): void
  onReload(noteId: string): void
  onEditing?(noteId: string | null): void
  onOpenNote?(noteId: string, libraryId: string): void
  registerGuard(guard: (() => Promise<boolean | 'record_newer' | 'note_not_found'>) | null): void
  // 0114: whether the note can be replaced by a newer version right now (all typed
  // text saved and the cursor not in the editor).
  registerIdle?(idle: (() => boolean) | null): void
  // 0115: moving this note to the trash is offered by the list's right-click menu;
  // the editor does it (saving what was typed first).
  registerRemove?(remove: (() => Promise<void>) | null): void
  onDeleted(): void
  navigating?: boolean
  onOpenSource?: import('../../../../shared/contracts/reader').OpenSource
}): React.JSX.Element {
  const { t } = useI18n()
  const committed = useRef(onCommitted)
  committed.current = onCommitted
  const editing = useRef(onEditing)
  editing.current = onEditing
  const [lease] = useState(() => crypto.randomUUID())
  const mounted = useRef(false)
  // A different note (or a reload) remounts this component with a new key, so the
  // session is created once per mount.
  const [session] = useState(
    () =>
      new NoteSession(window.notes, libraryId, note, undefined, (noteId) => {
        void window.notes.editing(lease, noteId).catch(() => {})
        if (mounted.current) editing.current?.(noteId)
        committed.current(noteId)
      })
  )
  const snapshot = useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.snapshot()
  )
  const updateMessage = snapshot.reason === 'record_newer' ? 'folderUpdate' : null
  const saveMessage =
    snapshot.noteId && snapshot.reason === 'note_not_found' ? 'noteGone' : updateMessage
  const titleInput = useRef<HTMLInputElement>(null)
  const [title, setTitle] = useState(note?.title ?? '')
  const host = useRef<HTMLDivElement>(null)
  const editorRef = useRef<Editor | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const waitForImage = useRef<() => Promise<boolean>>(async () => true)
  const pasteImage = useRef<(file: File) => void>(() => undefined)
  const [busy, setBusy] = useState(false),
    [deleting, setDeleting] = useState(false),
    [deleteFailed, setDeleteFailed] = useState<string | null>(null),
    [guarding, setGuarding] = useState(false)
  const lifeRequest = useRef<NoteLifeRequest | null>(null)
  const actionLock = useRef(false)
  actionLock.current = busy || deleting || navigating
  // 0114: the note may be replaced by a newer version only when nothing here is in
  // progress: all typed text saved, no image being added, nothing being deleted,
  // and the cursor outside the whole editor (title and image fields included) and
  // outside any dialog.
  const container = useRef<HTMLDivElement>(null)
  const working = useRef(false)
  working.current = busy || deleting
  const [, redraw] = useReducer((value: number) => value + 1, 0)
  const guard = async (): Promise<boolean> => {
    clearTimeout(timer.current)
    editorRef.current?.setEditable(false, false)
    if (mounted.current) setGuarding(true)
    try {
      if (!(await waitForImage.current())) return false
      await session.flush()
      return session.snapshot().state === 'saved'
    } finally {
      if (mounted.current) {
        setGuarding(false)
        editorRef.current?.setEditable(!actionLock.current, false)
      }
    }
  }
  const removeRef = useRef<() => Promise<void>>(async () => undefined)
  const remove = async () => {
    // Busy (an image being added, a switch, a save check): nothing is cut short.
    if (actionLock.current || guarding) throw new Error('busy')
    setDeleting(true)
    setDeleteFailed(null)
    try {
      if (!(await guard())) throw new Error(session.snapshot().reason ?? 'unsaved')
      const id = session.snapshot().noteId
      if (!id) throw new Error('missing')
      if (!lifeRequest.current) {
        const latest = await window.notes.read(id),
          draft = session.current()
        if (
          latest.kind !== 'found' ||
          latest.note.title !== draft.title ||
          latest.note.bodyJson !== draft.bodyJson
        )
          throw new Error('conflict')
        lifeRequest.current = {
          requestId: crypto.randomUUID(),
          noteId: id,
          revision: latest.note.revision,
          deleted: true,
          sessionId: lease
        }
      }
      const result = await window.notes.life(lifeRequest.current)
      if (!result.ok) {
        if (result.code !== 'storage_error') lifeRequest.current = null
        throw new Error(result.code)
      }
      if (mounted.current) onDeleted()
    } catch (error) {
      if (mounted.current) setDeleteFailed(error instanceof Error ? error.message : 'failed')
    } finally {
      if (mounted.current) setDeleting(false)
    }
  }

  removeRef.current = remove

  const schedule = (): void => {
    clearTimeout(timer.current)
    if (!session.canRetry()) return
    timer.current = setTimeout(() => void session.flush(), AUTOSAVE_DELAY_MS)
  }

  useEffect(() => {
    mounted.current = true
    if (note) {
      void window.notes.editing(lease, note.noteId).catch(() => {})
      editing.current?.(note.noteId)
    }
    const editor = createNoteEditor({
      element: host.current!,
      bodyJson: session.current().bodyJson,
      label: t('noteEditorLabel'),
      missingImage: t('n2MissingImage'),
      damagedImage: t('n2DamagedImage'),
      unreadableImage: t('n2UnreadableImage'),
      onPasteImage: (file) => pasteImage.current(file),
      onOpenNote,
      onChange(bodyJson) {
        session.update({ ...session.current(), bodyJson })
        schedule()
      },
      onOpenSource: onOpenSource
        ? (ref, anchor) =>
            onOpenSource({ ...ref, id: session.snapshot().noteId ?? ref.assetId }, anchor)
        : undefined
    })
    editorRef.current = editor
    registerGuard(async () => {
      const saved = await guard()
      const reason = session.snapshot().reason
      return reason === 'record_newer' || reason === 'note_not_found' ? reason : saved
    })
    registerRemove?.(() => removeRef.current())
    registerIdle?.(() => {
      const active = document.activeElement
      return (
        session.snapshot().state === 'saved' &&
        !working.current &&
        !pageSaves.locked &&
        !(active && container.current?.contains(active)) &&
        !active?.closest('[role="dialog"], [role="alertdialog"]')
      )
    })
    editor.on('transaction', redraw)
    redraw()
    const initialDocument = editor.state.doc
    const store = async () => {
      if (!(await waitForImage.current())) return false
      if (editor.isDestroyed) return false
      // React's controlled input and the editor can still be completing
      // composition when the host asks. Never acknowledge an older snapshot.
      const field = titleInput.current
      if (mounted.current && field && field.value !== session.current().title) {
        session.update({ ...session.current(), title: field.value })
        setTitle(field.value)
      }
      const body = bodyFromEditor(editor.getJSON())
      // The view may have committed a composition without an update callback.
      if (!editor.state.doc.eq(initialDocument) && body !== session.current().bodyJson) {
        session.update({ ...session.current(), bodyJson: body })
      }
      clearTimeout(timer.current)
      await session.flush()
      return (
        session.snapshot().state === 'saved' &&
        !working.current &&
        (!mounted.current ||
          (body === bodyFromEditor(editor.getJSON()) &&
            (!field || field.value === session.current().title)))
      )
    }
    const unregister = pageSaves.register(store)
    return () => {
      mounted.current = false
      registerGuard(null)
      registerIdle?.(null)
      registerRemove?.(null)
      unregister()
      // Normal navigation has already run the guard. A conflict left by
      // explicitly reloading has been discarded by the user.
      pageSaves.leaving(async () => {
        clearTimeout(timer.current)
        await session.flush()
        const ok = ['saved', 'conflict'].includes(session.snapshot().state)
        void window.notes.editing(lease, null).catch(() => {})
        void window.folder.request('leave').catch(() => {})
        return ok
      })
      editing.current?.(null)
      editor.off('transaction', redraw)
      editor.destroy()
      editorRef.current = null
    }
  }, [session])

  const editor = editorRef.current
  const locked = busy || deleting || guarding || navigating
  useEffect(() => {
    editor?.setEditable(!locked, false)
  }, [editor, locked])
  const tools: {
    key: MessageKey
    icon: React.ReactNode
    run(editor: Editor): void
    active?(editor: Editor): boolean
  }[] = [
    {
      key: 'noteBold',
      icon: <Bold />,
      run: (e) => e.chain().focus().toggleBold().run(),
      active: (e) => e.isActive('bold')
    },
    {
      key: 'noteItalic',
      icon: <Italic />,
      run: (e) => e.chain().focus().toggleItalic().run(),
      active: (e) => e.isActive('italic')
    },
    {
      key: 'noteHeading',
      icon: <Heading2 />,
      run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run(),
      active: (e) => e.isActive('heading', { level: 2 })
    },
    {
      key: 'noteBulletList',
      icon: <List />,
      run: (e) => e.chain().focus().toggleBulletList().run(),
      active: (e) => e.isActive('bulletList')
    },
    {
      key: 'noteOrderedList',
      icon: <ListOrdered />,
      run: (e) => e.chain().focus().toggleOrderedList().run(),
      active: (e) => e.isActive('orderedList')
    },
    {
      key: 'noteQuote',
      icon: <Quote />,
      run: (e) => e.chain().focus().toggleBlockquote().run(),
      active: (e) => e.isActive('blockquote')
    },
    {
      key: 'noteCodeBlock',
      icon: <Code />,
      run: (e) => e.chain().focus().toggleCodeBlock().run(),
      active: (e) => e.isActive('codeBlock')
    },
    {
      key: 'noteTable',
      icon: <Table />,
      run: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
    },
    { key: 'noteUndo', icon: <Undo2 />, run: (e) => e.chain().focus().undo().run() },
    { key: 'noteRedo', icon: <Redo2 />, run: (e) => e.chain().focus().redo().run() }
  ]

  return (
    <div ref={container} className="note-editor flex min-h-0 flex-col gap-3" data-note-editor>
      <div className="flex flex-wrap items-center gap-3">
        <Input
          aria-label={t('noteTitlePlaceholder')}
          placeholder={t('noteTitlePlaceholder')}
          className="h-10 min-w-48 flex-1 text-lg font-semibold md:text-lg"
          ref={titleInput}
          data-note-title
          value={title}
          maxLength={2000}
          disabled={locked}
          onChange={(event) => {
            setTitle(event.target.value)
            session.update({ ...session.current(), title: event.target.value })
            schedule()
          }}
          onBlur={() => {
            clearTimeout(timer.current)
            void session.flush()
          }}
        />
        <span
          className="text-xs text-muted-foreground"
          role="status"
          data-note-save-state={snapshot.state}
        >
          {saveMessage
            ? t(saveMessage)
            : t(stateLabels[snapshot.state], { reason: snapshot.reason ?? '' })}
        </span>
      </div>
      {deleteFailed && (
        <Alert variant="destructive" data-note-delete-failed>
          {t(deleteFailed === 'record_newer' ? 'recordNewer' : 'n2LifeFailed')}
        </Alert>
      )}
      {snapshot.state === 'failed' && (
        <Alert
          variant="destructive"
          data-note-error={snapshot.reason}
          data-note-update={updateMessage ?? undefined}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{t(saveMessage ?? 'noteSaveFailedHint')}</span>
            {!saveMessage && (
              <Button
                size="sm"
                variant="outline"
                data-note-retry
                onClick={() => void session.retry()}
              >
                {t('noteRetry')}
              </Button>
            )}
          </div>
        </Alert>
      )}
      {snapshot.state === 'conflict' && snapshot.noteId && (
        <Alert variant="destructive">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{t('noteConflictHint')}</span>
            <Button size="sm" variant="outline" onClick={() => onReload(snapshot.noteId!)}>
              {t('noteReloadLatest')}
            </Button>
          </div>
        </Alert>
      )}
      <div
        role="toolbar"
        aria-label={t('noteToolbar')}
        className="flex flex-wrap items-center gap-1 rounded-md border bg-muted/40 p-1"
      >
        {tools.map((tool) => {
          const pressed = editor && tool.active ? tool.active(editor) : undefined
          return (
            <ControlTooltip key={tool.key} label={t(tool.key)}>
              <Button
                type="button"
                size="icon-sm"
                variant={pressed ? 'secondary' : 'ghost'}
                aria-label={t(tool.key)}
                aria-pressed={pressed}
                disabled={!editor || locked}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => editor && tool.run(editor)}
              >
                {tool.icon}
              </Button>
            </ControlTooltip>
          )
        })}
      </div>
      <NoteInsertions
        editor={editor}
        locked={deleting || guarding || navigating}
        libraryId={libraryId}
        setBusy={(value) => {
          working.current = value || deleting
          setBusy(value)
        }}
        registerWait={(wait) => {
          waitForImage.current = wait
        }}
        registerPaste={(paste) => {
          pasteImage.current = paste
        }}
      />
      <div ref={host} className="note-body min-h-64 rounded-md border px-4 py-3" />
    </div>
  )
}
