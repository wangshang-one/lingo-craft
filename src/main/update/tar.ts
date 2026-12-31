import { spawn } from 'node:child_process'
import path from 'node:path'
import { Failure } from './failure'

export function unpackWithTar(archive: string, folder: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const windows = process.env.SystemRoot
    if (!windows) throw new Failure('disk')
    const tar = spawn(
      path.join(windows, 'System32', 'tar.exe'),
      ['-x', '-f', archive, '-C', folder],
      { signal, windowsHide: true, stdio: 'ignore' }
    )
    // It could not be started, or the signal has ended it.
    tar.on('error', (error) => reject(new Failure('disk', error)))
    tar.on('close', (code) => (code === 0 ? resolve() : reject(new Failure('damaged'))))
  })
}
