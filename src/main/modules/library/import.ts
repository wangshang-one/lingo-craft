import { constants } from 'node:fs'
import { copyFile, mkdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { mediaKind } from './scanner'

// 0081: files chosen from outside the source folder are copied into this subfolder.
export const IMPORT_FOLDER = '导入的资料'

export interface ImportOutcome {
  // Paths relative to the source folder, '/'-separated, ready to register.
  readonly imported: readonly string[]
  readonly unsupported: readonly string[]
}

// Copies files into <root>/导入的资料 without ever overwriting: a name already in
// use gets " (2)", " (3)", ... The originals are left exactly where they were.
// A file that is already inside the source folder is not copied, only returned.
// Only a refused copy check returns null. Earlier copies stay on disk unregistered.
export function importIntoFolder(root: string, sources: readonly string[]): Promise<ImportOutcome>
export function importIntoFolder(
  root: string,
  sources: readonly string[],
  check: () => Promise<boolean>,
  onCopied?: (relativePath: string) => void
): Promise<ImportOutcome | null>
export async function importIntoFolder(
  root: string,
  sources: readonly string[],
  check?: () => Promise<boolean>,
  onCopied?: (relativePath: string) => void
): Promise<ImportOutcome | null> {
  const folder = await realpath(root)
  const prefix = path.join(folder, path.sep)
  const target = path.join(folder, IMPORT_FOLDER)
  const imported: string[] = []
  const unsupported: string[] = []
  const relative = (file: string) => path.relative(folder, file).split(path.sep).join('/')
  for (const source of sources) {
    if (!mediaKind(source)) {
      unsupported.push(path.basename(source))
      continue
    }
    const real = await realpath(source)
    if (real.startsWith(prefix)) {
      if (
        relative(real)
          .split('/')
          .some((segment) => segment.toLowerCase() === 'lingo craft')
      )
        unsupported.push(path.basename(real))
      else imported.push(relative(real))
      continue
    }
    if (check && !(await check())) return null
    await mkdir(target, { recursive: true })
    const copyName = path.basename(real).normalize('NFC')
    const extension = path.extname(copyName)
    const stem = path.basename(copyName, extension)
    for (let attempt = 1; ; attempt++) {
      const name = attempt === 1 ? `${stem}${extension}` : `${stem} (${attempt})${extension}`
      const destination = path.join(target, name)
      try {
        if (check && !(await check())) return null
        await copyFile(real, destination, constants.COPYFILE_EXCL)
        const copied = relative(destination)
        imported.push(copied)
        onCopied?.(copied)
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= 1000) throw error
      }
    }
  }
  return { imported, unsupported }
}
