import { useSetting } from '@/useSetting'
import type { SpeechSource } from '../../../../shared/contracts/speech'
import { SPEECH_MAX_TEXT } from '../../../../shared/contracts/speech'
import type { OpenSource } from '../../../../shared/contracts/reader'
import { useI18n } from '@/i18n'
import { Button } from '@/ui/button'
import { SpeakButton } from './SpeakButton'
import { SpeakingPractice } from './SpeakingPractice'
import { stopAllAudio } from './player'

export function ReadingSpeechControls({
  text,
  source,
  onOpenSource
}: {
  text: string
  source: SpeechSource
  onOpenSource?: OpenSource
}): React.JSX.Element {
  const { t } = useI18n()
  const { value: language, choose, failed } = useSetting('reading.language', 'ja-JP')
  const allowed = [...text].length <= SPEECH_MAX_TEXT
  return (
    <div className="space-y-2" data-reading-speech>
      <div role="group" aria-label={t('s3ReadingLanguage')} className="flex flex-wrap gap-1">
        {(['ja-JP', 'en-US'] as const).map((lang) => (
          <Button
            key={lang}
            size="xs"
            variant={language === lang ? 'secondary' : 'ghost'}
            aria-pressed={language === lang}
            data-reading-language={lang}
            onClick={() => {
              stopAllAudio()
              void choose(lang)
            }}
          >
            {lang === 'ja-JP' ? '日本語' : 'English (US)'}
          </Button>
        ))}
      </div>
      {failed && (
        <p role="alert" className="text-xs text-destructive">
          {t('settingSaveFailed')}
        </p>
      )}
      {allowed ? (
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{t('s3ReadingActions')}</span>
          <SpeakButton text={text} language={language} />
          <SpeakingPractice
            text={text}
            language={language}
            source={source}
            onOpenSource={onOpenSource}
          />
        </div>
      ) : (
        <p className="px-1 text-xs text-muted-foreground" data-reading-speech-too-long>
          {t('s3ReadingTooLong', { max: SPEECH_MAX_TEXT })}
        </p>
      )}
    </div>
  )
}
