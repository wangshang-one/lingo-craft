import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { cp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { wav } from '../folder-app-wav'
import { put, withWorld } from '../folder-support'
import {
  expectImport,
  importRows,
  picked,
  quietProgress,
  usingFiles
} from '../library-files-support'

export interface MaterialPageFixture {
  readonly files: readonly string[]
  readonly choices: string
  readonly cancel: readonly [string, string]
  readonly rows: Record<string, string>
  readonly orphan: string
  readonly unfinished: { readonly copy: string; readonly name: string }
  readonly reader: { readonly excerpt: string; readonly text: string }
}

function pdf(edition: string) {
  const contents = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 3 /Kids [4 0 R 6 0 R 8 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  for (let page = 1; page <= 3; page++) {
    const stream = 'BT /F1 24 Tf 72 760 Td (' + edition + ' page ' + page + ') Tj ET'
    contents.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
        (3 + page * 2) +
        ' 0 R >>'
    )
    contents.push('<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream')
  }
  let body = '%PDF-1.4\n'
  const offsets = contents.map((object, index) => {
    const offset = body.length
    body += index + 1 + ' 0 obj\n' + object + '\nendobj\n'
    return offset
  })
  const xref = body.length
  return (
    body +
    'xref\n0 10\n0000000000 65535 f \n' +
    offsets.map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size 10 /Root 1 0 R >>\nstartxref\n' +
    xref +
    '\n%%EOF\n'
  )
}

export async function plantMaterialPage(profile: string, root: string): Promise<void> {
  await withWorld(async (world) => {
    const a = await world.computer('A')
    const rows: Record<string, string> = {}
    const copies = await usingFiles(a, async ({ imports }) => {
      const records = new Map<string, Awaited<ReturnType<typeof expectImport>>>()
      for (const label of ['here', 'missing', 'other-size', 'unknown', 'reader']) {
        const body = pdf(label)
        const file = await picked(a, label + '.pdf', body)
        records.set(
          label,
          await expectImport(a, await imports.start([{ source: file }], quietProgress), file, body)
        )
      }
      return records
    })
    for (const [label, row] of copies) rows[label] = row.assetId
    await rm(a.part(copies.get('missing')!.relativePath))
    await put(a.part(copies.get('other-size')!.relativePath), 'short')
    const orphan = 'files/pdf/' + randomUUID() + '/orphan.pdf'
    await put(a.part(orphan), 'orphan')

    const stopped = await picked(a, 'unfinished.pdf', 'whole unconfirmed bytes')
    await usingFiles(
      a,
      async ({ imports }) => {
        assert.equal((await imports.start([{ source: stopped }], quietProgress)).problems.length, 1)
      },
      {
        async step(step) {
          if (step !== 'copied') return
          await rm(stopped)
          throw Error('fixture stop before the digest')
        }
      }
    )
    const [pending] = importRows(a)

    const reader = copies.get('reader')!
    const text = 'passage from an unavailable edition'
    const excerpt = await usingFiles(a, async ({ words }) => {
      const saved = await words.saveExcerpt(randomUUID(), {
        resourceId: reader.resourceId,
        assetId: reader.assetId,
        edition: 'a'.repeat(64),
        anchor: { kind: 'pdf-text', page: 3, text, rects: [[0.1, 0.1, 0.2, 0.1]] }
      })
      assert.deepEqual(saved, { ok: true })
      const result = await words.excerpts()
      assert.ok(result.ok)
      const entry = result.excerpts.find((item) => item.text === text)
      assert.ok(entry)
      return entry.excerptId
    })
    await a.pass({ full: true })
    const selected = path.join(profile, 'selections')
    const files = [
      path.join(selected, 'picked.pdf'),
      path.join(selected, 'picked.wav'),
      path.join(selected, 'unsupported.txt')
    ]
    await put(files[0], pdf('picked'))
    await put(files[1], wav())
    await put(files[2], 'unsupported')
    const choices = path.join(selected, 'choices')
    await put(path.join(choices, 'one.pdf'), pdf('folder'))
    await put(path.join(choices, 'inner', 'untick.pdf'), pdf('not picked'))
    const cancel = [
      path.join(selected, 'cancel.pdf'),
      path.join(selected, 'after-cancel.pdf')
    ] as const
    // More than one part of the copy, so that a cancel can come before its end.
    await put(
      cancel[0],
      Buffer.concat([Buffer.from(pdf('cancelled')), Buffer.alloc(600 * 1024, '\n')])
    )
    await put(cancel[1], pdf('not started'))

    const { databaseFile, libraryId, deviceId } = a
    a.close()
    await cp(a.root, root, { recursive: true })
    const database = path.join(profile, 'data', 'vaults', libraryId, 'library.sqlite')
    await put(database, await readFile(databaseFile))
    await put(path.join(profile, 'device.json'), JSON.stringify({ deviceId }))
    await put(
      path.join(profile, 'folder.json'),
      JSON.stringify({ format: 2, root, library: libraryId, former: [] })
    )
    const fixture: MaterialPageFixture = {
      files,
      choices,
      cancel,
      rows,
      orphan,
      unfinished: { copy: pending.copy, name: pending.name },
      reader: { excerpt, text }
    }
    await put(path.join(profile, 'material-page.json'), JSON.stringify(fixture))
  })
}
