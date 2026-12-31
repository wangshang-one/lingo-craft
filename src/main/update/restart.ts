import path from 'node:path'
import { programOf } from './folders'

// What app.relaunch gets. The starter of the installed program takes the highest version, so that
// a restart uses an update that is ready; the running file would only start itself again.
export function restartWith(
  executable: string,
  argv: readonly string[],
  pid: number
): { execPath: string; args: string[] } {
  const program = programOf(executable)
  return {
    execPath: program ? path.join(program, path.basename(executable)) : executable,
    args: [
      ...argv.slice(1).filter((arg) => !arg.startsWith('--folder-parent=')),
      '--folder-parent=' + pid
    ]
  }
}
