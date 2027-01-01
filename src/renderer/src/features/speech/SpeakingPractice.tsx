import { pageSaves } from '../../saving'
import { useSyncExternalStore, useCallback, useEffect, useRef, useState } from 'react'
import { Mic, Play, RotateCcw, Square, X } from 'lucide-react'
import { useI18n, type MessageKey } from '@/i18n'
import { Badge } from '@/ui/badge'
import { Spinner } from '@/ui/spinner'
import { ControlTooltip } from '@/ui/tooltip'
import { Button } from '@/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/ui/sheet'
import type {
  AssessResult,
  SpeakingAttempt,
  SpeakingResult,
  SpeechLanguage,
  SpeechSource
} from '../../../../shared/contracts/speech'
import { SpeakButton } from './SpeakButton'
import { playSpeech, stopSpeech, stopAllAudio } from './player'
import type { OpenSource } from '../../../../shared/contracts/reader'
import { startRecording, type ActiveRecording, type RecorderError } from './recorder'
import { speechErrorKey, locationKey } from './errors'

// Speaking practice (0089, following 0020/0021): listen → record → result →
// listen to yourself → try again. Only the user starts and ends a recording; a
// failed assessment keeps the recording and can be retried; nothing heard is
// "record again", never a score.

type Phase =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'recording'; recording: ActiveRecording }
  | { kind: 'assessing' }

const QUIET = 0.02
const SHORT_MS = 400
const LOW = 60

export function SpeakingPractice({
  text,
  language = 'ja-JP',
  source,
  onOpenSource
}: {
  text: string
  language?: SpeechLanguage
  source?: SpeechSource
  onOpenSource?: OpenSource
}): React.JSX.Element {
  const { t } = useI18n()
  const [practiceLanguage, setPracticeLanguage] = useState<SpeechLanguage | null>(null)
  const open = practiceLanguage !== null
  return (
    <>
      <ControlTooltip label={t('speakingPractice')}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('speakingPractice')}
          onClick={() => setPracticeLanguage(language)}
          data-speaking-open
        >
          <Mic aria-hidden="true" />
        </Button>
      </ControlTooltip>
      <Sheet open={open} onOpenChange={(show) => setPracticeLanguage(show ? language : null)}>
        <SheetContent className="w-full gap-0 sm:max-w-md" data-speaking-panel>
          <SheetHeader>
            <SheetTitle>{t('speakingPractice')}</SheetTitle>
            <SheetDescription>{t('speakingDescription')}</SheetDescription>
          </SheetHeader>
          {open && (
            <Practice
              key={JSON.stringify([text, practiceLanguage, source])}
              text={text}
              language={practiceLanguage}
              source={source}
              onOpenSource={onOpenSource}
            />
          )}
        </SheetContent>
      </Sheet>
    </>
  )
}

function Practice({
  text,
  language,
  source,
  onOpenSource
}: {
  text: string
  language: SpeechLanguage
  source?: SpeechSource
  onOpenSource?: OpenSource
}): React.JSX.Element {
  const { t, locale } = useI18n()
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [attempts, setAttempts] = useState<readonly SpeakingAttempt[]>([])
  const [notice, setNotice] = useState<MessageKey | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const phaseRef = useRef(phase)
  phaseRef.current = phase
  const live = useRef(true),
    generation = useRef(0)
  useEffect(
    () =>
      pageSaves.draft(
        () => phaseRef.current.kind === 'recording' || phaseRef.current.kind === 'starting'
      ),
    []
  )
  const recordings = pageSaves.recordings
  useSyncExternalStore(recordings.subscribe, recordings.snapshot)
  const pending = recordings.find(
    (target) =>
      target.text === text &&
      target.language === language &&
      JSON.stringify(target.source) === JSON.stringify(source)
  )
  const historyRequest = useRef(0)
  const load = useCallback(async () => {
    const mine = ++historyRequest.current
    const result = await window.speech.attempts(text, language).catch(() => null)
    if (live.current && mine === historyRequest.current && result?.ok) setAttempts(result.attempts)
  }, [text, language])
  useEffect(() => {
    void load()
    return window.folder.onChanged(() => void load())
  }, [load])
  // Leaving the panel while recording closes the microphone (0021).
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      generation.current++
      const current = phaseRef.current
      if (current.kind === 'recording') current.recording.cancel()
    }
  }, [])
  useEffect(() => {
    if (phase.kind !== 'recording') return
    const timer = setInterval(() => setElapsed(performance.now() - phase.recording.started), 200)
    return () => clearInterval(timer)
  }, [phase])

  const show = (result: AssessResult, retrying = false) => {
    if (!live.current) return
    if (!result.ok) {
      setNotice(
        result.code === 'record_newer'
          ? 'recordNewer'
          : result.code === 'not_found'
            ? retrying
              ? 'spaceMissing'
              : 'sourceGone'
            : result.code === 'audio_unreadable'
              ? 'audioReadFailed'
              : result.code === 'database_unavailable'
                ? 'speakingErrorFailed'
                : speechErrorKey(result.code)
      )
      return
    }
    const { attempt } = result
    setNotice(null)
    setAttempts((list) => [attempt, ...list.filter((item) => item.id !== attempt.id)])
    if (attempt.status === 'no_speech') setNotice('speakingNoSpeech')
    else if (attempt.status === 'pending' && attempt.error) setNotice(speechErrorKey(attempt.error))
  }

  const finish = async () => {
    const current = phaseRef.current
    if (current.kind !== 'recording') return
    phaseRef.current = { kind: 'assessing' }
    setPhase({ kind: 'assessing' })
    const requestId = crypto.randomUUID()
    await pageSaves.recording(
      window.speech,
      { requestId, text, language, source },
      async () => {
        const recording = await current.recording.stop()
        if (recording.durationMs < SHORT_MS || recording.peak < QUIET) {
          if (live.current) setNotice('speakingNoSpeech')
          return null
        }
        return { requestId, text, language, audio: recording.wav, ...(source ? { source } : {}) }
      },
      show
    )
    if (live.current) {
      setPhase({ kind: 'idle' })
      void load()
    }
  }

  const record = async () => {
    if (pageSaves.locked || pending || phaseRef.current.kind !== 'idle') return
    const version = ++generation.current
    stopAllAudio()
    phaseRef.current = { kind: 'starting' }
    setNotice(null)
    setElapsed(0)
    setPhase({ kind: 'starting' })
    try {
      const recording = await startRecording(() => void finish())
      if (!live.current || version !== generation.current) {
        recording.cancel()
        return
      }
      phaseRef.current = { kind: 'recording', recording }
      setPhase({ kind: 'recording', recording })
    } catch (error) {
      if (!live.current || version !== generation.current) return
      const reason = error as RecorderError
      setNotice(
        reason === 'denied'
          ? 'speakingMicDenied'
          : reason === 'no_device'
            ? 'speakingNoMic'
            : 'speakingErrorFailed'
      )
      setPhase({ kind: 'idle' })
    }
  }

  const cancel = () => {
    generation.current++
    const current = phaseRef.current
    if (current.kind === 'recording') current.recording.cancel()
    phaseRef.current = { kind: 'idle' }
    setPhase({ kind: 'idle' })
  }

  const retry = async (attempt: SpeakingAttempt) => {
    setNotice(null)
    setPhase({ kind: 'assessing' })
    try {
      const result = await window.speech.retryAssessment(attempt.id)
      show(result, true)
    } catch {
      if (live.current) setNotice('speakingErrorFailed')
    } finally {
      if (live.current) {
        setPhase({ kind: 'idle' })
        void load()
      }
    }
  }

  const latest = attempts[0] ?? null
  const busy = phase.kind !== 'idle'
  return (
    <div className="flex flex-col gap-4 overflow-y-auto px-4 pb-6" data-speaking>
      {source && <SourceView source={source} onOpen={onOpenSource} />}
      <div className="flex items-center gap-2 rounded-md border px-3 py-3">
        <p className="flex-1 text-xl font-medium" lang={language === 'ja-JP' ? 'ja' : 'en'}>
          {text}
        </p>
        <SpeakButton text={text} language={language} />
      </div>

      {phase.kind === 'recording' ? (
        <div className="space-y-2" data-speaking-recording>
          <p className="flex items-center gap-2 text-sm font-medium text-destructive">
            <span className="size-2 animate-pulse rounded-full bg-destructive" aria-hidden="true" />
            {t('speakingRecording', { seconds: (elapsed / 1000).toFixed(1) })}
          </p>
          <div className="flex gap-2">
            <Button onClick={() => void finish()} data-speaking-finish>
              <Square aria-hidden="true" />
              {t('speakingFinish')}
            </Button>
            <Button variant="outline" onClick={cancel} data-speaking-cancel>
              <X aria-hidden="true" />
              {t('speakingCancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <Button
            onClick={() => void record()}
            disabled={busy || !!pending}
            data-speaking-record
            className="w-full"
          >
            {phase.kind === 'starting' || phase.kind === 'assessing' ? (
              <Spinner />
            ) : (
              <Mic aria-hidden="true" />
            )}
            {t(
              phase.kind === 'assessing'
                ? 'speakingAssessing'
                : latest
                  ? 'speakingAgain'
                  : 'speakingRecord'
            )}
          </Button>
          <p className="text-xs text-muted-foreground">{t('speakingHint')}</p>
        </div>
      )}

      {(notice || (pending && pending.status !== 'writing')) && (
        <p className="text-sm text-destructive" role="status" data-speaking-notice>
          {t(
            pending?.status === 'gone'
              ? 'sourceGone'
              : pending?.status === 'record_newer'
                ? 'recordNewer'
                : pending?.status === 'invalid_request'
                  ? 'recordingInvalid'
                  : (notice ?? 'speakingErrorFailed')
          )}
        </p>
      )}
      {pending && pending.status !== 'writing' && phase.kind === 'idle' && (
        <>
          {pending.status === 'retry' && (
            <Button
              variant="outline"
              data-speaking-resubmit
              onClick={async () => {
                setNotice(null)
                setPhase({ kind: 'assessing' })
                await recordings.retry(pending.value.requestId)
                if (live.current) {
                  setPhase({ kind: 'idle' })
                  void load()
                }
              }}
            >
              {t('s3ResubmitRecording')}
            </Button>
          )}
          <Button
            variant="ghost"
            data-speaking-discard
            onClick={() => {
              recordings.discard(pending.value.requestId)
              setNotice(null)
            }}
          >
            {t('discardRecording')}
          </Button>
        </>
      )}

      {latest && phase.kind !== 'recording' && (
        <section
          className="space-y-3 rounded-md border px-3 py-3"
          data-speaking-latest={latest.status}
        >
          {latest.status === 'assessed' && latest.result ? (
            <ResultView result={latest.result} />
          ) : latest.status === 'no_speech' ? (
            <p className="text-sm text-muted-foreground">{t('speakingNoSpeech')}</p>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">
                {t('speakingPending')}
                {latest.error && ` ${t(speechErrorKey(latest.error))}`}
              </p>
              {notice !== 'sourceGone' && notice !== 'recordNewer' && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || !latest.recording}
                  onClick={() => void retry(latest)}
                  data-speaking-retry
                >
                  <RotateCcw aria-hidden="true" />
                  {t('speakingRetry')}
                </Button>
              )}
            </div>
          )}
          <Recording key={latest.id} attempt={latest} />
          {latest.source && (
            <SourceView id={latest.id} source={latest.source} onOpen={onOpenSource} />
          )}
        </section>
      )}

      {attempts.length > 1 && (
        <section className="space-y-1" data-speaking-history>
          <h3 className="text-sm font-medium">{t('speakingHistory')}</h3>
          <ul className="space-y-1 text-sm">
            {attempts.slice(1, 6).map((attempt) => (
              <li key={attempt.id} className="flex items-center gap-2 text-muted-foreground">
                <span className="flex-1">
                  {new Date(attempt.createdAt).toLocaleString(locale)}
                  {' · '}
                  {attempt.status === 'assessed' && attempt.result
                    ? t('speakingHistoryScore', {
                        score: attempt.result.pronunciation ?? t('speakingNotProvided')
                      })
                    : t(
                        attempt.status === 'no_speech'
                          ? 'speakingNoSpeechShort'
                          : 'speakingPendingShort'
                      )}
                </span>
                <Recording attempt={attempt} compact />
                {attempt.source && (
                  <SourceView id={attempt.id} source={attempt.source} onOpen={onOpenSource} />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function SourceView({
  id,
  source,
  onOpen
}: {
  id?: string
  source: SpeechSource
  onOpen?: OpenSource
}): React.JSX.Element {
  const { t } = useI18n()
  const label =
    t('s3Source', {
      name: source.name ?? t('s3SelectedText'),
      page: source.anchor.page
    }) +
    (source.anchor.pageLabel && source.anchor.pageLabel !== String(source.anchor.page)
      ? ` · ${t('s3PrintedPage', { page: source.anchor.pageLabel })}`
      : '')
  return onOpen ? (
    <Button
      size="xs"
      variant="ghost"
      className="h-auto justify-start whitespace-normal text-left text-xs"
      data-speaking-source
      onClick={() =>
        onOpen(
          {
            kind: 'speaking-attempt',
            id: id ?? source.assetId,
            assetId: source.assetId,
            edition: source.edition
          },
          source.anchor
        )
      }
    >
      {label}
    </Button>
  ) : (
    <p className="text-xs text-muted-foreground" data-speaking-source>
      {label}
    </p>
  )
}

const SCORES = [
  ['pronunciation', 'speakingScorePronunciation'],
  ['accuracy', 'speakingScoreAccuracy'],
  ['fluency', 'speakingScoreFluency'],
  ['completeness', 'speakingScoreCompleteness']
] as const

function ResultView({ result }: { result: SpeakingResult }): React.JSX.Element {
  const { t } = useI18n()
  // A few places most worth practising first (0020); not a diagnosis.
  const flagged = result.words
    .filter((word) => word.errorType !== 'None' || (word.accuracy !== null && word.accuracy < LOW))
    .slice(0, 8)
  return (
    <div className="space-y-3" data-speaking-result>
      <dl className="grid grid-cols-4 gap-2 text-center">
        {SCORES.map(([key, label]) => (
          <div key={key} className="rounded-md bg-muted/50 px-1 py-2" data-speaking-score={key}>
            <dt className="text-xs text-muted-foreground">{t(label)}</dt>
            <dd className="text-lg font-semibold">
              {result[key] === null ? (
                <span className="text-xs font-normal text-muted-foreground">
                  {t('speakingNotProvided')}
                </span>
              ) : (
                Math.round(result[key]!)
              )}
            </dd>
          </div>
        ))}
      </dl>
      <div className="space-y-1">
        <p className="text-xs text-muted-foreground">{t('speakingWordsTitle')}</p>
        {flagged.length ? (
          <ul className="flex flex-wrap gap-1.5" data-speaking-flagged>
            {flagged.map((word, index) => (
              <li key={index}>
                <Badge variant="outline" className="gap-1.5 px-2 py-1 text-sm font-normal">
                  <span lang="ja">{word.word}</span>
                  <span className="text-xs text-muted-foreground">
                    {word.errorType === 'Omission'
                      ? t('speakingOmission')
                      : word.errorType === 'Insertion'
                        ? t('speakingInsertion')
                        : t('speakingPractiseAgain')}
                    {word.accuracy !== null && word.errorType !== 'Omission'
                      ? ` · ${Math.round(word.accuracy)}`
                      : ''}
                  </span>
                </Badge>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm">{t('speakingNothingFlagged')}</p>
        )}
      </div>
      {result.recognized && (
        <p className="text-xs text-muted-foreground">
          {t('speakingRecognized')} <span lang="ja">{result.recognized}</span>
        </p>
      )}
      <p className="text-xs text-muted-foreground">{t('speakingSource')}</p>
    </div>
  )
}

function Recording({
  attempt,
  compact
}: {
  attempt: SpeakingAttempt
  compact?: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  const [problem, setProblem] = useState<MessageKey | null>(null)
  const playback = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (playback.current !== null) stopSpeech(playback.current)
    },
    [attempt.id]
  )
  if (!attempt.recording)
    return (
      <span className="text-xs text-muted-foreground">
        {t(locationKey(attempt.recordingState))}
      </span>
    )
  return (
    <>
      {' '}
      {problem && (
        <span role="status" className="text-xs text-destructive">
          {t(problem)}
        </span>
      )}
      <Button
        variant={compact ? 'ghost' : 'outline'}
        size={compact ? 'icon-sm' : 'sm'}
        aria-label={t('speakingMyRecording')}
        title={t('speakingMyRecording')}
        onClick={() => {
          setProblem(null)
          const active = playSpeech(attempt.recording!)
          playback.current = active.id
          void active.done.catch(async () => {
            const response = await fetch(attempt.recording!, {
              headers: { Range: 'bytes=0-0' }
            }).catch(() => null)
            if (playback.current === active.id)
              setProblem(
                response?.status === 422
                  ? 'audioDamaged'
                  : response?.status === 404
                    ? 'spaceMissing'
                    : response?.ok
                      ? 'speechErrorPlayback'
                      : 'audioReadFailed'
              )
          })
        }}
        data-speaking-play={attempt.id}
      >
        <Play aria-hidden="true" />
        {!compact && t('speakingMyRecording')}
      </Button>
    </>
  )
}
