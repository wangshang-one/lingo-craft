import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkRuntimeDependencies } from '../check-runtime-dependencies.mjs'
import { writeNotices } from './notices.mjs'

const project = fileURLToPath(new URL('../../', import.meta.url))
const worker = fileURLToPath(new URL('pack-tools.mjs', import.meta.url))
const require = createRequire(import.meta.url)
const product = 'Lingo Craft'
const executable = `${product}.exe`
const assetName = 'Lingo-Craft'
const lowerDefault = { version: '0.0.1', feed: 'http://127.0.0.1:47831/releases' }
const setupName = (version) => `${assetName}-Setup-${version}.exe`

function run(program, args, cwd, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd,
      env,
      stdio: ['ignore', 'inherit', 'inherit'],
      windowsHide: true
    })
    let startError
    child.once('error', (error) => {
      startError = error
    })
    child.once('close', (code, signal) => {
      if (startError) reject(startError)
      else if (code === 0) resolve()
      else reject(new Error(`${path.basename(program)} failed (${signal ?? `exit ${code}`})`))
    })
  })
}

async function absent(file) {
  try {
    await lstat(file)
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  throw new Error(`There is already something at ${file}`)
}

async function writeList(packageFile, list, version) {
  const hash = createHash('sha512')
  const stream = createReadStream(packageFile)
  let size = 0
  for await (const chunk of stream) {
    hash.update(chunk)
    size += chunk.length
  }
  if (!size) throw new Error(`Empty package: ${packageFile}`)
  await writeFile(list, JSON.stringify({ version, size, sha512: hash.digest('hex') }) + '\n')
}

export async function pack({ version, folder, lower = lowerDefault }) {
  if (process.platform !== 'win32' || !process.env.SystemRoot)
    throw new Error('Release packing needs Windows and SystemRoot')
  if (
    typeof version !== 'string' ||
    !/^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/.test(version) ||
    version === '0.0.0' ||
    version === lowerDefault.version
  )
    throw new Error(`Invalid release version: ${version}`)
  if (lower?.version !== lowerDefault.version || lower.feed !== lowerDefault.feed)
    throw new Error(`The trial needs version ${lowerDefault.version} at ${lowerDefault.feed}`)
  const manifest = JSON.parse(await readFile(path.join(project, 'package.json'), 'utf8'))
  if (manifest.version !== version)
    throw new Error(`package.json names version ${manifest.version}, expected ${version}`)
  const repositoryPath = new URL(manifest.repository).pathname
  const iconUrl = `https://raw.githubusercontent.com${repositoryPath}/refs/tags/v${version}/resources/icon.ico`
  await checkRuntimeDependencies(project)

  const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe')
  folder = path.resolve(folder)
  await mkdir(folder, { recursive: true })
  folder = await realpath(folder)
  const inputs = path.join(folder, 'in')
  const packed = path.join(folder, 'packed')
  for (const entry of [inputs, packed, path.join(folder, 'out')]) await absent(entry)
  const work = await mkdtemp(path.join(folder, '.packing-'))
  try {
    const temp = path.join(work, 'temp')
    const appData = path.join(work, 'app-data')
    await mkdir(temp)
    await mkdir(appData)
    const env = {
      ...process.env,
      TMP: temp,
      TEMP: temp,
      APPDATA: appData,
      LOCALAPPDATA: appData,
      ELECTRON_BUILDER_CACHE: path.join(work, 'builder-cache'),
      npm_config_cache: path.join(work, 'npm-cache'),
      npm_config_update_notifier: 'false'
    }
    const stagedInputs = path.join(work, 'in')
    const stagedPacked = path.join(work, 'packed')
    const releaseInput = path.join(stagedInputs, 'release')
    const lowerInput = path.join(stagedInputs, 'lower')
    await mkdir(releaseInput, { recursive: true })
    await mkdir(lowerInput)
    const useTool = (operation, options) =>
      run(process.execPath, [worker, operation, JSON.stringify(options)], work, env)

    async function buildFolder(kind, version, feed) {
      const output = path.join(stagedPacked, kind)
      await useTool('builder', {
        project,
        output,
        metadata: { version, update: { name: assetName, feed } }
      })
      const directory = path.join(output, 'win-unpacked')
      if (!(await stat(path.join(directory, executable))).isFile())
        throw new Error(`The packed program is missing in ${directory}`)
      const resources = path.join(directory, 'resources')
      // electron-builder keeps these two files for a custom Electron distribution.
      await rm(path.join(resources, 'default_app.asar'), { force: true })
      await rm(path.join(directory, 'version'), { force: true })
      await writeNotices({ project, resources })
      for (const name of ['LICENSE.electron.txt', 'LICENSES.chromium.html'])
        await copyFile(path.join(directory, name), path.join(resources, 'licenses', name))
      return directory
    }

    const releaseDirectory = await buildFolder(
      'release',
      version,
      `${manifest.repository}/releases`
    )
    const lowerDirectory = await buildFolder('lower', lower.version, lower.feed)

    // Releasify writes a log beside its tools, and adds Squirrel.exe to the app
    // directory. Give it private copies so the source and packed folders stay intact.
    const installer = require.resolve('electron-winstaller/package.json')
    const installed = JSON.parse(await readFile(installer, 'utf8')).version
    const expected = manifest.devDependencies['electron-winstaller']
    if (installed !== expected)
      throw new Error(`electron-winstaller ${installed} is installed, expected ${expected}`)
    const vendorDirectory = path.join(work, 'squirrel-tools')
    await cp(path.join(path.dirname(installer), 'vendor'), vendorDirectory, { recursive: true })
    async function makeSetup(directory, version, destination) {
      const appDirectory = path.join(work, `setup-app-${version}`)
      const outputDirectory = path.join(work, `setup-out-${version}`)
      const setupExe = setupName(version)
      await cp(directory, appDirectory, { recursive: true })
      // The installer NuSpec expects the Electron license under its original name.
      await copyFile(
        path.join(directory, 'LICENSE.electron.txt'),
        path.join(appDirectory, 'LICENSE')
      )
      await useTool('installer', {
        appDirectory,
        outputDirectory,
        vendorDirectory,
        name: 'LingoCraftProgram',
        title: product,
        exe: executable,
        setupExe,
        iconUrl,
        authors: manifest.author,
        description: manifest.description,
        version,
        noMsi: true,
        noDelta: true,
        usePackageJson: false
      })
      await copyFile(path.join(outputDirectory, setupExe), path.join(destination, setupExe))
    }
    await makeSetup(releaseDirectory, version, releaseInput)
    await makeSetup(lowerDirectory, lower.version, lowerInput)

    const zipName = `${assetName}-${version}.zip`
    const archive = path.join(releaseInput, zipName)
    await run(tar, ['-a', '-c', '-f', archive, '-C', releaseDirectory, '.'], work, env)
    await writeList(archive, path.join(releaseInput, 'latest.json'), version)
    await rename(stagedPacked, packed)
    await rename(stagedInputs, inputs)
    const final = path.join(inputs, 'release')
    return {
      folder,
      files: {
        setup: path.join(final, setupName(version)),
        package: path.join(final, zipName),
        list: path.join(final, 'latest.json')
      }
    }
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 3 })
  }
}
