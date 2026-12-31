import { useEffect, useRef, useState } from 'react'
import { RotateCcw, RotateCw } from 'lucide-react'
import { Button } from '@/ui/button'
import { ControlTooltip } from '@/ui/tooltip'
import { useI18n } from '@/i18n'
import type { ReaderAnchor } from '../../../../shared/contracts/reader'

const RATES = [0.5, 0.75, 1, 1.25, 1.5]
const SKIP_SECONDS = 5
// Saving every second of playback is pointless; a position moves in 1 s steps.
const STEP_SECONDS = 1

export function AudioReader({
  url,
  name,
  initialTime,
  onPosition,
  onError,
  registerAudio
}: {
  url: string
  name: string
  initialTime: number | null
  onPosition(position: ReaderAnchor): void
  onError(): void
  registerAudio?(element: HTMLAudioElement): () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const audio = useRef<HTMLAudioElement>(null)
  const [rate, setRate] = useState(1)
  const startTime = useRef(initialTime)
  const lastReported = useRef<number | null>(null)
  useEffect(() => {
    const element = audio.current
    if (!element) return
    const release = registerAudio?.(element)
    return () => {
      release?.()
      element.pause()
    }
  }, [registerAudio])

  useEffect(() => {
    if (audio.current) audio.current.playbackRate = rate
  }, [rate])

  const report = () => {
    const element = audio.current
    if (!element || !Number.isFinite(element.currentTime)) return
    const time = Math.floor(element.currentTime / STEP_SECONDS) * STEP_SECONDS
    if (time === lastReported.current) return
    lastReported.current = time
    onPosition({ kind: 'audio-time', start: time })
  }

  const skip = (seconds: number) => {
    const element = audio.current
    if (!element) return
    element.currentTime = Math.max(
      0,
      Math.min(
        Number.isFinite(element.duration) ? element.duration : Infinity,
        element.currentTime + seconds
      )
    )
  }

  return (
    <div className="flex flex-1 flex-col items-center gap-4 px-6 py-10">
      <audio
        ref={audio}
        className="w-full max-w-2xl"
        controls
        preload="metadata"
        src={url}
        aria-label={name}
        data-audio-player
        onLoadedMetadata={(event) => {
          const element = event.currentTarget
          element.playbackRate = rate
          const start = startTime.current
          if (
            start &&
            start > 0 &&
            (!Number.isFinite(element.duration) || start < element.duration)
          )
            element.currentTime = start
          lastReported.current = start
        }}
        onTimeUpdate={report}
        onSeeked={report}
        onPause={report}
        onError={() => onError()}
      />
      <div className="flex flex-wrap items-center justify-center gap-2">
        <ControlTooltip label={t('skipBack')}>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('skipBack')}
            onClick={() => skip(-SKIP_SECONDS)}
          >
            <RotateCcw aria-hidden="true" />
          </Button>
        </ControlTooltip>
        <ControlTooltip label={t('skipForward')}>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('skipForward')}
            onClick={() => skip(SKIP_SECONDS)}
          >
            <RotateCw aria-hidden="true" />
          </Button>
        </ControlTooltip>
        <div className="flex items-center gap-1" role="group" aria-label={t('playbackRate')}>
          {RATES.map((value) => (
            <Button
              key={value}
              variant={value === rate ? 'secondary' : 'ghost'}
              size="sm"
              aria-pressed={value === rate}
              onClick={() => setRate(value)}
            >
              {value}×
            </Button>
          ))}
        </div>
      </div>
    </div>
  )
}
