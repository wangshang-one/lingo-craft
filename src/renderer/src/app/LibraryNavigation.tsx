import { FolderOpen } from 'lucide-react'
import { useI18n } from '@/i18n'
import { SidebarMenuItem, SidebarMenuButton, useSidebar } from '@/ui/sidebar'

// The library page (where the PDF and audio folder is chosen and files are
// opened) from the navigation, also before any folder is chosen.
export function LibraryNavigation({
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
        data-library-navigation-page
        isActive={active}
        aria-current={active ? 'page' : undefined}
        tooltip={t('library')}
        onClick={() => {
          onSelect()
          if (isMobile) setOpenMobile(false)
        }}
      >
        <FolderOpen aria-hidden="true" />
        <span>{t('library')}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}
