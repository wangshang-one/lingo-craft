import { useCallback, useEffect, useRef, useState } from 'react'
import { useI18n } from '@/i18n'
import { Button } from '@/ui/button'
import { Card, CardContent } from '@/ui/card'
import { Alert } from '@/ui/alert'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction
} from '@/ui/alert-dialog'
import type { AudioSpace, RecordingFile } from '../../../../shared/contracts/speech-space'
import { locationKey } from './errors'

const size = (bytes: number) =>
  bytes < 1024
    ? bytes + ' B'
    : bytes < 1048576
      ? (bytes / 1024).toFixed(2) + ' KiB'
      : (bytes / 1048576).toFixed(2) + ' MiB'
const totals = [
  ['recordings', 'spaceRecordings'],
  ['kept', 'spaceKept'],
  ['audio', 'spaceAudio'],
  ['waiting', 'spaceWaiting']
] as const
export function SpeechSpacePanel() {
  const { t, locale } = useI18n()
  const [data, setData] = useState<AudioSpace>()
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [question, ask] = useState<RecordingFile>()
  const [pages, setPages] = useState<string[]>([])
  const request = useRef(0)
  const load = useCallback(async () => {
    const mine = ++request.current
    const answer = await window.speechSpace.list(pages.at(-1)).catch(() => null)
    if (mine !== request.current) return
    if (answer?.ok) setData(answer.value)
    else setError(true)
  }, [pages])
  useEffect(() => {
    void load()
    return window.folder.onChanged(() => void load())
  }, [load])
  async function change(file: RecordingFile, remove = false) {
    setBusy(true)
    setError(false)
    try {
      const result = remove
        ? await window.speechSpace.remove(file.id, { digest: file.digest, change: file.keepChange })
        : await window.speechSpace.keep(file.id, file.keep === 'no', file.keepChange)
      if (!result.ok) setError(true)
      await load()
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card data-speech-space>
      <CardContent className="space-y-4">
        <h3 className="font-medium">{t('spaceTitle')}</h3>
        <p className="text-sm text-muted-foreground">{t('spaceDescription')}</p>
        {error && (
          <Alert variant="destructive" data-audio-space-error>
            {t('spaceFailed')}
          </Alert>
        )}
        {data && (
          <>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {totals.map(([key, label]) => {
                const total = data[key]
                return (
                  <div key={key} data-audio-total={key} className="rounded-md bg-muted/50 p-3">
                    <dt className="text-sm">{t(label)}</dt>
                    <dd className="text-sm tabular-nums">
                      {total ? total.count + ' · ' + size(total.bytes) : t('spaceUnknown')}
                    </dd>
                  </div>
                )
              })}
            </dl>
            <ul className="divide-y">
              {data.files.map((file) => (
                <li
                  key={file.id}
                  data-audio-file={file.id}
                  className="flex flex-wrap items-center gap-2 py-3"
                >
                  <div className="min-w-0 flex-1 basis-52">
                    <p className="line-clamp-2 break-words text-sm">{file.text}</p>
                    <p className="text-xs text-muted-foreground">
                      {[
                        new Date(file.createdAt).toLocaleString(locale),
                        file.bytes !== null ? size(file.bytes) : null,
                        file.status === 'pending' ? t('spacePending') : null,
                        file.waiting ? t('spaceWaiting') : null,
                        file.keep === 'yes'
                          ? t('spaceKept')
                          : file.keep === 'copying'
                            ? t('spaceCopying')
                            : null,
                        file.recordingState === 'available'
                          ? file.bytes === null
                            ? t('audioReadFailed')
                            : null
                          : t(locationKey(file.recordingState))
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={
                      busy ||
                      (file.keep === 'no' &&
                        (file.recordingState !== 'available' || file.bytes === null))
                    }
                    data-audio-keep
                    onClick={() => void change(file)}
                  >
                    {t(file.keep === 'no' ? 'spaceKeep' : 'spaceUnkeep')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    disabled={
                      busy ||
                      file.status === 'pending' ||
                      file.waiting ||
                      !data.recordings ||
                      !data.kept ||
                      file.keep !== 'no' ||
                      file.recordingState !== 'available'
                    }
                    data-audio-delete
                    onClick={() => {
                      ask(file)
                      setConfirming(true)
                    }}
                  >
                    {t('spaceDelete')}
                  </Button>
                </li>
              ))}
            </ul>
            {!data.files.length && <p className="text-sm">{t('spaceEmpty')}</p>}
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={!pages.length || busy}
                onClick={() => setPages(pages.slice(0, -1))}
              >
                {t('spacePrevious')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={!data.next || busy}
                onClick={() => data.next && setPages([...pages, data.next])}
              >
                {t('spaceNext')}
              </Button>
            </div>
          </>
        )}
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('spaceConfirm')}</AlertDialogTitle>
              <AlertDialogDescription>
                {question?.text} · {question && new Date(question.createdAt).toLocaleString(locale)}
                <br />
                {t('spaceScores')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-audio-cancel-delete>{t('spaceCancel')}</AlertDialogCancel>
              <AlertDialogAction
                data-audio-confirm-delete
                onClick={() => question && void change(question, true)}
              >
                {t('spaceDelete')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  )
}
