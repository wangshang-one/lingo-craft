import { Monitor, Moon, Palette, Sun } from 'lucide-react'
import { useI18n } from '@/i18n'
import { useTheme } from '@/theme'
import { Card, CardContent } from '@/ui/card'
import { Page, PageHeader, SettingOption } from '@/ui/page'
import { RadioGroup, RadioGroupItem } from '@/ui/radio-group'
import type { ThemePreference } from '@/theme'
import { Alert } from '@/ui/alert'

const options = [
  { value: 'system', label: 'followSystem', icon: Monitor },
  { value: 'light', label: 'lightMode', icon: Sun },
  { value: 'dark', label: 'darkMode', icon: Moon }
] as const

export function ThemeSettingsPage(): React.JSX.Element {
  const { t } = useI18n()
  const { preference, setPreference, systemDark, persistent } = useTheme()
  return (
    <Page data-theme-settings-page>
      <PageHeader title={t('theme')} icon={<Palette aria-hidden="true" />} />
      <Card className="max-w-3xl">
        <CardContent className="space-y-4">
          <RadioGroup
            className="flex flex-col gap-3"
            aria-label={t('theme')}
            aria-describedby="theme-saving theme-system-hint"
            value={preference}
            onValueChange={(value) => setPreference(value as ThemePreference)}
          >
            {options.map((option) => (
              <SettingOption key={option.value}>
                <RadioGroupItem value={option.value} data-theme-option={option.value} />
                <option.icon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="text-sm font-medium">{t(option.label)}</span>
                  {option.value === 'system' && (
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {t('systemTheme', { theme: t(systemDark ? 'darkMode' : 'lightMode') })}
                    </span>
                  )}
                </span>
              </SettingOption>
            ))}
          </RadioGroup>
          {persistent ? (
            <p id="theme-saving" role="status" className="text-sm leading-6 text-muted-foreground">
              {t('themeSaved')}
            </p>
          ) : (
            <Alert id="theme-saving" variant="destructive">
              {t('themeSession')}
            </Alert>
          )}
          <p id="theme-system-hint" className="text-xs leading-5 text-muted-foreground">
            {t('themeSystemHint')}
          </p>
        </CardContent>
      </Card>
    </Page>
  )
}
