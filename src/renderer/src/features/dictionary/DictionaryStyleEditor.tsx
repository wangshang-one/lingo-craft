import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel
} from '@/ui/alert-dialog'
import { pageSaves } from '../../saving'
import { useLayoutEffect, useEffect, useRef, useState } from 'react'
import { FileUp, RotateCcw, Save } from 'lucide-react'
import { useI18n } from '@/i18n'
import type { MessageKey } from '@/i18n/messages'
import { Alert } from '@/ui/alert'
import { Button } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import { Input } from '@/ui/input'
import { Label } from '@/ui/label'
import { RadioGroup, RadioGroupItem } from '@/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle
} from '@/ui/sheet'
import { Textarea } from '@/ui/textarea'
import {
  DEFAULT_DICTIONARY_STYLE,
  DICTIONARY_CSS_LIMIT,
  DICTIONARY_STYLE_CHOICES,
  type DictionaryHtmlEntry,
  type DictionaryStyle,
  type ImportedDictionary
} from '../../../../shared/contracts/dictionary'
import { DictionaryFrame } from './DictionaryFrame'

const PREVIEW_DELAY_MS = 250
const NONE = 'none'
const MODES = [
  { value: 'original', label: 'dictionaryStyleOriginal', hint: 'dictionaryStyleOriginalHint' },
  { value: 'adjusted', label: 'dictionaryStyleAdjusted', hint: 'dictionaryStyleAdjustedHint' },
  { value: 'custom', label: 'dictionaryStyleCustom', hint: 'dictionaryStyleCustomHint' }
] as const satisfies readonly { value: string; label: MessageKey; hint: MessageKey }[]

type Notice = { kind: 'done' | 'error'; text: string }
type Loaded = {
  revision: string | null
  versions: readonly { revision: string; savedAt: string }[]
}

// Display style of one imported dictionary (0058, 0108): the three modes, the
// adjustments, the user's CSS, a live preview, and earlier saves on this
// computer. Nothing is saved until "Save"; a save made elsewhere meanwhile is
// reported instead of overwritten.
export function DictionaryStyleEditor({
  dictionary,
  removed,
  onClose,
  onSaved
}: {
  dictionary: ImportedDictionary | null
  removed: boolean
  onClose(): void
  onSaved(): Promise<void>
}): React.JSX.Element {
  const { t, locale } = useI18n()
  const id = dictionary?.id ?? null
  const [draft, setDraft] = useState<DictionaryStyle>(DEFAULT_DICTIONARY_STYLE)
  const [storedCss, setStoredCss] = useState('')
  const [discard, setDiscard] = useState(false)
  const [missing, setMissing] = useState(false)
  const gone = removed || missing
  const [held, setHeld] = useState(false)
  useLayoutEffect(
    () => pageSaves.draft(() => !!id && draft.css !== storedCss),
    [id, draft.css, storedCss]
  )
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [working, setWorking] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [conflict, setConflict] = useState(false)
  const [word, setWord] = useState('')
  const [preview, setPreview] = useState<{
    entry: DictionaryHtmlEntry | null
    styles: readonly string[]
  } | null>(null)
  const previewRequest = useRef(0)

  // Only the newest request may fill the editor (another dictionary may have
  // been opened meanwhile).
  const loadRequest = useRef(0)
  async function load(target: string): Promise<void> {
    setWorking(true)
    const request = ++loadRequest.current
    const state = await window.dictionary.style(target).catch(() => null)
    if (request !== loadRequest.current) return
    setWorking(false)
    if (!state?.ok) {
      setNotice({ kind: 'error', text: t('dictionaryStyleLoadFailed') })
      return
    }
    setStoredCss(state.style.css)
    setDraft(state.style)
    setLoaded({ revision: state.revision, versions: state.versions })
  }

  useLayoutEffect(() => {
    setNotice(null)
    setConflict(false)
    setLoaded(null)
    setWord('')
    setPreview(null)
    setHeld(false)
    setMissing(false)
    setStoredCss(DEFAULT_DICTIONARY_STYLE.css)
    setDraft(DEFAULT_DICTIONARY_STYLE)
    loadRequest.current++
    if (id) void load(id)
  }, [id]) // Loads again only when another dictionary is opened.

  useEffect(() => {
    if (!id) return
    const request = ++previewRequest.current
    if (!dictionary?.available || gone) {
      setPreview(null)
      return
    }
    const timer = setTimeout(() => {
      void window.dictionary
        .previewEntry(id, word)
        .catch(() => null)
        .then((result) => {
          if (request !== previewRequest.current) return
          setPreview(result?.ok ? { entry: result.entry, styles: result.styles } : null)
        })
    }, PREVIEW_DELAY_MS)
    return () => {
      clearTimeout(timer)
      previewRequest.current++
    }
  }, [id, word, dictionary?.available, gone])

  const cssBytes = new TextEncoder().encode(draft.css).length
  const cssTooLarge = cssBytes > DICTIONARY_CSS_LIMIT
  const set = (changes: Partial<DictionaryStyle>) =>
    setDraft((current) => ({ ...current, ...changes }))

  async function save(expected: string | null): Promise<void> {
    if (!id || gone || held) return
    setWorking(true)
    setNotice(null)
    try {
      const result = await window.dictionary.saveStyle(id, draft, expected)
      if (result.ok) {
        setStoredCss(draft.css)
        setConflict(false)
        const state = await window.dictionary.style(id)
        if (state.ok) setLoaded({ revision: state.revision, versions: state.versions })
        setNotice({ kind: 'done', text: t('dictionaryStyleSaved') })
        await onSaved()
      } else if (result.code === 'record_newer') {
        setHeld(true)
        setConflict(false)
        setNotice(null)
      } else if (result.code === 'not_found') {
        setMissing(true)
      } else if (result.code === 'changed') setConflict(true)
      else setNotice({ kind: 'error', text: t('dictionaryStyleSaveFailed') })
    } catch {
      setNotice({ kind: 'error', text: t('dictionaryStyleSaveFailed') })
    } finally {
      setWorking(false)
    }
  }

  // After a conflict: the saved revision now, so "save anyway" replaces it knowingly.
  async function overwrite(): Promise<void> {
    if (!id) return
    const request = ++loadRequest.current
    setWorking(true)
    const state = await window.dictionary.style(id).catch(() => null)
    if (request !== loadRequest.current) return
    setWorking(false)
    if (!state?.ok) {
      setNotice({ kind: 'error', text: t('dictionaryStyleSaveFailed') })
      return
    }
    setLoaded({ revision: state.revision, versions: state.versions })
    await save(state.revision)
  }

  async function loadVersion(revision: string): Promise<void> {
    if (!id) return
    const request = ++loadRequest.current
    setWorking(true)
    const result = await window.dictionary.styleVersion(id, revision).catch(() => null)
    if (request !== loadRequest.current) return
    setWorking(false)
    if (result?.ok) {
      setDraft(result.style)
      setNotice({ kind: 'done', text: t('dictionaryStyleVersionLoaded') })
    } else setNotice({ kind: 'error', text: t('dictionaryStyleLoadFailed') })
  }

  async function importCss(): Promise<void> {
    const request = ++loadRequest.current
    setWorking(true)
    const result = await window.dictionary.importCss().catch(() => null)
    if (request !== loadRequest.current) return
    setWorking(false)
    if (result?.ok) {
      set({ css: result.css, mode: 'custom' })
      setNotice({ kind: 'done', text: t('dictionaryStyleCssImported', { name: result.name }) })
    } else if (result?.code !== 'cancelled')
      setNotice({
        kind: 'error',
        text: t(
          result?.code === 'too_large'
            ? 'dictionaryStyleCssTooLarge'
            : 'dictionaryStyleCssUnreadable'
        )
      })
  }

  const adjustable = draft.mode !== 'original'
  const numberSelect = (
    field: 'lineHeight' | 'contentWidth' | 'paragraphSpacing' | 'imageMaxHeight',
    label: MessageKey,
    format: (value: number) => string
  ) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`dictionary-style-${field}`}>{t(label)}</Label>
      <Select
        value={draft[field] === null ? NONE : String(draft[field])}
        onValueChange={(value) => set({ [field]: value === NONE ? null : Number(value) })}
        disabled={working || !adjustable}
      >
        <SelectTrigger id={`dictionary-style-${field}`} className="w-full" data-style-field={field}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>{t('dictionaryStyleUnchanged')}</SelectItem>
          {DICTIONARY_STYLE_CHOICES[field].map((value) => (
            <SelectItem key={value} value={String(value)}>
              {format(value)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )

  return (
    <Sheet
      open={dictionary !== null}
      onOpenChange={(open) => {
        if (!open) {
          if (draft.css === storedCss) onClose()
          else setDiscard(true)
        }
      }}
    >
      <SheetContent
        className="w-full gap-0 overflow-y-auto sm:max-w-2xl"
        data-dictionary-style-editor
      >
        <SheetHeader>
          <SheetTitle>{t('dictionaryStyleTitle', { title: dictionary?.title ?? '' })}</SheetTitle>
          <SheetDescription>{t('dictionaryStyleLimits')}</SheetDescription>
        </SheetHeader>
        <fieldset disabled={working} className="space-y-5 px-4 pb-4">
          <RadioGroup
            disabled={working}
            className="grid gap-2"
            aria-label={t('dictionaryStyleMode')}
            value={draft.mode}
            onValueChange={(value) => set({ mode: value as DictionaryStyle['mode'] })}
          >
            {MODES.map((mode) => (
              <Label
                key={mode.value}
                className="items-start gap-3 rounded-md border p-3 font-normal"
              >
                <RadioGroupItem value={mode.value} data-style-mode={mode.value} />
                <span className="grid gap-0.5">
                  <span className="text-sm font-medium">{t(mode.label)}</span>
                  <span className="text-xs text-muted-foreground">{t(mode.hint)}</span>
                </span>
              </Label>
            ))}
          </RadioGroup>

          <fieldset className="grid gap-3 sm:grid-cols-2" disabled={working || !adjustable}>
            <legend className="mb-2 text-sm font-semibold">{t('dictionaryStyleAdjust')}</legend>
            <div className="grid gap-1.5">
              <Label htmlFor="dictionary-style-fontFamily">{t('dictionaryStyleFont')}</Label>
              <Select
                value={draft.fontFamily}
                onValueChange={(value) =>
                  set({ fontFamily: value as DictionaryStyle['fontFamily'] })
                }
                disabled={working || !adjustable}
              >
                <SelectTrigger
                  id="dictionary-style-fontFamily"
                  className="w-full"
                  data-style-field="fontFamily"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="dictionary">{t('dictionaryStyleFontDictionary')}</SelectItem>
                  <SelectItem value="sans">{t('dictionaryStyleFontSans')}</SelectItem>
                  <SelectItem value="serif">{t('dictionaryStyleFontSerif')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="dictionary-style-fontScale">{t('dictionaryStyleScale')}</Label>
              <Select
                value={String(draft.fontScale)}
                onValueChange={(value) => set({ fontScale: Number(value) })}
                disabled={working || !adjustable}
              >
                <SelectTrigger
                  id="dictionary-style-fontScale"
                  className="w-full"
                  data-style-field="fontScale"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DICTIONARY_STYLE_CHOICES.fontScale.map((value) => (
                    <SelectItem key={value} value={String(value)} data-style-option={value}>
                      {value}%
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {numberSelect('lineHeight', 'dictionaryStyleLineHeight', (value) => String(value))}
            {numberSelect('contentWidth', 'dictionaryStyleWidth', (value) => `${value} px`)}
            {numberSelect('paragraphSpacing', 'dictionaryStyleSpacing', (value) => `${value} em`)}
            {numberSelect('imageMaxHeight', 'dictionaryStyleImages', (value) => `${value} px`)}
            <div className="grid gap-1.5">
              <Label htmlFor="dictionary-style-colors">{t('dictionaryStyleColors')}</Label>
              <Select
                value={draft.colors}
                onValueChange={(value) => set({ colors: value as DictionaryStyle['colors'] })}
                disabled={working || !adjustable}
              >
                <SelectTrigger
                  id="dictionary-style-colors"
                  className="w-full"
                  data-style-field="colors"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="light">{t('dictionaryStyleColorsLight')}</SelectItem>
                  <SelectItem value="theme" data-style-option="theme">
                    {t('dictionaryStyleColorsTheme')}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </fieldset>

          {draft.mode === 'custom' && (
            <div className="grid gap-2" data-style-custom>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="dictionary-style-css">{t('dictionaryStyleCss')}</Label>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void importCss()}
                  data-style-import-css
                >
                  <FileUp aria-hidden="true" />
                  {t('dictionaryStyleImportCss')}
                </Button>
              </div>
              <Textarea
                id="dictionary-style-css"
                className="min-h-40 font-mono text-xs"
                spellCheck={false}
                value={draft.css}
                aria-invalid={cssTooLarge}
                onChange={(event) => set({ css: event.target.value })}
                disabled={working}
                data-style-css
              />
              <p className="text-xs text-muted-foreground" data-style-css-size>
                {t('dictionaryStyleCssSize', {
                  used: (cssBytes / 1024).toFixed(1),
                  limit: DICTIONARY_CSS_LIMIT / 1024
                })}
              </p>
              <Label className="font-normal">
                <Checkbox
                  checked={draft.replaceOriginal}
                  onCheckedChange={(checked) => set({ replaceOriginal: checked === true })}
                  data-style-replace
                />
                {t('dictionaryStyleReplace')}
              </Label>
            </div>
          )}

          <div className="grid gap-2">
            <Label htmlFor="dictionary-style-preview-word">{t('dictionaryStylePreview')}</Label>
            <Input
              id="dictionary-style-preview-word"
              value={word}
              maxLength={256}
              placeholder={t('dictionaryStylePreviewPlaceholder')}
              onChange={(event) => setWord(event.target.value)}
              data-style-preview-word
            />
            <div className="overflow-hidden rounded-md border" data-style-preview>
              {preview?.entry && id ? (
                <DictionaryFrame
                  dictionaryId={id}
                  entryKey={preview.entry.key}
                  html={preview.entry.html}
                  styles={preview.styles}
                  style={draft}
                  onLookup={setWord}
                />
              ) : (
                <p className="px-4 py-6 text-sm text-muted-foreground">
                  {t('dictionaryStylePreviewEmpty')}
                </p>
              )}
            </div>
          </div>

          {!gone && !held && conflict && (
            <Alert variant="destructive" className="grid gap-2" data-style-conflict>
              <span>{t('dictionaryStyleConflict')}</span>
              <span className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={working}
                  onClick={() => id && void load(id).then(() => setConflict(false))}
                >
                  {t('dictionaryStyleConflictReload')}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={working}
                  onClick={() => void overwrite()}
                  data-style-overwrite
                >
                  {t('dictionaryStyleConflictOverwrite')}
                </Button>
              </span>
            </Alert>
          )}
          {gone && <Alert variant="destructive">{t('styleGone')}</Alert>}
          {!gone && held && <Alert variant="destructive">{t('folderUpdate')}</Alert>}
          {!gone && !held && notice && (
            <Alert
              variant={notice.kind === 'error' ? 'destructive' : 'default'}
              data-style-notice={notice.kind}
            >
              {notice.text}
            </Alert>
          )}
        </fieldset>
        <SheetFooter className="flex-row flex-wrap items-center gap-2 border-t">
          <Button
            onClick={() => void save(loaded?.revision ?? null)}
            disabled={gone || held || working || !loaded || cssTooLarge}
            data-style-save
          >
            <Save aria-hidden="true" />
            {t('dictionaryStyleSave')}
          </Button>
          <Button
            variant="outline"
            onClick={() => setDraft(DEFAULT_DICTIONARY_STYLE)}
            disabled={working}
            data-style-default
          >
            <RotateCcw aria-hidden="true" />
            {t('dictionaryStyleDefault')}
          </Button>
          {loaded && loaded.versions.length > 0 && (
            <Select
              disabled={working}
              value=""
              onValueChange={(revision) => void loadVersion(revision)}
            >
              <SelectTrigger
                className="w-auto"
                aria-label={t('dictionaryStyleVersions')}
                data-style-versions
              >
                <SelectValue placeholder={t('dictionaryStyleVersions')} />
              </SelectTrigger>
              <SelectContent>
                {loaded.versions.map((version) => (
                  <SelectItem key={version.revision} value={version.revision}>
                    {new Date(version.savedAt).toLocaleString(locale)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </SheetFooter>
        <AlertDialog open={discard} onOpenChange={setDiscard}>
          <AlertDialogContent>
            <AlertDialogTitle>{t('styleDiscard')}</AlertDialogTitle>
            <AlertDialogDescription>{t('styleDiscardHint')}</AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
              <AlertDialogAction onClick={onClose}>{t('exampleDiscard')}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  )
}
