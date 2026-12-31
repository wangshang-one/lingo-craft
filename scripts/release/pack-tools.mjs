import { open } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

async function assertWindowsX64(executable) {
  const file = await open(executable, 'r')
  try {
    const dos = Buffer.alloc(64)
    await file.read(dos, 0, dos.length, 0)
    const pe = Buffer.alloc(6)
    await file.read(pe, 0, pe.length, dos.readUInt32LE(60))
    if (
      dos.toString('ascii', 0, 2) !== 'MZ' ||
      pe.readUInt32LE(0) !== 0x4550 ||
      pe.readUInt16LE(4) !== 0x8664
    )
      throw new Error(`The installed Electron executable is not Windows x64: ${executable}`)
  } finally {
    await file.close()
  }
}

// The caller starts a fresh Node process for each tool, with its temp and
// cache directories inside the release folder. The tools await their children.
const [operation, settings] = process.argv.slice(2)
const options = JSON.parse(settings)
if (operation === 'builder') {
  const { Arch, build, Platform } = await import('electron-builder')
  const require = createRequire(import.meta.url)
  const electronDist = path.join(path.dirname(require.resolve('electron/package.json')), 'dist')
  await assertWindowsX64(path.join(electronDist, 'electron.exe'))
  await build({
    projectDir: options.project,
    targets: Platform.WINDOWS.createTarget('dir', Arch.x64),
    publish: 'never',
    config: {
      directories: { output: options.output },
      electronDist,
      buildNumber: '0',
      extraMetadata: options.metadata
    }
  })
} else if (operation === 'installer') {
  const { createWindowsInstaller } = await import('electron-winstaller')
  await createWindowsInstaller(options)
} else {
  throw new Error(`Unknown packing tool: ${operation}`)
}
