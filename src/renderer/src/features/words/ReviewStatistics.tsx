import { useEffect, useState } from 'react'
import { useI18n } from '@/i18n'
import { Button } from '@/ui/button'
import { Card } from '@/ui/card'
import { Alert } from '@/ui/alert'
import type { ReviewKind, ReviewStats } from '../../../../shared/contracts/review'
const names = {
  recognition: 'r2Recognition',
  recall: 'r2Recall',
  listening: 'r2Listening'
} as const
export function ReviewStatistics(): React.JSX.Element {
  const { t, locale } = useI18n()
  const [kind, setKind] = useState<ReviewKind | undefined>(),
    [stats, setStats] = useState<ReviewStats | null>(null),
    [error, setError] = useState(false),
    [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    setStats(null)
    setError(false)
    void window.review
      .stats(kind)
      .then((r) => {
        if (active) {
          if (r.ok) setStats(r.stats)
          else setError(true)
        }
      })
      .catch(() => {
        if (active) setError(true)
      })
    return () => {
      active = false
    }
  }, [kind, retry])
  const number = (n: number) => n.toLocaleString(locale)
  const today = stats?.days.at(-1),
    largest = Math.max(1, ...(stats?.days.map((d) => d.reviews) ?? []))
  return (
    <div className="space-y-4" data-review-stats>
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('r2QuestionType')}>
        <Button
          variant={!kind ? 'secondary' : 'outline'}
          onClick={() => setKind(undefined)}
          aria-pressed={!kind}
          data-review-stats-kind="all"
        >
          {t('r2All')}
        </Button>
        {(['recognition', 'recall', 'listening'] as const).map((k) => (
          <Button
            key={k}
            variant={kind === k ? 'secondary' : 'outline'}
            onClick={() => setKind(k)}
            aria-pressed={kind === k}
            data-review-stats-kind={k}
          >
            {t(names[k])}
          </Button>
        ))}
      </div>
      {error ? (
        <Alert>
          {t('wordsUnavailable')}
          <Button onClick={() => setRetry((n) => n + 1)}>{t('r2Retry')}</Button>
        </Alert>
      ) : !stats ? (
        <p role="status">{t('readerLoading')}</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {[
              [t('r2ReviewsToday'), today?.reviews ?? 0],
              [t('r2WordsToday'), today?.newWords ?? 0],
              [t('reviewAgain'), stats.ratings[1]]
            ].map(([label, value]) => (
              <Card className="gap-1 p-4" key={label}>
                <p className="text-sm text-muted-foreground">{label}</p>
                <p className="text-3xl font-semibold" data-review-stat={label}>
                  {number(Number(value))}
                </p>
              </Card>
            ))}
          </div>
          <Card className="gap-4 p-5">
            <h2 className="font-semibold">{t('r2SevenDays')}</h2>
            <ol className="grid grid-cols-7 items-end gap-2" data-review-chart>
              {stats.days.map((d) => (
                <li key={d.date} className="space-y-1 text-center text-xs">
                  <p data-review-day={d.date}>{number(d.reviews)}</p>
                  <div className="flex h-28 items-end justify-center">
                    <div
                      className="w-full max-w-10 rounded-t bg-primary"
                      style={{
                        height: d.reviews ? Math.max(2, (100 * d.reviews) / largest) + '%' : '1px'
                      }}
                    />
                  </div>
                  <p className="text-muted-foreground">
                    {new Date(d.date + 'T12:00:00').toLocaleDateString(locale, {
                      month: 'numeric',
                      day: 'numeric'
                    })}
                  </p>
                </li>
              ))}
            </ol>
            <p className="text-xs text-muted-foreground">
              {t('r2LocalDates', { zone: stats.timeZone })}
            </p>
          </Card>
          <Card className="gap-2 p-5">
            <h2 className="font-semibold">{t('r2Ratings')}</h2>
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {([1, 2, 3, 4] as const).map((r) => (
                <li key={r} className="text-sm">
                  {t(
                    (
                      {
                        1: 'reviewAgain',
                        2: 'reviewHard',
                        3: 'reviewGood',
                        4: 'reviewEasy'
                      } as const
                    )[r]
                  )}{' '}
                  · {number(stats.ratings[r])}
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">{t('r2StatsHint')}</p>
          </Card>
        </>
      )}
    </div>
  )
}
