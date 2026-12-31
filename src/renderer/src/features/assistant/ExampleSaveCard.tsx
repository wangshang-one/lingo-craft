import { useI18n, type MessageKey } from '@/i18n'
import { Card } from '@/ui/card'
import { Button } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import { Label } from '@/ui/label'
import { Input } from '@/ui/input'
import { Textarea } from '@/ui/textarea'
import { Spinner } from '@/ui/spinner'
import { Badge } from '@/ui/badge'
import { useAssistant } from './AssistantProvider'
import { ExampleTargetPicker } from './ExampleTargetPicker'
import {
  duplicateExample,
  exampleCardRequest,
  selectedExampleItems,
  type ExampleCardState
} from './example-card'

const errorKey = (code: string): MessageKey =>
  code === 'record_newer'
    ? 'folderUpdate'
    : code === 'not_recorded'
      ? 'changeErrorNotRecorded'
      : code === 'not_found'
        ? 'exampleTargetMissing'
        : code === 'invalid_request'
          ? 'exampleInvalid'
          : code === 'request_conflict'
            ? 'exampleRequestConflict'
            : code === 'database_unavailable'
              ? 'exampleDatabaseUnavailable'
              : 'exampleSaveFailed'

export function ExampleSaveCard({
  card,
  onOpenWord
}: {
  card: ExampleCardState
  onOpenWord(entryId: string): void
}): React.JSX.Element {
  const { t } = useI18n()
  const { exampleCards: actions } = useAssistant()
  const info = card.targetInfo?.ok ? card.targetInfo : null
  const word = info?.headword ?? t('exampleChooseWord')
  const frozen = !!card.submitted || card.phase === 'saving'
  const count = selectedExampleItems(card).length
  return (
    <Card
      id={`assistant-card-${card.id}`}
      data-example-card={card.id}
      data-example-phase={card.phase}
      className="gap-3 p-3"
    >
      {card.undoResults?.map(({ ja, result }, index) => (
        <p key={index} className="break-words text-sm">
          {ja ?? t('exampleNumber', { number: index + 1 })} · {t(result)}
        </p>
      ))}
      {card.phase === 'undone' ? (
        <p className="text-xs text-muted-foreground" role="status" data-example-undone>
          {t('changeUndone')}
        </p>
      ) : (card.phase === 'saved' || card.phase === 'undoing') && card.result ? (
        <div className="space-y-1 text-sm" role="status">
          {card.auto && (
            <Badge variant="secondary" data-example-auto>
              {t('changeAuto')}
            </Badge>
          )}
          {!card.undoResults && <p>{t('exampleSaved', { count: card.result.savedCount, word })}</p>}
          {card.error === 'record_newer' &&
            !card.undoResults?.some((item) => item.result === 'recordNewer') && (
              <p>{t('recordNewer')}</p>
            )}
          {card.error === 'undo_failed' &&
            !card.undoResults?.some((item) => item.result === 'changeErrorUndo') && (
              <p className="text-xs text-destructive">{t('changeErrorUndo')}</p>
            )}
          {card.auto && card.error !== 'record_newer' && (
            <Button
              variant="outline"
              size="xs"
              disabled={card.phase === 'undoing'}
              data-example-undo
              onClick={() => void actions.undo(card.id)}
            >
              {t(card.phase === 'undoing' ? 'changeUndoing' : 'changeUndo')}
            </Button>
          )}
          {card.result.duplicateCount > 0 && (
            <p className="text-xs text-muted-foreground">
              {t('exampleSkipped', { count: card.result.duplicateCount })}
            </p>
          )}
          <Button
            variant="link"
            size="xs"
            className="px-0"
            data-example-view
            onClick={() => onOpenWord(card.result!.entryId)}
          >
            {t('exampleView')}
          </Button>
        </div>
      ) : card.phase === 'discarded' ? (
        <p className="text-xs text-muted-foreground">{t('exampleDiscarded')}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t('exampleSaveHeading', { word })}</h3>
            <ExampleTargetPicker
              disabled={frozen}
              onSelect={(target) => void actions.target(card.id, target)}
            />
          </div>
          {card.loading && (
            <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
              <Spinner />
              {t('readerLoading')}
            </p>
          )}
          {!card.target && (
            <p className="text-xs text-muted-foreground">{t('exampleMustChoose')}</p>
          )}
          {card.targetInfo && !card.targetInfo.ok && (
            <div className="space-y-1">
              <p role="alert" className="text-xs text-destructive">
                {t(errorKey(card.targetInfo.code))}
              </p>
              {card.targetInfo.code !== 'record_newer' && card.targetInfo.code !== 'not_found' && (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => card.target && void actions.target(card.id, card.target)}
                >
                  {t('assistantRetry')}
                </Button>
              )}
            </div>
          )}
          <ol className="space-y-3">
            {card.items.map((item, index) => {
              const duplicate = duplicateExample(card, item.ja)
              const itemId = `${card.id}-${index}`
              return (
                <li
                  key={itemId}
                  className="space-y-2 border-b pb-3 last:border-0 last:pb-0"
                  data-example-edit-item={index}
                >
                  <div className="flex items-start gap-2">
                    <Checkbox
                      id={`${itemId}-selected`}
                      checked={item.selected}
                      disabled={frozen || duplicate}
                      onCheckedChange={(checked) =>
                        actions.item(card.id, index, {
                          selected: checked === true,
                          selectionTouched: true
                        })
                      }
                      aria-label={t('exampleSelect', { number: index + 1 })}
                      data-example-item-selected={index}
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <Label htmlFor={`${itemId}-ja`}>
                        {t('exampleJapanese', { number: index + 1 })}
                      </Label>
                      <Textarea
                        id={`${itemId}-ja`}
                        value={item.ja}
                        readOnly={frozen}
                        maxLength={2000}
                        lang="ja"
                        className="min-h-14"
                        onChange={(event) =>
                          actions.item(card.id, index, { ja: event.target.value })
                        }
                        data-example-item-ja={index}
                      />
                      {duplicate && (
                        <p className="text-xs text-muted-foreground" data-example-existing>
                          {t('exampleExisting')}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-2">
                    <Checkbox
                      id={`${itemId}-keep-reading`}
                      checked={item.keepReading}
                      disabled={frozen}
                      onCheckedChange={(checked) =>
                        actions.item(card.id, index, { keepReading: checked === true })
                      }
                      aria-label={t('exampleKeepReading', { number: index + 1 })}
                      data-example-item-keep-reading={index}
                    />
                    <Label htmlFor={`${itemId}-reading`}>{t('exampleReading')}</Label>
                    <Input
                      id={`${itemId}-reading`}
                      value={item.reading}
                      readOnly={frozen || !item.keepReading}
                      maxLength={2000}
                      lang="ja"
                      onChange={(event) =>
                        actions.item(card.id, index, { reading: event.target.value })
                      }
                      data-example-item-reading={index}
                    />
                    <Checkbox
                      id={`${itemId}-keep-zh`}
                      checked={item.keepZh}
                      disabled={frozen}
                      onCheckedChange={(checked) =>
                        actions.item(card.id, index, { keepZh: checked === true })
                      }
                      aria-label={t('exampleKeepChinese', { number: index + 1 })}
                      data-example-item-keep-zh={index}
                    />
                    <Label htmlFor={`${itemId}-zh`}>{t('exampleChinese')}</Label>
                    <Input
                      id={`${itemId}-zh`}
                      value={item.zh}
                      readOnly={frozen || !item.keepZh}
                      maxLength={2000}
                      lang="zh-CN"
                      onChange={(event) => actions.item(card.id, index, { zh: event.target.value })}
                      data-example-item-zh={index}
                    />
                  </div>
                </li>
              )
            })}
          </ol>
          {info && !info.saved && (
            <div className="flex items-center gap-2">
              <Checkbox
                id={`${card.id}-add-word`}
                checked={card.addToWords}
                disabled={frozen}
                onCheckedChange={(checked) => actions.setAddToWords(card.id, checked === true)}
                data-example-add-word
              />
              <Label htmlFor={`${card.id}-add-word`}>{t('exampleAlsoSaveWord', { word })}</Label>
            </div>
          )}
          <p className="text-xs text-muted-foreground" data-example-summary>
            {t('exampleSummary', { count, word })}
          </p>
          {card.phase === 'failed' && (
            <div role="alert" className="space-y-1 text-xs text-destructive">
              <p>{t(errorKey(card.error ?? 'failed'))}</p>
              {card.error !== 'record_newer' && card.error !== 'not_found' && card.submitted && (
                <p>{t('exampleRetryHint')}</p>
              )}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="xs"
              disabled={card.phase === 'saving'}
              onClick={() => actions.discard(card.id)}
              data-example-discard
            >
              {t('exampleDiscard')}
            </Button>
            {card.error !== 'record_newer' && card.error !== 'not_found' && (
              <Button
                size="xs"
                disabled={card.phase === 'saving' || !exampleCardRequest(card)}
                onClick={() => void actions.confirm(card.id)}
                data-example-confirm
              >
                {card.phase === 'saving' ? (
                  <>
                    <Spinner />
                    {t('exampleSaving')}
                  </>
                ) : (
                  t(card.phase === 'failed' ? 'exampleRetrySave' : 'exampleSaveSelected')
                )}
              </Button>
            )}
          </div>
        </>
      )}
    </Card>
  )
}
