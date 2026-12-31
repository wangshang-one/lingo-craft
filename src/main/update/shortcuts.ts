import { app, shell } from 'electron'
import { lstatSync, realpathSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { programOf } from './folders'

export interface ShortcutParts {
  starter: string // <program>\<executable>; both shortcuts lead to it
  folders: readonly string[] // in the program: the desktop and Programs of the start menu
}

// Windows writes the long names of a path into a shortcut, whichever it was given (KOBAYA~1).
function realPath(file: string): string {
  try {
    return realpathSync.native(file)
  } catch {
    return path.resolve(file)
  }
}

function leadsTo(starter: string, link: string): boolean {
  try {
    return path.relative(realPath(shell.readShortcutLink(link).target), realPath(starter)) === ''
  } catch {
    return false // what cannot be read is not ours
  }
}

// Whatever else has the name stays as it is, and is no failure.
export function setShortcuts(what: 'make' | 'remove', { starter, folders }: ShortcutParts): void {
  const failures: unknown[] = []
  for (const folder of folders)
    try {
      const link = path.join(folder, 'Lingo Craft.lnk')
      // The disk says whether the name is free: a shortcut that cannot be read is there too.
      const there = lstatSync(link, { throwIfNoEntry: false })
      if (there ? !there.isFile() || !leadsTo(starter, link) : what === 'remove') continue
      if (what === 'remove') unlinkSync(link)
      else if (
        !shell.writeShortcutLink(link, 'create', {
          target: starter,
          cwd: path.dirname(starter),
          description: 'Lingo Craft'
        })
      )
        throw new Error('Windows has not written ' + link)
    } catch (error) {
      failures.push(error)
    }
  if (failures.length)
    throw new AggregateError(failures, 'Not every shortcut could be set: ' + what)
}

// A program that is not installed touches none.
export async function shortcuts(what: 'make' | 'remove'): Promise<void> {
  const program = programOf(process.execPath)
  if (!program) return
  setShortcuts(what, {
    starter: path.join(program, path.basename(process.execPath)),
    folders: [
      app.getPath('desktop'),
      path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')
    ]
  })
}
