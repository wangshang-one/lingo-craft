import { pageSaves } from '../../saving'
import { useSyncExternalStore, useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2, Eye, Undo2 } from 'lucide-react'
import { useI18n } from '@/i18n'
import { Badge } from '@/ui/badge'
import { Button } from '@/ui/button'
import { Card } from '@/ui/card'
import { EmptyState } from '@/ui/page'
import { Input } from '@/ui/input'
import { Label } from '@/ui/label'
import { Checkbox } from '@/ui/checkbox'
import { useSetting } from '@/useSetting'
import { Alert } from '@/ui/alert'
import { ReviewStatistics } from './ReviewStatistics'
import type {
  ReviewCard,
  ReviewKind,
  ReviewQueueResult,
  ReviewRating,
  ReviewSubmission
} from '../../../../shared/contracts/review'

const KINDS: readonly ReviewKind[] = ['recognition', 'recall', 'listening']
export const kindKey = {
  recognition: 'r2Recognition',
  recall: 'r2Recall',
  listening: 'r2Listening'
} as const
const RATINGS: readonly ReviewRating[] = [1, 2, 3, 4]
const ratingKey = { 1: 'reviewAgain', 2: 'reviewHard', 3: 'reviewGood', 4: 'reviewEasy' } as const
function useInterval() {
  const { t } = useI18n()
  return (due: string) => {
    const minutes = Math.max(1, Math.round((Date.parse(due) - Date.now()) / 60000))
    if (minutes < 60) return t('intervalMinutes', { count: minutes })
    const hours = Math.round(minutes / 60)
    if (hours < 24) return t('intervalHours', { count: hours })
    const days = Math.round(hours / 24)
    if (days < 31) return t('intervalDays', { count: days })
    const months = Math.round(days / 30)
    return months < 12
      ? t('intervalMonths', { count: months })
      : t('intervalYears', { count: Math.round(days / 365) })
  }
}
export function ReviewSession({
  speak,
  reviewAudio
}: {
  speak?: (text: string) => React.ReactNode
  reviewAudio?: (text: string, onPlayed: () => void) => React.ReactNode
}): React.JSX.Element {
  const { t, locale } = useI18n(),
    interval = useInterval()
  const [sessionId, setSessionId] = useState<string | null>(null)
  const preference = useSetting('review.kind', 'recognition')
  const [activeKind, setActiveKind] = useState<ReviewKind | null>(null)
  const kind = activeKind ?? preference.value
  const started = activeKind !== null
  const [examples, setExamples] = useState(true)
  const [tab, setTab] = useState<'practice' | 'stats'>('practice')
  const [queue, setQueue] = useState<ReviewQueueResult | null>(null),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false)
  const [revealed, setRevealed] = useState(false),
    [choice, setChoice] = useState<string | null>(null),
    [heard, setHeard] = useState(false)
  const [draft, setDraft] = useState('20'),
    [problem, setProblem] = useState<string | null>(null),
    [notice, setNotice] = useState(false)
  const [voiceMissing, setVoiceMissing] = useState(false)
  useEffect(() => {
    let active = true
    if (kind === 'listening')
      void window.speech
        .status()
        .then((r) => {
          if (active)
            setVoiceMissing(!r.ok || !Object.values(r.providers).some((p) => p.configured))
        })
        .catch(() => {
          if (active) setVoiceMissing(true)
        })
    return () => {
      active = false
    }
  }, [kind])
  const answers = pageSaves.answers
  useSyncExternalStore(answers.subscribe, answers.snapshot)
  const answer = answers.first()
  const pending = answer?.value.input
  const [history, setHistory] = useState<ReviewCard[]>([])
  const refusal = pageSaves.refusal
  const [held, setHeld] = useState(false)
  const [confirmUndo, setConfirmUndo] = useState(false),
    [undoFailed, setUndoFailed] = useState(false)
  const generation = useRef(0),
    alive = useRef(true),
    working = useRef(false),
    dirty = useRef(false),
    undoId = useRef<string | null>(null)
  useEffect(() => {
    alive.current = true
    let active = true,
      opened: string | null = null
    void window.review
      .begin()
      .then((r) => {
        if (r.ok) {
          opened = r.sessionId
          if (active) setSessionId(r.sessionId)
          else void window.review.end(r.sessionId)
        } else if (active) {
          setProblem(t('wordsUnavailable'))
          setLoading(false)
        }
      })
      .catch(() => {
        if (active) {
          setProblem(t('wordsUnavailable'))
          setLoading(false)
        }
      })
    return () => {
      active = false
      alive.current = false
      generation.current++
      if (opened) void window.review.end(opened)
    }
  }, [])
  const load = useCallback(
    async (nextKind: ReviewKind = kind, skipCardId?: string, resetSkipped?: boolean) => {
      if (!sessionId) return
      const version = ++generation.current
      setLoading(true)
      setRevealed(false)
      setChoice(null)
      setHeard(false)
      setConfirmUndo(false)
      try {
        const result = await window.review.queue({
          sessionId,
          kind: nextKind,
          examples,
          skipCardId,
          resetSkipped
        })
        if (!alive.current || generation.current !== version) return
        setQueue(result)
        if (result.ok && !dirty.current) setDraft(String(result.counts.newLimit))
      } catch {
        if (alive.current && generation.current === version) setQueue({ ok: false, code: 'failed' })
      } finally {
        if (alive.current && generation.current === version) setLoading(false)
      }
    },
    [sessionId, kind, examples]
  )
  useEffect(() => {
    void load()
    return () => {
      generation.current++
    }
  }, [load])
  const card = answer?.value.card ?? (queue?.ok ? (queue.cards[0] ?? null) : null)
  // A close cancelled by a different draft may have saved this answer.
  const previousAnswer = useRef(answer)
  useEffect(() => {
    if (previousAnswer.current && !answer && !working.current) void load()
    previousAnswer.current = answer
  }, [answer, load])
  const last = history.at(-1)
  const correct = kind === 'listening' && !!card && choice === card.correctChoiceId
  async function submit(input: ReviewSubmission) {
    if (working.current || !card || pageSaves.locked) return
    working.current = true
    setBusy(true)
    setHeld(false)
    setProblem(null)
    pageSaves.refusal = null
    setNotice(false)
    const answeredCard = card
    try {
      const saved = await pageSaves.answer(window.review, input, answeredCard)
      if (!alive.current || !saved) return
      const reason = pageSaves.refusal
      if (!reason && input.sessionId === sessionId) setHistory((h) => [...h, answeredCard])
      setUndoFailed(false)
      undoId.current = null
      await load()
    } finally {
      working.current = false
      if (alive.current) setBusy(false)
    }
  }
  function rate(rating: ReviewRating) {
    if (!card?.cardId || !sessionId || !revealed || pending || loading) return
    if (kind === 'listening' && (!heard || !choice || (correct ? rating === 1 : rating !== 1)))
      return
    void submit({
      sessionId,
      cardId: card.cardId,
      requestId: crypto.randomUUID(),
      rating,
      ...(choice ? { choiceId: choice } : {})
    })
  }
  async function undo() {
    if (!sessionId || !last || working.current) return
    working.current = true
    setBusy(true)
    setHeld(false)
    setProblem(null)
    setNotice(false)
    undoId.current ??= crypto.randomUUID()
    try {
      const result = await window.review.undo(sessionId, undoId.current)
      if (!alive.current) return
      if (result.ok) {
        undoId.current = null
        setUndoFailed(false)
        setHistory((h) => h.slice(0, -1))
        setActiveKind(result.kind)
        await load(result.kind)
      } else {
        setHeld(
          result.code === 'record_newer' ||
            result.code === 'stale' ||
            result.code === 'not_found' ||
            result.code === 'invalid_request'
        )
        setUndoFailed(true)
        setProblem(
          t(
            result.code === 'record_newer'
              ? 'recordNewer'
              : result.code === 'not_found'
                ? 'reviewGone'
                : result.code === 'stale' || result.code === 'invalid_request'
                  ? 'undoUnavailable'
                  : 'r2UndoFailed'
          )
        )
      }
    } catch {
      if (alive.current) {
        setUndoFailed(true)
        setProblem(t('r2UndoFailed'))
      }
    } finally {
      working.current = false
      if (alive.current) setBusy(false)
    }
  }
  async function saveLimit() {
    if (working.current || !/^(0|[1-9]\d{0,2})$/.test(draft) || Number(draft) > 100) return
    working.current = true
    setBusy(true)
    setHeld(false)
    setProblem(null)
    setNotice(false)
    try {
      const r = await window.review.settings(Number(draft))
      if (!alive.current) return
      if (r.ok) {
        dirty.current = false
        setNotice(true)
        await load()
      } else setProblem(t(r.code === 'record_newer' ? 'recordNewer' : 'r2SaveFailed'))
    } catch {
      if (alive.current) setProblem(t('r2SaveFailed'))
    } finally {
      working.current = false
      if (alive.current) setBusy(false)
    }
  }
  const check = () => {
    if (choice && heard && !pending && !busy) setRevealed(true)
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        !started ||
        tab !== 'practice' ||
        !card ||
        busy ||
        pending ||
        loading ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.repeat ||
        (e.target instanceof Element &&
          e.target.closest(
            'input,textarea,select,button,[role="combobox"],[contenteditable="true"]'
          ))
      )
        return
      if (!revealed && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault()
        if (kind === 'listening') check()
        else setRevealed(true)
      } else if (['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault()
        if (revealed) rate(Number(e.key) as ReviewRating)
        else if (kind === 'listening') setChoice(card.choices?.[Number(e.key) - 1]?.id ?? null)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const locked = busy || !!pending || (undoFailed && !held)
  const sourceVisible =
    examples && card?.example && (revealed || (kind === 'recall' && card.example.masked))
  return (
    <div className="space-y-4" data-review>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant={tab === 'practice' ? 'secondary' : 'ghost'}
          disabled={locked}
          onClick={() => setTab('practice')}
          data-review-practice
        >
          {t('r2Practice')}
        </Button>
        <Button
          variant={tab === 'stats' ? 'secondary' : 'ghost'}
          disabled={locked}
          onClick={() => setTab('stats')}
          data-review-statistics
        >
          {t('r2Statistics')}
        </Button>
        <Button
          variant="outline"
          className="ml-auto"
          disabled={!last || busy || !!pending || (held && undoFailed)}
          onClick={() => {
            if (revealed || choice) setConfirmUndo(true)
            else void undo()
          }}
          data-review-undo
        >
          <Undo2 />
          {last ? t('r2UndoWord', { word: last.headword }) : t('r2Undo')}
        </Button>
      </div>
      {preference.failed && (
        <Alert role="alert" variant="destructive">
          {t('settingSaveFailed')}
        </Alert>
      )}
      {(problem || refusal || answer?.status === 'retry' || (answer && !started)) && (
        <Alert role="alert" data-review-problem>
          {refusal
            ? t(
                refusal === 'record_newer'
                  ? 'recordNewer'
                  : refusal === 'gone'
                    ? 'reviewGone'
                    : refusal === 'invalid_request'
                      ? 'reviewInvalid'
                      : 'r2Stale'
              )
            : (problem ?? t(answer?.status === 'writing' ? 'reviewWriting' : 'r2SaveFailed'))}
          {pending && answer?.status === 'retry' && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void submit(pending)}
              disabled={busy}
              data-review-retry
            >
              {t('r2Retry')}
            </Button>
          )}
          {undoFailed && !held && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void undo()}
              disabled={busy}
              data-review-undo-retry
            >
              {t('r2Retry')}
            </Button>
          )}
          {pending && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || answer?.status === 'writing'}
              onClick={() => {
                answers.discard(pending.requestId)
                setHeld(false)
                setProblem(null)
              }}
              data-review-reload
            >
              {t('discardAnswer')}
            </Button>
          )}
        </Alert>
      )}
      {answer && !started && (
        <p className="text-sm">
          <span lang="ja" data-review-headword>
            {answer.value.card.headword}
          </span>{' '}
          · {t(ratingKey[answer.value.input.rating])}
        </p>
      )}
      {confirmUndo && (
        <Alert data-review-undo-confirm>
          <p>{t('r2UndoDiscard')}</p>
          <div className="mt-2 flex gap-2">
            <Button disabled={busy} onClick={() => void undo()}>
              {t('r2Undo')}
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setConfirmUndo(false)}>
              {t('cancel')}
            </Button>
          </div>
        </Alert>
      )}
      {tab === 'stats' ? (
        <ReviewStatistics />
      ) : (
        <>
          {queue?.ok && (
            <p className="text-sm text-muted-foreground" data-review-counts>
              {t('reviewCounts', {
                due: queue.counts.due,
                fresh: Math.min(
                  queue.counts.newAvailable,
                  Math.max(0, queue.counts.newLimit - queue.counts.newToday)
                ),
                done: queue.counts.reviewedToday
              })}{' '}
              · {t('r2NewToday', { count: queue.counts.newToday, limit: queue.counts.newLimit })}
            </p>
          )}
          {!started && (
            <Card className="gap-4 p-5" data-review-home>
              <div className="flex flex-wrap gap-2" role="group" aria-label={t('r2QuestionType')}>
                {KINDS.map((k) => (
                  <Button
                    key={k}
                    variant={kind === k ? 'default' : 'outline'}
                    disabled={locked}
                    aria-pressed={kind === k}
                    onClick={() => void preference.choose(k)}
                    data-review-kind={k}
                  >
                    {t(kindKey[k])}
                  </Button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="review-examples"
                  checked={examples}
                  disabled={locked}
                  onCheckedChange={(v) => setExamples(v === true)}
                  data-review-examples
                />
                <Label htmlFor="review-examples">{t('r2Examples')}</Label>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Label htmlFor="review-new-limit">{t('r2NewLimit')}</Label>
                <Input
                  id="review-new-limit"
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  value={draft}
                  onChange={(e) => {
                    dirty.current = true
                    setDraft(e.target.value)
                    setNotice(false)
                  }}
                  disabled={locked}
                  className="w-24"
                  data-review-limit
                />
                <Button
                  variant="outline"
                  onClick={() => void saveLimit()}
                  disabled={locked || !/^(0|[1-9]\d{0,2})$/.test(draft) || Number(draft) > 100}
                  data-review-limit-save
                >
                  {t('r2Save')}
                </Button>
                <span className="text-xs text-muted-foreground">{t('r2LimitHint')}</span>
                {notice && (
                  <span className="text-xs" role="status" data-review-setting-saved>
                    {t('r2Saved')}
                  </span>
                )}
              </div>
              <div>
                <Button
                  onClick={() => {
                    setUndoFailed(false)
                    pageSaves.refusal = null
                    setActiveKind(kind)
                    void load(kind, undefined, true)
                  }}
                  disabled={locked || loading || !queue?.ok}
                  data-review-start
                >
                  {t('r2Start')}
                </Button>
              </div>
            </Card>
          )}
          {started && (
            <div className="flex items-center justify-between">
              <Badge variant="outline">{t(kindKey[kind])}</Badge>
              <Button
                variant="ghost"
                disabled={locked}
                onClick={() => {
                  setActiveKind(null)
                  setRevealed(false)
                  setChoice(null)
                }}
                data-review-exit
              >
                {t('r2Exit')}
              </Button>
            </div>
          )}
          {loading ? (
            <p className="text-sm text-muted-foreground" role="status">
              {t('readerLoading')}
            </p>
          ) : queue && !queue.ok ? (
            <Alert>
              {t('wordsUnavailable')}
              <Button variant="outline" onClick={() => void load()}>
                {t('r2Retry')}
              </Button>
            </Alert>
          ) : started && !card ? (
            <Card className="py-0">
              <EmptyState
                icon={<CheckCircle2 />}
                title={t(
                  queue?.ok &&
                    (queue.unavailable?.meanings ||
                      queue.unavailable?.choices ||
                      queue.unavailable?.skipped)
                    ? 'r2Unavailable'
                    : queue?.ok && queue.counts.reviewedToday
                      ? 'reviewDone'
                      : 'reviewNothing'
                )}
                hint={
                  queue?.ok && queue.unavailable?.skipped
                    ? t('r2SkippedOnly')
                    : queue?.ok && queue.unavailable?.choices
                      ? t('r2NeedChoices')
                      : queue?.ok && queue.unavailable?.meanings
                        ? t('r2NeedMeanings')
                        : queue?.ok && queue.nextDue
                          ? t('reviewNext', {
                              time: new Date(queue.nextDue).toLocaleString(locale)
                            })
                          : t('reviewNothingHint')
                }
                data-review-empty
              />
            </Card>
          ) : started && card ? (
            <Card
              className="items-center gap-4 px-6 py-8 text-center"
              data-review-card={card.entryId}
            >
              {card.isNew && (
                <Badge variant="outline">
                  {t(card.isNewWord === false ? 'r2NewExercise' : 'reviewNew')}
                </Badge>
              )}
              {kind === 'recognition' && (
                <h2 className="text-4xl font-semibold" lang="ja" data-review-headword>
                  {card.headword}
                </h2>
              )}
              {kind === 'recall' && !revealed && (
                <div className="space-y-2 text-xl" lang="en" data-review-prompt>
                  {card.meanings.map((m, i) => (
                    <p key={i}>{m}</p>
                  ))}
                </div>
              )}
              {kind === 'listening' && (
                <div className="space-y-3" key={card.cardId}>
                  <p className="text-sm">{t('r2PlayFirst')}</p>
                  {voiceMissing && !heard && (
                    <p className="text-sm text-muted-foreground">{t('r2SpeechSetup')}</p>
                  )}
                  <span data-review-audio>
                    {reviewAudio?.(card.headword, () => setHeard(true))}
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    {card.choices?.map((c) => (
                      <Button
                        key={c.id}
                        variant={choice === c.id ? 'secondary' : 'outline'}
                        disabled={revealed || locked}
                        aria-pressed={choice === c.id}
                        onClick={() => setChoice(c.id)}
                        data-review-choice={c.id}
                        lang="ja"
                      >
                        {c.text}
                      </Button>
                    ))}
                  </div>
                  <Button
                    disabled={!choice || !heard || revealed || locked}
                    onClick={check}
                    data-review-check
                  >
                    {t('r2Check')}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={locked}
                    onClick={() => {
                      void load(kind, card.cardId)
                    }}
                    data-review-skip
                  >
                    {t('r2Skip')}
                  </Button>
                </div>
              )}
              {!revealed && kind !== 'listening' && (
                <Button onClick={() => setRevealed(true)} disabled={locked} data-review-reveal>
                  <Eye />
                  {t('reviewReveal')}
                </Button>
              )}
              {sourceVisible && (
                <div className="max-w-xl border-l-2 pl-3 text-left text-sm" data-review-example>
                  <p className="text-xs text-muted-foreground">
                    {t(card.example!.source === 'example' ? 'r2SourceExample' : 'r2SourceExcerpt')}
                  </p>
                  <p lang="ja">{revealed ? card.example!.text : card.example!.masked}</p>
                  {revealed && speak?.(card.example!.text)}
                </div>
              )}
              {revealed && (
                <>
                  <div className="space-y-2" data-review-answer>
                    {kind === 'listening' && (
                      <p role="status" data-review-correct={correct}>
                        {t(correct ? 'r2Correct' : 'r2Incorrect')}
                      </p>
                    )}
                    {kind !== 'recognition' && (
                      <h2 className="text-3xl font-semibold" lang="ja" data-review-headword>
                        {card.headword}
                      </h2>
                    )}
                    <p
                      className="flex items-center justify-center gap-2 text-xl text-muted-foreground"
                      lang="ja"
                    >
                      {card.reading}
                      {speak?.(card.headword)}
                    </p>
                    {card.meanings.length ? (
                      <ol className="space-y-1" lang="en">
                        {card.meanings.map((m, i) => (
                          <li key={i}>{m}</li>
                        ))}
                      </ol>
                    ) : (
                      <p className="text-sm text-muted-foreground">{t('wordNoDictionary')}</p>
                    )}
                    {!card.example && card.context && examples && (
                      <p className="max-w-xl border-l-2 pl-3 text-left text-sm" lang="ja">
                        {card.context}
                        {speak?.(card.context)}
                      </p>
                    )}
                  </div>
                  <div
                    className="grid w-full max-w-xl grid-cols-2 gap-2 sm:grid-cols-4"
                    role="group"
                    aria-label={t('reviewRate')}
                  >
                    {RATINGS.map((r) => (
                      <Button
                        key={r}
                        variant={r === 3 ? 'default' : 'outline'}
                        className="h-auto flex-col gap-0.5 py-2"
                        disabled={locked || (kind === 'listening' && (correct ? r === 1 : r !== 1))}
                        onClick={() => rate(r)}
                        data-review-rate={r}
                      >
                        <span>{t(ratingKey[r])}</span>
                        <span className="text-xs font-normal opacity-80">
                          {interval(card.preview[r])}
                        </span>
                      </Button>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">{t('reviewKeys')}</p>
                </>
              )}
            </Card>
          ) : null}
        </>
      )}
    </div>
  )
}
