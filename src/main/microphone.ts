// Microphone access for speaking practice (0089; user agreed 2026-11-14). Every
// other permission stays refused. The microphone is allowed only when:
// - the request comes from the main window's own page (not a frame inside it,
//   such as a dictionary entry);
// - it asks for audio only (no camera, no screen);
// - the page armed it just before, which it does only when the user presses
//   "Record". Each arming lets exactly one request through within 10 seconds.
// Plain Node so it can be tested without Electron.

export const ARM_WINDOW_MS = 10_000

export interface MicrophoneRequest {
  readonly fromMainWindow: boolean
  readonly permission: string
  readonly isMainFrame: boolean
  readonly mediaTypes: readonly string[]
}

export function createMicrophoneGate(now: () => number = Date.now) {
  let armedUntil = 0
  return {
    arm(): void {
      armedUntil = now() + ARM_WINDOW_MS
    },
    allows(request: MicrophoneRequest): boolean {
      const allowed =
        request.fromMainWindow &&
        request.permission === 'media' &&
        request.isMainFrame &&
        request.mediaTypes.length > 0 &&
        request.mediaTypes.every((type) => type === 'audio') &&
        now() < armedUntil
      if (allowed) armedUntil = 0
      return allowed
    }
  }
}
