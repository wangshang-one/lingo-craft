import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { importsIn, importViolation, isSourceFile } from './architecture/rules'

async function check(directory: string): Promise<string[]> {
  const errors: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) errors.push(...(await check(file)))
    else if (isSourceFile(file)) {
      for (const imported of importsIn(file, await readFile(file, 'utf8'))) {
        const reason = importViolation(file, imported.specifier)
        if (reason) errors.push(`${file}:${imported.line} ${imported.specifier}: ${reason}`)
      }
    }
  }
  return errors
}

check('src')
  .then((errors) => {
    if (errors.length) {
      console.error(errors.join('\n'))
      process.exitCode = 1
    } else console.log('Architecture boundaries passed')
  })
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
