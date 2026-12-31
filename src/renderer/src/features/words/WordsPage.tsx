import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, BookOpen, FileText, Library, StarOff, Trash2 } from 'lucide-react'
import { useDeleteConfirmation } from '@/ui/delete-confirmation'
import { useI18n } from '@/i18n'
import { Tabs, TabsList, TabsTrigger } from '@/ui/tabs'
import { Button } from '@/ui/button'
import { Card } from '@/ui/card'
import { EmptyState, Page, PageHeader } from '@/ui/page'
import type { ReaderAnchor } from '../../../../shared/contracts/reader'
import { ReviewSession } from './ReviewSession'
import type { AskAssistant } from '../../../../shared/contracts/ai'
import type {
  ExcerptsResult,
  ExcerptView,
  WordDetailResult,
  WordExample,
  WordsListResult
} from '../../../../shared/contracts/words'

type Opener = (assetId: string, anchor: ReaderAnchor) => void

// Saved words and kept excerpts (0086). Each encounter can open the reader at the
// place it came from.
export function WordsPage({
  onOpenSource,
  speak,
  reviewAudio,
  askAssistant,
  initialEntryId,
  examplesRevision = 0,
  onExamplesChanged
}: {
  onOpenSource: Opener
  // Read-aloud (0088), supplied by the app.
  speak?: (text: string) => React.ReactNode
  reviewAudio?: (text: string, onPlayed: () => void) => React.ReactNode
  askAssistant?: AskAssistant
  initialEntryId?: string
  examplesRevision?: number
  onExamplesChanged?(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const [tab, setTab] = useState<'words' | 'review' | 'excerpts'>('words')
  const [selected, setSelected] = useState<string | null>(initialEntryId ?? null)
  return (
    <Page aria-labelledby="words-heading" data-study-content="japanese/vocabulary" data-words-page>
      <PageHeader
        headingId="words-heading"
        title={t('wordsTitle')}
        icon={<Library aria-hidden="true" />}
      />
      <Tabs
        value={tab}
        onValueChange={(value) => {
          setTab(value as typeof tab)
          setSelected(null)
        }}
      >
        <TabsList>
          {(['words', 'review', 'excerpts'] as const).map((item) => (
            <TabsTrigger key={item} value={item} data-words-tab={item}>
              {t(item === 'words' ? 'wordsTab' : item === 'review' ? 'reviewTab' : 'excerptsTab')}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {tab === 'words' && !selected && (
        <WordList onSelect={setSelected} refreshKey={examplesRevision} />
      )}
      {tab === 'words' && selected && (
        <WordDetailView
          entryId={selected}
          onBack={() => setSelected(null)}
          onOpenSource={onOpenSource}
          askAssistant={askAssistant}
          speak={speak}
          examplesRevision={examplesRevision}
          onExamplesChanged={onExamplesChanged}
        />
      )}
      {tab === 'review' && <ReviewSession speak={speak} reviewAudio={reviewAudio} />}
      {tab === 'excerpts' && <ExcerptList onOpenSource={onOpenSource} />}
    </Page>
  )
}

function WordList({
  onSelect,
  refreshKey
}: {
  onSelect(entryId: string): void
  refreshKey: number
}): React.JSX.Element {
  const { t, locale } = useI18n()
  const [list, setList] = useState<WordsListResult | null>(null)
  // 0114: words saved or changed on another computer show up without reopening.
  const [synced, setSynced] = useState(0)
  useEffect(
    () =>
      window.folder.onChanged((changes) => {
        if (changes.other) setSynced((count) => count + 1)
      }),
    []
  )
  useEffect(() => {
    window.words
      .list()
      .then(setList)
      .catch(() => setList({ ok: false, code: 'failed' }))
  }, [refreshKey, synced])
  if (!list) return <p className="text-sm text-muted-foreground">{t('readerLoading')}</p>
  if (!list.ok) return <p className="text-sm text-muted-foreground">{t('wordsUnavailable')}</p>
  if (!list.words.length)
    return (
      <Card className="py-0">
        <EmptyState
          icon={<Library aria-hidden="true" />}
          title={t('wordsEmpty')}
          hint={t('wordsEmptyHint')}
        />
      </Card>
    )
  return (
    <Card className="gap-0 py-0" data-word-list>
      <ul className="divide-y">
        {list.words.map((word) => (
          <li key={word.entryId}>
            <Button
              variant="ghost"
              className="h-auto w-full flex-wrap items-baseline justify-start gap-x-3 gap-y-1 rounded-none px-5 py-3 text-left font-normal whitespace-normal"
              onClick={() => onSelect(word.entryId)}
              data-word={word.headword}
            >
              <span className="text-lg font-semibold" lang="ja">
                {word.headword}
              </span>
              {word.reading !== word.headword && (
                <span className="text-sm text-muted-foreground" lang="ja">
                  {word.reading}
                </span>
              )}
              {word.gloss && (
                <span className="min-w-0 flex-1 truncate text-sm" lang="en">
                  {word.gloss}
                </span>
              )}
              <span className="ml-auto text-xs text-muted-foreground">
                {t('wordEncounters', { count: word.encounters })} ·{' '}
                {new Date(word.savedAt).toLocaleDateString(locale)}
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function SourceLine({ view, onOpenSource }: { view: ExcerptView; onOpenSource: Opener }) {
  const { t, locale } = useI18n()
  const page = view.anchor.kind === 'audio-time' ? null : view.anchor
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span className="flex items-center gap-1">
        <FileText className="size-3.5" aria-hidden="true" />
        {view.resourceName ?? t('excerptUnknownSource')}
      </span>
      {page && (
        <span>
          {page.pageLabel
            ? t('excerptPageWithLabel', { page: page.page, label: page.pageLabel })
            : t('excerptPage', { page: page.page })}
        </span>
      )}
      <span>{new Date(view.createdAt).toLocaleDateString(locale)}</span>
      {view.sameVersion === false && <span data-excerpt-changed>{t('excerptFileChanged')}</span>}
      {view.resourceName && (
        <Button
          className="ml-auto"
          size="xs"
          variant="outline"
          onClick={() => onOpenSource(view.assetId, view.anchor)}
          data-open-source={view.excerptId}
        >
          <BookOpen aria-hidden="true" />
          {t('openSource')}
        </Button>
      )}
    </div>
  )
}

function WordDetailView({
  entryId,
  onBack,
  onOpenSource,
  askAssistant,
  speak,
  examplesRevision,
  onExamplesChanged
}: {
  entryId: string
  onBack(): void
  onOpenSource: Opener
  askAssistant?: AskAssistant
  speak?: (text: string) => React.ReactNode
  examplesRevision: number
  onExamplesChanged?(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const [detail, setDetail] = useState<WordDetailResult | null>(null)
  const load = useCallback(() => {
    window.words
      .detail(entryId)
      .then(setDetail)
      .catch(() => setDetail({ ok: false, code: 'failed' }))
  }, [entryId])
  useEffect(load, [load, examplesRevision])
  // 0114: the same word changed on another computer (examples, encounters, ...).
  useEffect(
    () =>
      window.folder.onChanged((changes) => {
        if (changes.other) load()
      }),
    [load]
  )
  const [held, setHeld] = useState<string | null>(null)
  const word = detail?.ok ? detail.word : null
  return (
    <div className="space-y-4" data-word-detail>
      <Button variant="ghost" size="sm" onClick={onBack} data-word-back>
        <ArrowLeft aria-hidden="true" />
        {t('wordsBack')}
      </Button>
      {held === word?.entryId && <p role="alert">{t('recordNewer')}</p>}
      {detail && !detail.ok && (
        <p className="text-sm text-muted-foreground">{t('wordsUnavailable')}</p>
      )}
      {word && (
        <>
          <Card className="gap-3 px-5 py-4">
            <header className="flex flex-wrap items-baseline gap-3">
              <h2 className="text-2xl font-semibold" lang="ja">
                {word.headword}
              </h2>
              <span className="text-muted-foreground" lang="ja">
                {word.reading}
              </span>
              {speak?.(word.headword)}
              {word.saved && (
                <Button
                  className="ml-auto"
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    void window.words.unsave(word.entryId).then((result) => {
                      setHeld(!result.ok && result.code === 'record_newer' ? word.entryId : null)
                      load()
                    })
                  }
                  disabled={held === word.entryId}
                  data-word-unsave
                >
                  <StarOff aria-hidden="true" />
                  {t('wordRemove')}
                </Button>
              )}
            </header>
            {askAssistant && (
              <div className="flex flex-wrap gap-1">
                {(['explain', 'examples'] as const).map((purpose) => (
                  <Button
                    key={purpose}
                    size="xs"
                    variant="outline"
                    data-word-ai={purpose}
                    onClick={() =>
                      askAssistant(purpose, {
                        id: word.entryId,
                        wordTarget: { kind: 'entry', entryId: word.entryId },
                        kind: 'word',
                        text: word.headword,
                        reading: word.reading,
                        definition: word.dictionary?.senses
                          .map((sense, i) => `${i + 1}. ${sense.glosses.join('; ')}`)
                          .join('\n')
                      })
                    }
                  >
                    {t(purpose === 'explain' ? 'assistantExplain' : 'assistantExamples')}
                  </Button>
                ))}
              </div>
            )}
            {word.dictionary ? (
              <ol className="space-y-1 text-sm">
                {word.dictionary.senses.map((sense, index) => (
                  <li key={index} className="flex gap-2">
                    <span className="w-5 shrink-0 text-right text-muted-foreground">
                      {index + 1}.
                    </span>
                    <span lang="en">
                      {sense.pos.length > 0 && (
                        <span className="mr-2 text-xs text-muted-foreground">
                          {sense.pos.map((item) => item.label).join('; ')}
                        </span>
                      )}
                      {sense.glosses.join('; ')}
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-sm text-muted-foreground">{t('wordNoDictionary')}</p>
            )}
          </Card>
          <WordExamples
            examples={word.examples}
            speak={speak}
            onChanged={onExamplesChanged ?? load}
          />
          <section className="space-y-2" aria-labelledby="encounters-heading">
            <h3 id="encounters-heading" className="text-sm font-semibold">
              {t('wordEncountersTitle', { count: word.encounters.length })}
            </h3>
            {word.encounters.length === 0 && (
              <p className="text-sm text-muted-foreground">{t('wordNoEncounters')}</p>
            )}
            {word.encounters.map((view) => (
              <Card key={view.encounterId} className="gap-2 px-5 py-3" data-encounter>
                <p className="text-base" lang="ja">
                  {view.text}
                </p>
                <SourceLine view={view} onOpenSource={onOpenSource} />
              </Card>
            ))}
          </section>
        </>
      )}
    </div>
  )
}

function WordExamples({
  examples,
  speak,
  onChanged
}: {
  examples: readonly WordExample[]
  speak?: (text: string) => React.ReactNode
  onChanged(): void
}): React.JSX.Element {
  const { t, locale } = useI18n()
  const deletion = useDeleteConfirmation(t('cancel'))
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [held, setHeld] = useState<ReadonlySet<string>>(new Set())
  async function remove(id: string): Promise<void> {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setFailed(false)
    try {
      const result = await window.words.deleteExample(id)
      if (result.ok) onChanged()
      else {
        if (result.code === 'record_newer') setHeld((previous) => new Set(previous).add(id))
        else setFailed(true)
      }
    } catch {
      setFailed(true)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <section className="space-y-2" aria-labelledby="word-examples-heading" data-word-examples>
      {deletion.dialog}
      <h3
        ref={deletion.heading}
        tabIndex={-1}
        id="word-examples-heading"
        className="text-sm font-semibold"
      >
        {t('wordExamples')}
      </h3>
      {failed && (
        <p className="text-sm text-destructive" role="alert">
          {t('wordExampleDeleteFailed')}
        </p>
      )}
      {!examples.length && (
        <p className="text-sm text-muted-foreground">{t('wordExamplesEmpty')}</p>
      )}
      {examples.map((example) => (
        <Card key={example.id} className="gap-2 px-4 py-3" data-word-example={example.id}>
          <div className="flex items-start gap-2">
            <p lang="ja" className="min-w-0 flex-1 text-sm">
              {example.ja}
            </p>
            {held.has(example.id) && (
              <span className="text-sm text-destructive">{t('recordNewer')}</span>
            )}
            {speak?.(example.ja)}
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t('wordExampleDelete')}
              disabled={busy || held.has(example.id)}
              onClick={(event) =>
                deletion.ask({
                  trigger: event.currentTarget,
                  title: t('wordExampleDeleteTitle', { example: example.ja }),
                  description: t('wordExampleDeleteBody'),
                  action: t('wordExampleDelete'),
                  confirm: () => void remove(example.id)
                })
              }
              data-word-example-delete={example.id}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </div>
          {example.reading && (
            <p className="text-sm text-muted-foreground" lang="ja">
              {example.reading}
            </p>
          )}
          {example.zh && (
            <p className="text-sm" lang="zh-CN">
              {example.zh}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {example.source === 'ai'
              ? t('wordExampleAi', { model: example.model ?? '—' })
              : t('wordExampleUser')}
            {example.edited && ` · ${t('wordExampleEdited')}`} ·{' '}
            {new Date(example.createdAt).toLocaleDateString(locale)}
          </p>
        </Card>
      ))}
    </section>
  )
}

function ExcerptList({ onOpenSource }: { onOpenSource: Opener }): React.JSX.Element {
  const { t } = useI18n()
  const [list, setList] = useState<ExcerptsResult | null>(null)
  useEffect(() => {
    window.words
      .excerpts()
      .then(setList)
      .catch(() => setList({ ok: false, code: 'failed' }))
  }, [])
  if (!list) return <p className="text-sm text-muted-foreground">{t('readerLoading')}</p>
  if (!list.ok) return <p className="text-sm text-muted-foreground">{t('wordsUnavailable')}</p>
  if (!list.excerpts.length)
    return (
      <Card className="py-0">
        <EmptyState
          icon={<FileText aria-hidden="true" />}
          title={t('excerptsEmpty')}
          hint={t('excerptsEmptyHint')}
        />
      </Card>
    )
  return (
    <div className="space-y-2" data-excerpt-list>
      {list.excerpts.map((view) => (
        <Card key={view.excerptId} className="gap-2 px-5 py-3" data-excerpt>
          <p className="text-base" lang="ja">
            {view.text}
          </p>
          <SourceLine view={view} onOpenSource={onOpenSource} />
        </Card>
      ))}
    </div>
  )
}
