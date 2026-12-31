import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

test('workspace guard rejects misplaced files and invalid asset registrations', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lingo-craft-workspace-'))
  try {
    const assets = path.join(root, 'src/renderer/src/assets')
    await mkdir(assets, { recursive: true })
    await mkdir(path.join(root, 'scripts'))
    await mkdir(path.join(root, 'config'))
    await copyFile('scripts/check-workspace.mjs', path.join(root, 'scripts/check-workspace.mjs'))
    await copyFile('config/workspace.json', path.join(root, 'config/workspace.json'))
    const catalog = (entries: unknown[]) =>
      writeFile(path.join(assets, 'catalog.json'), JSON.stringify({ assets: entries }))
    const run = () =>
      spawnSync(process.execPath, [path.join(root, 'scripts/check-workspace.mjs')], {
        encoding: 'utf8'
      })
    await catalog([])
    assert.equal(run().status, 0)
    await writeFile(path.join(root, 'random.txt'), 'misplaced')
    assert.match(run().stderr, /Unregistered root entry/)
    await rm(path.join(root, 'random.txt'))
    await writeFile(path.join(root, 'scripts/launcher.wsf'), '<job/>')
    assert.match(run().stderr, /Windows Script Host file is not allowed: scripts\/launcher\.wsf/)
    await rm(path.join(root, 'scripts/launcher.wsf'))
    await writeFile(path.join(root, 'scripts/helper.VBS'), '')
    assert.match(run().stderr, /Windows Script Host file is not allowed/)
    await rm(path.join(root, 'scripts/helper.VBS'))
    // The root .claude folder is allowed, but neither it nor a nested one hides Script Host files.
    await mkdir(path.join(root, '.claude'))
    assert.equal(run().status, 0)
    await writeFile(path.join(root, '.claude/run.vbs'), '')
    assert.match(run().stderr, /Windows Script Host file is not allowed: \.claude\/run\.vbs/)
    await rm(path.join(root, '.claude'), { recursive: true })
    await mkdir(path.join(root, 'scripts/.claude'))
    await writeFile(path.join(root, 'scripts/.claude/run.vbs'), '')
    assert.match(
      run().stderr,
      /Windows Script Host file is not allowed: scripts\/\.claude\/run\.vbs/
    )
    await rm(path.join(root, 'scripts/.claude'), { recursive: true })
    await mkdir(path.join(assets, 'icons'))
    await writeFile(path.join(assets, 'icons/test.svg'), '<svg/>')
    assert.match(run().stderr, /missing from catalog/)
    const entry = {
      id: 'test',
      kind: 'icons',
      path: 'icons/test.svg',
      source: 'self',
      license: 'original',
      usage: 'test'
    }
    await catalog([entry])
    assert.equal(run().status, 0)
    await catalog([entry, entry])
    assert.match(run().stderr, /duplicate asset id/)
    await catalog([{ ...entry, path: 'icons/../../outside.svg' }])
    assert.match(run().stderr, /invalid asset path/)
    await catalog([{ ...entry, path: 'icons/missing.svg', license: '' }])
    assert.match(run().stderr, /missing license/)
    assert.match(run().stderr, /Catalog asset missing/)
  } finally {
    // mkdtemp returns this task's unique directory within the OS temp root.
    assert.equal(path.dirname(root), tmpdir())
    assert.ok(path.basename(root).startsWith('lingo-craft-workspace-'))
    await rm(root, { recursive: true, force: true })
  }
})
