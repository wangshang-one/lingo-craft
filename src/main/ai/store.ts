import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { isAnthropicKey, isApiKey, isGeminiKey, isHostId, isIssuedClientId } from '../modules/ai'
import {
  AI_PROVIDERS,
  type AiChoice,
  type AiMode,
  type AiProvider
} from '../../shared/contracts/ai'
import { object, readJson as readJsonFile, serialQueue, writeAtomic } from '../json-file'
import type { Cipher } from '../speech/store'

const readJson = (file: string) => readJsonFile(file, true)

// AI files on this computer (0091, 0093), all under <userData>/ai:
// - credentials.json: the ChatGPT registrations and one API key per service, each
//   encrypted by the operating system (safeStorage). Never synced, logged or sent
//   to the page.
// - settings.json: not secret — this computer's host ID (urn:uuid, made once),
//   the mode, the chosen model and effort for API
//   mode and the API service in use.
// Settings written by 0091 ("connection", "model", "apiKey") are read as before.

export interface ChatgptTokens {
  readonly accessToken: string | null
  readonly refreshToken: string | null
  readonly idToken: string | null
  // Milliseconds since 1970.
  readonly expiresAt: number
  readonly earliestRefreshAt: number | null
  readonly nonce: string
  readonly authenticationTime: number | null
  readonly scopes: readonly string[]
  readonly savedAt: string
}

export interface ChatgptAccount {
  readonly clientId: string
  readonly subject: string
  readonly email: string | null
}

export interface ChatgptRecord {
  readonly account: ChatgptAccount | null
  readonly tokens: ChatgptTokens | null
  readonly refreshUncertain: boolean
  readonly clientInvalid?: boolean
  readonly revocationUnconfirmed: boolean
}

export interface ChatgptRegistration extends ChatgptRecord {
  readonly id: string
  readonly number: number
  readonly clientId: string
  readonly choice: AiChoice
  readonly enabled: boolean
}

export interface ChatgptRegistrations {
  readonly activeId: string | null
  readonly registrations: readonly ChatgptRegistration[]
  readonly hasSelected: boolean
}

const CHATGPT_RECORD = 'chatgpt.session'
export const CHATGPT_REGISTRATION_LIMIT = 16
export const registrationId = (clientId: string): string =>
  createHash('sha256').update(clientId).digest('hex').slice(0, 32)
const emptyChoice: AiChoice = { model: null, effort: null }
export const activeRegistration = (saved: ChatgptRegistrations): ChatgptRegistration | null =>
  saved.registrations.find((record) => record.id === saved.activeId) ?? null

function readAccount(value: unknown): ChatgptAccount | null {
  const account = object(value)
  if (!isIssuedClientId(account.clientId) || typeof account.subject !== 'string') return null
  return {
    clientId: account.clientId,
    subject: account.subject,
    email: typeof account.email === 'string' ? account.email : null
  }
}

function readChatgptRecord(value: unknown): ChatgptRecord {
  const record = object(value)
  const account = readAccount(record.account)
  const tokens = object(record.tokens)
  if (
    (record.account !== null && !account) ||
    typeof record.refreshUncertain !== 'boolean' ||
    typeof record.revocationUnconfirmed !== 'boolean'
  )
    throw new Error('Invalid ChatGPT session record')
  if (record.tokens === null)
    return {
      account,
      tokens: null,
      refreshUncertain: false,
      revocationUnconfirmed: record.revocationUnconfirmed,
      ...(record.clientInvalid === true ? { clientInvalid: true } : {})
    }
  if (
    !account ||
    (tokens.accessToken !== null && typeof tokens.accessToken !== 'string') ||
    (tokens.refreshToken !== null && typeof tokens.refreshToken !== 'string') ||
    typeof tokens.idToken !== 'string' ||
    typeof tokens.nonce !== 'string' ||
    typeof tokens.expiresAt !== 'number' ||
    (tokens.earliestRefreshAt !== null && typeof tokens.earliestRefreshAt !== 'number') ||
    (tokens.authenticationTime !== null && typeof tokens.authenticationTime !== 'number') ||
    !Array.isArray(tokens.scopes) ||
    !tokens.scopes.every((scope) => typeof scope === 'string') ||
    typeof tokens.savedAt !== 'string'
  )
    throw new Error('Invalid ChatGPT tokens')
  return {
    account,
    tokens: {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      idToken: tokens.idToken,
      expiresAt: tokens.expiresAt,
      earliestRefreshAt: tokens.earliestRefreshAt,
      nonce: tokens.nonce,
      authenticationTime: tokens.authenticationTime,
      scopes: tokens.scopes,
      savedAt: tokens.savedAt
    },
    refreshUncertain: record.refreshUncertain,
    revocationUnconfirmed: record.revocationUnconfirmed
  }
}

const KEY_CHECK: Readonly<Record<AiProvider, (key: unknown) => key is string>> = {
  openai: isApiKey,
  anthropic: isAnthropicKey,
  gemini: isGeminiKey
}
export const isProviderKey = (provider: AiProvider, key: unknown): key is string =>
  KEY_CHECK[provider](key)

const choice = (value: unknown): AiChoice => {
  const entry = object(value)
  const model =
    typeof entry.model === 'string' && /^[\w.:-]{1,100}$/.test(entry.model) ? entry.model : null
  const effort =
    typeof entry.effort === 'string' && /^[a-z]{2,16}$/.test(entry.effort) ? entry.effort : null
  return { model, effort }
}

function readRegistrations(
  protectedValue: string | null,
  settings: Record<string, unknown>
): ChatgptRegistrations {
  const value = protectedValue === null ? null : object(JSON.parse(protectedValue))
  if (value && 'version' in value) {
    if (
      value.version !== 2 ||
      (value.activeId !== null && typeof value.activeId !== 'string') ||
      typeof value.hasSelected !== 'boolean' ||
      !Array.isArray(value.registrations) ||
      value.registrations.length > CHATGPT_REGISTRATION_LIMIT
    )
      throw new Error('Invalid ChatGPT registration list')
    const ids = new Set<string>()
    const numbers = new Set<number>()
    const registrations = value.registrations.map((item): ChatgptRegistration => {
      const saved = object(item)
      const record = readChatgptRecord(saved)
      const { clientId, id, number } = saved
      if (
        !isIssuedClientId(clientId) ||
        (record.account && record.account.clientId !== clientId) ||
        typeof id !== 'string' ||
        id !== registrationId(clientId) ||
        ids.has(id) ||
        typeof number !== 'number' ||
        !Number.isInteger(number) ||
        number < 1 ||
        number > CHATGPT_REGISTRATION_LIMIT ||
        numbers.has(number)
      )
        throw new Error('Invalid ChatGPT registration')
      ids.add(id)
      numbers.add(number)
      return {
        ...record,
        id,
        number,
        clientId,
        choice: choice(saved.choice),
        enabled: typeof saved.enabled === 'boolean' ? saved.enabled : true
      }
    })
    if (
      value.activeId !== null &&
      (!value.hasSelected || !registrations.some((record) => record.id === value.activeId))
    )
      throw new Error('Invalid active ChatGPT registration')
    return { activeId: value.activeId, hasSelected: value.hasSelected, registrations }
  }
  const record = value
    ? readChatgptRecord(value)
    : {
        // The old layout stored identity and tokens separately. Reuse only its issued client.
        account: readAccount(settings.account),
        tokens: null,
        refreshUncertain: false,
        revocationUnconfirmed: false
      }
  if (!record.account) return { activeId: null, hasSelected: false, registrations: [] }
  const clientId = record.account.clientId
  const id = registrationId(clientId)
  const previousChoice = settings.connection === 'chatgpt' ? { model: settings.model } : {}
  return {
    activeId: id,
    hasSelected: true,
    registrations: [
      {
        ...record,
        id,
        number: 1,
        clientId,
        enabled: true,
        choice: choice(settings.chatgpt ?? previousChoice)
      }
    ]
  }
}

export function createAiStore(directory: string, cipher: Cipher) {
  const credentialsFile = path.join(directory, 'credentials.json')
  const settingsFile = path.join(directory, 'settings.json')
  const serial = serialQueue()

  async function readSecret(name: string): Promise<string | null> {
    const value = (await readJson(credentialsFile))[name]
    if (typeof value !== 'string' || !(await cipher.available())) return null
    try {
      return await cipher.decrypt(Buffer.from(value, 'base64'))
    } catch {
      // Encrypted by another Windows user or computer: treated as not set up.
      return null
    }
  }
  const updateSettings = (change: (settings: Record<string, unknown>) => void) =>
    serial(async () => {
      const settings = await readJson(settingsFile)
      change(settings)
      await writeAtomic(settingsFile, JSON.stringify(settings))
    })
  // The 0091 file named the OpenAI key "apiKey".
  const keyNames = (provider: AiProvider) =>
    provider === 'openai' ? ['key.openai', 'apiKey'] : [`key.${provider}`]

  async function key(provider: AiProvider): Promise<string | null> {
    for (const name of keyNames(provider)) {
      const value = await readSecret(name)
      if (value !== null) return isProviderKey(provider, value) ? value : null
    }
    return null
  }

  async function readChatgpt(credentials: Record<string, unknown>): Promise<ChatgptRegistrations> {
    let protectedValue: string | null = null
    if (CHATGPT_RECORD in credentials) {
      const value = credentials[CHATGPT_RECORD]
      if (typeof value !== 'string' || !(await cipher.available()))
        throw new Error('Cannot decrypt the ChatGPT session')
      protectedValue = await cipher.decrypt(Buffer.from(value, 'base64'))
      if (!protectedValue) throw new Error('Cannot decrypt the ChatGPT session')
    }
    return readRegistrations(protectedValue, await readJson(settingsFile))
  }

  function preferences(saved: Record<string, unknown>) {
    // 0091: connection "chatgpt" | "api_key" and one model for it.
    const legacyApi = saved.connection === 'api_key'
    const mode: AiMode | null =
      saved.mode === 'chatgpt' || saved.mode === 'api'
        ? saved.mode
        : saved.connection === 'chatgpt'
          ? 'chatgpt'
          : legacyApi
            ? 'api'
            : null
    const legacyModel = typeof saved.model === 'string' ? { model: saved.model } : {}
    const api = object(saved.api)
    const provider = AI_PROVIDERS.includes(api.provider as AiProvider)
      ? (api.provider as AiProvider)
      : legacyApi
        ? 'openai'
        : null
    const choices = object(api.choices)
    const enabled = object(api.enabled)
    return {
      mode,
      chatgpt: choice(saved.chatgpt ?? (saved.connection === 'chatgpt' ? legacyModel : {})),
      api: {
        provider,
        hasSelected: api.hasSelected === true || provider !== null,
        enabled: {
          openai: enabled.openai !== false,
          anthropic: enabled.anthropic !== false,
          gemini: enabled.gemini !== false
        },
        choices: Object.fromEntries(
          AI_PROVIDERS.map((name) => [
            name,
            choice(choices[name] ?? (legacyApi && name === 'openai' ? legacyModel : {}))
          ])
        ) as Record<AiProvider, AiChoice>
      },
      // 0118: the assistant may run changes that can be undone without asking.
      autoApply: saved.autoApply === true
    }
  }

  const settings = async () => preferences(await readJson(settingsFile))

  // Moves 0091 fields into the current shape the first time anything is saved.
  const normalize = (target: Record<string, unknown>) => {
    const current = preferences(target)
    if (current.mode) target.mode = current.mode
    target.chatgpt = current.chatgpt
    target.api = current.api
    delete target.connection
    delete target.model
  }

  return {
    encryption: () => cipher.available(),
    // This computer's ext_agent_host_id: made once, then always the same.
    async hostId(): Promise<string> {
      const saved = (await readJson(settingsFile)).hostId
      if (isHostId(saved)) return saved
      const made = `urn:uuid:${randomUUID()}`
      await updateSettings((all) => {
        if (!isHostId(all.hostId)) all.hostId = made
      })
      const stored = (await readJson(settingsFile)).hostId
      return isHostId(stored) ? stored : made
    },
    settings,
    setMode: (mode: AiMode) =>
      updateSettings((all) => {
        normalize(all)
        all.mode = mode
      }),
    setChoice: (target: AiProvider, model: string | null, effort: string | null) =>
      updateSettings((all) => {
        normalize(all)
        const api = object(all.api)
        all.api = { ...api, choices: { ...object(api.choices), [target]: { model, effort } } }
      }),
    setProvider: (provider: AiProvider) =>
      serial(async () => {
        const all = await readJson(settingsFile)
        const { api } = preferences(all)
        if (!api.enabled[provider] || !(await key(provider))) return null
        if (api.provider === provider) return { previous: null }
        normalize(all)
        all.api = { ...api, provider, hasSelected: true }
        await writeAtomic(settingsFile, JSON.stringify(all))
        return { previous: api.provider }
      }),
    setApiEnabled: (provider: AiProvider, enabled: boolean) =>
      serial(async () => {
        const all = await readJson(settingsFile)
        const { api } = preferences(all)
        if (!(await key(provider))) return false
        if (api.enabled[provider] === enabled) return true
        const deselected = !enabled && api.provider === provider
        normalize(all)
        all.api = {
          ...api,
          provider: deselected ? null : api.provider,
          enabled: { ...api.enabled, [provider]: enabled }
        }
        await writeAtomic(settingsFile, JSON.stringify(all))
        return true
      }),
    setAutoApply: (on: boolean) =>
      updateSettings((all) => {
        all.autoApply = on
      }),
    chatgpt: () => serial(async () => readChatgpt(await readJson(credentialsFile))),
    updateChatgpt: (
      update: (saved: ChatgptRegistrations) => ChatgptRegistrations,
      beforeCommit?: () => void,
      afterCommit?: () => void,
      removeLegacyTokens = false
    ) =>
      serial(async () => {
        beforeCommit?.()
        const credentials = await readJson(credentialsFile)
        const saved = await readChatgpt(credentials)
        const next = update(saved)
        if (!(await cipher.available())) throw new Error('Encryption unavailable')
        credentials[CHATGPT_RECORD] = (
          await cipher.encrypt(JSON.stringify({ version: 2, ...next }))
        ).toString('base64')
        if (removeLegacyTokens) delete credentials.chatgpt
        await writeAtomic(credentialsFile, JSON.stringify(credentials), beforeCommit)
        afterCommit?.()
      }),
    key,
    // `noAccount`: no ChatGPT account is signed in. Then the first key saved
    // while no mode was ever chosen also saves API mode (spec C6).
    saveKey: (provider: AiProvider, value: string | null, noAccount = false) =>
      serial(async () => {
        const all = await readJson(settingsFile)
        const { api, mode } = preferences(all)
        const first = value !== null && !api.hasSelected && api.enabled[provider]
        const removedSelection = value === null && api.provider === provider
        const credentials = await readJson(credentialsFile)
        const names = keyNames(provider)
        for (const name of names) delete credentials[name]
        if (value !== null) {
          if (!(await cipher.available())) throw new Error('Encryption unavailable')
          credentials[names[0]] = (await cipher.encrypt(value)).toString('base64')
        }
        if (removedSelection) {
          // Clear the selection before removal so a retry cannot restore it.
          normalize(all)
          all.api = { ...api, provider: null, hasSelected: true }
          await writeAtomic(settingsFile, JSON.stringify(all))
        }
        await writeAtomic(credentialsFile, JSON.stringify(credentials))
        if (first) {
          normalize(all)
          all.api = { ...api, provider, hasSelected: true }
          if (noAccount && mode === null) all.mode = 'api'
          await writeAtomic(settingsFile, JSON.stringify(all))
        }
      })
  }
}

export type AiStore = ReturnType<typeof createAiStore>
