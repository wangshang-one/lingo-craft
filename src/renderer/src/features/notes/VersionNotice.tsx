import { useEffect, useState } from 'react'
import type { NoteBrowse, NoteBrowseResult } from '../../../../shared/contracts/notes'
import { Alert } from '@/ui/alert'
import { Button } from '@/ui/button'
import { useI18n } from '@/i18n'

interface Version {
  noteId: string
  title: string
}
type Pair = { id: string; original: Version; copy: Version }

// The pass is a wake-up, not a read receipt. Find an unread pair also on
// the first visit after a restart, independently of the search and trash filters.
export function VersionNotice({ revision, open }: { revision: number; open(id: string): void }) {
  const { t } = useI18n()
  const [pair, setPair] = useState<Pair | null>(null)
  const [read, setRead] = useState(0)
  useEffect(() => {
    let cancelled = false
    async function find() {
      for (const trash of [false, true]) {
        let cursor: NoteBrowse['cursor']
        do {
          const list: NoteBrowseResult = await window.notes.browse({ trash, cursor })
          if (cancelled || list.kind !== 'found') return
          for (const row of list.notes) {
            if (!row.conflicts) continue
            const info = await window.notes.details(row.noteId)
            if (cancelled) return
            if (info.kind !== 'found') continue
            for (const item of info.conflicts) {
              if (!item.unread) continue
              const other = await window.notes.details(
                row.noteId === item.noteId ? item.copyId : item.noteId
              )
              if (cancelled) return
              if (other.kind !== 'found') continue
              const original = info.note.noteId === item.noteId ? info.note : other.note
              const copy = info.note.noteId === item.copyId ? info.note : other.note
              setPair({ id: item.id, original, copy })
              return
            }
          }
          cursor = list.next ?? undefined
        } while (cursor && !cancelled)
      }
      if (!cancelled) setPair(null)
    }
    void find().catch(() => {})
    return () => {
      cancelled = true
    }
  }, [revision, read])
  if (!pair) return null
  return (
    <Alert data-note-pair={pair.id}>
      <div className="flex flex-wrap items-center gap-2">
        {t('folderPair')}
        {[pair.original, pair.copy].map((note) => (
          <Button
            size="sm"
            className="min-w-0 max-w-full"
            key={note.noteId}
            data-note-version={note.noteId}
            variant="outline"
            onClick={() => open(note.noteId)}
          >
            <span className="truncate">{note.title || t('untitledNote')}</span>
          </Button>
        ))}
        <Button
          size="sm"
          variant="ghost"
          data-note-seen
          onClick={() => void window.notes.seen(pair.id).then(() => setRead((n) => n + 1))}
        >
          {t('n2MarkRead')}
        </Button>
      </div>
    </Alert>
  )
}
