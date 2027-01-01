import { useRef, useState } from 'react'
import type { FolderStatus, MoveAnswer, MoveOffer } from '../../../../shared/contracts/folder'
import { useI18n, type MessageKey } from '@/i18n'
import { Card, CardContent } from '@/ui/card'
import { Button } from '@/ui/button'
import { Page, SettingOption } from '@/ui/page'
import { RadioGroup, RadioGroupItem } from '@/ui/radio-group'
import { Spinner } from '@/ui/spinner'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel
} from '@/ui/alert-dialog'
import { libraryIn, needsSyncAnswer, offerLines, refusals, resultOf } from './move-words'

// The library moves to another place (docs/architecture/library-folder-move.md, "The page").

export type MovePrompt = { offer: MoveOffer; error?: MessageKey }

/** What a move would do, before anything happens. */
export function MoveDialog({
  prompt: { offer, error },
  busy,
  onMove,
  onClose
}: {
  prompt: MovePrompt
  busy: boolean
  onMove(offer: MoveOffer, synced: boolean): void
  onClose(): void
}) {
  const { t, locale } = useI18n()
  const [synced, setSynced] = useState<'yes' | 'no'>()
  const asks = !error && needsSyncAnswer(offer)
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <AlertDialogContent
        className="max-h-[90vh] overflow-auto"
        data-folder-move-offer={offer.kind}
        data-folder-move-reason={offer.kind === 'refused' ? offer.state : undefined}
        data-folder-move-error={error}
      >
        <AlertDialogTitle>
          {t(offer.kind === 'move' ? 'folderMoveTitle' : 'folderMove')}
        </AlertDialogTitle>
        <AlertDialogDescription asChild>
          <div className="min-w-0 space-y-3">
            <p className="break-all font-medium text-foreground">
              {offer.kind === 'move' ? libraryIn(offer.path) : offer.path}
            </p>
            {error ? (
              <p>{t(error)}</p>
            ) : offer.kind === 'refused' ? (
              <p>{t(refusals[offer.state])}</p>
            ) : (
              offerLines(offer, t, locale).map((line) => <p key={line}>{line}</p>)
            )}
          </div>
        </AlertDialogDescription>
        {asks && (
          <fieldset className="min-w-0 space-y-2 text-sm" disabled={busy}>
            <legend className="mb-2 font-medium">{t('folderMoveSynced')}</legend>
            <RadioGroup
              value={synced ?? ''}
              onValueChange={(value) => setSynced(value as 'yes' | 'no')}
            >
              {(['yes', 'no'] as const).map((value) => (
                <SettingOption key={value} className="items-start p-3">
                  <RadioGroupItem value={value} data-folder-move-synced={value} />
                  <span className="min-w-0 space-y-1">
                    <span className="block">
                      {t(value === 'yes' ? 'folderMoveSyncedYes' : 'folderMoveSyncedNo')}
                    </span>
                    <span className="block text-xs leading-normal text-muted-foreground">
                      {t(value === 'yes' ? 'folderMoveSyncedYesHint' : 'folderMoveSyncedNoHint')}
                    </span>
                  </span>
                </SettingOption>
              ))}
            </RadioGroup>
          </fieldset>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel data-folder-cancel disabled={busy}>
            {t(offer.kind === 'move' && !error ? 'cancel' : 'close')}
          </AlertDialogCancel>
          {offer.kind === 'move' && !error && (
            <Button
              data-folder-move-go
              disabled={busy || (asks && !synced)}
              onClick={() => onMove(offer, synced !== 'no')}
            >
              {t('folderMoveGo')}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** The whole window while the library moves: no other part of the program answers yet. */
export function MovePage({ move }: { move: FolderStatus['move'] }) {
  const { t, locale } = useI18n()
  const [cancelled, setCancelled] = useState(false)
  const [answered, setAnswered] = useState(false)
  const [failed, setFailed] = useState(false)
  const sending = useRef(false)
  if (!move)
    return (
      <main className="grid h-dvh place-items-center">
        <Spinner aria-label={t('folderMoveReady')} />
      </main>
    )
  const { ask, done, of, way } = move
  // The place that the user has picked can be gone by then, and the other one too.
  const what = ask?.what === 'both' && !ask.places.length ? 'neither' : ask?.what
  const drive = ask?.drive || t('driveUnnamed')
  async function answer(value: MoveAnswer) {
    if (sending.current) return
    sending.current = true
    setFailed(false)
    if (value === 'cancel') setCancelled(true)
    setAnswered(value === 'out' || value === 'back')
    try {
      await window.folder.moveAnswer(value)
    } catch {
      setCancelled(false)
      setAnswered(false)
      setFailed(true)
    } finally {
      sending.current = false
    }
  }
  // A place that still cannot be read is asked about again, so "Cancel" can be pressed there again.
  const cancelling = cancelled && !ask
  const cancel = (
    <Button
      variant="outline"
      data-folder-move-cancel
      disabled={cancelling}
      onClick={() => void answer('cancel')}
    >
      {t(cancelling ? 'folderMoveCancelling' : 'folderMoveCancel')}
    </Button>
  )
  return (
    <main className="h-dvh overflow-auto pt-4">
      <Page className="mx-auto max-w-2xl" data-folder-move-page={way}>
        <h1 className="text-lg font-semibold">{t('folderMoving')}</h1>
        <Card>
          <CardContent className="min-w-0 space-y-4 text-sm">
            {what !== 'both' && <p className="break-all font-medium">{libraryIn(move.to)}</p>}
            {!ask && (
              <>
                <p role="status" className="flex items-center gap-2" data-folder-move-progress>
                  <Spinner className="shrink-0" />
                  {of
                    ? t(way === 'copy' ? 'folderMoveCopied' : 'folderMoveFetched', { done, of })
                    : t('folderMoveReady')}
                </p>
                <p className="text-muted-foreground">{t('folderMoveClose')}</p>
                {cancel}
              </>
            )}
            {what === 'answer' && (
              <div className="space-y-4" data-folder-move-ask="answer">
                <p role="status">
                  {t(answered ? 'folderMoveWaiting' : 'folderMoveAnswer', { drive })}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button data-folder-move-answer="out" onClick={() => void answer('out')}>
                    {t('folderMoveOut')}
                  </Button>
                  <Button
                    variant="outline"
                    data-folder-move-answer="back"
                    onClick={() => void answer('back')}
                  >
                    {t('folderMoveBack')}
                  </Button>
                </div>
              </div>
            )}
            {ask && what === 'both' && (
              <div className="space-y-4" data-folder-move-ask="both">
                <p role="status">{t(ask.places.length > 1 ? 'folderMoveBoth' : 'folderMoveOne')}</p>
                <ul className="space-y-2">
                  {ask.places.map((place) => (
                    <li
                      key={place.root}
                      className="flex flex-wrap items-center gap-3 rounded-lg border p-3"
                    >
                      <div className="min-w-0 flex-1 basis-60 space-y-1">
                        <p className="break-all">{libraryIn(place.root)}</p>
                        {place.changed && (
                          <p className="text-muted-foreground">
                            {t('folderMoveChanged', {
                              time: new Date(place.changed).toLocaleString(locale, {
                                dateStyle: 'medium',
                                timeStyle: 'short'
                              })
                            })}
                          </p>
                        )}
                      </div>
                      <Button
                        variant="outline"
                        data-folder-move-pick={place.root}
                        aria-label={t('folderMoveUse') + ' ' + libraryIn(place.root)}
                        onClick={() => void answer({ root: place.root })}
                      >
                        {t('folderMoveUse')}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {what === 'neither' && (
              <div className="space-y-4" data-folder-move-ask="neither">
                <p role="status">{t('folderMoveNeither')}</p>
                <div className="flex flex-wrap gap-2">
                  <Button data-folder-move-answer="again" onClick={() => void answer('again')}>
                    {t('folderMoveLook')}
                  </Button>
                  <Button
                    variant="outline"
                    className="h-auto min-h-9 py-1.5 whitespace-normal"
                    data-folder-move-answer="without"
                    onClick={() => void answer('without')}
                  >
                    {t('folderMoveWithout')}
                  </Button>
                  {way === 'copy' && cancel}
                </div>
                <p className="text-muted-foreground">{t('folderMoveWithoutHint')}</p>
              </div>
            )}
            {failed && (
              <p role="alert" data-folder-move-error="folderFailed">
                {t('folderFailed')}
              </p>
            )}
          </CardContent>
        </Card>
      </Page>
    </main>
  )
}

/** Once, in the run of the program whose start ended the move. */
export function MoveNotice({
  status,
  onAgain,
  onClose
}: {
  status: FolderStatus
  onAgain(): void
  onClose(): void
}) {
  const { t } = useI18n()
  const end = status.moved
  if (!end || end.kind === 'ask' || !status.root) return null
  const { reason, file, again } = resultOf(end)
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <AlertDialogContent
        className="max-h-[90vh] overflow-auto"
        {...(!reason && { 'aria-describedby': undefined })}
        data-folder-move-notice={end.kind}
        data-folder-move-reason={end.kind === 'kept' ? end.why : undefined}
      >
        <AlertDialogTitle className="text-base wrap-anywhere">
          {t(end.kind === 'moved' ? 'folderMoved' : 'folderMoveKept', { root: status.root })}
        </AlertDialogTitle>
        {reason && (
          <AlertDialogDescription asChild>
            <div className="min-w-0 space-y-3">
              <p>{t(reason)}</p>
              {file && <p className="break-all">{file}</p>}
            </div>
          </AlertDialogDescription>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel data-folder-dismiss>{t('close')}</AlertDialogCancel>
          {again && (
            <Button
              data-folder-move-again
              onClick={() => {
                onClose()
                onAgain()
              }}
            >
              {t('folderMoveAgain')}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
