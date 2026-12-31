import path from 'node:path'

const given = '--user-data-dir='

// The folder of the profile. The switch is Chromium's own, whose last one counts; the tests on a
// computer with a real profile start the program only with it.
export function profileFolder(argv: readonly string[], appData: string): string {
  const folder = argv
    .filter((arg) => arg.startsWith(given))
    .at(-1)
    ?.slice(given.length)
  return folder && path.isAbsolute(folder)
    ? path.resolve(folder)
    : path.join(appData, 'lingo-craft')
}
