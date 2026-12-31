import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/ui/button'
import { Alert } from '@/ui/alert'
import { useI18n } from '@/i18n'
import type { ReaderAnchor, ReaderOpenResult } from '../../../../shared/contracts/reader'
import { AudioReader } from './AudioReader'
import { PdfReader } from './PdfReader'
import { usePositionSaver } from './position'
import type { AskAssistant, ShareReaderPage } from '../../../../shared/contracts/ai'
import type { OpenDictionary } from '../../../../shared/contracts/dictionary'
import type { ReadingSpeech } from './speech'

type Opened = Extract<ReaderOpenResult, { ok: true }>

// Reading one registered file (0083). The host gives a lingo-asset:// address for
// the asset; the page never handles file paths.
export function ReaderPage({
  assetId,
  startAt = null,
  onBack,
  askAssistant,
  openDictionary,
  readingSpeech,
  registerAudio,
  shareReaderPage
}: {
  assetId: string
  // Open at this place instead of the saved position (e.g. an excerpt, 0086).
  startAt?: ReaderAnchor | null
  onBack(): void
  askAssistant?: AskAssistant
  openDictionary?: OpenDictionary
  readingSpeech?: ReadingSpeech
  registerAudio?(element: HTMLAudioElement): () => void
  // 0118: offers the open PDF page to the assistant.
  shareReaderPage?: ShareReaderPage
}): React.JSX.Element {
  const { t } = useI18n()
  const [state, setState] = useState<
    { kind: 'loading' } | { kind: 'error'; code: string } | { kind: 'open'; value: Opened }
  >({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let current = true
    setState({ kind: 'loading' })
    window.reader
      .open(assetId)
      .then((result) => {
        if (!current) return
        setState(result.ok ? { kind: 'open', value: result } : { kind: 'error', code: result.code })
      })
      .catch(() => current && setState({ kind: 'error', code: 'database_unavailable' }))
    return () => {
      current = false
    }
  }, [assetId, attempt])

  const name = state.kind === 'open' ? state.value.resource.name : ''
  return (
    <section
      className="flex h-full min-h-[24rem] flex-col"
      data-reader
      aria-label={name || undefined}
    >
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <Button variant="ghost" size="sm" onClick={onBack} data-reader-back>
          <ArrowLeft aria-hidden="true" />
          {t('readerBack')}
        </Button>
        <h1 className="min-w-0 truncate text-sm font-medium" title={name}>
          {name}
        </h1>
      </header>
      {state.kind === 'loading' && (
        <p className="p-6 text-sm text-muted-foreground" role="status">
          {t('readerLoading')}
        </p>
      )}
      {state.kind === 'error' && (
        <div className="p-6">
          <Alert variant="destructive" data-reader-error={state.code}>
            <p>{t(`reader_${state.code}` as Parameters<typeof t>[0])}</p>
            <Button
              className="mt-2"
              variant="outline"
              size="sm"
              onClick={() => setAttempt(attempt + 1)}
            >
              {t('readerRetry')}
            </Button>
          </Alert>
        </div>
      )}
      {state.kind === 'open' && (
        <OpenReader
          key={`${assetId}:${attempt}`}
          opened={state.value}
          readingSpeech={readingSpeech}
          registerAudio={registerAudio}
          startAt={startAt}
          askAssistant={askAssistant}
          openDictionary={openDictionary}
          shareReaderPage={shareReaderPage}
          onError={() => setState({ kind: 'error', code: 'load_failed' })}
        />
      )}
    </section>
  )
}

function OpenReader({
  opened,
  startAt,
  onError,
  askAssistant,
  openDictionary,
  readingSpeech,
  registerAudio,
  shareReaderPage
}: {
  opened: Opened
  startAt: ReaderAnchor | null
  onError(): void
  askAssistant?: AskAssistant
  openDictionary?: OpenDictionary
  readingSpeech?: ReadingSpeech
  registerAudio?(element: HTMLAudioElement): () => void
  shareReaderPage?: ShareReaderPage
}): React.JSX.Element {
  const { t } = useI18n()
  const { resource, position } = opened
  const { save, held } = usePositionSaver(resource.resourceId, position)
  const onPosition = useCallback(save, [save])
  return (
    <>
      {held && <Alert>{t('recordNewer')}</Alert>}
      {resource.sizeChanged && (
        <div className="px-3 pt-2">
          <Alert data-reader-size-changed>{t('readerSizeChanged')}</Alert>
        </div>
      )}
      {resource.kind === 'pdf' ? (
        <PdfReader
          readingSpeech={readingSpeech}
          openDictionary={openDictionary}
          askAssistant={askAssistant}
          shareReaderPage={shareReaderPage}
          url={resource.url}
          initialPage={
            startAt && startAt.kind !== 'audio-time'
              ? startAt.page
              : position?.kind === 'pdf-page'
                ? position.page
                : null
          }
          highlight={startAt?.kind === 'pdf-text' ? startAt : null}
          source={{
            resourceId: resource.resourceId,
            assetId: resource.assetId,
            size: resource.size,
            name: resource.name
          }}
          onPosition={onPosition}
          onError={onError}
        />
      ) : (
        <AudioReader
          registerAudio={registerAudio}
          url={resource.url}
          name={resource.name}
          initialTime={
            startAt?.kind === 'audio-time'
              ? startAt.start
              : position?.kind === 'audio-time'
                ? position.start
                : null
          }
          onPosition={onPosition}
          onError={onError}
        />
      )}
    </>
  )
}
