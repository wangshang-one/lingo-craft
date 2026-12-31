import { CircleArrowUp } from 'lucide-react'
import { useI18n } from '@/i18n'
import { SidebarFooter, useSidebar } from '@/ui/sidebar'
import { ControlTooltip } from '@/ui/tooltip'
import { useUpdates } from './useUpdates'

// The foot of the sidebar: nothing while no new version is ready.
export function UpdateReady(): React.JSX.Element | null {
  const { t } = useI18n()
  const { state, isMobile } = useSidebar()
  const version = useUpdates().state?.ready
  if (!version) return null
  const words = t('updateReady', { version })
  const narrow = state === 'collapsed' && !isMobile
  const line = (
    <div
      role="status"
      data-update-ready
      // The keyboard reaches the tooltip too.
      tabIndex={narrow ? 0 : undefined}
      className="flex items-center gap-2 rounded-md p-2 text-xs text-sidebar-foreground/70 ring-sidebar-ring outline-hidden focus-visible:ring-2"
    >
      <CircleArrowUp className="size-4 shrink-0" aria-hidden="true" />
      <span className={narrow ? 'sr-only' : undefined}>{words}</span>
    </div>
  )
  return (
    <SidebarFooter>
      {narrow ? (
        <ControlTooltip label={words} side="right">
          {line}
        </ControlTooltip>
      ) : (
        line
      )}
    </SidebarFooter>
  )
}
