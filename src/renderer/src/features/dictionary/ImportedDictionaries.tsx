import { useState } from 'react'
import { FileUp, Library } from 'lucide-react'
import { useI18n } from '@/i18n'
import { Checkbox } from '@/ui/checkbox'
import { Label } from '@/ui/label'
import { Alert } from '@/ui/alert'
import { Button } from '@/ui/button'
import { Card } from '@/ui/card'
import { DictionaryManager, type DictionaryNotice } from './DictionaryManager'
import type {
  DictionaryImportProposal,
  ImportedDictionaries as ImportedList
} from '../../../../shared/contracts/dictionary'

const megabytes = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1)

type Proposal = Extract<DictionaryImportProposal, { ok: true }>

// "My dictionaries" (0085): importing an MDX with the same-folder files the user
// confirms, and organizing what is imported (0108). The page never handles paths.
export function ImportedDictionaries({
  list,
  onChanged
}: {
  list: ImportedList | null
  onChanged(): Promise<void>
}): React.JSX.Element {
  const { t, locale } = useI18n()
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [include, setInclude] = useState<Set<string>>(new Set())
  const [working, setWorking] = useState(false)
  const [notice, setNotice] = useState<DictionaryNotice | null>(null)
  const errorText = (code: string) =>
    t(
      code === 'record_newer'
        ? 'recordNewer'
        : (`dictionaryImport_${code}` as Parameters<typeof t>[0])
    )

  async function choose(): Promise<void> {
    setNotice(null)
    setWorking(true)
    try {
      const next = await window.dictionary.proposeImport()
      if (next.ok) {
        setProposal(next)
        setInclude(new Set(next.companions.filter((item) => item.usable).map((item) => item.name)))
      } else if (next.code !== 'cancelled') setNotice({ kind: 'error', text: errorText(next.code) })
    } catch {
      setNotice({ kind: 'error', text: errorText('unreadable') })
    } finally {
      setWorking(false)
    }
  }

  async function confirm(): Promise<void> {
    if (!proposal) return
    setWorking(true)
    try {
      const result = await window.dictionary.confirmImport(proposal.token, [...include])
      setNotice(
        result.ok
          ? { kind: 'done', text: t('dictionaryImported', { title: proposal.title }) }
          : { kind: 'error', text: errorText(result.code) }
      )
      setProposal(null)
      await onChanged()
    } catch {
      setNotice({ kind: 'error', text: errorText('copy_failed') })
    } finally {
      setWorking(false)
    }
  }

  const dictionaries = list?.ok ? list.dictionaries : []
  return (
    <Card className="gap-3 px-6 py-5" data-imported-dictionaries>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Library className="size-4" aria-hidden="true" />
          {t('myDictionaries')}
        </h2>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void choose()}
          disabled={working || !!proposal || (list !== null && !list.ok)}
          data-dictionary-import
        >
          <FileUp aria-hidden="true" />
          {t('importDictionary')}
        </Button>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">{t('importDictionaryHint')}</p>
      <DictionaryManager dictionaries={dictionaries} onChanged={onChanged} onNotice={setNotice} />
      {proposal && (
        <div className="space-y-3 rounded-md border px-4 py-3" data-dictionary-proposal>
          <p className="text-sm">
            <strong>{proposal.title}</strong>
            <span className="ml-2 text-muted-foreground">
              {t('dictionaryEntries', {
                count: new Intl.NumberFormat(locale).format(proposal.entries)
              })}
            </span>
          </p>
          {proposal.description && (
            <p className="text-xs leading-5 text-muted-foreground">{proposal.description}</p>
          )}
          <p className="text-xs text-muted-foreground">
            {proposal.mdx.name}（{megabytes(proposal.mdx.size)} MB）
          </p>
          {proposal.companions.length > 0 ? (
            <fieldset className="space-y-1">
              <legend className="mb-1 text-xs text-muted-foreground">
                {t('dictionaryCompanions')}
              </legend>
              {proposal.companions.map((item) => (
                <Label key={item.name} className="font-normal">
                  <Checkbox
                    disabled={!item.usable || working}
                    checked={include.has(item.name)}
                    data-dictionary-companion={item.name}
                    onCheckedChange={(checked) => {
                      const next = new Set(include)
                      if (checked === true) next.add(item.name)
                      else next.delete(item.name)
                      setInclude(next)
                    }}
                  />
                  <span>{item.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {megabytes(item.size)} MB
                    {!item.usable && ` · ${t('dictionaryCompanionUnusable')}`}
                  </span>
                </Label>
              ))}
            </fieldset>
          ) : (
            <p className="text-xs text-muted-foreground">{t('dictionaryNoCompanions')}</p>
          )}
          <p className="text-xs leading-5 text-muted-foreground">{t('dictionaryCopyHint')}</p>
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() => void confirm()}
              disabled={working}
              data-dictionary-confirm
            >
              {working ? t('dictionaryImporting') : t('dictionaryConfirmImport')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setProposal(null)} disabled={working}>
              {t('cancel')}
            </Button>
          </div>
        </div>
      )}
      {notice && (
        <Alert
          variant={notice.kind === 'error' ? 'destructive' : 'default'}
          data-dictionary-import-notice={notice.kind}
        >
          {notice.text}
        </Alert>
      )}
    </Card>
  )
}
