import { useEffect, useMemo, useState } from 'react'
import { useLibraryWorkspace } from './LibraryWorkspace'
import { isInFolder } from './fileTree'
import { FileTable } from './components/FileTable'
import { BookmarkPlus, BookOpen, FilePlus, FolderOpen, RefreshCw, Search } from 'lucide-react'
import { Button } from '@/ui/button'
import { Input } from '@/ui/input'
import { useI18n } from '@/i18n'
import { Spinner } from '@/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { Card, CardContent } from '@/ui/card'
import { EmptyState, Page, PageHeader } from '@/ui/page'
import { Alert } from '@/ui/alert'
import { ControlTooltip } from '@/ui/tooltip'

export function LibraryPage({
  onOpen
}: {
  // Opens a registered file in the reader (0083); the app shell decides where.
  onOpen?(assetId: string): void
} = {}): React.JSX.Element {
  const { t, locale } = useI18n()
  const {
    library,
    busy,
    error,
    choose,
    refresh,
    query,
    setQuery,
    filter,
    setFilter,
    folder,
    selectedFile,
    navigate,
    registration
  } = useLibraryWorkspace()
  const notice = registration.notice
  const [limit, setLimit] = useState(100)
  useEffect(() => {
    setLimit(100)
  }, [library, folder, selectedFile])
  const files = useMemo(
    () =>
      (library?.files ?? []).filter(
        (file) =>
          (selectedFile
            ? file.relativePath === selectedFile
            : isInFolder(file.relativePath, folder)) &&
          (filter === 'all' || file.kind === filter) &&
          file.relativePath.toLocaleLowerCase().includes(query.toLocaleLowerCase())
      ),
    [library, filter, query, folder, selectedFile]
  )
  const pdfCount = library?.files.filter((file) => file.kind === 'pdf').length ?? 0
  const audioCount = (library?.files.length ?? 0) - pdfCount
  return (
    <Page className="library-page">
      <PageHeader title={t('localLibrary')} />
      {!onOpen && library && <Alert>{t('libraryLater')}</Alert>}
      {library && (
        <div className="library-stats grid gap-4 @md:grid-cols-3">
          <Card>
            <CardContent className="space-y-2">
              <span className="text-sm text-muted-foreground">{t('allResources')}</span>
              <strong className="stat-value">
                {library.files.length.toLocaleString(locale)}
                <small>{t(library.files.length === 1 ? 'itemsUnitSingle' : 'itemsUnit')}</small>
              </strong>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="space-y-2">
              <span className="text-sm text-muted-foreground">{t('documents')}</span>
              <strong className="stat-value">
                {pdfCount.toLocaleString(locale)}
                <small>PDF</small>
              </strong>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="space-y-2">
              <span className="text-sm text-muted-foreground">{t('audioResources')}</span>
              <strong className="stat-value">
                {audioCount.toLocaleString(locale)}
                <small>{t(audioCount === 1 ? 'audioUnitSingle' : 'audioUnit')}</small>
              </strong>
            </CardContent>
          </Card>
        </div>
      )}
      {error && <Alert variant="destructive">{t(error)}</Alert>}
      {library?.truncated && <Alert>{t('truncated')}</Alert>}
      {notice && (
        <Alert
          variant={
            notice.kind === 'error' || ('unregistered' in notice && notice.unregistered > 0)
              ? 'destructive'
              : 'default'
          }
          data-registration-notice
        >
          {notice.kind === 'error'
            ? notice.code === 'record_newer'
              ? t('recordNewer')
              : notice.code === 'no_library'
                ? t('registrationFolderUnconfirmed')
                : t('registrationError', { code: notice.code })
            : notice.kind === 'moved'
              ? t('movedNotice')
              : notice.kind === 'registered'
                ? [
                    notice.count && t('registeredNotice', { count: notice.count }),
                    notice.unregistered && t('importedUnregistered', { count: notice.unregistered })
                  ]
                    .filter(Boolean)
                    .join(' ')
                : [
                    notice.copied && t('importedNotice', { count: notice.copied }),
                    notice.inPlace && t('registeredNotice', { count: notice.inPlace }),
                    notice.unregistered &&
                      t('importedUnregistered', { count: notice.unregistered }),
                    notice.unsupported && t('importedUnsupported', { count: notice.unsupported })
                  ]
                    .filter(Boolean)
                    .join(' ')}
        </Alert>
      )}
      {registration.missing.length > 0 && (
        <Alert data-missing-resources>
          <div className="space-y-3">
            <div>
              <strong>{t('missingTitle')}</strong>
              <p className="text-muted-foreground">{t('missingHint')}</p>
            </div>
            <ul className="space-y-2">
              {registration.missing.map((item) => (
                <li key={item.assetId} data-missing={item.relativePath} className="space-y-1">
                  <p className="file-path">
                    {t('missingItem', { name: item.name, path: item.relativePath })}
                  </p>
                  {item.candidates.length ? (
                    <div className="flex flex-wrap gap-2">
                      {item.candidates.map((candidate) => (
                        <Button
                          key={candidate}
                          size="sm"
                          variant="outline"
                          data-relocate={candidate}
                          disabled={registration.working}
                          onClick={() => void registration.relocate(item.assetId, candidate)}
                        >
                          {t('relocateTo', { path: candidate })}
                        </Button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">{t('noCandidates')}</p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </Alert>
      )}
      {!!library?.warnings.length && (
        <Alert role="note">
          <details className="group">
            <summary className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
              {t('warnings', { count: library.warnings.length })}
            </summary>
            <div className="mt-3 space-y-2 text-muted-foreground">
              {library.warningDetails?.length ? (
                library.warningDetails.map((item) => (
                  <p key={`${item.code}:${item.path}`}>{t(item.code, { path: item.path })}</p>
                ))
              ) : (
                <p>{t('warningUnavailable')}</p>
              )}
            </div>
          </details>
        </Alert>
      )}
      <Card className="library-panel gap-0 overflow-hidden py-0" aria-busy={busy}>
        {library && (
          <div className="panel-heading">
            <div>
              <h2>{library.name}</h2>
              <p className="file-path" title={library.root}>
                {library.root}
              </p>
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2">
              {onOpen && registration.available && (
                <ControlTooltip label={t('importFiles')}>
                  <Button
                    variant="outline"
                    size="sm"
                    data-import-files
                    aria-label={t('importFiles')}
                    disabled={busy || registration.working}
                    onClick={() => void registration.importFiles()}
                  >
                    <FilePlus aria-hidden="true" />
                    {/* Narrow layouts keep the first resource on screen: icon only. */}
                    <span className="hidden @3xl:inline">{t('importFiles')}</span>
                  </Button>
                </ControlTooltip>
              )}
              {onOpen && registration.available && registration.unregistered.length > 0 && (
                <ControlTooltip
                  label={t('registerAll', { count: registration.unregistered.length })}
                >
                  <Button
                    size="sm"
                    data-register-all
                    aria-label={t('registerAll', { count: registration.unregistered.length })}
                    disabled={busy || registration.working}
                    onClick={() => void registration.register(registration.unregistered)}
                  >
                    <BookmarkPlus aria-hidden="true" />
                    <span className="hidden @3xl:inline">
                      {t('registerAll', { count: registration.unregistered.length })}
                    </span>
                    <span className="@3xl:hidden">{registration.unregistered.length}</span>
                  </Button>
                </ControlTooltip>
              )}
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void refresh()}>
                <RefreshCw aria-hidden="true" />
                {t('refresh')}
              </Button>
              {/* Switching sits with the library's other buttons (2026-11-16): no
                  row of its own above the page. Before a folder is chosen, the
                  button in the empty page chooses one. */}
              <ControlTooltip label={t('folderChoose')}>
                <Button
                  variant="outline"
                  size="sm"
                  data-library-choose
                  aria-label={t('folderChoose')}
                  disabled={busy}
                  onClick={() => void choose()}
                >
                  <FolderOpen aria-hidden="true" />
                  <span className="hidden @3xl:inline">{t('folderChoose')}</span>
                </Button>
              </ControlTooltip>
            </div>
          </div>
        )}
        {library && (
          <div className="library-location flex items-center justify-between gap-3 border-b px-6 py-3 text-xs text-muted-foreground">
            <span className="min-w-0 truncate" title={selectedFile || folder || library.name}>
              {t('currentLocation')}：
              <span className={selectedFile || folder ? 'file-path' : undefined}>
                {selectedFile || folder || t('allResources')}
              </span>
            </span>
            {(folder || selectedFile) && (
              <Button variant="ghost" size="sm" onClick={() => navigate('')}>
                {t('returnAll')}
              </Button>
            )}
          </div>
        )}
        {library && (
          <div className="toolbar">
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              aria-label={t('resourceCategories')}
              value={filter}
              onValueChange={(value) => {
                // A single toggle group may be emptied; keep one choice selected.
                if (!value) return
                setFilter(value as typeof filter)
                setLimit(100)
              }}
            >
              {(['all', 'pdf', 'audio'] as const).map((value) => (
                <ToggleGroupItem key={value} value={value} className="px-3" data-filter={value}>
                  {value === 'pdf' ? 'PDF' : t(value)}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <div className="relative min-w-0 flex-1 sm:max-w-64">
              <Search
                className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                className="pl-9"
                aria-label={t('searchResources')}
                placeholder={t('searchPlaceholder')}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setLimit(100)
                }}
              />
            </div>
          </div>
        )}
        {busy ? (
          <EmptyState
            className="empty"
            role="status"
            icon={<Spinner />}
            title={t('loadingLibrary')}
          />
        ) : !library ? (
          <EmptyState
            className="empty"
            icon={<BookOpen aria-hidden="true" />}
            title={t('libraryNotSelected')}
            hint={t('supportedFormats')}
            actions={
              <Button onClick={() => void choose()} data-library-choose-first>
                <FolderOpen aria-hidden="true" />
                {t('chooseFolder')}
              </Button>
            }
          />
        ) : files.length === 0 ? (
          <EmptyState
            className="empty"
            title={
              query || filter !== 'all' || selectedFile || folder
                ? t('noMatches')
                : t('emptyFolder')
            }
          >
            {query || filter !== 'all' || selectedFile || folder
              ? t('noMatchesHint')
              : t('emptyFolderHint')}
          </EmptyState>
        ) : (
          <FileTable
            files={files}
            selectedFile={selectedFile}
            limit={limit}
            onShowMore={() => setLimit(limit + 100)}
            registration={onOpen && registration.available ? registration : null}
            onOpen={onOpen}
          />
        )}
      </Card>
    </Page>
  )
}
