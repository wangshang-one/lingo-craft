import type { LibraryFile } from '../../../../../shared/contracts/library'
import { BookOpen, FileText, Headphones } from 'lucide-react'
import { Button } from '@/ui/button'
import { useI18n } from '@/i18n'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/ui/table'

export const formatSize = (size: number, locale: string): string => {
  const megabytes = size >= 1024 * 1024
  return `${new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(size / (megabytes ? 1024 * 1024 : 1024))} ${megabytes ? 'MB' : 'KB'}`
}

export function FileTable({
  files,
  limit,
  onShowMore,
  onOpen
}: {
  files: LibraryFile[]
  limit: number
  onShowMore(): void
  // Reading (0083): only registered files open, by their asset ID.
  onOpen?(assetId: string): void
}): React.JSX.Element {
  const { t, locale } = useI18n()
  return (
    <>
      <div
        className="file-table"
        tabIndex={0}
        role="region"
        aria-label={t('resourceList')}
        onKeyDown={(event) => {
          if (
            event.target !== event.currentTarget ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey
          )
            return
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          const region = event.currentTarget
          if (region.scrollWidth <= region.clientWidth) return
          event.preventDefault()
          region.scrollLeft += event.key === 'ArrowRight' ? 80 : -80
        }}
      >
        <Table aria-label={t('resourceList')}>
          <TableHeader className="[&_tr]:border-b-0">
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col">{t('resourceName')}</TableHead>
              <TableHead scope="col">{t('fileSize')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {files.slice(0, limit).map((file) => (
              <TableRow
                key={file.assetId}
                data-library-asset={file.assetId}
                data-library-state={file.state}
                className="border-b-0"
              >
                <TableCell>
                  <div className="file-name">
                    <span className={`file-icon ${file.kind}`}>
                      {file.kind === 'pdf' ? (
                        <FileText className="size-5" aria-hidden="true" />
                      ) : (
                        <Headphones className="size-5" aria-hidden="true" />
                      )}
                    </span>
                    <div>
                      <strong title={file.name}>{file.name}</strong>
                      <small>{file.kind === 'pdf' ? 'PDF' : t('audio')}</small>
                      {file.state === 'missing' || file.state === 'other-size' ? (
                        <span className="block text-sm">
                          {t(
                            file.state === 'missing'
                              ? 'reader_missing_file'
                              : 'reader_other_content'
                          )}
                        </span>
                      ) : (
                        onOpen && (
                          <span className="mt-1 flex items-center gap-2">
                            <Button
                              variant="ghost"
                              size="xs"
                              data-open-resource={file.assetId}
                              onClick={() => onOpen(file.assetId)}
                            >
                              <BookOpen aria-hidden="true" />
                              {t(file.kind === 'pdf' ? 'openPdf' : 'openAudio')}
                            </Button>
                          </span>
                        )
                      )}
                    </div>
                  </div>
                </TableCell>
                <TableCell>{formatSize(file.size, locale)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="list-footer">
        {t('showingItems', { shown: Math.min(limit, files.length), total: files.length })}
        {files.length > limit && (
          <Button variant="outline" size="sm" onClick={onShowMore}>
            {t('showMore')}
          </Button>
        )}
      </div>
    </>
  )
}
