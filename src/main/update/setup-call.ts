const calls = ['install', 'updated', 'uninstall', 'obsolete'] as const

// How the setup, the repair and the removal call the program (Squirrel). --squirrel-firstrun is
// an ordinary start.
export function setupCall(argv: readonly string[]): (typeof calls)[number] | null {
  return calls.find((call) => argv.includes('--squirrel-' + call)) ?? null
}
