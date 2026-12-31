import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runChild } from './source.mjs'

const docs = 'https://docs.github.com/rest/'
const validId = (number) => Number.isSafeInteger(number) && number > 0
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export function run(args, { input, signal } = {}) {
  return runChild('gh', input === undefined ? args : [...args, '--input', input], {
    env: { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' },
    signal
  })
}

function parse(answer, message) {
  try {
    return JSON.parse(answer.stdout.toString('utf8'))
  } catch (error) {
    throw new Error(message + ': invalid JSON', { cause: error })
  }
}

function requireSuccess(answer, message) {
  if (answer.code !== 0)
    throw new Error(message + ': gh exited with ' + answer.code + '. ' + answer.stderr.trim())
  return answer
}

function optional(answer, endpoint, documentation) {
  if (answer.code === 1 && /^gh: Not Found \(HTTP 404\)\r?\n(?![\s\S])/.test(answer.stderr)) {
    const body = parse(answer, endpoint)
    if (
      body?.message === 'Not Found' &&
      body.status === '404' &&
      body.documentation_url === docs + documentation
    )
      return null
  }
  const body = parse(requireSuccess(answer, endpoint), endpoint)
  if (!isObject(body)) throw new Error(endpoint + ': expected a GitHub object')
  return body
}

async function withBody(body, send) {
  const folder = await mkdtemp(path.join(tmpdir(), 'lc-release-request-'))
  try {
    const input = path.join(folder, 'body.json')
    await writeFile(input, JSON.stringify(body))
    return await send(input)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

export function github({ repository, run: invoke = run }) {
  if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+(?![\s\S])/i.test(repository))
    throw new Error('Expected a GitHub repository as owner/name')
  const base = 'repos/' + repository + '/'
  const request = (endpoint, options = [], input) =>
    invoke(['api', ...options, base + endpoint], input === undefined ? undefined : { input })
  const json = (answer, endpoint) => parse(requireSuccess(answer, endpoint), endpoint)

  function ref(body, name, types) {
    if (
      body?.ref !== name ||
      !types.includes(body.object?.type) ||
      typeof body.object?.sha !== 'string' ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})(?![\s\S])/.test(body.object.sha)
    )
      throw new Error('GitHub gave an invalid answer for ' + name)
    return body.object.sha
  }

  async function state(version) {
    const mainPath = 'git/ref/heads/main'
    const main = ref(json(await request(mainPath), mainPath), 'refs/heads/main', ['commit'])
    const latestPath = 'releases/latest'
    const latest = optional(
      await request(latestPath),
      latestPath,
      'releases/releases#get-the-latest-release'
    )
    if (
      latest !== null &&
      (latest.draft !== false ||
        latest.prerelease !== false ||
        typeof latest.tag_name !== 'string' ||
        !latest.tag_name.startsWith('v') ||
        latest.tag_name.length < 2)
    )
      throw new Error('GitHub gave an invalid answer for the latest release')
    const tagName = 'v' + version
    const tagPath = 'git/ref/tags/' + encodeURIComponent(tagName)
    const tagBody = optional(await request(tagPath), tagPath, 'git/refs#get-a-reference')
    return {
      main,
      newest: latest === null ? null : latest.tag_name.slice(1),
      tag: tagBody === null ? null : ref(tagBody, 'refs/tags/' + tagName, ['commit', 'tag'])
    }
  }

  async function draft({ tag, commit, files, notes }) {
    const endpoint = 'releases'
    const pages = json(await request(endpoint, ['--paginate', '--slurp']), endpoint)
    if (!Array.isArray(pages) || pages.length === 0 || pages.some((page) => !Array.isArray(page)))
      throw new Error('GitHub did not give all pages of its releases')
    for (const release of pages.flat()) {
      if (!validId(release?.id) || typeof release.tag_name !== 'string' || !release.tag_name)
        throw new Error('GitHub gave an invalid entry in its releases')
      if (release.tag_name === tag)
        throw new Error(
          `GitHub already lists release ${tag} (#${release.id}). Find it in Releases and delete it if it is a draft.`
        )
    }
    const made = await withBody(
      {
        tag_name: tag,
        target_commitish: commit,
        name: tag,
        body: notes,
        draft: true,
        prerelease: false
      },
      async (input) =>
        json(await request(endpoint, ['--method', 'POST'], input), 'Create draft ' + tag)
    )
    const number = made?.id
    if (!validId(number)) throw new Error('GitHub did not give a draft number for ' + tag)
    const upload = 'https://uploads.github.com/' + base + 'releases/' + number + '/assets'
    if (
      made.tag_name !== tag ||
      made.target_commitish !== commit ||
      made.draft !== true ||
      made.prerelease !== false ||
      made.upload_url !== upload + '{?name,label}'
    )
      throw new Error(`GitHub gave an invalid answer for draft ${tag} (#${number})`)

    for (const file of Object.values(files)) {
      const name = path.basename(file)
      const context = `Upload ${name} to draft ${tag} (#${number})`
      try {
        const args = ['api', '--method', 'POST', '-H', 'Content-Type: application/octet-stream']
        const asset = json(
          await invoke([...args, upload + '?name=' + encodeURIComponent(name)], { input: file }),
          context
        )
        if (!validId(asset?.id) || asset.name !== name || asset.state !== 'uploaded')
          throw new Error('GitHub did not confirm the uploaded asset')
      } catch (error) {
        throw new Error(context + ': ' + (error.message ?? error), { cause: error })
      }
    }
    return number
  }

  async function view(number) {
    if (!validId(number)) throw new Error('Expected a GitHub release number')
    const endpoint = 'releases/' + number
    const release = json(await request(endpoint), endpoint)
    if (release?.id !== number) throw new Error('GitHub did not give release #' + number)
    return release
  }

  async function fetch(number, name) {
    const release = await view(number)
    const matches = Array.isArray(release.assets)
      ? release.assets.filter((asset) => asset?.name === name)
      : []
    const [asset] = matches
    if (matches.length !== 1 || !validId(asset.id) || asset.state !== 'uploaded')
      throw new Error(`GitHub release #${number} does not have one uploaded asset named ${name}`)
    const endpoint = 'releases/assets/' + asset.id
    const answer = requireSuccess(
      await request(endpoint, ['-H', 'Accept: application/octet-stream']),
      endpoint
    )
    if (!Buffer.isBuffer(answer.stdout) || answer.stdout.length !== asset.size)
      throw new Error(`GitHub gave an incomplete asset ${name} from release #${number}`)
    return answer.stdout
  }

  async function open(number) {
    if (!validId(number)) throw new Error('Expected a GitHub release number')
    const endpoint = 'releases/' + number
    const opened = await withBody(
      { draft: false, prerelease: false, make_latest: 'true' },
      async (input) =>
        json(await request(endpoint, ['--method', 'PATCH'], input), 'Publish ' + endpoint)
    )
    if (
      opened?.id !== number ||
      opened.draft !== false ||
      opened.prerelease !== false ||
      typeof opened.published_at !== 'string' ||
      !opened.published_at
    )
      throw new Error('GitHub did not confirm publication of release #' + number)
  }

  return { state, draft, view, fetch, open }
}
