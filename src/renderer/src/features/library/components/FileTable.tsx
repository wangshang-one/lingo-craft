import type { LibraryFile } from '../../../../../shared/contracts/library'
import { BookOpen, FileText, Headphones } from 'lucide-react'
import { Button } from '@/ui/button'
import { useI18n } from '@/i18n'
import { Badge } from '@/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/ui/table'

const formatSize = (size: number, locale: string): string => {
  const megabytes = size >= 1024 * 1024
  return `${new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(size / (megabytes ? 1024 * 1024 : 1024))} ${megabytes ? 'MB' : 'KB'}`
}

// Registration (M5, 0081): shown inside the name cell so the table keeps its columns.
interface RowRegistration {
  isRegistered(path: string): boolean
  isChanged(path: string): boolean
  assetIdOf(path: string): string | null
  register(paths: readonly string[]): Promise<void>
  working: boolean
}

export function FileTable({
  files,
  selectedFile,
  limit,
  onShowMore,
  registration,
  onOpen
}: {
  files: LibraryFile[]
  selectedFile: string
  limit: number
  onShowMore(): void
  registration: RowRegistration | null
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
              <TableHead scope="col">{t('modifiedDate')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {files.slice(0, limit).map((file) => (
              <TableRow
                key={file.relativePath}
                data-selected={selectedFile === file.relativePath}
                className="border-b-0 data-[selected=true]:bg-muted"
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
                      <small className="file-path" title={file.relativePath}>
                        {file.relativePath}
                      </small>
                      {registration && !registration.isRegistered(file.relativePath) && (
                        <span className="mt-1 flex items-center gap-2" data-unregistered>
                          <Badge variant="outline" className="font-normal text-muted-foreground">
                            {t('unregisteredBadge')}
                          </Badge>
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={registration.working}
                            onClick={() => void registration.register([file.relativePath])}
                          >
                            {t('registerOne')}
                          </Button>
                        </span>
                      )}
                      {onOpen && registration?.assetIdOf(file.relativePath) && (
                        <span className="mt-1 flex items-center gap-2">
                          <Button
                            variant="ghost"
                            size="xs"
                            data-open-resource={file.relativePath}
                            onClick={() => onOpen(registration.assetIdOf(file.relativePath)!)}
                          >
                            <BookOpen aria-hidden="true" />
                            {t(file.kind === 'pdf' ? 'openPdf' : 'openAudio')}
                          </Button>
                        </span>
                      )}
                      {registration?.isChanged(file.relativePath) && (
                        <span
                          className="mt-1 block text-xs text-muted-foreground"
                          data-size-changed
                        >
                          {t('changedBadge')}
                        </span>
                      )}
                    </div>
                  </div>
                </TableCell>
                <TableCell>{formatSize(file.size, locale)}</TableCell>
                <TableCell>{new Date(file.modifiedAt).toLocaleDateString(locale)}</TableCell>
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
