import { readdirSync, readFileSync, lstatSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const policy = JSON.parse(readFileSync(path.join(root, 'config/workspace.json'), 'utf8'))
const errors = []
// localRootEntries are allowed at the root only and stay in the Script Host scan below, unlike
// localEntries, which are skipped by name at every depth. The root .claude folder is one: the
// Codex sandbox grant creates it empty with a Deny entry so Codex cannot write Claude Code settings.
for (const entry of readdirSync(root, { withFileTypes: true })) {
  if (
    policy.localEntries.includes(entry.name) ||
    policy.localRootEntries.includes(entry.name) ||
    /^\.env(?:\..+)?$/.test(entry.name) ||
    entry.name.endsWith('.log')
  )
    continue
  const allowed = entry.isDirectory() ? policy.rootDirectories : policy.rootFiles
  if (!allowed.includes(entry.name))
    errors.push(`Unregistered root entry: ${entry.name}; see docs/development/workspace.md`)
}

// Windows Script Host files (.wsf/.vbs/...) are not used: security programs can
// wrongly take them for malware (0078). Launchers are Node scripts run by the
// project's electron.exe.
const scriptHost = /\.(?:wsf|wsh|wsc|vbs|vbe|jse|hta)$/i
function findScriptHostFiles(directory, prefix) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix + entry.name
    if (entry.isDirectory()) {
      if (!policy.localEntries.includes(entry.name))
        findScriptHostFiles(path.join(directory, entry.name), relative + '/')
    } else if (scriptHost.test(entry.name))
      errors.push(
        `Windows Script Host file is not allowed: ${relative}; see docs/development/environment.md`
      )
  }
}
findScriptHostFiles(root, '')

const assetRoot = path.join(root, 'src/renderer/src/assets')
const catalog = JSON.parse(readFileSync(path.join(assetRoot, 'catalog.json'), 'utf8'))
const paths = new Set()
const ids = new Set()
for (const asset of catalog.assets) {
  if (typeof asset.id !== 'string' || !asset.id || ids.has(asset.id))
    errors.push(`Invalid/duplicate asset id: ${asset.id}`)
  ids.add(asset.id)
  for (const field of ['source', 'license', 'usage']) {
    if (typeof asset[field] !== 'string' || !asset[field].trim())
      errors.push(`${asset.id}: missing ${field}`)
  }
  if (!['fonts', 'images', 'icons', 'animations', 'videos'].includes(asset.kind))
    errors.push(`${asset.id}: invalid kind`)
  const relative = asset.path
  if (
    typeof relative !== 'string' ||
    relative.includes('\\') ||
    relative.split('/').some((p) => !p || p === '..' || p === '.') ||
    !relative.startsWith(`${asset.kind}/`)
  ) {
    errors.push(`${asset.id}: invalid asset path`)
    continue
  }
  if (paths.has(relative)) errors.push(`Duplicate asset path: ${relative}`)
  paths.add(relative)
}
const found = new Set()
function walk(directory, prefix = '') {
  for (const entry of readdirSync(directory)) {
    const relative = prefix + entry
    const stat = lstatSync(path.join(directory, entry))
    if (stat.isSymbolicLink()) {
      errors.push(`Asset symlink is not allowed: ${relative}`)
      continue
    }
    if (stat.isDirectory()) {
      walk(path.join(directory, entry), relative + '/')
      continue
    }
    if (relative === 'catalog.json') continue
    found.add(relative)
    if (!paths.has(relative)) errors.push(`Asset missing from catalog: ${relative}`)
    if (stat.size > policy.assetMaxBytes)
      errors.push(
        `Asset exceeds ${policy.assetMaxBytes} bytes: ${relative}; review delivery strategy`
      )
  }
}
walk(assetRoot)
for (const relative of paths)
  if (!found.has(relative)) errors.push(`Catalog asset missing: ${relative}`)
if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else console.log('Workspace root and asset catalog checks passed')
