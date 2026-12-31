import { readdir, readFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript-parser'

const root = fileURLToPath(new URL('../', import.meta.url))
const electronModules = new Set([
  'electron',
  'electron/main',
  'electron/common',
  'electron/renderer',
  'original-fs'
])
const packageName = /^(?:@[^/]+\/)?[^@/\\]+/

function unwrap(expression) {
  while (
    ts.isParenthesizedExpression(expression) ||
    ts.isCommaListExpression(expression) ||
    (ts.isBinaryExpression(expression) &&
      expression.operatorToken.kind === ts.SyntaxKind.CommaToken)
  ) {
    if (ts.isParenthesizedExpression(expression)) expression = expression.expression
    else if (ts.isCommaListExpression(expression)) expression = expression.elements.at(-1)
    else expression = expression.right
  }
  return expression
}

function named(expression, name) {
  const target = unwrap(expression)
  return (
    (ts.isIdentifier(target) && target.text === name) ||
    (ts.isPropertyAccessExpression(target) && target.name.text === name)
  )
}

function collectImports(file, code, used, errors) {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true)
  function add(node, argument) {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
    const location = `${file}:${line}`
    if (!argument || !ts.isStringLiteralLike(argument)) {
      errors.push(`${location}: cannot determine the runtime module specifier`)
      return
    }
    const value = argument.text
    if (isBuiltin(value) || electronModules.has(value) || /^\.{1,2}(?:[/\\]|$)/.test(value)) return
    const name = value.match(packageName)?.[0]
    if (
      !name ||
      value.includes('\\') ||
      path.win32.isAbsolute(value) ||
      /^(?:#|[\w+.-]+:)/.test(value)
    ) {
      errors.push(`${location}: unsupported runtime module specifier ${value}`)
      return
    }
    if (!used.has(name)) used.set(name, location)
  }

  // Vite emits (0, node_module.createRequire)(__filename)('package') for
  // native modules. Also track a require function stored in a local binding.
  function madeRequire(expression) {
    const target = unwrap(expression)
    return ts.isCallExpression(target) && named(target.expression, 'createRequire')
  }
  const requireNames = new Set(['require'])
  function findRequireNames(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      madeRequire(node.initializer)
    )
      requireNames.add(node.name.text)
    ts.forEachChild(node, findRequireNames)
  }
  findRequireNames(source)

  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
      add(node, node.moduleSpecifier)
    if (ts.isCallExpression(node)) {
      const target = unwrap(node.expression)
      if (
        target.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(target) && requireNames.has(target.text)) ||
        named(target, 'require') ||
        madeRequire(target)
      )
        add(node, node.arguments[0])
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}

export async function checkRuntimeDependencies(project = root) {
  const manifest = JSON.parse(await readFile(path.join(project, 'package.json'), 'utf8'))
  const declared = new Set(Object.keys(manifest.dependencies ?? {}))
  const used = new Map()
  const errors = []

  async function scan(directory) {
    let files = 0
    for (const entry of await readdir(path.join(project, directory), { withFileTypes: true })) {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) files += await scan(file)
      else if (entry.isFile() && /\.[cm]?js$/.test(entry.name)) {
        collectImports(file, await readFile(path.join(project, file), 'utf8'), used, errors)
        files++
      }
    }
    return files
  }

  for (const directory of ['out/main', 'out/preload'])
    if (!(await scan(directory))) errors.push(`${directory}: no built JavaScript`)
  for (const [name, location] of used)
    if (!declared.has(name)) errors.push(`${location}: ${name} is missing from dependencies`)
  for (const name of declared)
    if (!used.has(name)) errors.push(`dependencies: ${name} is unused by out/main and out/preload`)
  if (errors.length) throw new Error(errors.join('\n'))
  return [...used.keys()].sort()
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const names = await checkRuntimeDependencies()
    console.log(`Built runtime dependencies match package.json (${names.join(', ')})`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
