import { NotebookPen } from 'lucide-react'
import { useI18n } from '@/i18n'
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/ui/sidebar'

export function NotesNavigation({
  active,
  onSelect
}: {
  active: boolean
  onSelect(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const { isMobile, setOpenMobile } = useSidebar()
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        data-notes-navigation
        isActive={active}
        aria-current={active ? 'page' : undefined}
        tooltip={t('notesTitle')}
        onClick={() => {
          onSelect()
          if (isMobile) setOpenMobile(false)
        }}
      >
        <NotebookPen aria-hidden="true" />
        <span>{t('notesTitle')}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}
