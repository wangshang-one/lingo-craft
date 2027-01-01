import { useCallback, useEffect, useRef, useState } from 'react'
import { AudioLines, CheckCircle2, Circle } from 'lucide-react'
import { useI18n } from '@/i18n'
import { Alert } from '@/ui/alert'
import { Button } from '@/ui/button'
import { Card, CardContent } from '@/ui/card'
import { Input } from '@/ui/input'
import { Badge } from '@/ui/badge'
import { Label } from '@/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/ui/select'
import { Page, PageHeader } from '@/ui/page'
import {
  SPEECH_LANGUAGES,
  type SpeechLanguage,
  type SpeechProvider,
  type SpeechStatusResult
} from '../../../../shared/contracts/speech'
import { playSpeech } from './player'
import { speechErrorKey } from './errors'
import { SpeechSpacePanel } from './SpeechSpacePanel'

type Status = Extract<SpeechStatusResult, { ok: true }>

// Settings → Voice services (0088). The key fields always start empty: a saved
// key is never sent back to the page.
export function SpeechSettingsPage({ available }: { available: boolean }): React.JSX.Element {
  const { t } = useI18n()
  const [status, setStatus] = useState<SpeechStatusResult | null>(null)
  const version = useRef(0)
  const load = useCallback(async () => {
    const request = ++version.current
    const result = await window.speech
      .status()
      .catch(() => ({ ok: false, code: 'failed' }) as const)
    if (request === version.current) setStatus(result)
  }, [])
  useEffect(() => {
    const unsubscribe = window.settings.onChanged(load)
    void load()
    return unsubscribe
  }, [load])
  return (
    <Page data-speech-settings-page>
      <PageHeader title={t('speechSettings')} icon={<AudioLines aria-hidden="true" />} />
      <p className="text-xs leading-5 text-muted-foreground" data-speech-note>
        {t('speechSettingsDescription')}
      </p>
      {!status ? (
        <p className="text-sm text-muted-foreground">{t('readerLoading')}</p>
      ) : !status.ok ? (
        <Alert variant="destructive">{t('speechErrorFailed')}</Alert>
      ) : (
        <div className="max-w-3xl space-y-4">
          {!status.encryption && (
            <Alert variant="destructive" data-speech-no-encryption>
              {t('speechEncryptionUnavailable')}
            </Alert>
          )}
          {(['google', 'azure'] as const).map((provider) => (
            <ProviderCard
              available={available}
              key={provider}
              provider={provider}
              status={status}
              onChange={load}
            />
          ))}
          <SpeechSpacePanel />
        </div>
      )}
    </Page>
  )
}

function ProviderCard({
  available,
  provider,
  status,
  onChange
}: {
  available: boolean
  provider: SpeechProvider
  status: Status
  onChange(): Promise<void>
}): React.JSX.Element {
  const { t } = useI18n()
  const info = status.providers[provider]
  const [key, setKey] = useState('')
  const [region, setRegion] = useState(info.region ?? 'japaneast')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)

  const run = async (work: () => Promise<{ text: string; error: boolean }>) => {
    setBusy(true)
    setMessage(null)
    try {
      setMessage(await work())
    } catch {
      setMessage({ text: t('speechErrorFailed'), error: true })
    } finally {
      setBusy(false)
      await onChange()
    }
  }
  const save = () =>
    run(async () => {
      const result = await window.speech.saveCredentials(provider, {
        key,
        ...(provider === 'azure' ? { region } : {})
      })
      if (!result.ok) return { text: t(speechErrorKey(result.code)), error: true }
      setKey('')
      return { text: t('speechSaved'), error: false }
    })
  const remove = () =>
    run(async () => {
      const result = await window.speech.clearCredentials(provider)
      return result.ok
        ? { text: t('speechRemoved'), error: false }
        : { text: t(speechErrorKey(result.code)), error: true }
    })
  const test = (language: SpeechLanguage) =>
    run(async () => {
      const result = await window.speech.test(provider, language)
      if (!result.ok) return { text: t(speechErrorKey(result.code)), error: true }
      playSpeech(result.url).done.catch(() => undefined)
      return { text: t('speechTestOk'), error: false }
    })
  const [pending, setPending] = useState<{ language: SpeechLanguage; voice: string } | null>(null)
  const choose = async (language: SpeechLanguage, voice: string) => {
    setPending({ language, voice })
    await run(async () => {
      const result = await window.settings.set(`speech.voice.${provider}.${language}`, voice)
      return result.ok
        ? { text: t('speechSaved'), error: false }
        : { text: t('settingSaveFailed'), error: true }
    })
    setPending(null)
  }

  const id = `speech-${provider}`
  return (
    <Card data-speech-provider={provider} data-configured={info.configured}>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold">
            {t(provider === 'google' ? 'speechGoogle' : 'speechAzure')}
          </h2>
          <Badge
            variant="outline"
            className={info.configured ? 'font-normal' : 'font-normal text-muted-foreground'}
            data-speech-state
          >
            {info.configured ? (
              <CheckCircle2 className="size-3" aria-hidden="true" />
            ) : (
              <Circle className="size-3" aria-hidden="true" />
            )}
            {t(info.configured ? 'speechConfigured' : 'speechNotConfigured')}
            {info.configured && info.region ? ` · ${info.region}` : ''}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          {t(provider === 'google' ? 'speechGoogleHint' : 'speechAzureHint')}
        </p>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (key.trim()) void save()
          }}
        >
          <div className="flex min-w-60 flex-1 flex-col gap-2">
            <Label htmlFor={`${id}-key`}>{t('speechKey')}</Label>
            <Input
              id={`${id}-key`}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={key}
              placeholder={info.configured ? t('speechKeyReplace') : ''}
              onChange={(event) => setKey(event.target.value)}
              data-speech-key
            />
          </div>
          {provider === 'azure' && (
            <div className="flex w-40 flex-col gap-2">
              <Label htmlFor={`${id}-region`}>{t('speechRegion')}</Label>
              <Input
                id={`${id}-region`}
                autoComplete="off"
                spellCheck={false}
                value={region}
                onChange={(event) => setRegion(event.target.value)}
                data-speech-region
              />
            </div>
          )}
          <Button
            type="submit"
            disabled={busy || !key.trim() || !status.encryption}
            data-speech-save
          >
            {t('speechSave')}
          </Button>
          {info.configured && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void remove()}
              data-speech-remove
            >
              {t('speechRemove')}
            </Button>
          )}
        </form>
        <div className="space-y-2">
          {SPEECH_LANGUAGES.map((language) => (
            <div key={language} className="flex flex-wrap items-end gap-2">
              <div className="flex min-w-60 flex-1 flex-col gap-2">
                <Label htmlFor={`${id}-${language}`}>
                  {t(language === 'ja-JP' ? 'speechVoiceJa' : 'speechVoiceEn')}
                </Label>
                <Select
                  value={pending?.language === language ? pending.voice : info.voices[language]}
                  disabled={busy || !available}
                  onValueChange={(voice) => void choose(language, voice)}
                >
                  <SelectTrigger
                    id={`${id}-${language}`}
                    className="w-full"
                    data-speech-voice={language}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {info.voiceOptions[language].map((option) => (
                      <SelectItem key={option.id} value={option.id}>
                        {option.name}（
                        {t(option.gender === 'female' ? 'speechFemale' : 'speechMale')}）
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={busy || !info.configured}
                onClick={() => void test(language)}
                data-speech-test={language}
              >
                {t('speechTest')}
              </Button>
            </div>
          ))}
        </div>
        {message && (
          <p
            role="status"
            className={'text-sm ' + (message.error ? 'text-destructive' : 'text-muted-foreground')}
            data-speech-message={message.error ? 'error' : 'ok'}
          >
            {message.text}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
