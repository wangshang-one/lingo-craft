import { readdir } from 'node:fs'
import { open, readFile, readdir as list } from 'node:fs/promises'

// Like the application's disk object, capture these when the module loads.
const files = { list, readdir, open }

export async function scan(root: string, image: string, parallel: boolean) {
  const handle = await files.open(image)
  try {
    const callback = () =>
      new Promise<void>((resolve, reject) =>
        files.readdir(root, (error) => (error ? reject(error) : resolve()))
      )
    const operations = [() => files.list(root), callback, () => handle.stat()]
    const jobs = Array.from({ length: 6 }, (_, index) => operations[index % operations.length])
    if (parallel) await Promise.all(jobs.map(async (job) => job()))
    else for (const job of jobs) await job()
    for (let index = 0; index < 6; index++) await readFile(image)
  } finally {
    await handle.close()
  }
}
