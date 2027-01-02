import assert from 'node:assert/strict'
import { unlink } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { restartWith } from '../src/main/update/restart'
import { executable, installedIn, inTemp, running } from './update-fixture'

for (const layout of ['installed', 'no Update.exe', 'no starter', 'development'] as const) {
  test('U2 folder restart chooses the executable for ' + layout, () =>
    inTemp(async (root) => {
      const program = await installedIn(root)
      if (layout === 'no Update.exe') await unlink(path.join(program, 'Update.exe'))
      if (layout === 'no starter') await unlink(path.join(program, executable))
      const file =
        layout === 'development'
          ? process.execPath
          : path.join(program, 'app-' + running, executable)
      const kept = [
        'preview entry',
        '--user-data-dir=' + path.join(root, 'trial profile'),
        '--folder-parent-like=keep',
        'a file name'
      ]
      const argv = [file, kept[0], '--folder-parent=80', ...kept.slice(1), '--folder-parent=81']
      assert.deepEqual(restartWith(file, argv, 12345), {
        execPath: layout === 'installed' ? path.join(program, executable) : file,
        args: [...kept, '--folder-parent=12345']
      })
    })
  )
}
