import { createHash } from 'node:crypto'
import path from 'node:path'
import { notes } from './notes.mjs'

const versionPart = '(?:0|[1-9][0-9]{0,8})'
const versionPattern = new RegExp(`^${versionPart}\\.${versionPart}\\.${versionPart}(?![\\s\\S])`)
const commitPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})(?![\s\S])/
const kinds = ['setup', 'package', 'list']

function isVersion(value) {
  return typeof value === 'string' && versionPattern.test(value)
}

function higher(one, other) {
  const first = one.split('.').map(Number)
  const second = other.split('.').map(Number)
  const different = first.findIndex((number, index) => number !== second[index])
  return different !== -1 && first[different] > second[different]
}

function hash(bytes, algorithm = 'sha512') {
  return createHash(algorithm).update(bytes).digest('hex')
}

function checkList(bytes, version, size, digest) {
  let list
  try {
    list = JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    throw new Error('latest.json is not valid JSON', { cause: error })
  }
  if (list?.version !== version || list.size !== size || list.sha512 !== digest)
    throw new Error('latest.json does not match the version, size and SHA-512 of the package')
}

export async function release(parts, { version, publish }) {
  const here = await parts.here()
  if (!isVersion(version) || !higher(version, '0.0.1'))
    throw new Error('The release version must have three numeric parts and be higher than 0.0.1')
  if (here?.clean !== true) throw new Error('The working tree must be clean')
  if (here.branch !== 'main') throw new Error('The working branch must be main')
  if (here.packageVersion !== version) throw new Error('package.json must name version ' + version)
  const commit = here.head
  if (typeof commit !== 'string' || !commitPattern.test(commit))
    throw new Error('The commit on main could not be determined')
  const tag = 'v' + version

  async function checkGitHub() {
    const state = await parts.github()
    if (state?.main !== commit) throw new Error('Public main does not have the held commit')
    if (state.newest !== null && (!isVersion(state.newest) || !higher(version, state.newest)))
      throw new Error('The newest GitHub release must be lower than ' + version)
    if (state.tag !== null) throw new Error('GitHub must confirm there is no tag ' + tag)
  }

  await checkGitHub()
  const source = await parts.source(commit)
  if (typeof source !== 'string' || !source) throw new Error('No exported source folder')
  await checkGitHub()
  await parts.check(source)
  await checkGitHub()
  const { folder, files } = await parts.pack(source, version)
  const names = {
    setup: `Lingo-Craft-Setup-${version}.exe`,
    package: `Lingo-Craft-${version}.zip`,
    list: 'latest.json'
  }
  if (
    typeof folder !== 'string' ||
    !folder ||
    kinds.some((kind) => files?.[kind] !== path.join(folder, 'in', 'release', names[kind]))
  )
    throw new Error('Packing did not give the three expected release files')
  await checkGitHub()
  const passed = await parts.trial(source, folder)
  if (!passed || Array.isArray(passed) || passed.version !== version)
    throw new Error('The trial did not give passed.json for version ' + version)
  let packageSize
  for (const kind of kinds) {
    const bytes = await parts.read(files[kind])
    if (!Buffer.isBuffer(bytes) || bytes.length === 0 || hash(bytes) !== passed[kind])
      throw new Error(`${names[kind]} does not match the trial's passed.json`)
    if (kind === 'package') packageSize = bytes.length
    if (kind === 'list') checkList(bytes, version, packageSize, passed.package)
  }

  await checkGitHub()
  if (publish !== true) return { folder, public: false }

  let number
  try {
    const answer = await parts.draft({ tag, commit, files, notes: notes(version) })
    if (!Number.isSafeInteger(answer) || answer <= 0)
      throw new Error('GitHub did not give a draft number')
    number = answer

    await checkGitHub()
    const compared = new Map()
    for (const kind of kinds) {
      const name = names[kind]
      const bytes = await parts.fetch(number, name)
      if (!Buffer.isBuffer(bytes) || hash(bytes) !== passed[kind])
        throw new Error(`${name} from the draft does not match the trial`)
      if (kind === 'list') checkList(bytes, version, packageSize, passed.package)
      compared.set(name, { size: bytes.length, digest: 'sha256:' + hash(bytes, 'sha256') })
    }
    const draft = await parts.view(number)
    if (
      draft?.id !== number ||
      draft.tag_name !== tag ||
      draft.target_commitish !== commit ||
      draft.draft !== true ||
      draft.prerelease !== false ||
      !Array.isArray(draft.assets) ||
      draft.assets.length !== compared.size
    )
      throw new Error(`Draft ${number} does not match the expected release`)
    for (const asset of draft.assets) {
      const file = compared.get(asset?.name)
      if (!file || asset.size !== file.size || asset.digest !== file.digest)
        throw new Error(`Draft ${number} does not list the compared files`)
      compared.delete(asset.name)
    }
    await checkGitHub()
  } catch (error) {
    const identifier = number === undefined ? tag : `${tag} (#${number})`
    throw new Error(
      `A draft for ${identifier} may be on GitHub. In the repository's Releases page, find it and delete it if it is a draft.\n${error.message ?? error}`,
      { cause: error }
    )
  }

  try {
    await parts.open(number)
  } catch (error) {
    throw new Error(
      `Release ${tag} (#${number}) may already be public. Check the repository's Releases page on GitHub.\n${error.message ?? error}`,
      { cause: error }
    )
  }
  return { folder, public: true }
}
