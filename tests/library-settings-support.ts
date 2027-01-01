import assert from 'node:assert/strict'
import type {
  LibrarySettings,
  SettingKey,
  SetSettingResult
} from '../src/shared/contracts/settings'
import type { Computer } from './folder-support'

type Settings = {
  read<K extends SettingKey>(key: K): LibrarySettings[K] | Promise<LibrarySettings[K]>
  set(key: unknown, value: unknown): SetSettingResult | Promise<SetSettingResult>
}

export function settingsOf(computer: Computer): Settings {
  // The settings store will be supplied by the implementation. Load it inside the
  // cases that need it so an absent module does not prevent the suite from loading.
  const { createSettingsStore } = require('../src/main/database/settings') as {
    createSettingsStore(
      engine: Computer['engine'],
      options: { now: Computer['now']; newId: Computer['world']['newId'] }
    ): Settings
  }
  return createSettingsStore(computer.engine, { now: computer.now, newId: computer.world.newId })
}

export async function chooseSetting<K extends SettingKey>(
  computer: Computer,
  key: K,
  value: NonNullable<LibrarySettings[K]>
) {
  computer.world.tick()
  assert.deepEqual(await settingsOf(computer).set(key, value), { ok: true })
}
