import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

// Use the same ASAR reader as electron-winstaller, even if npm nests it.
const require = createRequire(import.meta.url)
const asar = createRequire(require.resolve('electron-winstaller'))('@electron/asar')
const packageDirectory = /^(?:node_modules\/(?:@[^/]+\/)?[^@/][^/]*\/)+$/
const licenseFile = /^(?:licen[cs]e|copying)(?:$|[-_.])/i
const noticeFile = /^notice(?:$|[-_.])/i
const viteDirectories = ['main', 'preload', 'renderer']

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0
}

// When an npm tarball omits its licence, use a checked-in upstream text
// identified by the exact package and version.
async function upstreamText(directory, name, version) {
  if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name) || !/^\d[\w.+-]*$/.test(version)) return undefined
  const file = `npm-${name.replace('/', '+')}@${version}.txt`
  try {
    return (await readFile(path.join(directory, file), 'utf8')).trim()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return undefined
  }
}

function validate({ name, version, identifier, text }, errors) {
  const label = `${name}@${version}`
  if (!hasText(identifier) || /^(?:UNLICENSED|UNSPECIFIED|UNKNOWN|NONE)$/i.test(identifier.trim()))
    errors.push(`${label}: missing licence name`)
  if (!hasText(text)) errors.push(`${label}: missing licence text`)
}

async function runtimeNotices(archive, licenseDirectory, errors) {
  const entries = asar.listPackage(archive).map((entry) => entry.replaceAll('\\', '/').slice(1))
  const filesByDirectory = new Map()
  for (const file of entries) {
    const directory = file.slice(0, file.lastIndexOf('/') + 1)
    if (!packageDirectory.test(directory)) continue
    if (!filesByDirectory.has(directory)) filesByDirectory.set(directory, [])
    filesByDirectory.get(directory).push(file.slice(directory.length))
  }
  if (!filesByDirectory.size) errors.push('app.asar: no runtime packages found')

  const read = (file) => asar.extractFile(archive, file.split('/').join(path.sep)).toString('utf8')
  const manifest = JSON.parse(read('package.json'))
  for (const name of Object.keys(manifest.dependencies ?? {}))
    if (!filesByDirectory.has(`node_modules/${name}/`)) errors.push(`${name}: absent from app.asar`)

  const parts = []
  for (const [directory, files] of [...filesByDirectory].sort()) {
    if (!files.includes('package.json')) {
      errors.push(`${directory}: missing package.json`)
      continue
    }
    const { name, version, license } = JSON.parse(read(directory + 'package.json'))
    const texts = new Map()
    for (const file of files.sort()) {
      if (!licenseFile.test(file) && !noticeFile.test(file)) continue
      if (!asar.statFile(archive, path.join(directory, file)).files) {
        const text = read(directory + file).trim()
        if (text) texts.set(file, text)
      }
    }
    // This package contains the Windows binary of Koffi at the same version.
    // The binary-only npm tarball omits the licence shipped with Koffi itself.
    if (
      name === '@koromix/koffi-win32-x64' &&
      version === '3.6.0' &&
      license === 'MIT' &&
      ![...texts.keys()].some((file) => licenseFile.test(file))
    ) {
      const file = 'koffi.txt'
      texts.set('LICENSE', (await readFile(path.join(licenseDirectory, file), 'utf8')).trim())
    }
    let text = [...texts].find(([file, value]) => licenseFile.test(file) && hasText(value))?.[1]
    if (!text) {
      text = await upstreamText(licenseDirectory, name, version)
      if (text) texts.set('LICENSE (upstream)', text)
    }
    validate({ name, version, identifier: license, text }, errors)
    parts.push(
      `## ${name}@${version} (${license}) — ${directory}\n\n` +
        [...texts].map(([file, text]) => `### ${file}\n\n${text}\n`).join('\n')
    )
  }
  return `# Licences of runtime packages\n\n${parts.join('\n')}`
}

export async function writeNotices({ project, resources }) {
  const errors = []
  const licenseDirectory = path.join(project, 'docs', 'licenses')
  const runtime = await runtimeNotices(path.join(resources, 'app.asar'), licenseDirectory, errors)
  const bundles = new Map()
  for (const part of viteDirectories) {
    const file = path.join(project, 'out', part, 'licenses.json')
    const raw = await readFile(file, 'utf8')
    for (const entry of JSON.parse(raw)) {
      if (!hasText(entry.text))
        entry.text = await upstreamText(licenseDirectory, entry.name, entry.version)
      validate(entry, errors)
    }
    bundles.set(part, raw)
  }
  if (errors.length)
    throw new Error(`Incomplete release notices:\n${[...new Set(errors)].join('\n')}`)

  const destination = path.join(resources, 'licenses')
  await mkdir(destination)
  await copyFile(path.join(project, 'LICENSE'), path.join(destination, 'LICENSE'))
  for (const file of await readdir(licenseDirectory, { withFileTypes: true }))
    if (file.isFile() && file.name.endsWith('.txt'))
      await copyFile(path.join(licenseDirectory, file.name), path.join(destination, file.name))
  for (const [part, raw] of bundles)
    await writeFile(path.join(destination, `vite-${part}.json`), raw)
  await writeFile(path.join(destination, 'runtime.md'), runtime)
}
