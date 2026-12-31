import { readFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const baseline = JSON.parse(readFileSync(path.join(root, 'config/toolchain.json'), 'utf8'))
let failed = false
function check(name, actual, expected) {
  const supported = actual.split('.')[0] === expected.split('.')[0]
  console.log(`${supported ? 'OK' : 'FAIL'} ${name}: ${actual}; tested: ${expected}`)
  if (!supported) failed = true
  else if (actual !== expected) console.log(`NOTE ${name}: version differs from tested baseline`)
}
check('Node', process.versions.node, baseline.node)
try {
  // npm supplies its own CLI path; no dependency installation is needed for doctor.
  const npmCli = process.env.npm_execpath
  const version = npmCli
    ? execFileSync(process.execPath, [npmCli, '--version'], { encoding: 'utf8' }).trim()
    : null
  if (version) check('npm', version, baseline.npm)
  else {
    console.error('FAIL Run this check with npm run doctor to verify npm too')
    failed = true
  }
  console.log(execFileSync('git', ['--version'], { encoding: 'utf8' }).trim())
} catch (error) {
  console.error(`FAIL tool unavailable: ${error.message}`)
  failed = true
}
console.log(`Platform: ${process.platform}/${process.arch}; validated desktop: win32/x64`)
console.log(
  existsSync(path.join(root, 'node_modules'))
    ? 'Dependencies present; run npm ci after lockfile changes'
    : 'Dependencies absent; run npm ci next'
)
process.exitCode = failed ? 1 : 0
