import { profileFolder } from './profile'
import { setupCall } from './update/setup-call'

export interface StartParts {
  argv: readonly string[]
  appData: string
  shortcuts(what: 'make' | 'remove'): Promise<void> // nothing outside an installed program
  useProfile(folder: string): void // makes the folder and sets both paths; throws when they do not read back as it
  claim(): boolean // the lock of the single instance
  desktop(): Promise<void>
  exit(code: number): void
}

// The order of a start. A call of the setup touches neither the profile nor the lock. Up to the
// lock nothing waits: Electron takes both paths only before it is ready.
export async function start(parts: StartParts): Promise<void> {
  const call = setupCall(parts.argv)
  try {
    if (call) {
      if (call !== 'obsolete') await parts.shortcuts(call === 'uninstall' ? 'remove' : 'make')
      return parts.exit(0)
    }
    parts.useProfile(profileFolder(parts.argv, parts.appData))
    // A second launch hands focus to the running app and exits (0075 single writer).
    if (!parts.claim()) return parts.exit(0)
    await parts.desktop()
  } catch (error) {
    console.error(call ? 'The call of the setup has failed' : 'Desktop startup failed', error)
    parts.exit(1)
  }
}
