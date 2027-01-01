import type { LibrarySettings, SettingKey, SetSettingResult } from '../../shared/contracts/settings'
import { SPEECH_LANGUAGES, SPEECH_PROVIDERS } from '../../shared/contracts/speech'
import { isKind } from '../modules/review'
import { isLanguage, isVoice } from '../modules/speech'
import type { DatabaseEngine } from './connection'

const checks = new Map<SettingKey, (value: unknown) => boolean>([
  ['reading.language', isLanguage],
  ['review.kind', isKind]
])
for (const provider of SPEECH_PROVIDERS)
  for (const language of SPEECH_LANGUAGES)
    checks.set(`speech.voice.${provider}.${language}`, (value) =>
      isVoice(provider, language, value)
    )

export function createSettingsStore(
  engine: DatabaseEngine,
  options: { now(): Date; newId(): string }
) {
  function all(): LibrarySettings {
    return engine.transaction((db) => {
      const query = db.prepare('SELECT value_json FROM library_settings WHERE id=? AND deleted=0')
      const values: Record<string, string> = {}
      for (const [key, accepts] of checks) {
        const row = query.get(key)
        if (!row) continue
        const value = JSON.parse(String(row.value_json))
        if (accepts(value)) values[key] = value
      }
      return values
    })
  }

  function read<K extends SettingKey>(key: K): LibrarySettings[K] {
    return checks.has(key) ? all()[key] : undefined
  }

  function set(key: unknown, value: unknown): SetSettingResult {
    if (typeof key !== 'string' || !checks.get(key as SettingKey)?.(value))
      return { ok: false, code: 'invalid_request' }
    try {
      engine.transaction((db) => {
        db.prepare(
          `INSERT INTO library_settings (id,value_json,change_id,dirty,device_id,updated_at,format_version)
          VALUES(?,?,?,1,?,?,1) ON CONFLICT(id) DO UPDATE SET value_json=excluded.value_json,
          change_id=excluded.change_id, dirty=1, deleted=0, device_id=excluded.device_id, updated_at=excluded.updated_at`
        ).run(
          key,
          JSON.stringify(value),
          options.newId(),
          engine.status.deviceId,
          options.now().toISOString()
        )
      })
      return { ok: true }
    } catch {
      return { ok: false, code: 'failed' }
    }
  }
  return { all, read, set }
}
