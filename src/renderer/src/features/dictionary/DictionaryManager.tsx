import { useState } from 'react'
import { ArrowDown, ArrowUp, Check, Palette, Pencil, RotateCcw, Trash2, X } from 'lucide-react'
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
import { Badge } from '@/ui/badge'
import { Button, buttonVariants } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/ui/collapsible'
import { Input } from '@/ui/input'
import { Label } from '@/ui/label'
import type {
  DictionaryChangeRequest,
  ImportedDictionary
} from '../../../../shared/contracts/dictionary'
import { DictionaryStyleEditor } from './DictionaryStyleEditor'

const megabytes = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1)
const totalSize = (item: ImportedDictionary) => item.files.reduce((sum, file) => sum + file.size, 0)

// Why an action did not happen; anything else is "try again".
const FAILURES: Record<string, MessageKey> = {
  record_newer: 'recordNewer',
  not_found: 'dictionaryAction_not_found',
  in_trash: 'dictionaryAction_in_trash',
  not_in_trash: 'dictionaryAction_not_in_trash',
  no_library: 'dictionaryImport_no_library',
  database_unavailable: 'dictionaryImport_database_unavailable'
}

export type DictionaryNotice = { kind: 'done' | 'error'; text: string }

// Organizing imported dictionaries (0108): use in lookups, order, name, recycle
// bin and permanent deletion. Lookups follow this order, after JMdict.
export function DictionaryManager({
  dictionaries,
  onChanged,
  onNotice
}: {
  dictionaries: readonly ImportedDictionary[]
  onChanged(): Promise<void>
  onNotice(notice: DictionaryNotice | null): void
}): React.JSX.Element | null {
  const { t, locale } = useI18n()
  const [working, setWorking] = useState(false)
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null)
  // The dictionary whose style is being edited; kept even if the list cannot be
  // read again meanwhile, so an open draft is not lost.
  const [styling, setStyling] = useState<ImportedDictionary | null>(null)
  const shelf = dictionaries.filter((item) => !item.trashedAt)
  const bin = dictionaries.filter((item) => item.trashedAt)

  const failure = (code: string): string => t(FAILURES[code] ?? 'dictionaryAction_failed')

  async function run(work: () => Promise<{ ok: boolean; code?: string }>): Promise<boolean> {
    onNotice(null)
    setWorking(true)
    try {
      const result = await work()
      if (!result.ok) onNotice({ kind: 'error', text: failure(result.code ?? 'failed') })
      return result.ok
    } catch {
      onNotice({ kind: 'error', text: failure('failed') })
      return false
    } finally {
      await onChanged().catch(() => undefined)
      setWorking(false)
    }
  }

  const change = (request: DictionaryChangeRequest) => run(() => window.dictionary.change(request))

  async function saveName(): Promise<void> {
    if (!renaming) return
    if (await change({ kind: 'rename', id: renaming.id, title: renaming.title })) setRenaming(null)
  }

  async function purge(item: ImportedDictionary): Promise<void> {
    let kept = 0
    const ok = await run(async () => {
      const result = await window.dictionary.purge(item.id)
      if (result.ok) kept = result.filesKept
      return result
    })
    if (ok)
      onNotice({
        kind: 'done',
        text: kept
          ? t('dictionaryPurgedKept', { title: item.title, count: kept })
          : t('dictionaryPurged', { title: item.title })
      })
  }

  const editor = (
    <DictionaryStyleEditor
      dictionary={dictionaries.find((item) => item.id === styling?.id) ?? styling}
      removed={!!styling && !dictionaries.some((item) => item.id === styling.id)}
      onClose={() => setStyling(null)}
      onSaved={onChanged}
    />
  )

  return (
    <div className="space-y-3">
      {editor}
      {shelf.length > 0 && (
        <ul className="divide-y rounded-md border text-sm" data-dictionary-shelf>
          {shelf.map((item, index) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2"
              data-imported-dictionary={item.title}
              data-dictionary-id={item.id}
              data-dictionary-enabled={item.enabled}
            >
              <Checkbox
                id={`dictionary-use-${item.id}`}
                checked={item.enabled}
                disabled={working}
                aria-label={t('dictionaryUse', { title: item.title })}
                onCheckedChange={(checked) =>
                  void change({ kind: 'enable', id: item.id, enabled: checked === true })
                }
                data-dictionary-use
              />
              {renaming?.id === item.id ? (
                <form
                  className="flex min-w-0 flex-1 items-center gap-1"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void saveName()
                  }}
                >
                  <Input
                    className="h-8 min-w-0 flex-1"
                    value={renaming.title}
                    maxLength={200}
                    aria-label={t('dictionaryRename')}
                    autoFocus
                    onChange={(event) => setRenaming({ id: item.id, title: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') setRenaming(null)
                    }}
                    data-dictionary-name-input
                  />
                  <Button
                    type="submit"
                    size="icon-sm"
                    variant="ghost"
                    disabled={working || !renaming.title.trim()}
                    aria-label={t('dictionaryNameSave')}
                    title={t('dictionaryNameSave')}
                    data-dictionary-name-save
                  >
                    <Check aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t('cancel')}
                    title={t('cancel')}
                    onClick={() => setRenaming(null)}
                  >
                    <X aria-hidden="true" />
                  </Button>
                </form>
              ) : (
                <Label
                  htmlFor={`dictionary-use-${item.id}`}
                  className="min-w-0 flex-1 truncate font-medium"
                >
                  {item.title}
                </Label>
              )}
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                {!item.enabled && <Badge variant="outline">{t('dictionaryNotUsed')}</Badge>}
                {megabytes(totalSize(item))} MB
                {!item.available && ` · ${t('dictionaryNotHere')}`}
              </span>
              <span className="flex items-center">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={working || index === 0}
                  aria-label={t('dictionaryMoveUp', { title: item.title })}
                  title={t('dictionaryMoveUp', { title: item.title })}
                  onClick={() => void change({ kind: 'move', id: item.id, direction: 'up' })}
                  data-dictionary-move="up"
                >
                  <ArrowUp aria-hidden="true" />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={working || index === shelf.length - 1}
                  aria-label={t('dictionaryMoveDown', { title: item.title })}
                  title={t('dictionaryMoveDown', { title: item.title })}
                  onClick={() => void change({ kind: 'move', id: item.id, direction: 'down' })}
                  data-dictionary-move="down"
                >
                  <ArrowDown aria-hidden="true" />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={working}
                  aria-label={t('dictionaryRename')}
                  title={t('dictionaryRename')}
                  onClick={() => setRenaming({ id: item.id, title: item.title })}
                  data-dictionary-rename
                >
                  <Pencil aria-hidden="true" />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={working}
                  aria-label={t('dictionaryStyle', { title: item.title })}
                  title={t('dictionaryStyle', { title: item.title })}
                  onClick={() => setStyling(item)}
                  data-dictionary-style
                >
                  <Palette aria-hidden="true" />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={working}
                  aria-label={t('dictionaryTrash')}
                  title={t('dictionaryTrash')}
                  onClick={() => void change({ kind: 'trash', id: item.id })}
                  data-dictionary-trash
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {shelf.length > 0 && (
        <p className="text-xs leading-5 text-muted-foreground">{t('dictionaryOrderHint')}</p>
      )}
      {bin.length > 0 && (
        <Collapsible data-dictionary-bin>
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="sm" data-dictionary-bin-toggle>
              <Trash2 aria-hidden="true" />
              {t('dictionaryBin', { count: bin.length })}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-2 pt-2">
            <p className="text-xs leading-5 text-muted-foreground">{t('dictionaryBinHint')}</p>
            <ul className="divide-y rounded-md border text-sm">
              {bin.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2"
                  data-trashed-dictionary={item.title}
                >
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  <span className="text-xs text-muted-foreground">
                    {Number.isNaN(Date.parse(item.trashedAt!))
                      ? null
                      : `${t('dictionaryTrashedOn', {
                          date: new Date(item.trashedAt!).toLocaleDateString(locale)
                        })} · `}
                    {megabytes(totalSize(item))} MB
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={working}
                    onClick={() => void change({ kind: 'restore', id: item.id })}
                    data-dictionary-restore
                  >
                    <RotateCcw aria-hidden="true" />
                    {t('dictionaryRestore')}
                  </Button>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        disabled={working}
                        data-dictionary-purge
                      >
                        {t('dictionaryPurge')}
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent data-dictionary-purge-dialog>
                      <AlertDialogHeader>
                        <AlertDialogTitle>
                          {t('dictionaryPurgeTitle', { title: item.title })}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                          {t('dictionaryPurgeBody', { size: megabytes(totalSize(item)) })}
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
                        <AlertDialogAction
                          className={buttonVariants({ variant: 'destructive' })}
                          onClick={() => void purge(item)}
                          data-dictionary-purge-confirm
                        >
                          {t('dictionaryPurge')}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  )
}
