import { useI18n } from '@/i18n'
import { cn } from '@/ui/cn'
import { useUpdates } from './useUpdates'

/** The words for a new version that waits, or null. */
export function useUpdateWords(): string | null {
  const { t } = useI18n()
  const version = useUpdates().state?.ready
  return version ? t('updateReady', { version }) : null
}

/** On the entry that leads to the new version: nothing while none is ready. */
export function UpdateDot({ className }: { className?: string }): React.JSX.Element | null {
  const words = useUpdateWords()
  if (!words) return null
  return (
    <span data-update-dot className={cn('size-2 shrink-0 rounded-full bg-green-600', className)}>
      <span className="sr-only">{words}</span>
    </span>
  )
}
