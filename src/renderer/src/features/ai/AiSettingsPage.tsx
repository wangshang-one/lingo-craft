import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Bot, Trash2 } from 'lucide-react'
import { AI_ERROR_KEY, AI_PROVIDER_NAME, planBlock, useI18n, type MessageKey } from '@/i18n'
import { ChatHistorySettings, type DeleteHistory } from './ChatHistorySettings'
import { Alert } from '@/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from '@/ui/alert-dialog'
import { Button, buttonVariants } from '@/ui/button'
import { Card, CardContent } from '@/ui/card'
import { Checkbox } from '@/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/ui/collapsible'
import { cn } from '@/ui/cn'
import { Input } from '@/ui/input'
import { Label } from '@/ui/label'
import { Page, PageHeader } from '@/ui/page'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/ui/select'
import { Spinner } from '@/ui/spinner'
import { Switch } from '@/ui/switch'
import {
  AI_PROVIDERS,
  type AiErrorCode,
  type AiMode,
  type AiProvider,
  type AiStatusResult
} from '../../../../shared/contracts/ai'

type Status = Extract<AiStatusResult, { ok: true }>
// `code`: the failed sign-in step, shown under "Technical details" (spec C5).
type Note = { text: string; error: boolean; code?: string } | null
type ConnectionActivity = (running: boolean) => boolean

const MODE_TITLE: Readonly<Record<AiMode, MessageKey>> = {
  chatgpt: 'aiModeChatgpt',
  api: 'aiApiKeys'
}
const CONNECTION_SWITCH =
  'data-[state=checked]:bg-green-600 data-[state=checked]:[&_[data-slot=switch-thumb]]:bg-white!'
// Sign in and Sign out share one width in every language: the other label sits in an invisible,
// zero-height ::after (data-width-label), so the button takes the wider of the two. Hidden content
// stays out of the accessible name.
const SIGN_BUTTON_WIDTH =
  'flex-col gap-0 after:invisible after:h-0 after:overflow-hidden after:content-[attr(data-width-label)]'

// Keep the lock in App so navigation cannot interrupt an acknowledged operation.
export function useAiSettingsOperations(activity: ConnectionActivity) {
  const activeActions = useRef(0)
  const [actionCount, setActionCount] = useState(0)
  const modeWrite = useRef(false)
  const [changingMode, setChangingMode] = useState(false)
  const isLocked = useCallback(() => modeWrite.current || activeActions.current > 0, [])
  const trackAction = useCallback<ConnectionActivity>(
    (running) => {
      if (running && (modeWrite.current || (!activeActions.current && !activity(true))))
        return false
      activeActions.current += running ? 1 : -1
      if (!activeActions.current) activity(false)
      setActionCount(activeActions.current)
      return true
    },
    [activity]
  )
  const beginModeChange = useCallback(() => {
    if (isLocked() || !activity(true)) return null
    modeWrite.current = true
    setChangingMode(true)
    return () => {
      modeWrite.current = false
      activity(false)
      setChangingMode(false)
    }
  }, [isLocked, activity])

  return {
    busy: changingMode || actionCount > 0,
    changingMode,
    isLocked,
    trackAction,
    beginModeChange
  }
}

// Settings → AI services (0091, 0093). The mode chooser sits in the header; the
// ChatGPT account and the three API services each have their own module.
export function AiSettingsPage({
  onChanged,
  onOpenConnectionPicker,
  deleteHistory,
  currentChatId,
  onOpenHistory,
  modelRevision = 0,
  operations,
  answering = false,
  onStopAnswer
}: {
  operations: ReturnType<typeof useAiSettingsOperations>
  onChanged?: () => void
  answering?: boolean
  onStopAnswer?(): void
  onOpenConnectionPicker?(): void
  // 0116: changes when the model or effort was chosen in the assistant.
  modelRevision?: number
  deleteHistory: DeleteHistory
  currentChatId: string
  onOpenHistory(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const [status, setStatus] = useState<AiStatusResult | null>(null)
  const statusVersion = useRef(0)
  const [resolvingOperation, setResolvingOperation] = useState(operations.busy)
  const resumeAfter = useRef<number | null>(null)
  const load = useCallback(
    async (notify = true) => {
      const version = ++statusVersion.current
      const result = await window.ai.status().catch(() => ({ ok: false, code: 'failed' }) as const)
      if (version === statusVersion.current) {
        setStatus(result)
        if (resumeAfter.current !== null && version >= resumeAfter.current) {
          resumeAfter.current = null
          setResolvingOperation(false)
        }
      }
      if (notify) onChanged?.()
    },
    [onChanged]
  )
  const [pendingMode, setPendingMode] = useState<AiMode | null>(null)
  const modeAction = useAction(load)
  useEffect(() => {
    if (operations.busy || !resolvingOperation || resumeAfter.current !== null) return
    // Re-entry may have read before the operation committed. Only an accepted
    // post-operation snapshot can make the cards interactive again.
    resumeAfter.current = statusVersion.current + 1
    void load(false)
  }, [operations.busy, resolvingOperation, load])

  useEffect(() => {
    void load(false)
  }, [load])
  // The assistant's menu is the same setting: show what it chose.
  useEffect(() => {
    if (!modelRevision) return
    void load(false)
  }, [load, modelRevision])
  const ready = status?.ok ? status : null
  const changingMode = operations.changingMode || resolvingOperation
  const modeLocked = operations.busy || resolvingOperation || !!ready?.chatgpt.signingIn
  const changeMode = (mode: AiMode, confirmed = false) => {
    if (
      !ready ||
      mode === ready.mode ||
      resolvingOperation ||
      operations.isLocked() ||
      ready.chatgpt.signingIn
    )
      return
    if (answering && !confirmed) {
      setPendingMode(mode)
      return
    }
    const finish = operations.beginModeChange()
    if (!finish) return
    setPendingMode(null)
    if (answering) onStopAnswer?.()
    void modeAction.run(() => window.ai.setMode(mode)).finally(finish)
  }

  return (
    <Page data-ai-settings-page>
      <PageHeader title={t('aiSettings')} icon={<Bot aria-hidden="true" />} />
      {!status ? (
        <p className="text-sm text-muted-foreground">{t('readerLoading')}</p>
      ) : !ready ? (
        <Alert variant="destructive">{t('aiErrorFailed')}</Alert>
      ) : (
        <div className="max-w-3xl space-y-4">
          {!ready.encryption && (
            <Alert variant="destructive">{t('speechEncryptionUnavailable')}</Alert>
          )}
          <ModeSelect
            mode={ready.mode}
            disabled={modeLocked}
            note={modeAction.note}
            pendingMode={pendingMode}
            onSelect={changeMode}
            onCancel={() => setPendingMode(null)}
          />
          <ChatgptCard
            status={ready}
            changingMode={changingMode}
            onActivity={operations.trackAction}
            onChange={load}
            onOpenConnectionPicker={onOpenConnectionPicker}
          />
          <ApiCard
            status={ready}
            changingMode={changingMode}
            onActivity={operations.trackAction}
            onChange={load}
            onOpenConnectionPicker={onOpenConnectionPicker}
          />
          <AutoApplyCard status={ready} onChange={load} />
          <ChatHistorySettings
            currentId={currentChatId}
            onOpenHistory={onOpenHistory}
            answering={answering}
            deleteHistory={deleteHistory}
          />
        </div>
      )}
    </Page>
  )
}

function useAction(onChange: (notify?: boolean) => Promise<void>, onActivity?: ConnectionActivity) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>(null)
  const run = async (
    work: () => Promise<{ ok: true } | { ok: false; code: AiErrorCode; detail?: string }>,
    done?: MessageKey,
    notify = true
  ) => {
    if (onActivity && !onActivity(true)) return
    setBusy(true)
    setNote(null)
    try {
      const result = await work()
      setNote(
        result.ok
          ? done
            ? { text: t(done), error: false }
            : null
          : {
              text: t(AI_ERROR_KEY[result.code] ?? 'aiErrorFailed'),
              error: true,
              ...('detail' in result && result.detail ? { code: result.detail } : {})
            }
      )
    } catch {
      setNote({ text: t('aiErrorFailed'), error: true })
    } finally {
      try {
        await onChange(notify)
      } finally {
        setBusy(false)
        onActivity?.(false)
      }
    }
  }
  return { busy, note, setNote, run }
}

function NoteLine({ note }: { note: Note }) {
  const { t } = useI18n()
  if (!note) return null
  return (
    <div role="status" className="space-y-1">
      <p
        className={'text-sm ' + (note.error ? 'text-destructive' : 'text-muted-foreground')}
        data-ai-message={note.error ? 'error' : 'ok'}
      >
        {note.text}
      </p>
      {note.code && (
        <Collapsible data-ai-technical-details>
          <CollapsibleTrigger className="text-xs text-muted-foreground underline-offset-4 hover:underline">
            {t('aiTechnicalDetails')}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <code className="text-xs text-muted-foreground">{note.code}</code>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  )
}

// Which way AI is used, at the top of the content; its dropdown lines up with
// the dropdowns in the cards below (same label column, same button column).
function ModeSelect({
  mode,
  disabled,
  note,
  pendingMode,
  onSelect,
  onCancel
}: {
  mode: AiMode
  disabled: boolean
  note: Note
  pendingMode: AiMode | null
  onSelect(mode: AiMode, confirmed?: boolean): void
  onCancel(): void
}) {
  const { t } = useI18n()
  const trigger = useRef<HTMLButtonElement>(null)
  const restoreTriggerFocus = useRef(false)
  useEffect(() => {
    if (disabled || pendingMode !== null || !restoreTriggerFocus.current) return
    restoreTriggerFocus.current = false
    if (document.activeElement === document.body) trigger.current?.focus()
  }, [disabled, pendingMode])
  return (
    <Card>
      <CardContent>
        <div className="grid gap-2 sm:grid-cols-[7rem_1fr] sm:items-center">
          <Label htmlFor="ai-mode" className="text-muted-foreground">
            {t('aiMode')}
          </Label>
          <div className="flex gap-2">
            <Select
              value={mode}
              disabled={disabled || pendingMode !== null}
              onValueChange={(next) => {
                if (next === 'chatgpt' || next === 'api') onSelect(next)
              }}
            >
              <SelectTrigger
                ref={trigger}
                id="ai-mode"
                className="min-w-0 max-w-[26rem] flex-1"
                data-ai-mode
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="chatgpt" data-ai-mode-option="chatgpt">
                  {t(MODE_TITLE.chatgpt)}
                </SelectItem>
                <SelectItem value="api" data-ai-mode-option="api">
                  {t(MODE_TITLE.api)}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        {note && (
          <div className="mt-2">
            <NoteLine note={note} />
          </div>
        )}
        <AlertDialog
          open={pendingMode !== null}
          onOpenChange={(open) => {
            if (!open) onCancel()
          }}
        >
          <AlertDialogContent
            data-ai-confirm-mode-dialog
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              if (trigger.current?.disabled) restoreTriggerFocus.current = true
              else trigger.current?.focus()
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>{t('aiSwitchModeTitle')}</AlertDialogTitle>
              <AlertDialogDescription>{t('aiSwitchModeDescription')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-ai-cancel-mode>{t('cancel')}</AlertDialogCancel>
              <AlertDialogAction
                data-ai-confirm-mode
                onClick={() => {
                  if (pendingMode) onSelect(pendingMode, true)
                }}
              >
                {t('aiSwitchModeConfirm')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  )
}

function CurrentModeDot() {
  const { t } = useI18n()
  return (
    <>
      <span aria-hidden="true" className="size-2 rounded-full bg-green-600" data-ai-current-mode />
      <span className="sr-only">{t('aiCurrentMode')}</span>
    </>
  )
}

// 0118: changes that can be undone run without asking (off unless switched on).
function AutoApplyCard({ status, onChange }: { status: Status; onChange(): Promise<void> }) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  async function change(on: boolean): Promise<void> {
    setBusy(true)
    setFailed(false)
    const result = await window.ai.setAutoApply(on).catch(() => null)
    if (!result?.ok) setFailed(true)
    await onChange()
    setBusy(false)
  }
  return (
    <Card>
      <CardContent className="space-y-2">
        <div className="flex items-start gap-3">
          <Checkbox
            id="ai-auto-apply"
            checked={status.autoApply}
            disabled={busy}
            onCheckedChange={(checked) => void change(checked === true)}
            data-ai-auto-apply
          />
          <div className="space-y-1">
            <Label htmlFor="ai-auto-apply">{t('aiAutoApplyTitle')}</Label>
            <p className="text-xs text-muted-foreground">{t('aiAutoApplyDescription')}</p>
          </div>
        </div>
        {failed && <Alert variant="destructive">{t('aiErrorFailed')}</Alert>}
      </CardContent>
    </Card>
  )
}

type ChatgptRegistration = Status['chatgpt']['registrations'][number]

function ChatgptCard({
  status,
  changingMode,
  onActivity,
  onChange,
  onOpenConnectionPicker
}: {
  status: Status
  changingMode: boolean
  onActivity: ConnectionActivity
  onChange(notify?: boolean): Promise<void>
  onOpenConnectionPicker?(): void
}) {
  const { t } = useI18n()
  const { chatgpt } = status
  const selected = status.mode === 'chatgpt'
  const { busy, note, run } = useAction(onChange, onActivity)
  const [opening, setOpening] = useState<string | null>(null)
  const [confirmation, setConfirmation] = useState<{
    entry: ChatgptRegistration
    action: 'signOut' | 'forget'
  } | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const confirmationTrigger = useRef<HTMLButtonElement>(null)
  const signingIn = opening !== null || chatgpt.signingIn
  const disabled =
    !selected || changingMode || busy || signingIn || !status.encryption || !!chatgpt.unreadable

  useEffect(() => {
    if (!signingIn) return
    const timer = setInterval(() => void onChange(false), 350)
    return () => clearInterval(timer)
  }, [signingIn, onChange])

  function identity(entry: ChatgptRegistration) {
    const local = t('aiChatgptRegistration', { count: entry.number })
    if (!entry.email) return local
    const email = entry.email.toLowerCase()
    const repeated = chatgpt.registrations.some(
      (peer) => peer.id !== entry.id && peer.email?.toLowerCase() === email
    )
    return repeated ? `${entry.email} · ${local}` : entry.email
  }

  async function signIn(entry?: ChatgptRegistration, enablePlan = false) {
    if (disabled) return
    setOpening(entry?.id ?? 'new')
    try {
      await run(() =>
        window.ai.signIn(entry ? { registrationId: entry.id, enablePlan } : { otherAccount: true })
      )
    } finally {
      setOpening(null)
    }
  }

  function cancelLogin() {
    return (
      <Button
        size="sm"
        variant="outline"
        disabled={!selected || changingMode || !chatgpt.signingIn}
        onClick={() => void window.ai.cancelSignIn()}
        data-ai-cancel
      >
        <Spinner aria-hidden="true" />
        {t('aiCancelSignIn')}
      </Button>
    )
  }

  return (
    <Card
      className={cn(!selected && 'bg-muted/30 text-muted-foreground')}
      data-ai-chatgpt
      data-ai-mode-active={selected}
      data-ai-current-registration={chatgpt.registrationId ?? undefined}
    >
      <CardContent className="space-y-3">
        <h2 ref={heading} tabIndex={-1} className="flex items-center gap-2 text-sm font-semibold">
          {t(MODE_TITLE.chatgpt)}
          {selected && <CurrentModeDot />}
        </h2>
        {chatgpt.registrations.length > 0 && (
          <ul className="divide-y">
            {chatgpt.registrations.map((entry) => {
              const label = identity(entry)
              const nameId = `chatgpt-account-${entry.number}`
              const blocked =
                entry.signedIn && (!entry.planUsage || !entry.planAvailable)
                  ? planBlock(entry)
                  : null
              return (
                <li
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2"
                  data-ai-account-row={entry.number}
                  data-signed-in={entry.signedIn}
                >
                  <div className="min-w-0 flex-1 basis-40 text-sm">
                    <p id={nameId} className="font-medium break-words">
                      {label}
                    </p>
                    {/* Spec C2: a rejected registration, in error style. */}
                    {entry.clientInvalid && (
                      <p className="text-xs text-destructive" data-ai-client-invalid>
                        {t('aiErrorClientConfiguration')}
                      </p>
                    )}
                    {blocked && (
                      <p
                        className="text-xs text-muted-foreground"
                        data-ai-plan-reason={blocked.reason}
                      >
                        {t(blocked.reason)}
                      </p>
                    )}
                    {entry.revocationUnconfirmed && !entry.signedIn && (
                      <p className="text-xs text-muted-foreground">
                        {t('aiChatgptRevocationUnconfirmed')}
                      </p>
                    )}
                  </div>
                  {/* ml-auto and justify-end keep the actions at the right edge also when they wrap
                      below the name. The main action and the switch form one unit that never wraps
                      apart; only Remove or the plan action may wrap, so Sign in and Sign out stay in
                      line in a narrow pane. */}
                  <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                    {opening !== entry.id &&
                      !entry.signOutRetry &&
                      (entry.signedIn ? (
                        // Spec C5: paused renewal resumes by itself; no sign-in offered.
                        blocked?.action && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={disabled}
                            aria-describedby={nameId}
                            data-ai-plan-action={blocked.action}
                            onClick={() => void signIn(entry, blocked.action === 'enable')}
                          >
                            {t(blocked.action === 'signIn' ? 'aiSignInAgain' : 'aiAllowPlan')}
                          </Button>
                        )
                      ) : (
                        // Remove sits left of Sign in, so Sign in and Sign out line up beside the switch.
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          disabled={disabled}
                          aria-describedby={nameId}
                          aria-label={t('aiChatgptForget')}
                          data-ai-forget-registration={entry.number}
                          onClick={(event) => {
                            confirmationTrigger.current = event.currentTarget
                            setConfirmation({ entry, action: 'forget' })
                          }}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      ))}
                    <div className="inline-flex shrink-0 items-center gap-2">
                      {opening === entry.id ? (
                        cancelLogin()
                      ) : entry.signOutRetry ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={disabled}
                          aria-describedby={nameId}
                          onClick={() => void run(() => window.ai.signOut(entry.id))}
                        >
                          {t('aiChatgptRetrySignOut')}
                        </Button>
                      ) : entry.signedIn ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={disabled}
                          aria-describedby={nameId}
                          className={SIGN_BUTTON_WIDTH}
                          data-width-label={t('aiChatgptSignIn')}
                          data-ai-sign-out={entry.number}
                          onClick={(event) => {
                            confirmationTrigger.current = event.currentTarget
                            setConfirmation({ entry, action: 'signOut' })
                          }}
                        >
                          {t('aiSignOut')}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={disabled || entry.clientInvalid}
                          aria-describedby={nameId}
                          className={SIGN_BUTTON_WIDTH}
                          data-width-label={t('aiSignOut')}
                          data-ai-sign-in={entry.number}
                          onClick={() => void signIn(entry)}
                        >
                          {t('aiChatgptSignIn')}
                        </Button>
                      )}
                      <Switch
                        className={CONNECTION_SWITCH}
                        checked={entry.enabled}
                        disabled={disabled || !entry.signedIn}
                        aria-describedby={nameId}
                        aria-label={t('aiChatgptUseAccount')}
                        data-ai-account-enabled={entry.number}
                        onCheckedChange={(enabled) =>
                          void run(() => window.ai.setChatgptEnabled(entry.id, enabled))
                        }
                      />
                      <span aria-hidden="true" className="w-6 text-xs text-muted-foreground">
                        {entry.enabled ? 'On' : 'Off'}
                      </span>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          {opening === 'new' ? (
            cancelLogin()
          ) : (
            <Button
              size="sm"
              variant={chatgpt.registrations.length ? 'outline' : 'default'}
              disabled={disabled || !chatgpt.canAdd}
              onClick={() => void signIn()}
              data-ai-add-account
              data-ai-sign-in={chatgpt.registrations.length ? undefined : 'new'}
            >
              {chatgpt.registrations.length ? t('aiChatgptAdd') : 'Continue with ChatGPT'}
            </Button>
          )}
          {!chatgpt.canAdd && !chatgpt.unreadable && (
            <p role="status" className="text-sm">
              {t('aiAccountLimit', { count: chatgpt.registrations.length })}
            </p>
          )}
          {onOpenConnectionPicker && chatgpt.registrations.some((entry) => entry.enabled) && (
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={onOpenConnectionPicker}
              data-ai-open-account-picker
            >
              {t('aiOtherAccount')}
            </Button>
          )}
        </div>
        {chatgpt.unreadable && (
          <Alert variant="destructive" className="flex flex-wrap items-center gap-2">
            <span className="flex-1 text-sm">{t('aiChatgptUnreadable')}</span>
            <Button
              size="sm"
              variant="outline"
              disabled={!selected || changingMode || busy}
              onClick={() => void onChange()}
            >
              {t('aiChatgptReloadStatus')}
            </Button>
          </Alert>
        )}
        <NoteLine note={note} />
        <AlertDialog
          open={selected && !changingMode && confirmation !== null}
          onOpenChange={(open) => {
            if (!open) setConfirmation(null)
          }}
        >
          <AlertDialogContent
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              const trigger = confirmationTrigger.current
              if (trigger?.isConnected && !trigger.disabled) trigger.focus()
              else heading.current?.focus()
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t(
                  confirmation?.action === 'signOut' ? 'aiChatgptSignOutTitle' : 'aiChatgptForget'
                )}
              </AlertDialogTitle>
              <AlertDialogDescription className="break-words">
                <span className="mb-1 block font-medium">
                  {confirmation && identity(confirmation.entry)}
                </span>
                {t(
                  confirmation?.action === 'signOut'
                    ? 'aiChatgptSignOutExplain'
                    : 'aiChatgptForgetExplain'
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-ai-cancel-account-action>
                {t('speakingCancel')}
              </AlertDialogCancel>
              <AlertDialogAction
                data-ai-confirm-account-action
                onClick={() => {
                  if (disabled || !confirmation) return
                  const { action, entry } = confirmation
                  void run(() =>
                    action === 'signOut'
                      ? window.ai.signOut(entry.id)
                      : window.ai.forgetChatgpt(entry.id)
                  )
                }}
              >
                {t(confirmation?.action === 'signOut' ? 'aiSignOut' : 'aiChatgptForget')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  )
}

function ApiCard({
  status,
  changingMode,
  onActivity,
  onChange,
  onOpenConnectionPicker
}: {
  status: Status
  changingMode: boolean
  onActivity: ConnectionActivity
  onChange(notify?: boolean): Promise<void>
  onOpenConnectionPicker?(): void
}) {
  const { t } = useI18n()
  const selected = status.mode === 'api'
  return (
    <Card
      className={cn(!selected && 'bg-muted/30 text-muted-foreground')}
      data-ai-api
      data-ai-mode-active={selected}
    >
      <CardContent className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          {t(MODE_TITLE.api)}
          {selected && <CurrentModeDot />}
        </h2>
        <ul className="@container divide-y rounded-lg border">
          {AI_PROVIDERS.map((provider) => (
            <ProviderRow
              key={provider}
              provider={provider}
              status={status}
              changingMode={changingMode}
              onActivity={onActivity}
              onChange={onChange}
            />
          ))}
        </ul>
        {onOpenConnectionPicker &&
          AI_PROVIDERS.some((provider) => status.api.providers[provider].enabled) && (
            <Button
              size="sm"
              variant="outline"
              disabled={!selected || changingMode}
              onClick={onOpenConnectionPicker}
              data-ai-open-provider-picker
            >
              {t('aiApiSwitchProvider')}
            </Button>
          )}
      </CardContent>
    </Card>
  )
}

function ProviderRow({
  provider,
  status,
  changingMode,
  onActivity,
  onChange
}: {
  provider: AiProvider
  status: Status
  changingMode: boolean
  onActivity: ConnectionActivity
  onChange(notify?: boolean): Promise<void>
}) {
  const { t } = useI18n()
  const inputId = useId()
  const input = useRef<HTMLInputElement>(null)
  const focusInputAfterConfirmation = useRef(false)
  const nameId = useId()
  const info = status.api.providers[provider]
  const [key, setKey] = useState('')
  const { busy, note, setNote, run } = useAction(onChange, onActivity)
  const selected = status.mode === 'api'
  const disabled = !selected || changingMode || busy
  const dirty = key.length > 0
  const canSave = !disabled && !!key.trim() && status.encryption
  const canCheck = !disabled && !dirty && info.configured && status.encryption
  return (
    <li data-ai-api-row={provider} data-configured={info.configured} className="px-3 py-2">
      <form
        className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 @min-[28rem]:grid-cols-[6rem_minmax(0,1fr)_auto]"
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault()
          if (!canSave) return
          void run(async () => {
            const result = await window.ai.saveKey(provider, key)
            if (result.ok) setKey('')
            return result
          }, 'speechSaved')
        }}
      >
        <Label id={nameId} htmlFor={inputId} className="text-sm font-medium">
          {t(AI_PROVIDER_NAME[provider])}
        </Label>
        <div className="relative min-w-0">
          <Input
            ref={input}
            id={inputId}
            className={info.configured ? 'h-8 pr-9' : 'h-8'}
            type="password"
            autoComplete="off"
            spellCheck={false}
            disabled={!selected || changingMode}
            readOnly={busy}
            value={selected ? key : ''}
            placeholder={info.configured ? '****' : undefined}
            onChange={(event) => {
              setKey(event.target.value)
              setNote(null)
            }}
            data-ai-key={provider}
          />
          <AlertDialog>
            {info.configured && (
              <AlertDialogTrigger asChild>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  className="absolute inset-y-0 right-1 my-auto text-muted-foreground"
                  disabled={disabled || dirty}
                  aria-describedby={nameId}
                  aria-label={t('speechRemove')}
                  title={t('speechRemove')}
                  data-ai-remove={provider}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </AlertDialogTrigger>
            )}
            <AlertDialogContent
              onCloseAutoFocus={(event) => {
                if (!focusInputAfterConfirmation.current) return
                event.preventDefault()
                focusInputAfterConfirmation.current = false
                input.current?.focus()
              }}
            >
              <AlertDialogHeader>
                <AlertDialogTitle>{t('aiApiRemoveKeyTitle')}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t('aiApiRemoveKeyDescription', { service: t(AI_PROVIDER_NAME[provider]) })}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel type="button" data-ai-cancel-remove-key={provider}>
                  {t('cancel')}
                </AlertDialogCancel>
                <AlertDialogAction
                  type="button"
                  className={buttonVariants({ variant: 'destructive' })}
                  data-ai-confirm-remove-key={provider}
                  disabled={disabled || dirty}
                  onClick={() => {
                    if (disabled || dirty) return
                    focusInputAfterConfirmation.current = true
                    void run(() => window.ai.clearKey(provider), 'speechRemoved')
                  }}
                >
                  {t('speechRemove')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
        <div className="col-span-full flex flex-wrap items-center justify-end gap-2 @min-[28rem]:col-span-1">
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={!canSave}
            aria-describedby={nameId}
            data-ai-save={provider}
          >
            {t('speechSave')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!canCheck}
            aria-describedby={nameId}
            aria-label={t('aiCheckConnection')}
            data-ai-check={provider}
            onClick={() =>
              void run(
                async () => {
                  const result = await window.ai.models(provider)
                  return result.ok && !result.models.length
                    ? { ok: false, code: 'no_compatible_models' }
                    : result
                },
                'aiCheckOk',
                false
              )
            }
          >
            {t('aiApiCheck')}
          </Button>
          <div className="ml-1 inline-flex shrink-0 items-center gap-2">
            <Switch
              className={CONNECTION_SWITCH}
              checked={info.enabled}
              disabled={disabled || !info.configured}
              aria-describedby={nameId}
              aria-label={t('aiApiEnable')}
              data-ai-api-enabled={provider}
              onCheckedChange={(enabled) =>
                void run(() => window.ai.setApiEnabled(provider, enabled))
              }
            />
            <span aria-hidden="true" className="w-6 text-xs text-muted-foreground">
              {info.enabled ? 'On' : 'Off'}
            </span>
          </div>
        </div>
        {note && (
          <div className="col-span-full">
            <NoteLine note={note} />
          </div>
        )}
      </form>
    </li>
  )
}
