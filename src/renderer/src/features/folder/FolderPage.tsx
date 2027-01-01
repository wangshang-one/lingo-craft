import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode
} from 'react'
import type {
  DriveStatus,
  DriveWaiting,
  FolderApi,
  FolderStatus,
  Offer
} from '../../../../shared/contracts/folder'
import { useI18n, type MessageKey } from '@/i18n'
import { Alert } from '@/ui/alert'
import { Card, CardContent } from '@/ui/card'
import { Button } from '@/ui/button'
import { Page, PageHeader } from '@/ui/page'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  LockedPageAlert
} from '@/ui/alert-dialog'
import { listenForSaves } from './listen'
import { driveLine, statusLine } from './status'
import { MoveDialog, MoveNotice, MovePage, type MovePrompt } from './Move'
import { oldFiles } from './move-words'

// The start that moves the library opens its window with this address, before anything else of the
// program answers; the window is loaded anew with the program.
const startsWithMove = new URLSearchParams(location.search).has('move')

type Answer = Parameters<FolderApi['choose']>[1]
type Prompt = { offer: Offer; warning?: Answer; error?: MessageKey }
type State = {
  status: FolderStatus | null
  choose(): void
  moveLibrary(): void
  findLibrary(): void
  openWaiting(): void
  looking: boolean
  long: boolean
  ready: boolean
  busy: boolean
  run(action: () => Promise<unknown>): void
}
const Context = createContext<State | null>(null)
export function useFolder() {
  const value = useContext(Context)
  if (!value) throw Error('Folder provider missing')
  return value
}

const refusal = {
  older: 'folderOlder',
  missing: 'folderMissing',
  other: 'folderOther',
  newer: 'folderNewer',
  damaged: 'folderDamaged',
  unreadable: 'folderUnreadable',
  arriving: 'folderArriving',
  unclear: 'folderUnclear',
  program: 'folderProgram',
  none: 'folderChanged',
  ours: 'folderChanged'
} as const

function description(offer: Offer, inUse: boolean): MessageKey {
  switch (offer.kind) {
    case 'open':
      return 'folderKnown'
    case 'recover':
      return 'folderRecover'
    case 'start-or-wait':
      return inUse ? 'folderNewBeside' : 'folderNew'
    case 'refused':
      return refusal[offer.state]
  }
}

function useDriveText() {
  const { t } = useI18n()
  return (status: DriveStatus) => {
    if (status.state === 'unknown') return ''
    const names = {
      drive: status.name ?? t('driveUnnamed'),
      first: status.name ?? t('driveUnnamedFirst')
    }
    return status.state === 'confirmed'
      ? t('driveConfirmed', names)
      : t(status.files === 1 ? 'drivePendingOne' : 'drivePending', {
          ...names,
          count: status.files
        })
  }
}

// The closing has saved everything and waits for the cloud drive. The page is locked by then
// (listen.ts makes the body inert), so the notice stands beside the body.
function DriveNotice() {
  const { t } = useI18n()
  const text = useDriveText()
  const [waiting, setWaiting] = useState<DriveWaiting | null>(null)
  useEffect(() => window.folder.onDriveWaiting(setWaiting), [])
  if (waiting?.status.state !== 'unconfirmed') return null
  const drive = waiting.status.name ?? t('driveUnnamed')
  return (
    <LockedPageAlert
      data-drive-waiting
      title={text(waiting.status)}
      description={t(waiting.saved ? 'driveWaitingSaved' : 'driveWaitingDiscarded', { drive })}
    >
      <Button
        variant="outline"
        autoFocus
        data-drive-close-now
        onClick={() => void window.folder.closeNow()}
      >
        {t('driveCloseNow')}
      </Button>
    </LockedPageAlert>
  )
}

export function FolderProvider({ children }: { children: ReactNode }) {
  const { t, locale } = useI18n()
  useEffect(() => {
    void window.folder.language(locale)
  }, [locale])
  const [status, setStatus] = useState<FolderStatus | null>(null)
  const [prompt, setPrompt] = useState<Prompt | null>(null)
  const [movePrompt, setMovePrompt] = useState<MovePrompt | null>(null)
  const [moveTold, setMoveTold] = useState(false)
  const [busy, setBusy] = useState(false)
  const [long, setLong] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState(false)
  const [offline, setOffline] = useState(false)
  const latest = useRef(0)
  const waitingOffered = useRef(false)
  const activeLook = useRef<symbol | null>(null)
  const picking = useRef(false)
  const [looking, setLooking] = useState(false)

  async function look(source: 'picker' | 'find' | 'waiting' | 'automatic') {
    if (busy || picking.current) return
    const automatic = source === 'automatic'
    // A status poll must never invalidate a manual choice or its confirmation.
    if (automatic) {
      if (waitingOffered.current || prompt || movePrompt || activeLook.current) return
      waitingOffered.current = true
    }
    const token = Symbol()
    activeLook.current = token
    picking.current = source === 'picker' || source === 'find'
    setLooking(true)
    setPrompt(null)
    setMovePrompt(null)
    setError(false)
    try {
      const offer = await window.folder.look(
        picking.current ? undefined : true,
        source === 'find' ? true : undefined
      )
      if (activeLook.current !== token) return
      if (automatic && (!waitingOffered.current || offer?.kind !== 'open')) {
        waitingOffered.current = false
      } else if (offer) setPrompt({ offer })
      else if (source === 'waiting') setError(true)
    } catch {
      if (activeLook.current !== token) return
      if (automatic) waitingOffered.current = false
      else setError(true)
    } finally {
      if (activeLook.current === token) {
        activeLook.current = null
        picking.current = false
        setLooking(false)
      }
    }
  }
  async function lookMove() {
    if (busy || picking.current) return
    const token = Symbol()
    activeLook.current = token
    picking.current = true
    setLooking(true)
    setPrompt(null)
    setMovePrompt(null)
    setError(false)
    try {
      const offer = await window.folder.lookMove()
      if (activeLook.current === token && offer) setMovePrompt({ offer })
    } catch {
      if (activeLook.current === token) setError(true)
    } finally {
      if (activeLook.current === token) {
        activeLook.current = null
        picking.current = false
        setLooking(false)
      }
    }
  }
  const requestChoice = useEffectEvent(() => void look('picker'))
  const checkArrival = useEffectEvent(() => void look('automatic'))
  useEffect(() => {
    const api = window.folder
    const disconnect = listenForSaves(api)
    let timer: ReturnType<typeof setTimeout> | undefined
    let inspecting = false
    let first = true
    let told: DriveStatus | null = null // of the drive, since `read` has asked
    const update = (next: FolderStatus) => {
      setStatus(next)
      if (first && next.root && next.library && !next.move && !startsWithMove) {
        first = false
        try {
          if (!localStorage.getItem('folder-offline-tip')) {
            setOffline(true)
            localStorage.setItem('folder-offline-tip', 'shown')
          }
        } catch {
          setOffline(true)
        }
      }
      if (!next.running) {
        clearTimeout(timer)
        timer = undefined
        setLong(false)
      } else {
        clearTimeout(timer)
        const remaining = 120000 - (Date.now() - (next.startedAt ?? Date.now()))
        timer = setTimeout(() => setLong(true), Math.max(0, remaining))
      }
      const arrived = !!next.root && !next.library && next.state === 'other'
      setReady(arrived)
      if (!arrived) waitingOffered.current = false
      else checkArrival()
    }
    const read = async () => {
      if (inspecting) return
      inspecting = true
      const token = latest.current
      told = null
      try {
        const next = await api.status()
        if (token === latest.current) update(told ? { ...next, drive: told } : next)
      } catch {
        if (token === latest.current) setError(true)
      } finally {
        inspecting = false
      }
    }
    const off = api.onChanged((message) => {
      latest.current++
      update(message.status)
    })
    const drive = api.onDrive((now) => {
      told = now
      setStatus((before) => before && { ...before, drive: now })
    })
    const requested = api.onChooseRequested(() => requestChoice())
    const picked = api.onPicked(() => {
      picking.current = false
    })
    void read()
    // A blocked drive cannot announce the end of its check.
    const poll = setInterval(read, 15000)
    return () => {
      latest.current++
      clearInterval(poll)
      clearTimeout(timer)
      off()
      drive()
      requested()
      picked()
      disconnect()
    }
  }, [])
  async function run(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError(false)
    try {
      if ((await action()) === false) setError(true)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  function choose() {
    void look('picker')
  }
  const answering = useRef(0)
  async function cancel() {
    const token = answering.current
    if (busy && !(await window.folder.cancel().catch(() => false))) return
    if (token !== answering.current) return
    answering.current++
    setPrompt(null)
    setBusy(false)
  }
  async function answer(offer: Offer, choice: Answer, lose?: true) {
    const token = ++answering.current
    setBusy(true)
    setError(false)
    const result = await window.folder.choose(offer, choice, lose).catch(() => 'failed')
    if (token !== answering.current) return
    setBusy(false)
    if (result === 'not-saved') setPrompt({ offer, warning: choice })
    else if (result === 'refused') setPrompt({ offer, error: 'folderChanged' })
    else if (result !== 'done') setPrompt({ offer, error: 'folderFailed' })
  }
  async function move(offer: MovePrompt['offer'], synced: boolean) {
    setBusy(true)
    const result = await window.folder.move(offer, synced).catch(() => 'failed')
    setBusy(false)
    // "Done" starts the program anew; the dialog stays until the window goes.
    if (result === 'done') return
    setMovePrompt({
      offer,
      error:
        result === 'not-saved'
          ? 'folderMoveNotSaved'
          : result === 'refused'
            ? 'folderChanged'
            : 'folderFailed'
    })
  }
  const offer = prompt?.offer
  // Data are in use already: another folder brings none of them along.
  const inUse = !!status?.library
  // Nothing else is mounted, no dialog either.
  if (startsWithMove || status?.move) return <MovePage move={status?.move} />
  return (
    <Context.Provider
      value={{
        status,
        choose,
        moveLibrary: () => void lookMove(),
        findLibrary: () => void look('find'),
        long,
        ready,
        busy,
        run,
        looking,
        openWaiting: () => void look('waiting')
      }}
    >
      {children}
      <DriveNotice />
      {status?.moved && !moveTold && (
        <MoveNotice
          status={status}
          onAgain={() => void lookMove()}
          onClose={() => setMoveTold(true)}
        />
      )}
      {movePrompt && (
        <MoveDialog
          prompt={movePrompt}
          busy={busy}
          onMove={(offer, synced) => void move(offer, synced)}
          onClose={() => {
            if (!busy) setMovePrompt(null)
          }}
        />
      )}
      {(offline || error) && !prompt && !movePrompt && !(status?.moved && !moveTold) && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              if (error) setError(false)
              else setOffline(false)
            }
          }}
        >
          <AlertDialogContent data-folder-notice>
            <AlertDialogTitle>{t('folderSettings')}</AlertDialogTitle>
            <AlertDialogDescription data-folder-message={error ? 'error' : 'offline'}>
              {t(error ? 'folderFailed' : 'folderOffline')}
            </AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel data-folder-dismiss>{t('close')}</AlertDialogCancel>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {prompt && offer && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) void cancel()
          }}
        >
          <AlertDialogContent data-folder-offer={offer.kind} className="max-h-[90vh] overflow-auto">
            <AlertDialogTitle data-folder-target className="break-all">
              {offer.path}
            </AlertDialogTitle>
            <AlertDialogDescription
              data-folder-unsaved={!!prompt.warning}
              data-folder-warning={prompt.warning}
              data-folder-error={prompt.error}
              data-folder-reason={offer.kind === 'refused' ? offer.state : offer.kind}
            >
              {t(prompt.error ?? (prompt.warning ? 'folderLoss' : description(offer, inUse)))}
            </AlertDialogDescription>
            <AlertDialogFooter className="flex-col sm:flex-col sm:items-stretch">
              {prompt.error || offer.kind === 'refused' ? null : prompt.warning ? (
                <Button
                  variant="destructive"
                  disabled={busy}
                  data-folder-lose
                  onClick={() => void answer(offer, prompt.warning!, true)}
                >
                  {t('folderLose')}
                </Button>
              ) : offer.kind === 'start-or-wait' ? (
                <>
                  {/* Neither is the main button: the wrong one begins a second, empty library. */}
                  {!inUse && (
                    <Button
                      className="h-auto flex-col items-start gap-1 whitespace-normal py-2 text-left"
                      disabled={busy}
                      data-folder-wait
                      variant="outline"
                      onClick={() => void answer(offer, 'wait')}
                    >
                      {t('folderWait')}
                      <span className="text-xs font-normal text-muted-foreground">
                        {t('folderWaitHint')}
                      </span>
                    </Button>
                  )}
                  <Button
                    className="h-auto flex-col items-start gap-1 whitespace-normal py-2 text-left"
                    disabled={busy}
                    data-folder-start
                    variant="outline"
                    onClick={() => void answer(offer, 'start')}
                  >
                    {t(inUse ? 'folderEmpty' : 'folderStart')}
                    <span className="text-xs font-normal text-muted-foreground">
                      {t(inUse ? 'folderEmptyHint' : 'folderStartHint')}
                    </span>
                  </Button>
                </>
              ) : (
                <Button disabled={busy} data-folder-open onClick={() => void answer(offer, 'open')}>
                  {t('folderOpen')}
                </Button>
              )}
              <AlertDialogCancel data-folder-cancel>{t('cancel')}</AlertDialogCancel>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </Context.Provider>
  )
}

export function FolderPage({ first = false, children }: { first?: boolean; children?: ReactNode }) {
  const { status, choose, moveLibrary, findLibrary, busy, long, ready, run, looking, openWaiting } =
    useFolder()
  const { t, locale } = useI18n()
  const [order, setOrder] = useState<number>()
  const old = oldFiles(status?.former)
  const canMove = !first && !!status?.library && status.state === 'ours'
  const releaseWord = old.others ? 'folderRelease' : 'folderReleaseAgain'
  const [expanded, setExpanded] = useState(false)
  const driveText = useDriveText()
  const drive = status && driveLine(status)
  const line = status ? statusLine(status, long) : 'folderChecking'
  const time = status?.checkedAt
    ? new Date(status.checkedAt).toLocaleTimeString(locale, {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      })
    : ''
  return (
    <Page data-folder-page={first ? 'choice' : 'settings'}>
      <PageHeader title={t('folderSettings')} />
      <Card>
        <CardContent className="min-w-0 space-y-4 text-sm">
          {status?.root && (
            <p className="break-all font-medium" data-folder-path>
              {status.root}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <p role="status" data-folder-status={line}>
              {t(line, {
                time,
                count: status?.waiting ?? 0
              })}
            </p>
            {line === 'folderMissing' && (
              <Button disabled={busy} onClick={findLibrary} data-folder-choose>
                {t('folderSelect')}
              </Button>
            )}
          </div>
          {!!status?.foreign && <p>{t('folderForeign', { count: status.foreign })}</p>}
          {old.kept > 0 && status?.state === 'ours' && (
            <p>{t('folderRetained', { count: old.kept })}</p>
          )}
          {old.waiting > 0 && status?.state === 'ours' && !status.failed && (
            <div className="space-y-2">
              {old.others > 0 && <p>{t('folderFormer', { count: old.others })}</p>}
              {old.returned > 0 && (
                <p data-folder-returned>{t('folderReturned', { count: old.returned })}</p>
              )}
              <Button
                variant="outline"
                data-folder-release
                disabled={busy || status.running}
                onClick={() => setOrder(status.report)}
              >
                {t(releaseWord)}
              </Button>
              {order !== undefined && order === status.report && (
                <AlertDialog
                  open
                  onOpenChange={(open) => {
                    if (!open) setOrder(undefined)
                  }}
                >
                  <AlertDialogContent>
                    <AlertDialogTitle>{t(releaseWord)}</AlertDialogTitle>
                    <AlertDialogDescription asChild>
                      <div className="space-y-3">
                        {old.others > 0 && old.returned > 0 && (
                          <p>{t('folderFormer', { count: old.others })}</p>
                        )}
                        {old.returned > 0 && <p>{t('folderReturned', { count: old.returned })}</p>}
                        <p>{t('folderReleaseHint')}</p>
                      </div>
                    </AlertDialogDescription>
                    <AlertDialogFooter>
                      <AlertDialogCancel data-folder-release-cancel>
                        {t(old.others ? 'cancel' : 'folderReleaseKeep')}
                      </AlertDialogCancel>
                      <Button
                        data-folder-release-go
                        disabled={busy || status.running}
                        onClick={() => {
                          setOrder(undefined)
                          run(async () => (await window.folder.release(order)) === 'done')
                        }}
                      >
                        {t(releaseWord)}
                      </Button>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              )}
            </div>
          )}
          {drive && (
            <p role="status" data-drive-status={drive.state}>
              {driveText(drive)}
            </p>
          )}
          {looking && <p role="status">{t('folderLooking')}</p>}
          <div className="flex flex-wrap gap-2">
            {canMove && (
              <Button disabled={busy || looking} onClick={moveLibrary} data-folder-move>
                {t('folderMove')}
              </Button>
            )}
            <Button
              disabled={busy}
              onClick={choose}
              variant={line === 'folderMissing' || canMove ? 'outline' : 'default'}
              data-folder-choose={line === 'folderMissing' ? undefined : true}
              data-folder-switch={line === 'folderMissing' ? true : undefined}
              data-library-choose-first={first ? true : undefined}
            >
              {t(line === 'folderMissing' || canMove ? 'folderSwitchLibrary' : 'folderChoose')}
            </Button>
            {status?.root && (
              <Button
                disabled={busy}
                variant="outline"
                data-folder-full
                onClick={() => run(() => window.folder.request('full'))}
              >
                {t('folderFull')}
              </Button>
            )}
          </div>
          {ready && (
            <Alert data-folder-ready>
              {t('folderReady')}{' '}
              <Button size="sm" data-folder-arrived disabled={busy} onClick={openWaiting}>
                {t('folderOpen')}
              </Button>
            </Alert>
          )}
          {status?.library && (status.state === 'none' || status.state === 'arriving') && (
            <div className="space-y-2 border-t pt-4">
              <Button
                className="h-auto whitespace-normal"
                data-folder-restore
                disabled={busy}
                variant="outline"
                onClick={() => run(() => window.folder.putBack())}
              >
                {t('folderRestore')}
              </Button>
              <p data-folder-restore-hint className="text-muted-foreground">
                {t('folderRestoreHint')}
              </p>
            </div>
          )}
          {!!status?.skipped.length && (
            <div>
              <Button
                data-folder-skipped
                variant="outline"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {t('folderFiles', { count: new Set(status.skipped.map((item) => item.file)).size })}
              </Button>
              {expanded && (
                <ul className="space-y-2 pt-3">
                  {status.skipped.map((item, index) => (
                    <li className="break-all" key={index} data-folder-file={item.reason}>
                      {item.file}
                      {item.line !== undefined && ' (' + item.line + ')'} ·{' '}
                      {t(
                        item.reason === 'damaged'
                          ? 'folderBroken'
                          : item.reason === 'newer'
                            ? 'folderNewer'
                            : item.reason === 'refused'
                              ? 'folderRefused'
                              : 'folderUnopened'
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </CardContent>
      </Card>
      {children}
    </Page>
  )
}
