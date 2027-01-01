import { useEffect, useRef, useState } from 'react'
import { Volume2 } from 'lucide-react'
import { useI18n } from '@/i18n'
import { Spinner } from '@/ui/spinner'
import { ControlTooltip } from '@/ui/tooltip'
import { Button } from '@/ui/button'
import type {
  SpeechErrorCode,
  SpeechLanguage,
  SpeechProvider
} from '../../../../shared/contracts/speech'
import { onSpeechChange, playingId, playSpeech, stopSpeech } from './player'
import { PROVIDER_NAME, speechErrorKey } from './errors'

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'playing' | 'done'; provider: SpeechProvider; fallbackFrom: SpeechProvider | null }
  // `provider`: set when that service was asked for by name.
  | { kind: 'error'; code: SpeechErrorCode | 'playback'; provider?: SpeechProvider }

// A read-aloud button (0088). The default service is used first (0023); after
// one play, the other service can be heard for comparison. A slow answer that
// arrives after another button was pressed is not played (0018).
export function SpeakButton({
  text,
  language = 'ja-JP',
  onPlayed
}: {
  text: string
  language?: SpeechLanguage
  onPlayed?: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [state, setState] = useState<State>({ kind: 'idle' })
  const request = useRef(0)
  const ownPlayback = useRef<number | null>(null)
  useEffect(() => {
    request.current++
    setState({ kind: 'idle' })
    return () => {
      request.current++
      if (ownPlayback.current !== null) stopSpeech(ownPlayback.current)
    }
  }, [text])
  // A remote language change applies to the next request. Let the current one finish.
  const requestedLanguage = useRef(language)
  useEffect(() => {
    if (
      language !== requestedLanguage.current &&
      state.kind !== 'playing' &&
      state.kind !== 'loading' &&
      state.kind !== 'idle'
    )
      setState({ kind: 'idle' })
  }, [language, state.kind])
  useEffect(
    () =>
      onSpeechChange(() => {
        // Another button started playing: this one stops waiting.
        request.current++
        setState((previous) =>
          previous.kind === 'playing' || previous.kind === 'loading'
            ? previous.kind === 'playing'
              ? { ...previous, kind: 'done' }
              : { kind: 'idle' }
            : previous
        )
      }),
    []
  )

  const speak = async (provider?: SpeechProvider, again = false) => {
    requestedLanguage.current = language
    const mine = ++request.current
    setState({ kind: 'loading' })
    const result = await window.speech
      .speak({
        text,
        language,
        ...(again ? { again: true as const } : {}),
        ...(provider ? { provider } : {})
      })
      .catch(() => ({ ok: false as const, code: 'failed' as const, provider: null }))
    if (request.current !== mine) return
    if (!result.ok)
      return setState({ kind: 'error', code: result.code, ...(provider ? { provider } : {}) })
    const playback = playSpeech(result.url)
    ownPlayback.current = playback.id
    request.current = mine
    setState({ kind: 'playing', provider: result.provider, fallbackFrom: result.fallbackFrom })
    try {
      await playback.done
      if (playingId() === playback.id && request.current === mine) {
        setState({ kind: 'done', provider: result.provider, fallbackFrom: result.fallbackFrom })
        onPlayed?.()
      }
    } catch {
      if (playingId() === playback.id) setState({ kind: 'error', code: 'playback' })
    }
  }

  const heard = state.kind === 'playing' || state.kind === 'done' ? state : null
  const other: SpeechProvider | null = heard
    ? heard.provider === 'google'
      ? 'azure'
      : 'google'
    : null
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5" data-speak={state.kind}>
      <ControlTooltip label={t('speak')}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('speak')}
          disabled={state.kind === 'loading'}
          onClick={() => void speak(heard?.provider)}
          data-speak-button
        >
          {state.kind === 'loading' ? <Spinner /> : <Volume2 aria-hidden="true" />}
        </Button>
      </ControlTooltip>
      {heard && (
        <span className="text-xs text-muted-foreground" data-speak-source={heard.provider}>
          {heard.fallbackFrom
            ? t('speakFallback', {
                from: PROVIDER_NAME[heard.fallbackFrom],
                provider: PROVIDER_NAME[heard.provider]
              })
            : t('speakSource', { provider: PROVIDER_NAME[heard.provider] })}
        </span>
      )}
      {other && (
        <Button
          variant="link"
          size="xs"
          className="h-auto px-0 text-xs"
          onClick={() => void speak(other)}
          data-speak-other={other}
        >
          {t('speakWith', { provider: PROVIDER_NAME[other] })}
        </Button>
      )}
      {state.kind === 'error' && state.code === 'audio_unreadable' && (
        <Button
          variant="outline"
          size="sm"
          data-speak-again
          onClick={() => void speak(state.provider, true)}
        >
          {t('speakAgain')}
        </Button>
      )}
      {state.kind === 'error' && (
        <span className="text-xs text-destructive" role="status" data-speak-error={state.code}>
          {state.provider && `${PROVIDER_NAME[state.provider]}：`}
          {t(state.code === 'playback' ? 'speechErrorPlayback' : speechErrorKey(state.code))}
        </span>
      )}
    </span>
  )
}
