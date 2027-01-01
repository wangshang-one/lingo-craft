import { useState } from 'react'
import type { Choice, ImportEnd } from '../../../../shared/contracts/resources'
import { useI18n, type MessageKey } from '@/i18n'
import { Button } from '@/ui/button'
import { Card, CardContent } from '@/ui/card'
import { Checkbox } from '@/ui/checkbox'
import { Label } from '@/ui/label'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/ui/collapsible'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem
} from '@/ui/dropdown-menu'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetFooter
} from '@/ui/sheet'
import { useLibraryWorkspace } from './LibraryWorkspace'
import { formatSize } from './components/FileTable'

export function ImportMenu({ accept }: { accept(choice: Choice | null): void }) {
  const { t } = useI18n()
  const { imports } = useLibraryWorkspace()
  const [picking, setPicking] = useState(false)
  const [failed, setFailed] = useState(false)
  async function pick(what: 'files' | 'folder') {
    setPicking(true)
    setFailed(false)
    try {
      accept(await window.resources.pick(what))
    } catch {
      setFailed(true)
    } finally {
      setPicking(false)
    }
  }
  return (
    <>
      {failed && <span role="alert">{t('materialProblemUnreadable')}</span>}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button data-import-menu disabled={!!imports?.running || picking}>
            {t(imports?.running ? 'materialProblemBusy' : 'materialImport')}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem data-import-files onSelect={() => void pick('files')}>
            {t('materialPickFiles')}
          </DropdownMenuItem>
          <DropdownMenuItem data-import-folder onSelect={() => void pick('folder')}>
            {t('materialPickFolder')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
export function ImportPreview({ choice, close }: { choice: Choice; close(): void }) {
  const { t, locale } = useI18n()
  const { files, id } = choice
  const [checked, setChecked] = useState(() => files.map(() => true))
  const [limit, setLimit] = useState(100)
  const indices = checked.flatMap((yes, i) => (yes ? [i] : []))
  const size = indices.reduce((sum, i) => sum + files[i].size, 0)
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <SheetContent data-import-choice>
        <SheetHeader>
          <SheetTitle>{t('materialPickFolder')}</SheetTitle>
          <SheetDescription data-import-selection>
            {t('materialSelection', { count: indices.length, size: formatSize(size, locale) })}
          </SheetDescription>
          {choice.truncated && <p data-import-truncated>{t('materialTruncated')}</p>}
          <Label>
            <Checkbox
              data-import-select-all
              checked={indices.length === files.length}
              onCheckedChange={(yes) => setChecked(files.map(() => yes === true))}
            />
            {t('materialSelectAll')}
          </Label>
        </SheetHeader>
        <div className="space-y-4 overflow-y-auto p-4">
          {files.slice(0, limit).map((file, i) => (
            <Label key={i} data-import-choice-index={i}>
              <Checkbox
                checked={checked[i]}
                onCheckedChange={(yes) =>
                  setChecked((old) =>
                    old.map((value, index) => (i === index ? yes === true : value))
                  )
                }
              />
              <span className="min-w-0 flex-1 break-all">
                {file.name}
                <span className="block text-muted-foreground">{file.folder}</span>
              </span>
              {formatSize(file.size, locale)}
            </Label>
          ))}
          {limit < files.length && (
            <Button variant="outline" onClick={() => setLimit(limit + 100)}>
              {t('showMore')}
            </Button>
          )}
        </div>
        <SheetFooter>
          <Button
            data-import-begin
            disabled={!indices.length}
            onClick={() => {
              close()
              void window.resources.begin(id, indices)
            }}
          >
            {t('materialBegin')}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
const reasons: Record<ImportEnd['problems'][number]['problem'], MessageKey> = {
  changed: 'materialProblemChanged',
  unreadable: 'materialProblemUnreadable',
  unsupported: 'materialProblemUnsupported',
  'no-space': 'materialProblemNoSpace',
  'path-too-long': 'materialProblemPathTooLong',
  inside: 'materialProblemInside',
  refused: 'materialProblemRefused',
  failed: 'materialProblemFailed',
  busy: 'materialProblemBusy',
  no_library: 'materialProblemNoLibrary'
}
export function ImportResult({ onOpen }: { onOpen?: (assetId: string) => void }) {
  const { t } = useI18n()
  const { imports } = useLibraryWorkspace()
  if (!imports) return null
  const { running, end } = imports
  if (running)
    return (
      <div className="flex items-center gap-3">
        <span role="status" data-import-progress>
          {t('materialImportProgress', running)}
        </span>
        <Button
          size="sm"
          variant="outline"
          data-import-cancel
          onClick={() => void window.resources.cancel()}
        >
          {t('materialCancelImport')}
        </Button>
      </div>
    )
  if (!end) return null
  return (
    <Card data-import-end>
      <CardContent>
        <Collapsible defaultOpen={!end.done.length && !!end.problems.length}>
          <div className="flex flex-wrap items-center gap-2">
            <span>
              {end.cancelled && end.done.length > 0 && t('materialCancelled')}
              {end.done.length
                ? t('importedNotice', { count: end.done.length })
                : t('materialNothingImported')}
            </span>
            {!!end.problems.length && (
              <span>{t('importedUnregistered', { count: end.problems.length })}</span>
            )}
            {(end.done.length > 0 || end.problems.length > 0) && (
              <CollapsibleTrigger asChild>
                <Button variant="outline" size="sm" data-import-details>
                  {t('materialImportDetails')}
                </Button>
              </CollapsibleTrigger>
            )}
            <Button
              size="sm"
              variant="ghost"
              data-import-close-end
              onClick={() => void window.resources.closeEnd()}
            >
              {t('materialCloseEnd')}
            </Button>
          </div>
          <CollapsibleContent className="space-y-2 break-all pt-2 text-sm">
            {end.done.map(({ name, assetId }) => (
              <div key={assetId} data-import-done>
                <Button
                  className="h-auto whitespace-normal"
                  variant="link"
                  data-open-resource={assetId}
                  disabled={!onOpen}
                  onClick={() => onOpen?.(assetId)}
                >
                  {name}
                </Button>
              </div>
            ))}
            {end.problems.map(({ name, problem }, i) => (
              <p key={i} data-import-problem={problem}>
                {name} {t(reasons[problem])}
              </p>
            ))}
          </CollapsibleContent>
        </Collapsible>
      </CardContent>
    </Card>
  )
}
export function UnfinishedFiles() {
  const { imports } = useLibraryWorkspace()
  const { t } = useI18n()
  if (!imports) return null
  const { unfinished, unrecorded, running } = imports
  return (
    <>
      {!!unfinished.length && (
        <Card>
          <CardContent className="space-y-3">
            <h2>{t('materialUnfinished')}</h2>
            {unfinished.map(({ name, copy, whole }) => (
              <div
                key={copy}
                className="flex flex-wrap items-center gap-2 break-all text-sm"
                data-import-unfinished={copy}
                data-import-whole={whole}
              >
                {name} {t(whole ? 'materialUnfinishedWhole' : 'materialUnfinishedPartial')}
                <Button
                  size="sm"
                  data-import-keep
                  disabled={!!running}
                  onClick={() => void window.resources.keep(copy)}
                >
                  {t(running ? 'materialProblemBusy' : 'materialKeep')}
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
      {!!unrecorded.length && (
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button variant="outline" data-import-unrecorded>
              {t('materialUnrecorded', { count: unrecorded.length })}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent data-import-unrecorded-list className="break-all text-sm">
            {unrecorded.map((name) => (
              <p key={name}>{name}</p>
            ))}
          </CollapsibleContent>
        </Collapsible>
      )}
    </>
  )
}
