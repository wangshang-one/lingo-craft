import { useState } from 'react'
import { ImportMenu, ImportResult, ImportPreview } from './ImportMenu'
import type { Choice } from '../../../../shared/contracts/resources'
import { useLibraryWorkspace } from './LibraryWorkspace'
import { FileTable } from './components/FileTable'
import { Search } from 'lucide-react'
import { Input } from '@/ui/input'
import { useI18n } from '@/i18n'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { Card } from '@/ui/card'
import { EmptyState, Page, PageHeader } from '@/ui/page'
import { Alert } from '@/ui/alert'

export function LibraryPage({
  onOpen
}: {
  // Opens a registered file in the reader (0083); the app shell decides where.
  onOpen?(assetId: string): void
} = {}): React.JSX.Element {
  const { t } = useI18n()
  const { files: all, imports, error } = useLibraryWorkspace()
  const [choice, setChoice] = useState<Choice | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'pdf' | 'audio'>('all')
  const [limit, setLimit] = useState(100)
  const files = all.filter(
    (file) =>
      (filter === 'all' || filter === file.kind) &&
      file.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())
  )
  function accept(selection: Choice | null) {
    if (!selection) return
    if (selection.directory) setChoice(selection)
    else
      void window.resources.begin(
        selection.id,
        selection.files.map((_, index) => index)
      )
  }
  return (
    <Page
      className="library-page"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault()
        if (onOpen && !imports?.running)
          void window.resources.drop(Array.from(event.dataTransfer.files)).then(accept)
      }}
    >
      <PageHeader title={t('library')} actions={onOpen && <ImportMenu accept={accept} />} />
      {!onOpen && <Alert>{t('libraryLater')}</Alert>}
      {error && <Alert variant="destructive">{t('connection')}</Alert>}
      {choice && <ImportPreview choice={choice} close={() => setChoice(null)} />}
      <ImportResult onOpen={onOpen} />
      <Card className="library-panel gap-0 py-0" aria-busy={!!onOpen && !imports && !error}>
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
        {files.length === 0 ? (
          <EmptyState
            title={t(query || filter !== 'all' ? 'noMatches' : 'emptyLibrary')}
            hint={t(query || filter !== 'all' ? 'noMatchesHint' : 'supportedFormats')}
          />
        ) : (
          <FileTable
            files={files}
            limit={limit}
            onShowMore={() => setLimit(limit + 100)}
            onOpen={onOpen}
          />
        )}
      </Card>
    </Page>
  )
}
