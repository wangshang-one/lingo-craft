import { BookOpen, Download, RefreshCw, Search } from 'lucide-react'
import { useI18n } from '@/i18n'
import { Alert } from '@/ui/alert'
import { Button } from '@/ui/button'
import { Card } from '@/ui/card'
import { Input } from '@/ui/input'
import { Page, PageHeader } from '@/ui/page'
import type {
  DictionaryReadingContext,
  DictionaryStatus
} from '../../../../shared/contracts/dictionary'
import { DictionaryPanel } from './DictionaryPanel'
import { DictionaryResults } from './DictionaryResults'
import { ImportedDictionaries } from './ImportedDictionaries'
import { useDictionary } from './useDictionary'
import type { AskAssistant } from '../../../../shared/contracts/ai'
import type { ReaderAnchor } from '../../../../shared/contracts/reader'

const megabytes = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1)

// Lookup on the JMdict base language pack (0084) and imported MDict dictionaries (0085).
// `speak`: a read-aloud control supplied by the app (0088); features do not import each other.
export function DictionaryPage({
  request,
  speak,
  askAssistant,
  onOpenSource
}: {
  // 0116: a word sent from the reader's "full entry".
  request?: (DictionaryReadingContext & { key: string }) | null
  speak?: (text: string) => React.ReactNode
  askAssistant?: AskAssistant
  onOpenSource?: (assetId: string, anchor: ReaderAnchor) => void
}): React.JSX.Element {
  const { t, locale } = useI18n()
  const dictionary = useDictionary()
  const { status, result } = dictionary
  const pack = status?.pack ?? null

  return (
    <Page aria-labelledby="dictionary-heading" data-dictionary-page>
      <PageHeader
        headingId="dictionary-heading"
        title={t('dictionaryTitle')}
        icon={<BookOpen aria-hidden="true" />}
      />
      {status && !pack && <InstallCard status={status} onInstall={dictionary.install} />}
      {request ? (
        <DictionaryPanel
          request={request}
          dictionary={dictionary}
          speak={speak}
          askAssistant={askAssistant}
          onOpenSource={onOpenSource}
        />
      ) : (
        dictionary.searchable && (
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              className="h-11 pl-9 text-base"
              type="search"
              lang="ja"
              placeholder={t('dictionarySearchPlaceholder')}
              aria-label={t('dictionarySearchPlaceholder')}
              value={dictionary.query}
              onChange={(event) => dictionary.setQuery(event.target.value)}
              data-dictionary-search
              autoFocus
            />
          </div>
        )
      )}
      {!request && (
        <DictionaryResults
          query={dictionary.query}
          result={result}
          searching={dictionary.searching}
          pack={pack}
          onLookup={dictionary.setQuery}
          speak={speak}
          askAssistant={askAssistant}
        />
      )}
      {pack && (
        <footer className="space-y-2 text-xs leading-5 text-muted-foreground" data-dictionary-pack>
          <p>
            {t('dictionaryPackLine', {
              date: pack.created ?? '—',
              count: new Intl.NumberFormat(locale).format(pack.entries)
            })}
          </p>
          <p>{t('jmdictAttribution')}</p>
          <UpdateLine status={status!} onInstall={dictionary.install} />
        </footer>
      )}
      <ImportedDictionaries list={dictionary.imported} onChanged={dictionary.refreshImported} />
    </Page>
  )
}

function TaskProgress({ status }: { status: DictionaryStatus }): React.JSX.Element | null {
  const { t, locale } = useI18n()
  const task = status.task
  if (!task || task.state !== 'running') return null
  const { bytes, totalBytes, entries } = task.progress
  return (
    <p className="text-sm" role="status" data-dictionary-progress={task.stage}>
      {task.stage === 'download'
        ? t('packDownloading', {
            done: megabytes(bytes ?? 0),
            total: totalBytes ? megabytes(totalBytes) : '…'
          })
        : task.stage === 'build'
          ? t('packBuilding', { count: new Intl.NumberFormat(locale).format(entries ?? 0) })
          : t('packActivating')}
    </p>
  )
}

function TaskError({ status }: { status: DictionaryStatus }): React.JSX.Element | null {
  const { t } = useI18n()
  const task = status.task
  if (task?.state !== 'failed') return null
  return (
    <Alert variant="destructive" data-dictionary-error={task.error}>
      {t(`packError_${task.error ?? 'storage'}` as Parameters<typeof t>[0])}
    </Alert>
  )
}

function InstallCard({
  status,
  onInstall
}: {
  status: DictionaryStatus
  onInstall(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const running = status.task?.state === 'running'
  return (
    <Card className="gap-4 px-6 py-5" data-dictionary-install>
      <h2 className="text-base font-semibold">{t('packInstallTitle')}</h2>
      <p className="text-sm leading-6 text-muted-foreground">{t('packInstallDescription')}</p>
      <p className="text-xs leading-5 text-muted-foreground">{t('jmdictAttribution')}</p>
      <TaskError status={status} />
      <TaskProgress status={status} />
      {!status.canInstall && (
        <p className="text-sm text-muted-foreground">{t('packNeedsDatabase')}</p>
      )}
      <div>
        <Button
          onClick={onInstall}
          disabled={running || !status.canInstall}
          data-dictionary-install-button
        >
          <Download aria-hidden="true" />
          {status.task?.state === 'failed' ? t('packRetry') : t('packInstall')}
        </Button>
      </div>
    </Card>
  )
}

function UpdateLine({
  status,
  onInstall
}: {
  status: DictionaryStatus
  onInstall(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const task = status.task
  const running = task?.state === 'running'
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="xs"
        onClick={onInstall}
        disabled={running || !status.canInstall}
        data-dictionary-update
      >
        <RefreshCw aria-hidden="true" />
        {t('packUpdate')}
      </Button>
      <TaskProgress status={status} />
      {task?.state === 'succeeded' && (
        <span role="status" data-dictionary-updated>
          {t(task.unchanged ? 'packUpToDate' : 'packUpdated')}
        </span>
      )}
      <TaskError status={status} />
    </div>
  )
}
