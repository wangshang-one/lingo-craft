import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { test, type TestContext } from 'node:test'

const requireFromProject = createRequire(path.resolve('package.json'))
const requireFromInstaller = createRequire(requireFromProject.resolve('electron-winstaller'))
const asar = requireFromInstaller('@electron/asar')

async function smallProject(t: TestContext, files: Record<string, string>) {
  await mkdir('.test-output', { recursive: true })
  const project = await mkdtemp(path.resolve('.test-output/release-packing-test-'))
  t.after(() => rm(project, { recursive: true, force: true }))
  for (const [file, contents] of Object.entries(files)) {
    const destination = path.join(project, file)
    await mkdir(path.dirname(destination), { recursive: true })
    await writeFile(destination, contents)
  }
  return project
}

test('the runtime check counts built imports, subpaths and wrapped native requires', async (t) => {
  const { checkRuntimeDependencies } = await import('../scripts/check-runtime-dependencies.mjs')
  const project = await smallProject(t, {
    'package.json': JSON.stringify({
      dependencies: { '@scope/one': '1.0.0', native: '1.0.0', two: '1.0.0', three: '1.0.0' },
      devDependencies: { buildOnly: '1.0.0' }
    }),
    'out/main/index.js': `
      const node_module = require('node:module')
      const localRequire = (0, node_module.createRequire)(__filename)
      const loader = localRequire('native')
      const binding = (0, node_module.createRequire)(__filename)('original-fs')
      require('./chunks/worker.cjs')
      // require('comment')
      'require("string")'
    `,
    'out/main/chunks/worker.cjs': `require('@scope/one/subpath')`,
    'out/preload/index.mjs': `
      import 'electron'
      export { item } from 'two'
      import('three')
    `,
    'out/renderer/index.js': `require('buildOnly')`
  })
  assert.deepEqual(await checkRuntimeDependencies(project), [
    '@scope/one',
    'native',
    'three',
    'two'
  ])
})

test('the runtime check names missing and unused dependencies and rejects an unknown specifier', async (t) => {
  const { checkRuntimeDependencies } = await import('../scripts/check-runtime-dependencies.mjs')
  const project = await smallProject(t, {
    'package.json': JSON.stringify({ dependencies: { unused: '1.0.0' } }),
    'out/main/index.js': `require('missing')`,
    'out/preload/index.js': 'require(selectedModule)'
  })
  await assert.rejects(checkRuntimeDependencies(project), (error: Error) => {
    assert.match(error.message, /missing is missing from dependencies/)
    assert.match(error.message, /unused is unused/)
    assert.match(error.message, /preload.*cannot determine the runtime module specifier/)
    return true
  })
})

async function noticesProject(t: TestContext, changes: Record<string, string> = {}) {
  const project = await smallProject(t, {
    LICENSE: 'The program licence',
    'docs/licenses/design.txt': 'A source notice',
    'out/main/licenses.json': '[]',
    'out/preload/licenses.json': '[]',
    'out/renderer/licenses.json': JSON.stringify([
      { name: 'bundled', version: '1.0.0', identifier: 'MIT', text: 'The bundled licence' }
    ]),
    'app/package.json': JSON.stringify({ dependencies: { '@scope/direct': '1.0.0' } }),
    'app/node_modules/@scope/direct/package.json':
      '{"name":"@scope/direct","version":"1.0.0","license":"MIT"}',
    'app/node_modules/@scope/direct/LICENSE': 'The direct licence',
    'app/node_modules/@scope/direct/node_modules/child/package.json':
      '{"name":"child","version":"2.0.0","license":"BSD-2-Clause"}',
    'app/node_modules/@scope/direct/node_modules/child/COPYING': 'The child licence',
    'app/node_modules/@scope/direct/node_modules/child/NOTICE': 'The child notice',
    ...changes
  })
  const resources = path.join(project, 'resources')
  await mkdir(resources)
  await asar.createPackage(path.join(project, 'app'), path.join(resources, 'app.asar'))
  return { project, resources }
}

test('notices include the app, all Vite reports and nested runtime licences', async (t) => {
  const { writeNotices } = await import('../scripts/release/notices.mjs')
  const { project, resources } = await noticesProject(t)
  await writeNotices({ project, resources })
  const destination = path.join(resources, 'licenses')
  const read = (file: string) => readFile(path.join(destination, file), 'utf8')
  assert.equal(await read('LICENSE'), 'The program licence')
  assert.equal(await read('design.txt'), 'A source notice')
  for (const part of ['main', 'preload', 'renderer'])
    assert.equal(
      await read(`vite-${part}.json`),
      await readFile(path.join(project, 'out', part, 'licenses.json'), 'utf8')
    )
  const runtime = await read('runtime.md')
  assert.match(runtime, /@scope\/direct@1\.0\.0 \(MIT\)[\s\S]*The direct licence/)
  assert.match(
    runtime,
    /child@2\.0\.0 \(BSD-2-Clause\)[\s\S]*The child licence[\s\S]*The child notice/
  )
})

test('missing licence names or texts in packed and bundled packages block the notices', async (t) => {
  const { writeNotices } = await import('../scripts/release/notices.mjs')
  const { project, resources } = await noticesProject(t, {
    'app/node_modules/@scope/direct/LICENSE': '  ',
    'app/node_modules/@scope/direct/node_modules/child/package.json':
      '{"name":"child","version":"2.0.0"}',
    'out/renderer/licenses.json': '[{"name":"bundled","version":"1.0.0","identifier":"MIT"}]'
  })
  await assert.rejects(writeNotices({ project, resources }), (error: Error) => {
    assert.match(error.message, /@scope\/direct@1\.0\.0: missing licence text/)
    assert.match(error.message, /child@2\.0\.0: missing licence name/)
    assert.match(error.message, /bundled@1\.0\.0: missing licence text/)
    return true
  })
  await assert.rejects(stat(path.join(resources, 'licenses')), { code: 'ENOENT' })
})

test('an exact-version upstream text supplies a licence omitted by an npm tarball', async (t) => {
  const { writeNotices } = await import('../scripts/release/notices.mjs')
  const { project, resources } = await noticesProject(t, {
    'app/node_modules/@scope/direct/LICENSE': '',
    'docs/licenses/npm-@scope+direct@1.0.0.txt': 'The original text for version 1.0.0',
    'docs/licenses/npm-bundled@1.0.1.txt': 'A text for another version',
    'out/renderer/licenses.json': '[{"name":"bundled","version":"1.0.0","identifier":"MIT"}]'
  })
  await assert.rejects(
    writeNotices({ project, resources }),
    /bundled@1\.0\.0: missing licence text/
  )
  await writeFile(path.join(project, 'docs/licenses/npm-bundled@1.0.0.txt'), 'The bundled licence')
  await writeNotices({ project, resources })
  const runtime = await readFile(path.join(resources, 'licenses/runtime.md'), 'utf8')
  assert.match(runtime, /@scope\/direct@1\.0\.0[\s\S]*The original text for version 1\.0\.0/)
})
