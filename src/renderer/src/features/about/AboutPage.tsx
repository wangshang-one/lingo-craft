import { useState } from 'react'
import type { UpdatesApi } from '../../../../shared/contracts/updates'
import { useI18n } from '@/i18n'
import { Button } from '@/ui/button'
import { Card, CardContent } from '@/ui/card'
import { Page, PageHeader } from '@/ui/page'
import { useUpdates } from './useUpdates'

const answers = {
  looking: 'updateLooking',
  current: 'updateCurrent',
  ready: 'updateReady',
  'not-installed': 'updateNotHere',
  'no-answer': 'updateNoAnswer',
  'not-ours': 'updateNotOurs',
  damaged: 'updateNotOurs',
  disk: 'updateDisk'
} as const

function LookForUpdates(): React.JSX.Element {
  const { t } = useI18n()
  const { state, said, look } = useUpdates()
  const ready = state?.ready ?? ''
  // Without a question of the user, only that a version waits.
  const code = said?.kind === 'failed' ? said.reason : (said?.kind ?? (ready ? 'ready' : undefined))
  const version = said?.kind === 'ready' ? said.version : ready
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {ready && (
          <Button data-update-restart onClick={() => void window.updates.restart()}>
            {t('updateRestart')}
          </Button>
        )}
        <Button
          variant={ready ? 'outline' : 'default'}
          data-update-look
          disabled={code === 'looking'}
          onClick={look}
        >
          {t('updateLook')}
        </Button>
      </div>
      <p role="status" data-update-answer={code ?? ''}>
        {code && t(answers[code], { version })}
      </p>
    </div>
  )
}

export function AboutPage(): React.JSX.Element {
  const { t } = useI18n()
  const { state: updates } = useUpdates()
  const [notOpened, setNotOpened] = useState(false)
  function open(what: Parameters<UpdatesApi['open']>[0]) {
    setNotOpened(false)
    window.updates.open(what).catch(() => setNotOpened(true))
  }
  return (
    <Page data-about-page>
      <PageHeader title={t('aboutSettings')} />
      <Card className="max-w-3xl">
        <CardContent className="space-y-4 text-sm">
          <div className="space-y-1">
            <p className="font-medium">Lingo Craft</p>
            {updates && <p data-about-version>{t('aboutVersion', { version: updates.version })}</p>}
          </div>
          {updates && (updates.installed ? <LookForUpdates /> : <p>{t('updatePreview')}</p>)}
          <div className="space-y-2">
            <p>{t('aboutLicence')}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" data-about-open="source" onClick={() => open('source')}>
                {t('aboutSource')}
              </Button>
              <Button variant="outline" data-about-open="notices" onClick={() => open('notices')}>
                {t('aboutNotices')}
              </Button>
            </div>
            {notOpened && <p role="status">{t('aboutNotOpened')}</p>}
          </div>
          <p className="text-muted-foreground">{t('aboutClose')}</p>
        </CardContent>
      </Card>
    </Page>
  )
}
