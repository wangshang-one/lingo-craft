import { Languages } from 'lucide-react'
import { useI18n, type LanguagePreference } from '@/i18n'
import { Card, CardContent } from '@/ui/card'
import { Page, PageHeader, SettingOption } from '@/ui/page'
import { RadioGroup, RadioGroupItem } from '@/ui/radio-group'
import { Alert } from '@/ui/alert'

const options: { value: LanguagePreference; name?: string }[] = [
  { value: 'system' },
  { value: 'zh-CN', name: '中文' },
  { value: 'en', name: 'English' },
  { value: 'ja', name: '日本語' }
]
const names = { 'zh-CN': '中文', en: 'English', ja: '日本語' }

export function SettingsPage(): React.JSX.Element {
  const { t, preference, setPreference, systemLocale, persistent } = useI18n()
  return (
    <Page data-settings-page>
      <PageHeader title={t('uiLanguage')} icon={<Languages aria-hidden="true" />} />
      <Card className="max-w-3xl">
        <CardContent className="space-y-4">
          <RadioGroup
            className="flex flex-col gap-3"
            aria-label={t('uiLanguage')}
            aria-describedby="language-saving language-system-hint"
            value={preference}
            onValueChange={(value) => setPreference(value as LanguagePreference)}
          >
            {options.map((option) => (
              <SettingOption key={option.value}>
                <RadioGroupItem value={option.value} data-language-option={option.value} />
                <span className="min-w-0">
                  <span
                    className="text-sm font-medium"
                    lang={option.value === 'system' ? undefined : option.value}
                  >
                    {option.name ?? t('followSystem')}
                  </span>
                  {option.value === 'system' && (
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {t('systemLanguage', { language: names[systemLocale] })}
                    </span>
                  )}
                </span>
              </SettingOption>
            ))}
          </RadioGroup>
          {persistent ? (
            <p
              id="language-saving"
              role="status"
              className="text-sm leading-6 text-muted-foreground"
            >
              {t('languageSaved')}
            </p>
          ) : (
            <Alert id="language-saving" variant="destructive">
              {t('languageSession')}
            </Alert>
          )}
          <p id="language-system-hint" className="text-xs leading-5 text-muted-foreground">
            {t('languageFallback')}
          </p>
        </CardContent>
      </Card>
    </Page>
  )
}
