import { BookOpen } from 'lucide-react'
import { useI18n } from '@/i18n'
import { SidebarMenuItem, SidebarMenuButton, useSidebar } from '@/ui/sidebar'

export function DictionaryNavigation({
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
        data-dictionary-navigation
        isActive={active}
        aria-current={active ? 'page' : undefined}
        tooltip={t('dictionaryTitle')}
        onClick={() => {
          onSelect()
          if (isMobile) setOpenMobile(false)
        }}
      >
        <BookOpen aria-hidden="true" />
        <span>{t('dictionaryTitle')}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}
