import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/core'
import type { ImageResult } from '../../../../shared/contracts/attachments'
import type { NoteSummary } from '../../../../shared/contracts/notes'
import { useI18n } from '@/i18n'
import { Button } from '@/ui/button'
import { Input } from '@/ui/input'
import { Alert } from '@/ui/alert'
import { decodeNoteImage } from './image-check'

type Import = {
  id: string
  file?: File
  bytes?: Uint8Array
  decoded?: boolean
  adopting?: boolean
  adopted?: Extract<ImageResult, { ok: true }>
  running?: Promise<void>
  blockId?: string
  position: number
  controller: AbortController
}
export function NoteInsertions({
  editor,
  libraryId,
  locked,
  setBusy,
  registerWait,
  registerPaste
}: {
  editor: Editor | null
  libraryId: string
  locked: boolean
  setBusy(value: boolean): void
  registerWait(wait: () => Promise<boolean>): void
  registerPaste(paste: (file: File) => void): void
}): React.JSX.Element {
  const { t } = useI18n()
  const live = useRef(true)
  const pending = useRef<Import | null>(null)
  const [state, setState] = useState<'idle' | 'running' | 'adopting' | 'failed'>('idle')
  const [error, setError] = useState(''),
    [links, setLinks] = useState(false),
    [query, setQuery] = useState('')
  const [candidates, setCandidates] = useState<readonly NoteSummary[]>([]),
    [linkFailed, setLinkFailed] = useState(false)
  const selected = editor?.isActive('managedMedia') ? editor.getAttributes('managedMedia') : null
  function finish() {
    pending.current = null
    if (live.current) {
      setState('idle')
      setBusy(false)
    }
  }
  function cancel() {
    const op = pending.current
    if (!op || op.adopting) return
    op.controller.abort()
    if (!op.adopted) void window.attachments.cancel(op.id).catch(() => undefined)
    finish()
  }
  async function insert(op: Import) {
    if (!editor) return
    setState('running')
    setBusy(true)
    setLinks(false)
    editor.setEditable(false, false)
    const current = () => live.current && pending.current === op && !editor.isDestroyed
    try {
      if (!op.decoded) {
        if (op.file) {
          if (op.file.size > 10 * 1024 * 1024) throw Error('too_large')
          op.bytes ??= new Uint8Array(await op.file.arrayBuffer())
          if (!current()) return
        }
        const prepared = await window.attachments.prepare(op.id, op.bytes)
        if (!current()) return
        if (!prepared.ok) throw Error(prepared.code)
        const decoded = await decodeNoteImage(prepared.url, op.controller.signal)
        if (!current()) return
        if (decoded.width !== prepared.asset.width || decoded.height !== prepared.asset.height)
          throw Error('invalid_image')
        op.decoded = true
      }
      if (!op.adopted) {
        // Guard the click immediately, even before React disables the button.
        op.adopting = true
        setState('adopting')
        const adopted = await window.attachments.adopt(op.id)
        if (!current()) return
        if (!adopted.ok) {
          if (adopted.code === 'invalid_image') op.decoded = false
          throw Error(adopted.code)
        }
        op.adopted = adopted
      }
      const adopted = op.adopted
      const attrs = {
        mediaKind: 'image',
        asset: adopted.reference,
        alt: adopted.asset.name,
        title: '',
        width: Math.min(adopted.asset.width, 640),
        height: adopted.asset.height
      }
      if (op.blockId) {
        let position: number | null = null
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === 'managedMedia' && node.attrs.blockId === op.blockId) position = pos
        })
        if (position === null) throw Error('failed')
        const old = editor.state.doc.nodeAt(position)!
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(position, undefined, {
            ...old.attrs,
            ...attrs,
            alt: old.attrs.alt
          })
        )
      } else {
        editor
          .chain()
          .insertContentAt(op.position, {
            type: 'managedMedia',
            attrs: { ...attrs, blockId: crypto.randomUUID() }
          })
          .run()
      }
      // A transaction can be filtered or dropped without throwing.
      let inserted = false
      editor.state.doc.descendants((node) => {
        if (
          node.type.name === 'managedMedia' &&
          node.attrs.asset?.assetId === adopted.asset.assetId &&
          (!op.blockId || node.attrs.blockId === op.blockId)
        )
          inserted = true
      })
      if (!inserted) throw Error('failed')
      finish()
    } catch (e) {
      if (!current()) return
      const code = e instanceof Error ? e.message : 'failed'
      if (code === 'cancelled') {
        finish()
        return
      }
      const reason = code === 'too_large' ? t('n2ImageLimit') : t('n2ImageFailed')
      setError(op.file ? reason + ' ' + t('n2ImageKept') : reason)
      setState('failed')
    } finally {
      op.adopting = false
    }
  }
  function run(op: Import) {
    op.running = insert(op)
  }
  function start(file?: File, replace = false) {
    if (!editor || pending.current || !editor.isEditable) return
    const op: Import = {
      id: crypto.randomUUID(),
      file,
      position: editor.state.selection.from,
      ...(replace && selected ? { blockId: selected.blockId } : {}),
      controller: new AbortController()
    }
    pending.current = op
    run(op)
  }
  useEffect(() => {
    live.current = true
    registerWait(async () => {
      await pending.current?.running
      return !pending.current
    })
    registerPaste((file) => start(file))
    return () => {
      live.current = false
    }
  }, [editor])
  useEffect(() => {
    if (!links) return
    let active = true
    const timer = setTimeout(() => {
      window.notes
        .browse({ query })
        .then((r) => {
          if (active) {
            setCandidates(r.kind === 'found' ? r.notes : [])
            setLinkFailed(r.kind !== 'found')
          }
        })
        .catch(() => {
          if (active) setLinkFailed(true)
        })
    }, 150)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [query, links])
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={!editor || locked || state !== 'idle'}
          data-insert-image
          onClick={() => void start()}
        >
          {t('n2InsertImage')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={!editor || locked || state !== 'idle'}
          data-insert-link
          onClick={() => setLinks(!links)}
        >
          {t('n2InsertLink')}
        </Button>
        <span className="self-center text-xs text-muted-foreground">{t('n2ImageLimit')}</span>
      </div>
      {state !== 'idle' && (
        <Alert
          variant={state === 'failed' ? 'destructive' : 'default'}
          data-image-import={state === 'adopting' ? 'running' : state}
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex-1">{state === 'failed' ? error : t('n2Importing')}</span>
            {state === 'failed' && pending.current && (
              <Button
                size="sm"
                variant="outline"
                data-image-retry
                onClick={() => {
                  const op = pending.current
                  if (op) void run(op)
                }}
              >
                {t('noteRetry')}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              data-image-cancel
              disabled={state === 'adopting'}
              onClick={cancel}
            >
              {t('n2Cancel')}
            </Button>
          </div>
        </Alert>
      )}
      {selected && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border p-3" data-image-options>
          <Input
            aria-label={t('n2ImageAlt')}
            placeholder={t('n2ImageAlt')}
            className="min-w-32 flex-1"
            value={selected.alt ?? ''}
            maxLength={2000}
            disabled={locked || state !== 'idle'}
            onChange={(e) =>
              editor?.commands.updateAttributes('managedMedia', { alt: e.target.value })
            }
          />
          <Input
            aria-label={t('n2ImageWidth')}
            title={t('n2ImageWidth')}
            type="number"
            className="w-28"
            min={1}
            max={4096}
            value={selected.width ?? ''}
            disabled={locked || state !== 'idle'}
            onChange={(e) => {
              const n = +e.target.value
              if (Number.isInteger(n) && n >= 1 && n <= 4096)
                editor?.commands.updateAttributes('managedMedia', { width: n })
            }}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={locked || state !== 'idle'}
            data-replace-image
            onClick={() => void start(undefined, true)}
          >
            {t('n2ReplaceImage')}
          </Button>
        </div>
      )}
      {links && (
        <div className="space-y-2 rounded-md border p-3" data-link-picker>
          <Input
            aria-label={t('n2FindLink')}
            placeholder={t('n2FindLink')}
            value={query}
            maxLength={200}
            onChange={(e) => setQuery(e.target.value)}
          />
          {linkFailed && <Alert variant="destructive">{t('notesListFailed')}</Alert>}
          {!linkFailed && !candidates.length && (
            <p className="text-sm text-muted-foreground">{t('n2NoResults')}</p>
          )}
          <div className="max-h-48 overflow-y-auto">
            {candidates.map((n) => (
              <Button
                key={n.noteId}
                data-link-target={n.noteId}
                variant="ghost"
                className="w-full justify-start truncate"
                onClick={() => {
                  editor
                    ?.chain()
                    .focus()
                    .insertContent({
                      type: 'objectLink',
                      attrs: {
                        refId: crypto.randomUUID(),
                        label: n.title || t('untitledNote'),
                        target: {
                          libraryId,
                          objectType: 'note',
                          objectId: n.noteId,
                          mode: 'current'
                        }
                      }
                    })
                    .run()
                  setLinks(false)
                }}
              >
                {n.title || t('untitledNote')}
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{t('n2LinkHint')}</p>
          <Button size="sm" variant="outline" onClick={() => setLinks(false)}>
            {t('n2Cancel')}
          </Button>
        </div>
      )}
    </div>
  )
}
